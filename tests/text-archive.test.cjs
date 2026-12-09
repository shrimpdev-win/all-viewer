const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const { zipSync, unzipSync } = require('fflate');
const { Workbook } = require('exceljs');
const { textArchiveFixtures } = require('../scripts/text-archive-fixtures.cjs');
const { createPreview } = require('../src/preview.cjs');
const { Library } = require('../src/library.cjs');
const { MAX_TEXT_BYTES, MAX_TEXT_CHARS } = require('../src/text-preview.cjs');
const { archiveEntryPreview, parseEntries } = require('../src/archive-preview.cjs');
const run = require('node:util').promisify(require('node:child_process').execFile);
const { path7z } = require('7zip-bin-full');
let root;
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'all-viewer-content-test-')); await textArchiveFixtures(root); });
after(async () => { await fs.rm(root, { recursive: true, force: true }); });
const preview = name => createPreview(path.join(root, name), { native: false, root });
async function color(result) { return [...await sharp(Buffer.from(result.dataUrl.split(',')[1], 'base64')).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]; }

test('text files decode UTF-8, UTF-16 and CP949, preserving markup as plain text', async () => {
  for (const name of ['01 한글.txt', '03 UTF16.txt']) {
    const result = await preview(name); assert.equal(result.kind, 'text', result.reason);
    assert.match(result.text, /올 뷰어 텍스트/); assert.match(result.text, /<script>/); assert.equal(result.truncated, false);
  }
  assert.equal((await preview('04 CP949.txt')).text, '안녕하세요');
  assert.equal((await preview('05 빈 파일.txt')).empty, true);
  assert.match((await preview('README')).text, /확장자가 없는/);
  const be = Buffer.from('hello 한글\r\n둘째 줄', 'utf16le').swap16();
  await fs.writeFile(path.join(root, 'be.txt'), Buffer.concat([Buffer.from([254, 255]), be]));
  assert.equal((await preview('be.txt')).text, 'hello 한글\n둘째 줄');
});

test('long text is bounded, truncation is visible, and binary data is rejected', async () => {
  await fs.writeFile(path.join(root, 'large.txt'), '가'.repeat(MAX_TEXT_BYTES));
  const large = await preview('large.txt'); assert.equal(large.kind, 'text'); assert.equal(large.truncated, true);
  assert.equal(large.text.length, MAX_TEXT_CHARS); assert.equal(large.encoding, 'UTF-8'); assert.ok(!large.text.includes('�')); assert.match(large.note, /앞부분/);
  await fs.writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 2, 3, 4, 5]));
  assert.match((await preview('binary.txt')).reason, /바이너리/);
});

test('legacy Windows text previews distinguish Korean, Japanese and Chinese byte sequences', async () => {
  for (const [encoding, hex, expected] of [
    ['CP949 / EUC-KR', '94ee20c5d7bdbac6ae', '뷁 테스트'],
    ['Shift-JIS', '93fa967b8cea82cc8365834c83588367', '日本語のテキスト'],
    ['Shift-JIS', '82b182f182c982bf82cd814190a28a458149', 'こんにちは、世界！'],
    ['GB18030', 'c4e3bac3a3accac0bde7a3a1', '你好，世界！'],
    ['GB18030', 'd5e2cac7d2bbb8f6d6d0cec4b2e2cad4a1a3', '这是一个中文测试。'],
    ['GB18030', '953282369439fc36', '𠀀😀'],
  ]) {
    await fs.writeFile(path.join(root, 'legacy.txt'), Buffer.from(hex, 'hex'));
    const result = await preview('legacy.txt');
    assert.deepEqual([result.encoding, result.text], [encoding, expected]);
  }
});

test('listing and filtering recognize text and archive formats', async () => {
  const library = new Library(); await library.setRoot(root);
  const { items } = await library.list(root);
  for (const name of ['01 한글.txt', '02 문서.md', 'README']) assert.ok(items.some(item => item.name === name && item.supported && item.category === 'text'));
  for (const name of ['10 이미지.zip', '17 이미지.7z', '22 텍스트.rar']) assert.ok(items.some(item => item.name === name && item.supported && item.category === 'archives'));
});

