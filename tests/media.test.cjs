const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { mediaFixtures } = require('../scripts/media-fixtures.cjs');
const { createPreview } = require('../src/preview.cjs');
let root;
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-media-')); await mediaFixtures(root); });
after(async () => { await fs.rm(root, { recursive: true, force: true }); });
const preview = name => createPreview(path.join(root, name), { native: false, root });
async function pixel(result, x = 0, y = 0) { return [...await sharp(Buffer.from(result.dataUrl.split(',')[1], 'base64')).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]; }

test('PSD prefers the full-size composite over a small, different embedded thumbnail', async () => {
  const file = path.join(root, '작은 썸네일이 있는 PSD.psd');
  const bytes = await fs.readFile(file);
  const info = require('ag-psd').readPsd(bytes, { useImageData: true, skipLayerImageData: true, skipCompositeImageData: true, useRawThumbnail: true });
  assert.equal(info.imageResources.thumbnailRaw.width, 80);
  const result = await preview('작은 썸네일이 있는 PSD.psd');
  assert.equal(result.kind, 'image'); assert.equal(result.width, 700); assert.equal(result.height, 500);
  assert.match(result.source, /합성 이미지/); assert.deepEqual(await pixel(result), [96, 151, 124]);
  assert.deepEqual(await fs.readFile(file), bytes);
  const fallback = await preview('썸네일만 있는 PSD.psd');
  assert.equal(fallback.width, 80); assert.match(fallback.source, /내장 썸네일/);
});
test('video containers and sub-second videos produce decoded frames without Windows providers', async () => {
  for (const extension of ['mp4', 'mov', 'mkv', 'avi', 'wmv', 'webm', 'flv']) {
    const result = await preview(`영상.${extension}`); assert.equal(result.kind, 'image', `${extension}: ${result.reason}`);
    const color = await pixel(result); assert.ok(color[0] > 220 && color[1] < 100 && color[2] < 90, `${extension}: ${color}`);
    assert.ok(Math.abs(result.width / result.height - 16 / 9) < 0.01);
  }
  const short = await preview('짧은 영상.mp4'); assert.equal(short.kind, 'image'); assert.match(short.source, /첫 프레임/);
  const wide = await preview('넓은 비율.mp4'); assert.equal(wide.kind, 'image'); assert.ok(Math.abs(wide.width / wide.height - 32 / 9) < 0.01);
  const bytes = await fs.readFile(path.join(root, '영상.mp4'));
  const file = await fs.open(path.join(root, '큰 영상.mp4'), 'w');
  try {
    await file.write(bytes);
    const padding = Buffer.alloc(8); padding.writeUInt32BE(70 * 1024 * 1024); padding.write('free', 4);
    await file.write(padding); await file.truncate(bytes.length + 70 * 1024 * 1024);
  } finally { await file.close(); }
  assert.equal((await preview('큰 영상.mp4')).kind, 'image');
});
test('animated GIF preserves its frames, valid SWF is dispatched and malformed SWF is rejected', async () => {
  const metadata = await sharp(await fs.readFile(path.join(root, '움직이는 그림.gif')), { animated: true }).metadata(); assert.equal(metadata.pages, 2);
  const gif = await preview('움직이는 그림.gif'); assert.equal(gif.kind, 'image'); assert.equal(gif.height, 60); assert.equal(gif.animated, true); assert.equal(gif.frames, 2); assert.match(gif.source, /애니메이션 재생/);
  assert.deepEqual(Buffer.from(gif.dataUrl.split(',')[1], 'base64'), await fs.readFile(path.join(root, '움직이는 그림.gif')));
  for (const name of ['플래시.swf', '압축 플래시.swf']) assert.equal((await preview(name)).kind, 'swf');
  await fs.writeFile(path.join(root, 'broken.swf'), Buffer.from('not a swf'));
  assert.equal((await preview('broken.swf')).kind, 'unavailable');
});
