const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/library.cjs');
const { createPreview } = require('../src/preview.cjs');
const { tdtsPreview } = require('../src/tdts-preview.cjs');

const encode = document => Buffer.from('\uFEFFtoeiDigitalTimeSheet Save Data\r\n' + JSON.stringify(document));

test('TDTS is listed and previews named tracks, change frames and empty cel marks through the final frame', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-tdts-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'sample.TDTS');
  const frame = (frame, ...values) => ({ frame, data: [{ id: 0, fontColorId: 1, values }] });
  const table = {
    name: '타임라인 1', duration: 58,
    timeTableHeaders: [{ fieldId: 0, names: ['A', 'B'] }, { fieldId: 3, names: ['Voice'] }],
    fields: [
      { fieldId: 0, tracks: [{ trackNo: 1, frames: [frame(57, 'SYMBOL_NULL_CELL')] }, { trackNo: 0, frames: [frame(0, '01')] }] },
      { fieldId: 3, tracks: [{ trackNo: 0, frames: [frame(8, 'Speaker', 'Hello')] }] },
    ],
  };
  const sheet = { header: { cut: '007', timeTableFontColors: [[0, 0, 0], [224, 0, 0]] }, timeTables: [table] };
  await fs.writeFile(file, encode({ version: 11, timeSheets: [sheet, sheet] }));
  const library = new Library();
  await library.setRoot(root);
  assert.equal((await library.list(root)).items[0].supported, true);
  const result = await createPreview(file, { native: false });
  assert.equal(result.kind, 'sheet');
  assert.equal(result.sheets.length, 2);
  const [timeline] = result.sheets;
  assert.match(timeline.name, /007.*타임라인 1.*58/);
  assert.deepEqual(timeline.columns, ['A', 'B', 'Voice']);
  assert.equal(timeline.rows.length, 58);
  assert.deepEqual(timeline.rows[0][0], { text: '01', color: 'rgb(224,0,0)' });
  assert.equal(timeline.rows[1][0].text, '');
  assert.equal(timeline.rows[8][2].text, 'Speaker · Hello');
  assert.equal(timeline.rows[57][1].text, '×');
  await fs.writeFile(file, 'toeiDigitalTimeSheet Save Data\n{');
  assert.equal((await createPreview(file, { native: false })).kind, 'unavailable');
});

test('legacy TDTS reads top-level tables and bounds large declared dimensions', () => {
  const table = { duration: 1000000, timeTableHeaders: [{ fieldId: 0, names: Array(25).fill('Cel') }] };
  const result = tdtsPreview(encode({ version: 5, timeTables: [table] }));
  const [timeline] = result.sheets;
  assert.equal(timeline.rowCount, 1000000);
  assert.equal(timeline.rows.length, 600);
  assert.equal(timeline.columns.length, 24);
  assert.match(result.note, /600/);
  assert.equal(tdtsPreview(Buffer.from('{}')), null);
  assert.equal(tdtsPreview(encode({ timeSheets: [] })), null);
});

test('TDTS retains named columns in header-only fields alongside populated fields', () => {
  const table = { duration: 2, fields: [{ fieldId: 0, tracks: [{ trackNo: 0 }] }],
    timeTableHeaders: [{ fieldId: 0, names: ['A'] }, { fieldId: 5, names: ['Camera', 'Voice'] }] };
  const [sheet] = tdtsPreview(encode({ timeTables: [table] })).sheets;
  assert.deepEqual(sheet.columns, ['A', 'Camera', 'Voice']);
  assert.deepEqual(sheet.rows[1].map(cell => cell.text), ['', '', '']);
});