test('ZIP/7Z/TAR/TGZ/RAR preview the first supported member, including nested folders and natural ordering', async () => {
  for (const name of ['10 이미지.zip', '17 이미지.7z', '18 이미지.tar', '21 이미지.tgz', '25 이미지.rar']) {
    const original = await fs.readFile(path.join(root, name));
    const result = await preview(name); assert.equal(result.kind, 'image', `${name}: ${result.reason}`);
    assert.deepEqual(await color(result), [237, 81, 61], name); assert.ok(result.archiveEntry); assert.match(result.source, /압축 내부/);
    assert.deepEqual(await fs.readFile(path.join(root, name)), original);
  }
  assert.equal((await preview('10 이미지.zip')).archiveEntry, '그림/2 먼저.png');
  assert.match((await preview('22 텍스트.rar')).text, /올 뷰어 텍스트/);
});

test('archive previews keep text, PDF bytes and GIF animation', async () => {
  assert.match((await preview('11 텍스트.zip')).text, /한글과 English/);
  const pdf = await preview('12 PDF.zip'); assert.equal(pdf.kind, 'pdf'); assert.equal(pdf.archiveEntry, '문서/표지.pdf');
  assert.equal(Buffer.from(pdf.bytes).subarray(0, 4).toString(), '%PDF');
  const gif = await preview('24 애니메이션.zip'); assert.equal(gif.animated, true); assert.equal(gif.frames, 2);
});

test('TGZ pages use the inner TAR listing and selection', async () => {
  const name = '21 이미지.tgz';
  const file = path.join(root, name);
  const names = ['01 표지.png', '02 안내.txt'];
  const cover = await preview(name);
  assert.equal(cover.kind, 'image', cover.reason);
  assert.deepEqual([cover.archiveEntries, cover.archiveEntryCount, cover.archiveEntryIndex], [names, 2, 0]);
  const second = await archiveEntryPreview(file, 1, {}, createPreview);
  assert.equal(second.kind, 'text', second.reason);
  assert.match(second.text, /올 뷰어 텍스트/);
  assert.deepEqual([second.archiveEntries, second.archiveEntryCount, second.archiveEntryIndex], [names, 2, 1]);
  assert.ok(second.archiveEntry.endsWith(' / ' + names[1]));
  assert.match(second.source, /TGZ.*TAR/);
  assert.match((await archiveEntryPreview(file, 2, {}, createPreview)).reason, /범위/);
});

test('ZIP sheet view reads the selected workbook even when both have covers', async () => {
  const file = path.join(root, 'workbooks.zip');
  const cover = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  const members = {};
  for (const name of ['first', 'second']) {
    const workbook = new Workbook();
    workbook.addWorksheet('Sheet').getCell('A1').value = name;
    const parts = unzipSync(await workbook.xlsx.writeBuffer());
    parts['docProps/thumbnail.png'] = cover;
    members[name + '.xlsx'] = zipSync(parts);
  }
  await fs.writeFile(file, zipSync(members));
  assert.equal((await archiveEntryPreview(file, 1, {}, createPreview)).kind, 'image');
  const result = await archiveEntryPreview(file, 1, { preferSheet: true }, createPreview);
  assert.equal(result.kind, 'sheet', result.reason);
  assert.equal(result.archiveEntry, 'second.xlsx');
  assert.equal(result.sheets[0].rows[0][0].text, 'second');
});

test('ZIP full resolution keeps the selected image at its original dimensions', async () => {
  const file = path.join(root, 'originals.zip');
  const png = await sharp({ create: { width: 1800, height: 1200, channels: 3, background: 'blue' } }).png().toBuffer();
  await fs.writeFile(file, zipSync({ '1.txt': Buffer.from('first'), '2.png': png }));
  const result = await archiveEntryPreview(file, 1, { fullResolution: true }, createPreview);
  assert.equal(result.kind, 'image', result.reason);
  assert.deepEqual([result.archiveEntry, result.width, result.height], ['2.png', 1800, 1200]);
});

test('ZIP selection reads asterisk and question-mark member names literally', async () => {
  const file = path.join(root, 'literal.zip');
  const names = ['page*.txt', 'page?.txt', 'page1.txt'];
  await fs.writeFile(file, zipSync(Object.fromEntries(names.map(name => [name, Buffer.from(name)]))));
  const cover = await preview(path.basename(file));
  for (const name of names) {
    const index = cover.archiveEntries.indexOf(name);
    const page = await archiveEntryPreview(file, index, {}, createPreview);
    assert.equal(page.text, name, page.reason);
  }
});

