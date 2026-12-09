const { t } = require('./i18n.cjs');

const MAX_FRAMES = 600;
const MAX_TRACKS = 24;
const MAX_TIMELINES = 12;
const symbols = new Map([
  ['SYMBOL_NULL_CELL', '×'], ['SYMBOL_TICK_1', '○'],
  ['SYMBOL_TICK_2', '●'], ['SYMBOL_HYPHEN', '│'],
]);

function array(value) {
  return Array.isArray(value) ? value : [];
}

function frameCell(entry, colors) {
  let text = '';
  for (const data of array(entry.data)) {
    for (const value of array(data?.values)) {
      if (typeof value !== 'string' && typeof value !== 'number') continue;
      const display = String(symbols.get(value) ?? value);
      text += (text ? ' · ' : '') + display.slice(0, 300 - text.length);
      if (text.length >= 300) break;
    }
    if (text.length >= 300) break;
  }
  const cell = { text: text.slice(0, 300) };
  const colorId = entry.data?.[0]?.fontColorId;
  const rgb = Number.isSafeInteger(colorId) && colorId >= 0 ? colors?.[colorId] : null;
  if (Array.isArray(rgb) && rgb.length === 3 && rgb.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    cell.color = `rgb(${rgb.join(',')})`;
  }
  return cell;
}

function timeline(table, header, index) {
  // A field header may declare a named column with no drawing instructions.
  const fields = new Map();
  function field(id) {
    if (!fields.has(id)) fields.set(id, new Map());
    return fields.get(id);
  }
  for (const group of array(table.fields)) {
    if (!Number.isSafeInteger(group?.fieldId)) continue;
    const tracks = field(group.fieldId);
    for (const track of array(group.tracks)) {
      if (Number.isSafeInteger(track?.trackNo) && track.trackNo >= 0) {
        tracks.set(track.trackNo, { frames: array(track.frames) });
      }
    }
  }
  for (const group of array(table.timeTableHeaders)) {
    if (!Number.isSafeInteger(group?.fieldId)) continue;
    const tracks = field(group.fieldId);
    array(group.names).forEach((name, number) => {
      if (typeof name !== 'string' || !name) return;
      const track = tracks.get(number) || {};
      track.name = name.slice(0, 300);
      tracks.set(number, track);
    });
  }
  const columns = [];
  const rows = Array.from({ length: Math.min(table.duration, MAX_FRAMES) }, () => []);
  let colCount = 0;
  for (const tracks of fields.values()) {
    colCount += tracks.size;
    if (columns.length >= MAX_TRACKS) continue;
    const numbers = [...tracks.keys()].sort((a, b) => a - b).slice(0, MAX_TRACKS - columns.length);
    for (const number of numbers) {
      const track = tracks.get(number);
      const column = columns.length;
      columns.push(track.name || t("트랙 {0}", number + 1));
      for (const row of rows) row.push({ text: '' });
      for (const entry of array(track.frames)) {
        if (!Number.isSafeInteger(entry?.frame) || entry.frame < 0 || entry.frame >= rows.length) continue;
        rows[entry.frame][column] = frameCell(entry, header?.timeTableFontColors);
      }
    }
  }
  const title = typeof table.name === 'string' && table.name ? table.name.slice(0, 300) : t("타임라인 {0}", index + 1);
  const cut = typeof header?.cut === 'string' || typeof header?.cut === 'number' ? String(header.cut).slice(0, 300) : '';
  const name = [cut && t("컷 {0}", cut), title, t("{0}프레임", table.duration)].filter(Boolean).join(' · ');
  return { name, columns, rows, rowCount: table.duration, colCount };
}

function xdtsPreview(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 4 * 1024 * 1024) return null;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const newline = buffer.subarray(0, 64).indexOf(10);
  if (newline < 0 || buffer.toString('utf8', 0, newline).trim() !== 'exchangeDigitalTimeSheet Save Data') return null;
  let document;
  try { document = JSON.parse(buffer.toString('utf8', newline + 1)); } catch { return null; }
  const sheets = [];
  let truncated = false;
  timelines: for (const sheet of array(document?.timeSheets ?? [document])) {
    for (const table of array(sheet?.timeTables)) {
      if (!Number.isSafeInteger(table?.duration) || table.duration <= 0) continue;
      if (sheets.length === MAX_TIMELINES) { truncated = true; break timelines; }
      const preview = timeline(table, sheet.header, sheets.length);
      sheets.push(preview);
      truncated ||= preview.rows.length < preview.rowCount || preview.columns.length < preview.colCount;
    }
  }
  if (!sheets.length) return null;
  const notes = [t("빈 칸은 새 지시가 없는 프레임이고, ×는 빈 셀입니다.")];
  if (truncated) notes.push(t("최대 {0}개 타임라인, {1}프레임, {2}개 트랙까지 표시합니다.", MAX_TIMELINES, MAX_FRAMES, MAX_TRACKS));
  return { kind: 'sheet', sheets, rowHeading: t("프레임"), source: t("XDTS 타임시트"), note: notes.join(' ') };
}

module.exports = { xdtsPreview };
