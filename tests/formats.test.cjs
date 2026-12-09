const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { createFixtures } = require('../scripts/fixtures.cjs');
const { clipFixture } = require('../scripts/extended-fixtures.cjs');
const { createPreview, zipEntries } = require('../src/preview.cjs');
const { tgaPixels, dibPixels } = require('../src/raster-preview.cjs');
let root, folder;
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-formats-')); await createFixtures(root); folder = path.join(root, '01 디자인', '확장 형식'); });
after(async () => { await fs.rm(root, { recursive: true, force: true }); });
const preview = name => createPreview(path.join(folder, name), { native: false, root });

test('grid thumbnails preserve original dimensions and leave animated images intact', async () => {
  const file = path.join(folder, 'grid.png');
  await sharp({ create: { width: 1000, height: 800, channels: 3, background: '#304080' } }).png().toFile(file);
  const grid = await createPreview(file, { native: false, thumbnail: true });
  assert.match(grid.dataUrl, /^data:image\/webp;base64,/);
  assert.deepEqual([grid.originalWidth, grid.originalHeight, grid.width, grid.height], [1000, 800, 360, 288]);
  const decoded = await sharp(Buffer.from(grid.dataUrl.split(',')[1], 'base64')).metadata();
  assert.deepEqual([decoded.format, decoded.width, decoded.height], ['webp', 360, 288]);
  const full = await createPreview(file, { native: false, thumbnail: true, fullResolution: true });
  assert.match(full.dataUrl, /^data:image\/png;base64,/);
  assert.deepEqual([full.width, full.height], [1000, 800]);

  const animations = path.join(root, 'animations');
  await require('../scripts/animation-fixtures.cjs').animationFixtures(animations);
  for (const name of ['01 애니메이션.gif', '02 애니메이션.webp', '03 애니메이션.apng', '04 애니메이션.png']) {
    const target = path.join(animations, name);
    const result = await createPreview(target, { native: false, thumbnail: true });
    assert.deepEqual([result.animated, result.frames], [true, 2], name);
    assert.deepEqual(Buffer.from(result.dataUrl.split(',')[1], 'base64'), await fs.readFile(target));
  }
});

test('top-level PDF and PDF-compatible AI stream after a bounded header read', async context => {
  const options = { hasMediaProtocol: true, native: false };
  const target = path.join(folder, 'stream.pdf');
  const bytes = Buffer.from('leading bytes\n%PDF-1.7\n');
  await fs.writeFile(target, bytes);
  const handle = await fs.open(target, 'r');
  const read = context.mock.method(Object.getPrototypeOf(handle), 'read');
  await handle.close();
  for (const ext of ['pdf', 'ai']) {
    const file = path.join(folder, 'stream.' + ext);
    await fs.writeFile(file, bytes);
    await fs.truncate(file, 128 * 1024 * 1024);
    read.mock.resetCalls();
    const result = await createPreview(file, options);
    assert.equal(result.kind, 'pdf');
    assert.equal(result.streamMedia, true);
    assert.ok(!Object.hasOwn(result, 'bytes'));
    assert.deepEqual(read.mock.calls.map(call => call.arguments.slice(1)), [[0, 1024, 0]]);
    await fs.truncate(file, 128 * 1024 * 1024 + 1);
    assert.equal((await createPreview(file, options)).kind, 'unavailable');
  }
  await fs.writeFile(target, bytes);
  const archive = await createPreview(target, { ...options, archiveDepth: 1 });
  assert.deepEqual(Buffer.from(archive.bytes), bytes);
  await fs.writeFile(target, 'invalid PDF');
  assert.equal((await createPreview(target, options)).kind, 'unavailable');
  const ai = path.join(folder, 'stream.ai');
  await fs.writeFile(ai, '%!PS\n%%BeginPreview: 1 1 8 1\n%00\n%%EndPreview\n');
  assert.equal((await createPreview(ai, options)).kind, 'image');
});