test('ZIP page turns reuse the listing until the archive changes', async context => {
  const file = path.join(root, 'cached.zip');
  const spawn = context.mock.method(require('node:child_process').ChildProcess.prototype, 'spawn');
  const listCount = () => spawn.mock.calls.filter(call => {
    const args = call.arguments[0].args;
    return args[1] === 'l' && args.at(-1) === file;
  }).length;
  const members = { '1.txt': Buffer.from('one'), '2.txt': Buffer.from('two') };
  await fs.writeFile(file, zipSync(members));
  assert.equal((await archiveEntryPreview(file, 0, {}, createPreview)).text, 'one');
  assert.equal((await archiveEntryPreview(file, 1, {}, createPreview)).text, 'two');
  assert.equal(listCount(), 1);
  await fs.writeFile(file, zipSync({ ...members, '3.txt': Buffer.from('three') }));
  assert.equal((await archiveEntryPreview(file, 2, {}, createPreview)).text, 'three');
  assert.equal(listCount(), 2);
});

test('CBZ and ZIP open each numbered page independently in natural order', async () => {
  const names = ['volume/1.png', 'volume/2.png', 'volume/10.png'];
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
  const members = { 'volume/notice.bin': Buffer.from('ignored') };
  for (const i of [2, 0, 1]) {
    const [r, g, b] = colors[i];
    members[names[i]] = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g, b } } }).png().toBuffer();
  }
  for (const ext of ['cbz', 'zip']) {
    const file = path.join(root, 'pages.' + ext);
    await fs.writeFile(file, zipSync(members));
    const first = await preview(path.basename(file));
    assert.deepEqual([first.archiveEntryIndex, first.archiveEntries, first.archiveEntryCount], [0, names, 3]);
    for (let i = 0; i < names.length; i++) {
      let decodes = 0;
      const page = await archiveEntryPreview(file, i, { locale: 'en' }, (member, options) => {
        decodes++;
        return createPreview(member, options);
      });
      assert.equal(decodes, 1);
      assert.deepEqual([page.archiveEntry, page.archiveEntries, page.archiveEntryCount, page.archiveEntryIndex], [names[i], names, 3, i]);
      assert.deepEqual(await color(page), colors[i]);
    }
  }
});

test('archive indices retain skipped pages, cap names independently of count and report unavailable pages', async () => {
  const broken = '14 손상 건너뛰기.zip';
  assert.equal((await preview(broken)).archiveEntryIndex, 1);
  assert.equal((await archiveEntryPreview(path.join(root, broken), 0, { native: false }, createPreview)).kind, 'unavailable');
  const large = path.join(root, 'many.zip');
  await fs.writeFile(large, zipSync(Object.fromEntries(Array.from({ length: 503 }, (_, i) => [i + '.txt', Buffer.from(String(i))]))));
  const last = await archiveEntryPreview(large, 502, {}, createPreview);
  assert.deepEqual([last.text, last.archiveEntryCount, last.archiveEntries.length, last.archiveEntryIndex], ['502', 503, 500, 502]);
  for (const index of [-1, 0.5, '1', undefined, 503]) {
    assert.match((await archiveEntryPreview(large, index, {}, createPreview)).reason, /범위/);
  }
  assert.match((await archiveEntryPreview(path.join(root, '19 암호.zip'), 0, {}, createPreview)).reason, /암호/);
});

test('archive page indices follow the requested collation locale', async () => {
  const file = path.join(root, 'locale.zip');
  await fs.writeFile(file, zipSync({ 'ä.txt': Buffer.from('a'), 'z.txt': Buffer.from('z') }));
  for (const [locale, first] of [['en', 'ä.txt'], ['sv', 'z.txt']]) {
    const page = await archiveEntryPreview(file, 0, { locale }, createPreview);
    assert.equal(page.archiveEntry, first);
    assert.equal(page.archiveEntries[0], first);
  }
  assert.equal((await archiveEntryPreview(file, 0, { systemLocale: 'sv' }, createPreview)).archiveEntry, 'z.txt');
});

