const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { zipSync } = require('fflate');
const { Workbook } = require('exceljs');
const { createPreview, zipEntries } = require('../src/preview.cjs');
const { workbookPreview } = require('../src/xlsx-preview.cjs');

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const reader = Object.getPrototypeOf(new Workbook().xlsx);
const preview = bytes => workbookPreview(bytes, zipEntries);
const texts = row => row.map(cell => cell.text);
const pack = parts => Buffer.from(zipSync(Object.fromEntries(
  Object.entries(parts).map(([name, data]) => [name, Buffer.from(data)]))));

function withBinaryComment(bytes, comment = Buffer.from('extra PK\x05\x06 data inside a ZIP comment'), padding = 0) {
  const output = Buffer.concat([bytes, comment, Buffer.alloc(padding)]);
  output.writeUInt16LE(comment.length, bytes.length - 2);
  return output;
}

function partsFor(cells, name = 'Report') {
  return {
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>
      <sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PKG}">
      <Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${MAIN}"><sheetData>
      <row r="1">${cells}</row></sheetData></worksheet>`,
  };
}

async function previewFile(context, bytes, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-xlsx-'));
  const file = path.join(dir, '制作予定表.xlsx');
  context.after(async () => { await fs.unlink(file); await fs.rmdir(dir); });
  await fs.writeFile(file, bytes);
  return createPreview(file, { native: false, ...options });
}

test('Japanese prefixed sheets preserve styled merged headings and omit all phonetic runs', async context => {
  const bytes = pack({
    'xl/workbook.xml': `<x:workbook xmlns:x="${MAIN}" xmlns:r="${REL}">
      <x:sheets><x:sheet name="制作予定表" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>`,
    'xl/_rels/workbook.xml.rels': partsFor('')['xl/_rels/workbook.xml.rels'],
    'xl/worksheets/sheet1.xml': `<x:worksheet xmlns:x="${MAIN}"><x:sheetData>
      <x:row r="1"><x:c r="A1" t="s" s="1"><x:v>0</x:v></x:c><x:c r="B1" s="1"/></x:row>
      <x:row r="3"><x:c r="B3" t="s"><x:v>1</x:v></x:c>
        <x:c t="inlineStr"><x:is><x:r><x:t>新</x:t></x:r><x:r><x:t>宿</x:t></x:r>
        <x:rPh sb="0" eb="2"><x:t>シンジュク</x:t></x:rPh><x:phoneticPr fontId="1"/></x:is></x:c>
      </x:row></x:sheetData><x:mergeCells count="1"><x:mergeCell ref="A1:B1"/></x:mergeCells>
      <x:phoneticPr fontId="1"/></x:worksheet>`,
    'xl/sharedStrings.xml': `<x:sst xmlns:x="${MAIN}"><x:si><x:r><x:t>東京</x:t></x:r>
      <x:r><x:t xml:space="preserve"> &amp; English</x:t></x:r>
      <x:rPh sb="0" eb="2"><x:t>トウキョウ</x:t></x:rPh><x:phoneticPr fontId="1"/></x:si>
      <x:si><x:t>山田</x:t><x:rPh sb="0" eb="2"><x:t>ヤマダ</x:t></x:rPh></x:si></x:sst>`,
    'xl/styles.xml': `<x:styleSheet xmlns:x="${MAIN}">
      <x:fonts><x:font/><x:font><x:b/><x:color rgb="FF123456"/></x:font></x:fonts>
      <x:fills><x:fill/><x:fill><x:patternFill patternType="solid"><x:fgColor rgb="FFABCDEF"/></x:patternFill></x:fill></x:fills>
      <x:borders><x:border><x:bottom style="thin"/></x:border></x:borders>
      <x:cellXfs><x:xf/><x:xf fontId="1" fillId="1" borderId="0"/></x:cellXfs>
      <x:dxfs><x:dxf><x:font><x:b val="0"/><x:color rgb="FF000000"/></x:font>
        <x:fill><x:patternFill><x:fgColor rgb="FF000000"/></x:patternFill></x:fill></x:dxf></x:dxfs></x:styleSheet>`,
    'docProps/thumbnail.png': 'not a valid image',
  });
  const result = await previewFile(context, bytes);
  assert.equal(result.kind, 'sheet', result.reason);
  const [sheet] = result.sheets;
  assert.deepEqual([sheet.name, sheet.rowCount, sheet.colCount], ['制作予定表', 3, 3]);
  assert.deepEqual(sheet.rows[0][0], { text: '東京 & English', bold: true, color: '#123456', fill: '#ABCDEF' });
  assert.deepEqual(texts(sheet.rows[1]), ['', '', '']);
  assert.deepEqual(texts(sheet.rows[2]), ['', '山田', '新宿']);
  assert.doesNotMatch(JSON.stringify(result), /トウキョウ|ヤマダ|シンジュク/);
});

test('Strict OOXML follows relative, absolute and parent paths in workbook order, including missing states', async () => {
  const main = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
  const rel = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
  const parts = {
    '/XL/Workbook.XML': `<workbook xmlns="${main}" xmlns:q="${rel}"><sheets>
      <sheet name="Third" q:id="c"/><sheet name="Private" q:id="d" state="hidden"/>
      <sheet name="First" q:id="a" state="visible"/><sheet name="Second" q:id="b"/>
      <sheet name="Internal" q:id="e" state="veryHidden"/></sheets></workbook>`,
    'XL\\_RELS\\workbook.xml.rels': `<p:Relationships xmlns:p="${PKG}">
      <p:Relationship Id="a" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <p:Relationship Id="b" Type="${rel}/worksheet" Target="/xl/worksheets/Sheet2.xml"/>
      <p:Relationship Id="c" Type="${rel}/worksheet" Target="../xl/worksheets/sheet3.xml"/>
      <p:Relationship Id="d" Type="${rel}/worksheet" Target="worksheets/sheet4.xml"/>
      <p:Relationship Id="e" Type="${rel}/worksheet" Target="worksheets/sheet5.xml"/></p:Relationships>`,
  };
  for (let n = 1; n <= 5; n++) {
    parts[`/XL\\Worksheets\\SHEET${n}.xml`] = `<s:worksheet xmlns:s="${main}"><s:sheetData>
      <s:row><s:c><s:v>${n}</s:v></s:c></s:row></s:sheetData></s:worksheet>`;
  }
  const result = await preview(pack(parts));
  assert.deepEqual(result.sheets.map(sheet => [sheet.name, sheet.rows[0][0].text]),
    [['Third', '3'], ['First', '1'], ['Second', '2']]);
});

test('mixed XML prefixes, relocated shared strings and styles keep visible cells together', async () => {
  const parts = partsFor(`<c r="A1"><v>7</v></c><x:c xmlns:x="${MAIN}" r="B1" t="s" s="1"><x:v>0</x:v></x:c>`);
  parts['xl/_rels/workbook.xml.rels'] = parts['xl/_rels/workbook.xml.rels'].replace('</Relationships>', `
    <Relationship Id="s" Type="${REL}/sharedStrings" Target="sub/Strings.xml"/>
    <Relationship Id="f" Type="${REL}/styles" Target="/xl/sub/format.xml"/></Relationships>`);
  parts['xl/sub/strings.xml'] = Buffer.from('\ufeff<sst><si><t>資料</t></si></sst>', 'utf16le');
  parts['xl/sub/format.xml'] = '<styleSheet><fonts><font/><font><b/></font></fonts>' +
    '<cellXfs><xf/><xf fontId="1"/></cellXfs></styleSheet>';
  const [sheet] = (await preview(pack(parts))).sheets;
  assert.deepEqual(texts(sheet.rows[0]), ['7', '資料']);
  assert.equal(sheet.rows[0][1].bold, true);
});

test('missing or external sheet targets never substitute data from a hidden worksheet', async () => {
  const parts = partsFor('<c r="A1" t="str"><v>private</v></c>', 'Private');
  parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('<sheet name="Private"',
    '<sheet name="Lost" sheetId="2" r:id="lost"/><sheet name="Link" sheetId="3" r:id="link"/>' +
    '<sheet name="Private" state="hidden"');
  parts['xl/_rels/workbook.xml.rels'] = parts['xl/_rels/workbook.xml.rels'].replace('</Relationships>',
    '<Relationship Id="lost" Target="worksheets/missing.xml"/>' +
    '<Relationship Id="link" TargetMode="External" Target="worksheets/sheet1.xml"/></Relationships>');
  await assert.rejects(preview(pack(parts)), { code: 'XLSX_INVALID' });
  parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('</sheets>', '<sheet name="Public" sheetId="4" r:id="ok"/></sheets>');
  parts['xl/_rels/workbook.xml.rels'] = parts['xl/_rels/workbook.xml.rels'].replace('</Relationships>',
    '<Relationship Id="ok" Target="worksheets/sheet2.xml"/></Relationships>');
  parts['xl/worksheets/sheet2.xml'] = partsFor('<c r="A1" t="str"><v>public</v></c>')['xl/worksheets/sheet1.xml'];
  const result = await preview(pack(parts));
  assert.deepEqual(result.sheets.map(sheet => [sheet.name, sheet.rows[0][0].text]), [['Public', 'public']]);
});

test('empty workbooks and sheets are distinct from broken XML, and broken trailing extensions do not hide data', async () => {
  assert.deepEqual((await preview(await new Workbook().xlsx.writeBuffer())).sheets, []);
  assert.deepEqual((await preview(pack(partsFor('')))).sheets[0].rows, []);
  const parts = partsFor('<c r="A1"><v>23</v></c>');
  for (const invalid of ['', '<bad/>', '<worksheet><sheetData><broken></wrong>']) {
    await assert.rejects(preview(pack({ ...parts, 'xl/worksheets/sheet1.xml': invalid })), { code: 'XLSX_INVALID' });
  }
  await assert.rejects(preview(pack({ ...parts, 'xl/workbook.xml': '<workbook></bad>' })), { code: 'XLSX_INVALID' });
  parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('</workbook>', '<extLst></wrong>');
  parts['xl/worksheets/sheet1.xml'] = parts['xl/worksheets/sheet1.xml'].replace('</worksheet>', '<extLst></wrong>');
  assert.equal((await preview(pack(parts))).sheets[0].rows[0][0].text, '23');
});

test('pure XML reader ignores unrelated workbook parts, never loads ExcelJS, and recovers from a broken style table', async context => {
  const load = context.mock.method(reader, 'load');
  const parts = partsFor('<c r="A1" t="inlineStr"><is><t>Recovered</t></is></c>');
  const extras = ['comments1.xml', 'drawings/drawing1.xml', 'tables/table1.xml', 'charts/chart1.xml',
    'worksheets/_rels/sheet1.xml.rels', 'pivotTables/pivotTable1.xml', 'media/image1.png', 'calcChain.xml'];
  for (const name of extras) parts['xl/' + name] = '<unclosed>';
  const clean = await preview(pack(parts));
  assert.equal(clean.sheets[0].rows[0][0].text, 'Recovered');
  assert.equal(load.mock.callCount(), 0);
  parts['xl/styles.xml'] = '<styleSheet><fonts></wrong></styleSheet>';
  const restored = await preview(pack(parts));
  assert.equal(load.mock.callCount(), 0);
  assert.deepEqual(restored, clean);
});

test('XML handles sparse coordinates, sequential cells, cached and uncached formulas, dates, booleans and errors', async () => {
  const parts = partsFor('');
  delete parts['xl/_rels/workbook.xml.rels'];
  parts['xl/worksheets/sheet1.xml'] = `<worksheet xmlns="${MAIN}"><sheetData>
    <row><c t="inlineStr"><is><t xml:space="preserve"> hello </t></is></c>
      <c><f>SUM(B2:B9)</f></c><c t="b"><v>1</v></c><c t="e"><v>#REF!</v></c>
      <c t="n" s="1"><v>45292.25</v></c><c t="str"><f>CONCAT(A1)</f><v>saved</v></c>
      <c t="inlineStr"><is><r><t>one</t></r><r><t><![CDATA[ & two]]></t></r></is></c></row>
    <row r="5"><c r="B5" t="b"><v>0</v></c><c s="2"><v>45293</v></c><c><f>1-1</f><v>0</v></c>
      <c t="e"><f>NA()</f><v>#N/A</v></c><c s="3"><v>42</v></c><c s="4"><v>45294</v></c></row>
    <row><c><v>6</v></c></row><row><c r="B12"><v>12</v></c></row>
  </sheetData></worksheet>`;
  parts['xl/styles.xml'] = `<styleSheet xmlns="${MAIN}"><numFmts>
    <numFmt numFmtId="164" formatCode="yyyy&amp;mm&amp;dd"/>
    <numFmt numFmtId="165" formatCode="[Red]0 &quot;days&quot;"/></numFmts>
    <cellXfs><xf/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="55"/></cellXfs>
    </styleSheet>`;
  const [sheet] = (await preview(pack(parts))).sheets;
  assert.deepEqual([sheet.rowCount, sheet.colCount], [12, 7]);
  assert.deepEqual(texts(sheet.rows[0]), [' hello ', '=SUM(B2:B9)', 'TRUE', '#REF!', '2024-01-01', 'saved', 'one & two']);
  assert.deepEqual(texts(sheet.rows[4]), ['', 'FALSE', '2024-01-02', '0', '#N/A', '42', '2024-01-03']);
  assert.equal(sheet.rows[5][0].text, '6');
  assert.equal(sheet.rows[11][1].text, '12');
});

test('XML reader keeps falsy cached results, errors, styles, and rich text without losing neighbors', async context => {
  const load = context.mock.method(reader, 'load');
  const parts = partsFor(
    '<c r="B1" t="inlineStr"><is><r><t>日</t></r><r/><r><t>本</t></r></is></c>' +
    '<c r="C1" t="e"><v>#REF!</v></c>' +
    '<c r="D1"><f>1-1</f><v>0</v></c>' +
    '<c r="E1" t="b"><f>1=2</f><v>0</v></c>' +
    '<c r="F1"><f>A1+1</f></c>' +
    '<c r="G1" t="s" s="1"><v>0</v></c>' +
    '<c r="H1" t="e"><f>NA()</f><v>#N/A</v></c>' +
    '<c r="I1" t="str"><v>ok</v></c>');
  parts['xl/sharedStrings.xml'] = `<sst xmlns="${MAIN}"><si><r><t>la</t></r><r><t>bel</t></r></si></sst>`;
  parts['xl/styles.xml'] = `<styleSheet xmlns="${MAIN}">
    <fonts><font/><font><b/><color rgb="FF336699"/></font></fonts>
    <fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFEEFFEE"/></patternFill></fill></fills>
    <cellXfs><xf/><xf fontId="1" fillId="1"/></cellXfs></styleSheet>`;
  const [sheet] = (await preview(pack(parts))).sheets;
  assert.equal(load.mock.callCount(), 0);
  assert.deepEqual(texts(sheet.rows[0]), ['', '日本', '#REF!', '0', 'FALSE', '=A1+1', 'label', '#N/A', 'ok']);
  assert.deepEqual(sheet.rows[0][6], { text: 'label', bold: true, color: '#336699', fill: '#EEFFEE' });
});

test('all-hidden workbooks fall back to showing hidden sheets with cached zero and false', async context => {
  const load = context.mock.method(reader, 'load');
  const parts = partsFor('<c r="A1"><f>2-2</f><v>0</v></c><c r="B1" t="b"><f>2=1</f><v>0</v></c>');
  parts['xl/workbook.xml'] = parts['xl/workbook.xml'].replace('sheetId="1"', 'state="veryHidden" sheetId="1"');
  const data = pack(parts);
  const first = await preview(data);
  assert.deepEqual(texts(first.sheets[0].rows[0]), ['0', 'FALSE']);
  assert.equal(load.mock.callCount(), 0);
});

test('ExcelJS-authored workbooks render dates, styles, formulas and falsy values via pure saxes', async context => {
  const load = context.mock.method(reader, 'load');
  const book = new Workbook();
  const sheet = book.addWorksheet('Summary');
  sheet.getCell('A1').value = 'Header';
  sheet.getCell('A1').font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF60977C' } };
  sheet.getCell('B1').value = { formula: '1-1', result: 0 };
  sheet.getCell('C1').value = { formula: '1=2', result: false };
  sheet.getCell('D1').value = { richText: [{ text: '한글' }, { text: ' Test' }] };
  sheet.getCell('E1').value = new Date(Date.UTC(2024, 0, 1));
  sheet.getCell('E1').numFmt = 'yyyy-mm-dd';
  const result = await preview(await book.xlsx.writeBuffer());
  assert.equal(load.mock.callCount(), 0);
  assert.equal(result.sheets.length, 1);
  assert.deepEqual(result.sheets[0].rows[0][0], { text: 'Header', bold: true, color: '#FFFFFF', fill: '#60977C' });
  assert.deepEqual(texts(result.sheets[0].rows[0]), ['Header', '0', 'FALSE', '한글 Test', '2024-01-01']);
});

test('Excel date serials respect both calendar systems and localized number formats', async () => {
  const parts = partsFor('<c r="A1" s="1"><v>1</v></c><c r="B1" s="2"><v>60</v></c>' +
    '<c r="C1" s="3"><v>61</v></c><c r="D1" s="4"><v>45292</v></c>');
  parts['xl/styles.xml'] = `<styleSheet xmlns="${MAIN}"><cellXfs count="5">
    <xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="45"/><xf numFmtId="58"/>
    </cellXfs></styleSheet>`;
  assert.deepEqual(texts((await preview(pack(parts))).sheets[0].rows[0]),
    ['1900-01-01', '1900-02-29', '1900-03-01', '2024-01-01']);
  for (const value of ['true', '1']) {
    const xml = parts['xl/workbook.xml'].replace('<sheets>', `<workbookPr date1904="${value}"/><sheets>`);
    const result = await preview(pack({ ...parts, 'xl/workbook.xml': xml }));
    assert.deepEqual(texts(result.sheets[0].rows[0]), ['1904-01-02', '1904-03-01', '1904-03-02', '2028-01-02']);
  }
  parts['xl/styles.xml'] = parts['xl/styles.xml'].replace('numFmtId="58"', 'numFmtId="14"');
  assert.deepEqual(texts((await preview(pack(parts))).sheets[0].rows[0]),
    ['1900-01-01', '1900-02-29', '1900-03-01', '2024-01-01']);
  const typed = partsFor('<c r="A1" t="d"><v>2024-02-29</v></c><c r="B1" t="b"><v>false</v></c>');
  assert.deepEqual(texts((await preview(pack(typed))).sheets[0].rows[0]), ['2024-02-29', 'FALSE']);
});

test('large worksheets stop after the 35th row and limit cells, sheets and shared strings', async context => {
  const names = Array.from({ length: 13 }, (_, i) => `<sheet name="Sheet ${i + 1}" sheetId="${i + 1}"/>`);
  const rows = Array.from({ length: 49999 }, (_, i) => `<row r="${i + 2}"><c><v>${i + 2}</v></c></row>`);
  const parts = {
    'xl/workbook.xml': `<workbook xmlns="${MAIN}"><sheets>${names.join('')}</sheets></workbook>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${MAIN}"><dimension ref="A1:M50000"/>
      <sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="M1"><v>13</v></c></row>
      ${rows.join('')}</sheetData></worksheet>`,
    'xl/sharedStrings.xml': `<sst><si><t>${'字'.repeat(310)}</t></si>${'<si><t>unneeded</t></si>'.repeat(30000)}</sst>`,
  };
  for (let n = 2; n <= 13; n++) parts[`xl/worksheets/sheet${n}.xml`] = partsFor(`<c><v>${n}</v></c>`)['xl/worksheets/sheet1.xml'];
  const write = context.mock.method(require('saxes').SaxesParser.prototype, 'write');
  const load = context.mock.method(reader, 'load');
  const result = await preview(pack(parts));
  assert.equal(load.mock.callCount(), 0);
  const decoded = write.mock.calls.reduce((n, call) => n + (call.arguments[0]?.length || 0), 0);
  assert.ok(decoded < 65536, 'the parser should not walk thousands of unused rows or strings');
  assert.equal(result.sheets.length, 12);
  const [first] = result.sheets;
  assert.deepEqual([first.rowCount, first.colCount, first.rows.length, first.rows[0].length], [50000, 13, 35, 12]);
  assert.equal(first.rows[0][0].text, '字'.repeat(300));
  assert.equal(first.rows[34][0].text, '35');
  assert.equal(result.sheets[11].rows[0][0].text, '12');
});

test('benign local and central flags, extra fields, ZIP comments and padding work with embedded preview detection', async context => {
  const bytes = pack(partsFor('<c r="A1" t="str"><v>Readable</v></c>'));
  const central = bytes.readUInt32LE(bytes.length - 6);
  assert.ok(zipEntries(withBinaryComment(bytes))['xl/workbook.xml']);
  for (const zeros of [18, 40]) {
    const comment = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(zeros)]);
    for (const padding of [0, 4]) {
      assert.ok(zipEntries(withBinaryComment(bytes, comment, padding))['xl/workbook.xml']);
    }
  }
  for (const flags of [0x0006, 0x0008, 0x0800, 0x080e]) {
    for (const offset of [6, central + 8]) {
      const zip = Buffer.from(bytes);
      zip.writeUInt16LE(flags, offset);
      assert.ok(zipEntries(zip)['xl/workbook.xml']);
    }
  }
  const jszip = new (require('jszip'))();
  for (const [name, xml] of Object.entries(partsFor('<c r="A1" t="str"><v>Readable</v></c>'))) jszip.file(name, xml, { createFolders: false });
  jszip.file('資料.txt', 'extra field', { createFolders: false });
  const streaming = await jszip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', streamFiles: true, comment: 'workbook' });
  const footer = streaming.lastIndexOf('PK\x05\x06');
  const dir = streaming.readUInt32LE(footer + 16);
  assert.equal(streaming.readUInt16LE(6) & 8, 8);
  streaming.writeUInt16LE(0x0806, dir + 8);
  const padded = Buffer.concat([streaming.subarray(0, footer), Buffer.alloc(17), streaming.subarray(footer), Buffer.alloc(5)]);
  assert.equal(zipEntries(padded)['資料.txt'].toString(), 'extra field');
  const result = await previewFile(context, padded);
  assert.equal(result.kind, 'sheet', result.reason);
  assert.equal(result.sheets[0].rows[0][0].text, 'Readable');
});

test('invalid checksums, encryption in either header, unsupported methods and bad offsets never enter XML parsing', async context => {
  const load = context.mock.method(reader, 'load');
  const write = context.mock.method(require('saxes').SaxesParser.prototype, 'write');
  const source = pack(partsFor('<c r="A1"><v>1</v></c>'));
  const footer = source.length - 22, central = source.readUInt32LE(footer + 16);
  for (const corrupt of [
    zip => { zip[central + 16] ^= 1; },
    zip => { zip[14] ^= 1; },
    zip => { zip[6] |= 1; },
    zip => { zip[central + 8] |= 1; },
    zip => { zip[central + 8] |= 1; zip[6] |= 1; },
    zip => { zip[8] = zip[central + 10] = 12; },
    zip => { zip[18]++; },
    zip => { zip[22]++; },
    zip => { zip[18]++; zip[central + 20]++; },
    zip => zip.writeUInt32LE(central, central + 42),
    zip => zip.writeUInt32LE(0xffffffff, central + 24),
    zip => zip.writeUInt32LE(1, central + 24),
    zip => zip.writeUInt32LE(0xffffffff, footer + 12),
    zip => zip.writeUInt32LE(1, footer + 12),
    zip => zip.writeUInt16LE(256, footer + 20),
  ]) {
    const zip = Buffer.from(source);
    corrupt(zip);
    assert.throws(() => zipEntries(zip), /압축/);
    await assert.rejects(preview(zip), /압축/);
  }
  assert.equal(load.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});

test('ZIP64 corrupt record pointers and missing locators cannot be treated as ordinary padding', () => {
  const zip = Buffer.from(
    'UEsDBC0AAAAIAAAAIVBeRJ0///////////8IABQAbm90ZS50eHQBABAADAAAAAAAAAAOAAAAAAAAAPNIzcnJV4jyDDAz' +
    'UQQAUEsBAi0ALQAAAAgAAAAhUF5EnT///////////wgAFAAAAAAAAAAAAIABAAAAAG5vdGUudHh0AQAQAAwAAAAAAAAA' +
    'DgAAAAAAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAASgAAAAAAAABIAAAAAAAAAFBLBgcA' +
    'AAAAkgAAAAAAAAABAAAAUEsFBgAAAAABAAEASgAAAEgAAAAAAA==', 'base64');
  const locator = zip.lastIndexOf('PK\x06\x07');
  const record = Number(zip.readBigUInt64LE(locator + 8));
  assert.equal(zipEntries(zip)['note.txt'].toString(), 'Hello ZIP64!');
  assert.equal(zipEntries(withBinaryComment(zip))['note.txt'].toString(), 'Hello ZIP64!');
  const padded = Buffer.concat([zip.subarray(0, record), Buffer.alloc(8), zip.subarray(record)]);
  padded.writeBigUInt64LE(BigInt(record + 8), locator + 8 + 8);
  const original = Buffer.from(padded);
  assert.equal(zipEntries(padded)['note.txt'].toString(), 'Hello ZIP64!');
  assert.deepEqual(padded, original);
  for (const delta of [-1n, 1n]) {
    const badSize = Buffer.from(padded);
    const field = record + 8 + 40;
    badSize.writeBigUInt64LE(badSize.readBigUInt64LE(field) + delta, field);
    assert.throws(() => zipEntries(badSize), /압축/);
  }
  for (const offset of [locator, locator + 8, locator + 16]) {
    const bad = Buffer.from(zip);
    bad[offset] ^= 1;
    assert.throws(() => zipEntries(bad), /압축/);
  }
});

test('deflated members above 32 MiB are rejected even with an understated size', async context => {
  const load = context.mock.method(reader, 'load');
  const zip = Buffer.from(zipSync({ 'xl/worksheets/sheet1.xml': [Buffer.alloc(32 * 1024 * 1024 + 1), { level: 1 }] }));
  const central = zip.readUInt32LE(zip.length - 6);
  await assert.rejects(preview(zip), /제한/);
  zip.writeUInt32LE(16, central + 24);
  zip.writeUInt32LE(16, 22);
  await assert.rejects(preview(zip), /제한/);
  assert.equal(load.mock.callCount(), 0);
});

test('the 128 MiB total expansion limit includes repeated directory entries', () => {
  // Reuse a 1 MiB deflate stream, keeping both the fixture and peak memory small.
  const zip = pack({ 'repeated.bin': Buffer.alloc(1024 * 1024) });
  const central = zip.readUInt32LE(zip.length - 6);
  const record = zip.subarray(central, -22);
  const footer = Buffer.from(zip.subarray(-22));
  const count = 129;
  footer.writeUInt16LE(count, 8);
  footer.writeUInt16LE(count, 10);
  footer.writeUInt32LE(record.length * count, 12);
  const archive = Buffer.concat([zip.subarray(0, central), ...Array(count).fill(record), footer]);
  assert.throws(() => zipEntries(archive, () => false), /제한/);
});

test('encrypted and renamed BIFF compound files return clean unsupported workbook errors', async context => {
  const CFB = require('cfb');
  for (const stream of ['EncryptedPackage', 'Workbook', 'Book']) {
    const file = CFB.utils.cfb_new();
    CFB.utils.cfb_add(file, stream, Buffer.from('unsupported'));
    const bytes = CFB.write(file, { type: 'buffer' });
    await assert.rejects(preview(bytes), { code: stream === 'EncryptedPackage' ? 'XLSX_ENCRYPTED' : 'XLSX_BIFF' });
    const result = await previewFile(context, bytes);
    assert.equal(result.kind, 'unavailable');
    assert.match(result.reason, /시트 정보를 읽지 못했습니다/);
  }
  await assert.rejects(preview(Buffer.from('d0cf11e0a1b11ae1', 'hex')), { code: 'XLSX_INVALID' });
});
