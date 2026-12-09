const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const { writePur, legacyPur, purHeader } = require('../scripts/pur-fixtures.cjs');
const { createPreview } = require('../src/preview.cjs');
const { prepareImageExport, encodeImage, writeExport } = require('../src/image-export.cjs');
const { Library } = require('../src/library.cjs');
const preview = file => createPreview(file, { native: false });
const image = color => sharp({ create: { width: 120, height: 80, channels: 4, background: color } }).png().toBuffer();
async function temporary(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'all-viewer-export-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }

test('PUR 2.1 reads only the envelope thumbnail from a large board; legacy labels its first image honestly', async t => {
  const root = await temporary(t), file = path.join(root, '큰 보드.pur');
  const red = await image('red'), blue = await image('blue');
  await writePur(file, red, 96 * 1024 * 1024);
  const result = await preview(file); assert.equal(result.kind, 'image'); assert.match(result.source, /저장된 장면/); assert.equal(result.width, 120);
  const old = path.join(root, '구형.PUR'); await fs.writeFile(old, legacyPur(blue, red));
  const legacy = await preview(old); assert.equal(legacy.kind, 'image'); assert.match(legacy.source, /첫 내장 이미지/); assert.match(legacy.note, /배치/);
  const pixel = await sharp(Buffer.from(legacy.dataUrl.split(',')[1], 'base64')).raw().toBuffer(); assert.deepEqual([...pixel.subarray(0, 3)], [0, 0, 255]);
  const library = new Library(); await library.setRoot(root); assert.ok((await library.list(root)).items.every(item => item.supported));
});

test('PUR rejects empty, truncated, oversized and unsupported headers without finding unrelated embedded images', async t => {
  const root = await temporary(t), file = path.join(root, '보드.pur'), png = await image('red');
  await writePur(file, Buffer.alloc(0)); assert.match((await preview(file)).reason, /썸네일/);
  await fs.writeFile(file, purHeader(png)); assert.equal((await preview(file)).kind, 'unavailable');
  const oversized = purHeader(png); oversized.writeUInt32BE(0x7fffffff, 104);
  await fs.writeFile(file, oversized); assert.equal((await preview(file)).kind, 'unavailable');
  await fs.writeFile(file, Buffer.concat([Buffer.from('not a PUR file'), png])); assert.equal((await preview(file)).kind, 'unavailable');
  await fs.writeFile(file, legacyPur(png).subarray(0, 240)); assert.equal((await preview(file)).kind, 'unavailable');
});

test('conversion keeps original resolution, PNG alpha, JPEG white background and EXIF orientation', async t => {
  const root = await temporary(t), file = path.join(root, '투명.png');
  await sharp({ create: { width: 2100, height: 1500, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toFile(file);
  const prepared = await prepareImageExport(file, preview); assert.equal(prepared.width, 2100); assert.equal(prepared.height, 1500); assert.equal(prepared.exportScope, 'original');
  const png = await encodeImage(prepared.dataUrl, 'png'), jpg = await encodeImage(prepared.dataUrl, 'jpg');
  const p = await sharp(png.bytes).raw().toBuffer(); assert.equal(p[3], 0);
  const j = await sharp(jpg.bytes).raw().toBuffer(); assert.deepEqual([...j.subarray(0, 3)], [255, 255, 255]); assert.equal((await sharp(jpg.bytes).metadata()).format, 'jpeg');
  const rotated = path.join(root, '회전.jpg'); await sharp({ create: { width: 80, height: 40, channels: 3, background: 'red' } }).withMetadata({ orientation: 6 }).jpeg().toFile(rotated);
  const orientation = await prepareImageExport(rotated, preview); assert.equal(orientation.width, 40); assert.equal(orientation.height, 80);
});

test('export retains the full stored PUR thumbnail and distinguishes preview data from originals', async t => {
  const root = await temporary(t), file = path.join(root, '보드.pur');
  const bytes = await sharp({ create: { width: 1800, height: 900, channels: 3, background: 'green' } }).jpeg().toBuffer();
  await writePur(file, bytes, 131072);
  assert.equal((await preview(file)).width, 1400);
  const prepared = await prepareImageExport(file, preview); assert.equal(prepared.width, 1800); assert.equal(prepared.exportScope, 'preview');
  assert.equal((await encodeImage(prepared.dataUrl, 'jpg')).width, 1800);
});

test('GIF, WebP and APNG conversion saves the first frame as a static image without changing the animation', async t => {
  const root = await temporary(t); await require('../scripts/animation-fixtures.cjs').animationFixtures(root);
  for (const name of ['01 애니메이션.gif', '02 애니메이션.webp', '03 애니메이션.apng', '04 애니메이션.png']) {
    const file = path.join(root, name), original = await fs.readFile(file);
    const prepared = await prepareImageExport(file, preview), output = await encodeImage(prepared.dataUrl, 'png');
    assert.equal(output.width, 80); assert.equal(output.height, 60);
    const meta = await sharp(output.bytes).metadata(); assert.equal(meta.pages || 1, 1);
    const pixel = await sharp(output.bytes).removeAlpha().raw().toBuffer(); assert.deepEqual([...pixel.subarray(0, 3)], [237, 81, 61]);
    assert.deepEqual(await fs.readFile(file), original);
  }
});

test('saving protects original paths and hard links, replaces a chosen output, and leaves no temporary files', async t => {
  const root = await temporary(t), source = path.join(root, '원본.png'), target = path.join(root, '결과.png'), linked = path.join(root, '연결.png');
  const original = await image('red'), output = await image('blue'); await fs.writeFile(source, original); await fs.writeFile(target, 'previous export'); await fs.link(source, linked);
  await assert.rejects(writeExport(source, source, output), /원본/); await assert.rejects(writeExport(source, linked, output), /원본/);
  await writeExport(source, target, output); assert.deepEqual(await fs.readFile(source), original); assert.deepEqual(await fs.readFile(target), output);
  assert.deepEqual((await fs.readdir(root)).sort(), ['결과.png', '연결.png', '원본.png'].sort());
});

test('export rejects unsupported formats and invalid image payloads', async () => {
  await assert.rejects(encodeImage('data:image/png;base64,AAAA', 'gif'), /PNG 또는 JPG/);
  await assert.rejects(encodeImage('data:image/svg+xml;base64,PHN2Zz4=', 'png'), /올바르지/);
  await assert.rejects(encodeImage('data:image/png;base64,AAAA', 'jpg'), /올바르지/);
});