test('TypeScript source and MPEG transport streams share the ts extension', async () => {
  const source = path.join(folder, 'example.ts');
  const code = 'export const count: number = 42;\n';
  await fs.writeFile(source, code);
  const result = await createPreview(source, { native: false });
  assert.equal(result.kind, 'text');
  assert.equal(result.text, code);
  const movie = path.join(folder, 'movie.ts');
  require('node:child_process').execFileSync(require('ffmpeg-static'), ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'color=c=red:size=64x64:duration=0.5', '-c:v', 'mpeg2video', '-f', 'mpegts', movie], { windowsHide: true });
  const frame = await createPreview(movie, { native: false, thumbnail: true });
  assert.equal(frame.kind, 'image', frame.reason);
  assert.match(frame.dataUrl, /^data:image\/webp;base64,/);
  for (const [size, first, second] of [[376, 0, 188], [388, 4, 196]]) {
    // Without NUL bytes the sync pattern alone must select the video decoder.
    const header = Buffer.alloc(size, 0x20);
    header[first] = header[second] = 0x47;
    await fs.writeFile(source, header);
    const invalid = await createPreview(source, { native: false });
    assert.equal(invalid.kind, 'unavailable');
    assert.match(invalid.reason, /영상 프레임/);
  }
});

test('unflagged Korean CP949 and Japanese Shift-JIS ZIP names retain their spelling', () => {
  for (const [hex, stem] of [['c7d1b1db8c63', '한글똠'], ['93fa967b8cea', '日本語']]) {
    const zip = Buffer.from(require('fflate').zipSync({ 'xxxxxx.txt': Buffer.from('content') }));
    const central = zip.readUInt32LE(zip.length - 6);
    assert.equal(zip.readUInt16LE(central + 8) & 0x0800, 0);
    Buffer.from(hex, 'hex').copy(zip, 30);
    Buffer.from(hex, 'hex').copy(zip, central + 46);
    assert.equal(zipEntries(zip)[stem + '.txt'].toString(), 'content');
  }
});

