const { t } = require('./i18n.cjs');

const MAX_FRAMES = 600;
const MAX_TRACKS = 24;
const MAX_TIMELINES = 12;
const symbols = new Map([
  ['SYMBOL_NULL_CELL', '×'], ['SYMBOL_TICK_1', '○'],
  ['SYMBOL_TICK_2', '●'], ['SYMBOL_HYPHEN', '│'],
]);

function timelinePreview(table, header, index) {
  const frameCount = Math.min(table.duration, MAX_FRAMES);
  const rows = Array.from({ length: frameCount }, () => []);
  const columns = [];
  const headers = new Map((table.timeTableHeaders || []).map(field => [field.fieldId, field.names]));
  const fields = new Map((table.fields || []).map(field => [field.fieldId, field.tracks || []]));
  const fieldIds = new Set([...fields.keys(), ...headers.keys()]);
  let trackCount = 0;
  for (const id of fieldIds) {
    const names = headers.get(id) || [];
    const tracks = new Map((fields.get(id) || []).filter(track => Number.isSafeInteger(track.trackNo) && track.trackNo >= 0)
      .map(track => [track.trackNo, track]));
    const numbers = new Set(tracks.keys());
    names.forEach((name, i) => { if (name) numbers.add(i); });
    trackCount += numbers.size;
    for (const number of [...numbers].sort((a, b) => a - b)) {
      if (columns.length === MAX_TRACKS) break;
      const column = columns.length;
      columns.push(names[number] || t("트랙 {0}", number + 1));
      for (const row of rows) row.push({ text: '' });
      for (const entry of tracks.get(number)?.frames || []) {
        if (!Number.isInteger(entry.frame) || entry.frame < 0 || entry.frame >= frameCount) continue;
        const values = (entry.data || []).flatMap(data => data.values || [])
          .filter(value => typeof value === 'string' || typeof value === 'number');
        const cell = rows[entry.frame][column];
        cell.text = values.map(value => symbols.get(value) ?? value).join(' · ').slice(0, 300);
        const rgb = header?.timeTableFontColors?.[entry.data?.[0]?.fontColorId];
        if (Array.isArray(rgb) && rgb.length === 3 && rgb.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
          cell.color = `rgb(${rgb.join(',')})`;
        }
      }
    }
  }
  const title = table.name || t("타임라인 {0}", index + 1);
  const name = [header?.cut && t("컷 {0}", header.cut), title, t("{0}프레임", table.duration)].filter(Boolean).join(' · ');
  return { name, columns, rows, rowCount: table.duration, colCount: trackCount };
}

function tdtsPreview(bytes) {
  const newline = bytes.indexOf(10);
  if (newline < 0 || bytes.toString('utf8', 0, newline).trim() !== 'toeiDigitalTimeSheet Save Data') return null;
  const document = JSON.parse(bytes.toString('utf8', newline + 1));
  const sheets = [];
  let truncated = false;
  // Older TDTS files store the tables directly under the document.
  for (const sheet of document.timeSheets ?? [document]) {
    for (const table of sheet.timeTables || []) {
      if (!Number.isSafeInteger(table?.duration) || table.duration <= 0) continue;
      if (sheets.length === MAX_TIMELINES) { truncated = true; break; }
      const preview = timelinePreview(table, sheet.header, sheets.length);
      sheets.push(preview);
      truncated ||= preview.rows.length < preview.rowCount || preview.columns.length < preview.colCount;
    }
    if (truncated && sheets.length === MAX_TIMELINES) break;
  }
  if (!sheets.length) return null;
  const notes = [t("빈 칸은 새 지시가 없는 프레임이고, ×는 빈 셀입니다.")];
  if (truncated) notes.push(t("최대 {0}개 타임라인, {1}프레임, {2}개 트랙까지 표시합니다.", MAX_TIMELINES, MAX_FRAMES, MAX_TRACKS));
  return { kind: 'sheet', sheets, rowHeading: t("프레임"), source: t("TDTS 타임시트"), note: notes.join(' ') };
}

module.exports = { tdtsPreview };
