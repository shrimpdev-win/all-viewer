const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Library } = require('../src/library.cjs');
const { createPreview, epsPreview, MAX_FILE } = require('../src/preview.cjs');
const { createFixtures } = require('../scripts/fixtures.cjs');
let temp, root;
before(async () => { temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-preview-test-')); root = path.join(temp, '한글 경로'); await createFixtures(root); });
after(async () => { await fs.rm(temp, { recursive: true, force: true }); });
const preview = relative => createPreview(path.join(root, relative), { native: false, root });

test('image export decodes the exact pixels of the selected ZIP member', async t => {
  const sharp = require('sharp');
  const { zipSync } = require('fflate');
  const { createService } = require('../src/service.cjs');
  const png = color => sharp(Buffer.from(color), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
  const folder = await fs.mkdtemp(path.join(temp, 'export-'));
  const file = path.join(folder, 'pages.zip'), image = path.join(folder, 'original.png');
  const blue = await png([0, 0, 255]);
  await fs.writeFile(image, blue);
  await fs.writeFile(file, zipSync({ '1.png': await png([255, 0, 0]), '2.png': blue }));
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  t.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  for (const [index, rgb] of [[null, [255, 0, 0]], [1, [0, 0, 255]]]) {
    const { ok, value, error } = await service.dispatch('prepare-image-export', [file, index]);
    assert.ok(ok, error);
    assert.equal(value.exportScope, 'preview');
    assert.equal(value.archiveEntryIndex, index ?? 0);
    const bytes = Buffer.from(value.dataUrl.split(',')[1], 'base64');
    assert.deepEqual([...await sharp(bytes).removeAlpha().raw().toBuffer()], rgb);
  }
  for (const index of [-1, 500, 0.5, '1']) {
    assert.equal((await service.dispatch('prepare-image-export', [file, index])).ok, false);
  }
  assert.equal((await service.dispatch('prepare-image-export', [image, 1])).ok, false);
});

test('export preserves a destination created, edited, replaced or removed after the save dialog', async () => {
  const { statTarget, writeExport } = require('../src/image-export.cjs');
  const folder = await fs.mkdtemp(path.join(temp, 'export-identity-'));
  const source = path.join(folder, 'source.png'), target = path.join(folder, 'target.png');
  await fs.writeFile(source, 'source');
  for (const change of ['create', 'edit', 'replace', 'remove']) {
    if (change !== 'create') await fs.writeFile(target, 'old');
    const expected = await statTarget(target);
    if (change === 'replace') {
      const replacement = path.join(folder, 'replacement.png');
      await fs.writeFile(replacement, 'new');
      await fs.rename(replacement, target);
    } else if (change === 'remove') await fs.unlink(target);
    else await fs.writeFile(target, 'externally changed');
    const before = await fs.readFile(target).catch(() => null);
    await assert.rejects(writeExport(source, target, Buffer.from('export'), expected), /다른 프로그램/);
    assert.deepEqual(await fs.readFile(target).catch(() => null), before);
    assert.ok(!(await fs.readdir(folder)).some(name => name.endsWith('.tmp')));
  }
});

test('export rechecks the target after flushing the temporary image', async t => {
  const { statTarget, writeExport } = require('../src/image-export.cjs');
  const folder = await fs.mkdtemp(path.join(temp, 'export-flush-'));
  const source = path.join(folder, 'source.png'), target = path.join(folder, 'target.png');
  await fs.writeFile(source, 'source');
  const expected = await statTarget(target);
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args) => {
    const file = await open(...args);
    if (args[0].endsWith('.tmp')) {
      const sync = file.sync.bind(file);
      file.sync = async () => {
        await sync();
        await fs.writeFile(target, 'external');
      };
    }
    return file;
  });
  await assert.rejects(writeExport(source, target, Buffer.from('export'), expected), /다른 프로그램/);
  assert.equal(await fs.readFile(target, 'utf8'), 'external');
  assert.deepEqual((await fs.readdir(folder)).sort(), ['source.png', 'target.png']);
});

test('folder listing supports Korean paths, nested folders, and folder-only navigation', async () => {
  const library = new Library(); await library.setRoot(root);
  const folders = await library.list(root, true); assert.equal(folders.items.length, 3); assert.ok(folders.items.every(item => item.isDirectory));
  const contents = await library.list(path.join(root, '01 디자인')); assert.equal(contents.items[0].name, '인쇄물'); assert.ok(contents.items.some(item => item.ext === 'ai' && item.supported));
  assert.equal((await library.list(path.join(root, '03 빈 폴더'))).items.length, 0);
});
test('rejects traversal, similar-prefix siblings, relative roots, and outside junctions', async () => {
  const library = new Library(); await library.setRoot(root);
  await assert.rejects(library.authorize(path.join(root, '..')), /기준 폴더/);
  await assert.rejects(library.authorize(`${root}-outside`), /기준 폴더/);
  await assert.rejects(library.setRoot('relative'), /전체 경로/);
  const outside = path.join(temp, 'outside'); await fs.mkdir(outside);
  const junction = path.join(root, 'external'); await fs.symlink(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(library.authorize(junction), /기준 폴더 밖/);
  assert.ok(!(await library.list(root)).items.some(item => item.name === 'external'));
});
test('PDF and PDF-compatible AI are passed to the renderer without changing the source', async () => {
  for (const name of ['브랜드 가이드.pdf', '로고.ai']) {
    const file = path.join(root, '01 디자인', name), before = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
    const result = await createPreview(file, { native: false, root }); assert.equal(result.kind, 'pdf'); assert.ok(result.bytes.length > 100);
    assert.equal(crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex'), before);
  }
});
test('reads actual embedded image bytes from FLA ZIP, HWP CFB, and EPS TIFF fixtures', async () => {
  for (const name of ['01 디자인/애니메이션.fla', '02 문서/기획안.hwp', '01 디자인/인쇄 시안.eps']) {
    const result = await preview(name); assert.equal(result.kind, 'image', name); assert.ok(result.dataUrl.startsWith('data:image/png;base64,')); assert.equal(result.width, 700);
  }
});
test('HWP without an image falls back to preview text, preserving Korean', async () => {
  const result = await preview('02 문서/회의록.hwp'); assert.equal(result.kind, 'text'); assert.match(result.text, /회의록/);
});
test('workbook preview shows sheet names, saved formula results, and actual cells', async () => {
  const result = await preview('02 문서/제작 일정.xlsx'); assert.equal(result.kind, 'sheet'); assert.equal(result.sheets.length, 2); assert.equal(result.sheets[0].rows[1][0].text, '브랜드 가이드'); assert.equal(result.sheets[0].rows[4][3].text, '329'); assert.equal(result.sheets[0].rows[0][0].fill, '#60977C');
});
test('missing previews are explicit; a companion PNG is labeled as a companion', async () => {
  const empty = path.join(root, '01 디자인/미리보기 없는 파일.fla');
  assert.equal((await createPreview(empty, { native: false, root, skipFlaRender: true })).kind, 'unavailable');
  const file = path.join(root, '01 디자인', '연결.fla'); await fs.writeFile(file, 'not a FLA'); await fs.copyFile(path.join(root, '01 디자인', '브랜드 시안.png'), path.join(root, '01 디자인', '연결.png'));
  const result = await createPreview(file, { native: false, root }); assert.equal(result.kind, 'image'); assert.equal(result.source, '같은 이름의 이미지 파일');
});
test('large and malformed files return a controlled unavailable result', async () => {
  for (const name of ['large.pdf', 'large.xlsx', 'large.ai']) {
    const large = path.join(root, name); const handle = await fs.open(large, 'w'); await handle.truncate(MAX_FILE + 1); await handle.close();
    assert.match((await createPreview(large, { native: false, root })).reason, /64MB/, name);
  }
  const malformed = path.join(root, 'broken.hwp'); await fs.writeFile(malformed, 'broken'); assert.equal((await createPreview(malformed, { native: false, root })).kind, 'unavailable');
  assert.equal(await epsPreview(Buffer.from('%!PS\n%%BeginPreview: 999999 999999 1 1\n%ff\n%%EndPreview')), null);
});
test('uncompressed EPSI preview can be decoded without a converter', async () => {
  const result = await epsPreview(Buffer.from('%!PS\n%%BeginPreview: 8 2 1 2\n% aa\n% 55\n%%EndPreview'));
  assert.equal(result.kind, 'image'); assert.equal(result.width, 8); assert.equal(result.height, 2);
});
test('extensionless files resolve sidecars safely, XMP entities decode without backtracking, and system files are ignored case-insensitively', async () => {
  const noExt = path.join(root, '03 빈 폴더', '확장자없음');
  await fs.writeFile(noExt, Buffer.from([0, 1, 2, 3]));
  assert.equal((await createPreview(noExt, { native: false, root })).kind, 'unavailable');
  await fs.copyFile(path.join(root, '01 디자인', '브랜드 시안.png'), `${noExt}.png`);
  const withSidecar = await createPreview(noExt, { native: false, root });
  assert.equal(withSidecar.kind, 'image'); assert.equal(withSidecar.source, '같은 이름의 이미지 파일');
  await fs.rm(noExt, { force: true }); await fs.rm(`${noExt}.png`, { force: true });
  const pngBase64 = (await fs.readFile(path.join(root, '01 디자인', '브랜드 시안.png'))).toString('base64');
  const xmpEntityEps = Buffer.from(`%!PS\n<xmpGImg:image>${pngBase64.slice(0, 80)}&#xA;${pngBase64.slice(80)}</xmpGImg:image>`);
  const xmpDecoded = await epsPreview(xmpEntityEps);
  assert.equal(xmpDecoded?.kind, 'image'); assert.equal(xmpDecoded.width, 700);
  const start = performance.now();
  assert.equal(await epsPreview(Buffer.from(`%!PS\n<xmpGImg:image>${'A '.repeat(5000)}<broken>`)), null);
  assert.ok(performance.now() - start < 200);
  const sysFile = path.join(root, '03 빈 폴더', 'THUMBS.DB');
  await fs.writeFile(sysFile, 'meta');
  const library = new Library(); await library.setRoot(root);
  assert.equal((await library.list(path.join(root, '03 빈 폴더'))).items.length, 0);
  await fs.rm(sysFile, { force: true });
});


test('XLSX with an embedded thumbnail can also return the workbook cells', async () => {
  const { zipSync, unzipSync } = require('fflate');
  const parts = unzipSync(await fs.readFile(path.join(root, '02 문서/제작 일정.xlsx')));
  parts['docProps/thumbnail.png'] = await fs.readFile(path.join(root, '01 디자인/브랜드 시안.png'));
  const file = path.join(root, 'thumbnail.xlsx');
  await fs.writeFile(file, zipSync(parts));
  const image = await createPreview(file, { native: false });
  assert.equal(image.kind, 'image');
  assert.equal(image.hasSheets, true);
  const workbook = await createPreview(file, { native: false, preferSheet: true });
  assert.equal(workbook.kind, 'sheet');
  assert.equal(workbook.sheets[0].rows[1][0].text, '브랜드 가이드');
});

test('SAI 1 explains the shell thumbnail fallback and still uses a same-name PNG', async () => {
  const input = path.join(root, 'v1.sai');
  await fs.writeFile(input, Buffer.alloc(4096));
  const result = await createPreview(input, { root, native: false });
  assert.equal(result.kind, 'unavailable');
  assert.match(result.reason, /SAI 1.*Windows.*PNG/);
  await fs.copyFile(path.join(root, '01 디자인/브랜드 시안.png'), path.join(root, 'v1.png'));
  const companion = await createPreview(input, { root, native: false });
  assert.equal(companion.source, '같은 이름의 이미지 파일');
});

test('Spine project and 4.x binary cards show their version and static preview scope', async () => {
  for (const [name, bytes, version] of [
    ['standalone.spine', 'Spine 4.2.18', '4.2.18'],
    ['unknown-version.spine', Buffer.from([0, 255, 0]), '알 수 없음'],
    ['standalone.skel', Buffer.concat([Buffer.alloc(8), Buffer.from('\x074.2.18')]), '4.2.18'],
  ]) {
    const input = path.join(root, name);
    await fs.writeFile(input, bytes);
    const result = await createPreview(input, { root, native: false });
    assert.equal(result.kind, 'asset');
    assert.equal(result.subtype, 'spine');
    assert.deepEqual(result.meta, [{ label: '버전', value: version }]);
    assert.deepEqual(result.gallery, []);
    assert.match(result.note, /정적.*JSON.*아틀라스/);
  }
});

test('pooled preview worker selects the requested archive entry and passes render options', { timeout: 30000 }, async t => {
  const { Worker } = require('node:worker_threads');
  const { on } = require('node:events');
  const { zipSync, unzipSync } = require('fflate');
  const largePng = await require('sharp')({ create: { width: 1450, height: 10, channels: 3, background: 'red' } }).png().toBuffer();
  const workbook = unzipSync(await fs.readFile(path.join(root, '02 문서/제작 일정.xlsx')));
  workbook['docProps/thumbnail.png'] = largePng;
  // Mono 8-bit PCM at 8 kHz, with 256 silent samples.
  const wav = Buffer.concat([Buffer.from('524946462401000057415645666d74201000000001000100401f0000401f0000010008006461746100010000', 'hex'), Buffer.alloc(256, 128)]);
  const filePath = path.join(root, 'worker-options.zip');
  await fs.writeFile(filePath, zipSync({ '1.png': largePng, '2.xlsx': zipSync(workbook), '3.wav': wav }));
  const worker = new Worker(require.resolve('../src/preview-worker.cjs'));
  t.after(() => worker.terminate());
  async function request(jobId, settings) {
    const replies = on(worker, 'message');
    try {
      worker.postMessage({ jobId, filePath, ...settings });
      for await (const [reply] of replies) if (reply.jobId === jobId) return reply;
    } finally { await replies.return(); }
  }
  const image = await request(1, { archiveEntryIndex: 0, fullResolution: true, options: { root, native: false } });
  assert.equal(image.archiveEntry, '1.png');
  assert.equal(image.width, 1450);
  const sheet = await request(2, { preferSheet: true, options: { root, archiveEntryIndex: 1 } });
  assert.equal(sheet.kind, 'sheet');
  assert.equal(sheet.archiveEntryIndex, 1);
  const audio = await request(3, { archiveEntryIndex: 2, includeAudio: false, options: { root } });
  assert.equal(audio.kind, 'audio', audio.reason);
  assert.equal(audio.audioDataUrl, null);
});