test('PSD, PSB and HEIC return source-sized PNGs on full resolution requests', async () => {
  const width = 1440, height = 64;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const document = { width, height, imageData: { width, height, data }, children: [] };
  const psd = require('ag-psd');
  // A single blue HEVC frame, encoded with x265 and wrapped as an hvc1 HEIF image item.
  const heic = Buffer.from(
    'AAAAGGZ0eXBoZWljAAAAAGhlaWNtaWYxAAABK21ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAA' +
    'AAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABSwAAADIAAAAjaWluZgAAAAAAAQAAABVpbmZl' +
    'AgAAAAABAABodmMxAAAAAK9pcHJwAAAAkmlwY28AAAB2aHZjQwEBYAAAAJAAAAAAAFrwAPz9+PgAAA8DoAABABhA' +
    'AQwB//8BYAAAAwCQAAADAAADAFqVmAmhAAEAKUIBAQFgAAADAJAAAAMAAAMAWqAC0IEFllZpJMrwFoCAAAADAIAA' +
    'AAyEogABAAdEAcFytCJAAAAAFGlzcGUAAAAAAAAFoAAAAEAAAAAVaXBtYQAAAAAAAAABAAECgQIAAAA6bWRhdAAAAC4o' +
    'Aa8dgPfPgP/4kPo7d4eWlrr6zWG148ECGSYwAAADAAADAAADAAADAAADACFg', 'base64');
  for (const [ext, bytes] of [['psd', psd.writePsdBuffer(document)], ['psb', psd.writePsdBuffer(document, { psb: true })], ['heic', heic]]) {
    const file = path.join(folder, 'wide.' + ext);
    await fs.writeFile(file, bytes);
    for (const fullResolution of [false, true]) {
      const image = await createPreview(file, { fullResolution, native: false });
      assert.equal(image.kind, 'image', ext + ' ' + image.reason);
      assert.deepEqual([image.originalWidth, image.originalHeight, image.fullResolution], [1440, 64, fullResolution]);
      const decoded = await sharp(Buffer.from(image.dataUrl.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([decoded.info.width, decoded.info.height], fullResolution ? [1440, 64] : [1400, 62]);
      assert.deepEqual([image.width, image.height], [decoded.info.width, decoded.info.height]);
      assert.deepEqual([...decoded.data.subarray(0, 4)], ext === 'heic' ? [0, 0, 255, 255] : [255, 255, 255, 255]);
    }
  }
});

test('workbook notes describe each enforced preview limit', async () => {
  const book = new (require('exceljs').Workbook)();
  for (let n = 1; n <= 13; n++) {
    const sheet = book.addWorksheet('Sheet ' + n);
    sheet.getCell('A1').value = 'X'.repeat(305);
    sheet.getCell('M36').value = 'outside';
  }
  const file = path.join(folder, 'limits.xlsx');
  await book.xlsx.writeFile(file);
  const result = await createPreview(file, { native: false, preferSheet: true });
  assert.equal(result.sheets.length, 12);
  assert.equal(result.sheets[0].rows.length, 35);
  assert.equal(result.sheets[0].rows[0].length, 12);
  assert.equal(result.sheets[0].rows[0][0].text.length, 300);
  assert.match(result.note, /12개 시트 · 시트당 35행 × 12열 · 셀당 300자/);
});

test('external preview commands stop on abort and timeout', async () => {
  const { runPreviewCommand } = require('../src/video-preview.cjs');
  const args = ['-e', 'setInterval(() => {}, 1000)'];
  const controller = new AbortController();
  const pending = runPreviewCommand(process.execPath, args, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(runPreviewCommand(process.execPath, args, { timeout: 50 }), { killed: true, signal: 'SIGKILL' });
});

test('understated ZIP member sizes are rejected before ExcelJS reads the workbook', async context => {
  const { zipSync } = require('fflate');
  const zip = Buffer.from(zipSync({ 'xl/sample.xml': Buffer.from('<sample/>') }));
  const directory = zip.readUInt32LE(zip.length - 6);
  zip.writeUInt32LE(1, directory + 24);
  zip.writeUInt32LE(1, 22);
  assert.throws(() => zipEntries(zip, () => false), /압축/);
  const reader = Object.getPrototypeOf(new (require('exceljs').Workbook)().xlsx);
  const load = context.mock.method(reader, 'load', () => { throw new Error('unexpected workbook read'); });
  const file = path.join(folder, 'understated.xlsx');
  await fs.writeFile(file, zip);
  assert.equal((await createPreview(file, { native: false, preferSheet: true })).kind, 'unavailable');
  assert.equal(load.mock.callCount(), 0);
});

test('bounded decompression also reads ZIP64 size and directory records', () => {
  // Python zipfile, with ZIP64_LIMIT=1 for this twelve-byte member.
  const zip = Buffer.from(
    'UEsDBC0AAAAIAAAAIVBeRJ0///////////8IABQAbm90ZS50eHQBABAADAAAAAAAAAAOAAAAAAAAAPNIzcnJV4jyDDAz' +
    'UQQAUEsBAi0ALQAAAAgAAAAhUF5EnT///////////wgAFAAAAAAAAAAAAIABAAAAAG5vdGUudHh0AQAQAAwAAAAAAAAA' +
    'DgAAAAAAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAASgAAAAAAAABIAAAAAAAAAFBLBgcA' +
    'AAAAkgAAAAAAAAABAAAAUEsFBgAAAAABAAEASgAAAEgAAAAAAA==', 'base64');
  assert.equal(zipEntries(zip)['note.txt'].toString(), 'Hello ZIP64!');
});

test('M4A reports the input AAC stream codec and propagates cancellation', async () => {
  const file = path.join(folder, 'tone.m4a');
  require('node:child_process').execFileSync(require('ffmpeg-static'),
    ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.1', '-c:a', 'aac', file], { windowsHide: true });
  const result = await createPreview(file, { native: false, includeAudio: false });
  assert.equal(result.codec, 'aac', result.reason);
  const controller = new AbortController();
  const pending = createPreview(file, { native: false, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('text, Markdown and HTML preview counts follow the requested locale', async () => {
  for (const ext of ['txt', 'md', 'html']) {
    const file = path.join(folder, 'count.' + ext);
    await fs.writeFile(file, 'line\n'.repeat(1000));
    const result = await createPreview(file, { native: false, locale: 'de-DE' });
    assert.match(result.source, /1\.001/);
  }
});

test('CLIP and Ghostscript workers register and release their temporary directories', async () => {
  const { Worker } = require('node:worker_threads');
  const { on } = require('node:events');
  const worker = new Worker(require.resolve('../src/preview-worker.cjs'));
  const messages = on(worker, 'message');
  try {
    const eps = path.join(folder, 'no-thumbnail.eps');
    await fs.writeFile(eps, '%!PS-Adobe-3.0 EPSF-3.0\n');
    for (const [filePath, prefix] of [[path.join(folder, '클립스튜디오.clip'), 'folder-preview-clip-'], [eps, 'folder-preview-']]) {
      const dirs = [];
      worker.postMessage({ jobId: 1, filePath, options: { native: false, ghostscript: process.execPath } });
      for (;;) {
        const { value: [message] } = await messages.next();
        if (message.type === 'archive-directory') dirs.push(message);
        if (message.jobId === 1) break;
      }
      assert.deepEqual(dirs.map(entry => entry.active), [true, false]);
      assert.ok(path.basename(dirs[0].path).startsWith(prefix + process.pid + '-'));
      assert.equal(dirs[0].path, dirs[1].path);
      await assert.rejects(fs.stat(dirs[1].path), { code: 'ENOENT' });
    }
  } finally {
    await messages.return();
    await worker.terminate();
  }
});

test('Windows thumbnail requests reuse the STA helper, replace an exited helper and close it with the worker',
  { skip: process.platform !== 'win32', timeout: 80000 }, async () => {
    const { Worker } = require('node:worker_threads');
    const { setTimeout: delay } = require('node:timers/promises');
    const filePath = path.join(folder, '한글 공백 & 따옴표\' 파일.unknown');
    await fs.writeFile(filePath, '');
    const worker = new Worker(require.resolve('../src/preview-worker.cjs'));
    const pids = [], stopped = [];
    let resolveJob;
    worker.on('message', message => {
      if (message.type === 'worker-process') {
        (message.running ? pids : stopped).push(message.pid);
        if (message.running && pids.length === 1) process.kill(message.pid, 'SIGKILL');
      }
      if (message.jobId !== undefined) resolveJob(message);
    });
    const job = jobId => new Promise(resolve => {
      resolveJob = resolve;
      worker.postMessage({ filePath, jobId, options: { native: true, root } });
    });
    function alive(pid) {
      try { process.kill(pid, 0); return true; }
      catch (error) { if (error.code === 'ESRCH') return false; throw error; }
    }
    try {
      await job(1);
      assert.equal(pids.length, 2, 'the same job must restart an unexpectedly stopped helper');
      assert.deepEqual(stopped, [pids[0]]);
      await job(2);
      assert.equal(pids.length, 2);
      assert.notEqual(pids.at(-1), pids[0]);
      assert.ok(stopped.includes(pids[0]));
      assert.ok(alive(pids.at(-1)));
    } finally {
      await worker.terminate();
      if (pids.length) {
        const pid = pids.at(-1);
        for (let n = 0; n < 80 && alive(pid); n++) await delay(100);
        const orphan = alive(pid);
        if (orphan) process.kill(pid, 'SIGKILL');
        assert.equal(orphan, false, 'Idle helper outlived the preview worker');
      }
    }
  });

test('PSD, PSB and CLIP render saved canvas pixels, preserving original bytes', async () => {
  for (const name of ['합성 이미지.psd', '대형 문서.psb', '클립스튜디오.clip']) {
    const before = await fs.readFile(path.join(folder, name));
    const result = await preview(name); assert.equal(result.kind, 'image', JSON.stringify({ name, result }));
    const pixels = await sharp(Buffer.from(result.dataUrl.split(',')[1], 'base64')).removeAlpha().raw().toBuffer();
    assert.deepEqual([...pixels.subarray(0, 3)], [228, 231, 224]);
    assert.deepEqual(await fs.readFile(path.join(folder, name)), before);
  }
});
test('large CLIP seeks past layer data and PSD reads thumbnails before the file-size limit', async () => {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#ed513d' } }).png().toBuffer();
  await clipFixture(path.join(folder, 'large.clip'), png, { large: true });
  assert.equal((await preview('large.clip')).width, 40);
  const jpeg = await sharp(png).jpeg().toBuffer();
  const header = Buffer.alloc(26); header.write('8BPS'); header.writeUInt16BE(1, 4); header.writeUInt16BE(3, 12); header.writeUInt32BE(10000, 14); header.writeUInt32BE(10000, 18); header.writeUInt16BE(8, 22); header.writeUInt16BE(3, 24);
  const thumbHeader = Buffer.alloc(28); thumbHeader.writeUInt32BE(1, 0); thumbHeader.writeUInt32BE(40, 4); thumbHeader.writeUInt32BE(30, 8);
  const resource = Buffer.alloc(12); resource.write('8BIM'); resource.writeUInt16BE(1036, 4); resource.writeUInt32BE(28 + jpeg.length, 8);
  const body = Buffer.concat([resource, thumbHeader, jpeg, Buffer.alloc(jpeg.length % 2)]);
  const lengths = Buffer.alloc(8); lengths.writeUInt32BE(body.length, 4);
  const file = await fs.open(path.join(folder, 'large.psd'), 'w');
  try { await file.write(Buffer.concat([header, lengths, body])); await file.truncate(300 * 1024 * 1024); } finally { await file.close(); }
  for (const fullResolution of [false, true]) {
    const result = await createPreview(path.join(folder, 'large.psd'), { native: false, fullResolution });
    assert.deepEqual([result.width, result.height, result.originalWidth, result.originalHeight, result.fullResolution], [40, 30, 10000, 10000, false]);
  }
});
test('expanded raster and archive image formats produce images without Windows providers', async () => {
  for (const name of ['벡터.svg', '압축 벡터.svgz', '아이콘.ico', '압축 이미지.tga', '크리타.kra', '오픈래스터.ora', '이미지.jpeg', '이미지.webp', '이미지.gif', '이미지.tiff', '이미지.avif']) {
    const result = await preview(name); assert.equal(result.kind, 'image', `${name}: ${result.reason}`);
  }
});
test('TGA run-length/orientation and paletted bitmap decoding match expected pixels; truncation rejected', () => {
  const header = Buffer.alloc(18); header[2] = 10; header.writeUInt16LE(2, 12); header.writeUInt16LE(2, 14); header[16] = 24;
  const bytes = Buffer.concat([header, Buffer.from([0x81, 0, 0, 255, 0x81, 255, 0, 0])]);
  const pixels = tgaPixels(bytes); assert.deepEqual([...pixels.data.subarray(0, 4)], [0, 0, 255, 255]); assert.deepEqual([...pixels.data.subarray(8, 12)], [255, 0, 0, 255]);
  assert.throws(() => tgaPixels(bytes.subarray(0, 22)));
  const dib = Buffer.alloc(52); dib.writeUInt32LE(40); dib.writeInt32LE(2, 4); dib.writeInt32LE(1, 8); dib.writeUInt16LE(1, 12); dib.writeUInt16LE(1, 14); dib.writeUInt32LE(2, 32); dib[46] = 255; dib[48] = 0x80;
  assert.deepEqual([...dibPixels(dib).data], [255, 0, 0, 255, 0, 0, 0, 255]);
});
test('FLA without a thumbnail is handed to the isolated stage renderer', async () => {
  const result = await preview('장면 직접 렌더링.fla'); assert.equal(result.kind, 'fla'); assert.equal(result.legacy, false);
});
test('32-bit DIB/ICO preserves explicit alpha, BI_BITFIELDS decodes, PSD 1033 swaps BGR, and ORA prefers mergedimage even with large layers', async () => {
  const rgba = Buffer.alloc(52); rgba.writeUInt32LE(40); rgba.writeInt32LE(2, 4); rgba.writeInt32LE(2, 8); rgba.writeUInt16LE(1, 12); rgba.writeUInt16LE(32, 14);
  rgba[42] = 255; rgba[43] = 128; rgba[44] = 255; rgba[47] = 0; rgba[48] = 0x80;
  // Icon with explicit 8-bit alpha must not have its alpha clobbered by a legacy AND mask.
  assert.deepEqual([...dibPixels(rgba, { icon: true }).data], [255, 0, 0, 128, 0, 0, 255, 0]);
  rgba[43] = 0;
  // Icon with all-zero alpha falls back to 255 and then applies the 1-bit AND mask (first pixel masked out).
  assert.deepEqual([...dibPixels(rgba, { icon: true }).data], [255, 0, 0, 0, 0, 0, 255, 255]);
  // 32-bit BI_BITFIELDS (compression = 3) with R=0xFF00, G=0xFF, B=0xFF0000.
  const bf = Buffer.alloc(60); bf.writeUInt32LE(40); bf.writeInt32LE(1, 4); bf.writeInt32LE(1, 8); bf.writeUInt16LE(1, 12); bf.writeUInt16LE(32, 14); bf.writeUInt32LE(3, 16);
  bf.writeUInt32LE(0x0000ff00, 40); bf.writeUInt32LE(0x000000ff, 44); bf.writeUInt32LE(0x00ff0000, 48); bf.writeUInt32LE(0x00102030, 52);
  assert.deepEqual([...dibPixels(bf).data], [0x20, 0x30, 0x10, 255]);
  // PSD 1033 resource stores BGR JPEG; fallback must swap R and B back to RGB.
  const bgrJpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 80, b: 220 } } }).jpeg({ chromaSubsampling: '4:4:4', quality: 100 }).toBuffer();
  const header = Buffer.alloc(26); header.write('8BPS'); header.writeUInt16BE(1, 4); header.writeUInt16BE(3, 12); header.writeUInt32BE(10000, 14); header.writeUInt32BE(10000, 18); header.writeUInt16BE(8, 22); header.writeUInt16BE(3, 24);
  const thumbHeader = Buffer.alloc(28); thumbHeader.writeUInt32BE(1, 0); thumbHeader.writeUInt32BE(16, 4); thumbHeader.writeUInt32BE(16, 8);
  const resource = Buffer.alloc(12); resource.write('8BIM'); resource.writeUInt16BE(1033, 4); resource.writeUInt32BE(28 + bgrJpeg.length, 8);
  const body = Buffer.concat([resource, thumbHeader, bgrJpeg, Buffer.alloc(bgrJpeg.length % 2)]);
  const lengths = Buffer.alloc(8); lengths.writeUInt32BE(body.length, 4);
  const psd1033 = path.join(folder, 'bgr1033.psd');
  const handle = await fs.open(psd1033, 'w');
  try { await handle.write(Buffer.concat([header, lengths, body])); await handle.truncate(300 * 1024 * 1024); } finally { await handle.close(); }
  const bgrResult = await preview('bgr1033.psd');
  const bgrPixel = await sharp(Buffer.from(bgrResult.dataUrl.split(',')[1], 'base64')).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(bgrPixel[0] > 200 && bgrPixel[2] < 40, `Expected red after BGR->RGB swap, got ${[...bgrPixel]}`);
  const { zipSync } = require('fflate');
  const small = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#0000ff' } }).png().toBuffer();
  const full = await sharp({ create: { width: 120, height: 90, channels: 3, background: '#00ff00' } }).png().toBuffer();
  const oraPath = path.join(folder, '우선순위.ora');
  await fs.writeFile(oraPath, zipSync({ 'data/layer0.raw': [Buffer.alloc(34 * 1024 * 1024), { level: 1 }], 'Thumbnails/thumbnail.png': small, 'mergedimage.png': full }));
  const oraResult = await preview('우선순위.ora');
  assert.equal(oraResult.width, 120); assert.equal(oraResult.height, 90);
});


test('EXIF orientation determines original dimensions in both thumbnail and full-resolution previews', async () => {
  const file = path.join(folder, 'portrait.jpg');
  await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#f26' } })
    .withMetadata({ orientation: 6 }).jpeg().toFile(file);
  for (const [fullResolution, width, height] of [[false, 700, 1400], [true, 1200, 2400]]) {
    const image = await createPreview(file, { native: false, fullResolution });
    assert.deepEqual([image.originalWidth, image.originalHeight], [1200, 2400]);
    assert.equal(image.fullResolution, fullResolution);
    assert.deepEqual([image.width, image.height], [width, height]);
    const meta = await sharp(Buffer.from(image.dataUrl.split(',')[1], 'base64')).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['png', width, height]);
  }
});

test('24-bit ICO and CUR decode the transparent border from the AND mask', async () => {
  const dib = Buffer.alloc(40 + 3 * 12 + 3 * 4, 0);
  dib.writeUInt32LE(40); dib.writeInt32LE(3, 4); dib.writeInt32LE(6, 8);
  dib.writeUInt16LE(1, 12); dib.writeUInt16LE(24, 14);
  dib.fill(220, 40, 76);
  dib[76] = 0xe0; dib[80] = 0xa0; dib[84] = 0xe0;
  for (const [ext, type] of [['ico', 1], ['cur', 2]]) {
    const header = Buffer.alloc(22);
    header.writeUInt16LE(type, 2); header.writeUInt16LE(1, 4);
    header[6] = header[7] = 3;
    header.writeUInt32LE(dib.length, 14); header.writeUInt32LE(header.length, 18);
    await fs.writeFile(path.join(folder, 'border.' + ext), Buffer.concat([header, dib]));
    const image = await preview('border.' + ext);
    const alpha = await sharp(Buffer.from(image.dataUrl.split(',')[1], 'base64')).extractChannel('alpha').raw().toBuffer();
    assert.deepEqual([...alpha], [0, 0, 0, 0, 255, 0, 0, 0, 0]);
  }
});