test('broken middle pages and exhausted initial probes keep their archive pager', async () => {
  const file = path.join(root, 'damaged-pages.cbz');
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  const broken = Buffer.from('broken');
  for (const [members, requested, brokenIndex] of [
    [{ '1.png': png, '2.png': broken, '3.png': png }, 1, 1],
    [Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + '.png', i === 16 ? png : broken])), undefined, 0],
  ]) {
    await fs.writeFile(file, zipSync(members));
    const names = Object.keys(members);
    const page = requested === undefined ? await preview(path.basename(file))
      : await archiveEntryPreview(file, requested, {}, createPreview);
    assert.equal(page.kind, 'unavailable');
    assert.ok(page.reason);
    assert.equal(page.archiveFormat, 'CBZ');
    assert.equal(page.archiveEntry, names[brokenIndex]);
    assert.equal(page.archiveEntryIndex, brokenIndex);
    assert.equal(page.archiveEntryCount, names.length);
    assert.deepEqual(page.archiveEntries, names);
    const last = await archiveEntryPreview(file, names.length - 1, {}, createPreview);
    assert.equal(last.kind, 'image', last.reason);
    assert.equal(last.archiveEntry, names.at(-1));
  }
});

test('GZip/BZip2/XZ streams without member names or sizes preserve text and TAR contents', async () => {
  for (const [extension, type] of [['gz', 'gzip'], ['bz2', 'bzip2'], ['xz', 'xz']]) {
    for (const original of ['01 한글.txt', '18 이미지.tar']) {
      const name = `${original}.${extension}`;
      await run(path7z, ['a', `-t${type}`, '-y', path.join(root, name), path.join(root, original)], { windowsHide: true });
      const result = await preview(name);
      if (original.endsWith('.txt')) { assert.equal(result.kind, 'text', `${name}: ${result.reason}`); assert.match(result.text, /올 뷰어 텍스트/); }
      else { assert.equal(result.kind, 'image', `${name}: ${result.reason}`); assert.deepEqual(await color(result), [237, 81, 61]); }
    }
  }
});

test('unsupported, malformed and password-protected archives return useful explanations', async () => {
  assert.match((await preview('13 지원 없음.zip')).reason, /가능한 파일이 없/);
  assert.equal((await preview('23 손상.zip')).kind, 'unavailable');
  for (const name of ['19 암호.zip', '20 암호.7z']) assert.match((await preview(name)).reason, /암호/, name);
});

test('unsafe paths are ignored, wildcard filenames are literal, and unreadable members are skipped', async () => {
  for (const name of ['14 손상 건너뛰기.zip', '15 경로 검사.zip', '16 이름 검사.zip']) {
    const result = await preview(name); assert.equal(result.kind, 'image', `${name}: ${result.reason}`); assert.deepEqual(await color(result), [237, 81, 61]);
  }
  assert.equal((await preview('15 경로 검사.zip')).archiveEntry, '04 safe.png');
  const entries = parseEntries('Path = linked.png\nSize = 20\nSymbolic Link = outside.png\n\nPath = file.png:stream\nSize = 20\n\nPath = dir_mode.png\nSize = 0\nMode = drwxr-sr-x\n\nPath = dir_rd.png\nSize = 0\nAttributes = RD\n\nPath = dir_rhd.png\nSize = 0\nAttributes = RHD\n\nPath = dir_attr.png\nSize = 0\nAttributes = RHSDA\n\nPath = good.png\nSize = 2\n\n');
  assert.deepEqual(entries.map(entry => entry.name), ['good.png']);
  await fs.writeFile(path.join(root, 'oversized.zip'), zipSync({ 'large.png': Buffer.alloc(65 * 1024 * 1024) }));
  assert.match((await preview('oversized.zip')).reason, /64MB/);
  assert.match((await archiveEntryPreview(path.join(root, 'oversized.zip'), 0, {}, createPreview)).reason, /64MB/);
});


test('archive members keep the Live2D compound suffix and worker PID during extraction', async () => {
  const file = path.join(root, 'descriptor.zip');
  await fs.writeFile(file, zipSync({ 'model/hero.MODEL3.JSON': Buffer.from(JSON.stringify({
    Version: 3, FileReferences: { Moc: 'hero.moc3', Textures: [] },
  })) }));
  const result = await require('../src/archive-preview.cjs').archivePreview(file, { native: false }, async (member, options) => {
    assert.equal(path.basename(member), 'preview.model3.json');
    assert.ok(path.basename(path.dirname(member)).startsWith('all-viewer-archive-' + process.pid + '-'));
    return createPreview(member, options);
  });
  assert.equal(result.subtype, 'live2d', result.reason);
  assert.equal(result.archiveEntry, 'model/hero.MODEL3.JSON');
});
