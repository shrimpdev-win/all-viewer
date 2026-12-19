const path = require('node:path').posix;
const { SaxesParser } = require('saxes');
const { t } = require('./i18n.cjs');

const MAX_SHEETS = 12, MAX_ROWS = 35, MAX_COLS = 12, MAX_TEXT = 300;
const WORKSHEET = /^xl\/worksheets\/sheet(\d+)\.xml$/;
const DAY_MS = 86400000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const OLE_MAGIC = Buffer.from('d0cf11e0a1b11ae1', 'hex');

function invalidWorkbook(code = 'XLSX_INVALID') {
  return Object.assign(new Error(t("시트 정보를 읽지 못했습니다. 암호화되었거나 손상된 파일일 수 있습니다.")), { code });
}

function rejectCompoundFile(bytes) {
  const CFB = require('cfb');
  let file;
  try { file = CFB.read(bytes, { type: 'buffer' }); }
  catch { throw invalidWorkbook(); }
  if (CFB.find(file, 'EncryptedPackage')) throw invalidWorkbook('XLSX_ENCRYPTED');
  if (CFB.find(file, 'Workbook') || CFB.find(file, 'Book')) throw invalidWorkbook('XLSX_BIFF');
  throw invalidWorkbook();
}

function visibleSheets(sheets) {
  const visible = sheets.filter(sheet => sheet.state !== 'hidden' && sheet.state !== 'veryHidden');
  return visible.length ? visible : sheets;
}

function rgb(value) {
  return typeof value === 'string' && /^(?:[a-f\d]{2})?[a-f\d]{6}$/i.test(value) ? '#' + value.slice(-6) : null;
}

function previewCell(text, bold, color, fill) {
  return { text: String(text ?? '').slice(0, MAX_TEXT), bold: !!bold, color: rgb(color), fill: rgb(fill) };
}

function sheetGrid(name, rowCount, colCount, read) {
  const rows = Array.from({ length: Math.min(rowCount, MAX_ROWS) }, (_, r) =>
    Array.from({ length: Math.min(Math.max(1, colCount), MAX_COLS) }, (_, c) => read(r + 1, c + 1)));
  return { name, rows, rowCount, colCount };
}

// Use local names for both transitional and strict OOXML. A visitor can stop
// in the middle of a chunk, before any subsequent rows or strings are parsed.
const STOP = Symbol('stop');
const localName = name => name.slice(name.indexOf(':') + 1);
function readXml(bytes, { open, close, text }) {
  if (!bytes?.length) return;
  const parser = new SaxesParser();
  const stack = [];
  let skipped = 0;
  parser.on('opentag', tag => {
    const name = localName(tag.name);
    if (stack.length + skipped >= 64) throw invalidWorkbook();
    if (skipped || name === 'rPh' || name === 'phoneticPr' || name === 'dxfs' || name === 'extLst') {
      skipped++;
      return;
    }
    if (open?.(name, tag.attributes, stack.at(-1)) === false) throw STOP;
    stack.push(name);
  });
  parser.on('closetag', () => {
    if (skipped) { skipped--; return; }
    const name = stack.pop();
    if (close?.(name, stack.at(-1)) === false) throw STOP;
  });
  if (text) {
    const append = chunk => { if (!skipped) text(chunk, stack.at(-1), stack.at(-2)); };
    parser.on('text', append);
    parser.on('cdata', append);
  }
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const decoder = new TextDecoder(encoding);
  const size = 16 * 1024;
  try {
    for (let offset = 0; offset < bytes.length; offset += size) {
      parser.write(decoder.decode(bytes.subarray(offset, offset + size), { stream: true }));
    }
    parser.write(decoder.decode()).close();
  } catch (error) {
    if (error !== STOP) throw error;
  }
}

const partName = name => name.replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase();

function workbookInfo(parts) {
  const sheets = [], targets = new Map();
  let date1904 = false, isWorkbook = false;
  try {
    readXml(parts.get('xl/workbook.xml'), {
      open(name, attrs, parent) {
        if (!parent) {
          if (name !== 'workbook') throw invalidWorkbook();
          isWorkbook = true;
        }
        if (name === 'workbookPr') date1904 = /^(1|true)$/i.test(attrs.date1904);
        if (name !== 'sheet' || parent !== 'sheets') return;
        if (sheets.length >= 65535) throw invalidWorkbook();
        const id = Object.keys(attrs).find(key => localName(key) === 'id');
        sheets.push({ name: attrs.name?.slice(0, MAX_TEXT), state: attrs.state, id: attrs[id] });
      },
      close(name, parent) {
        if (name === 'sheets' && parent === 'workbook') return false;
      },
    });
  } catch { throw invalidWorkbook(); }
  const ids = new Set(sheets.map(sheet => sheet.id));
  try {
    readXml(parts.get('xl/_rels/workbook.xml.rels'), { open(name, attrs) {
      if (name !== 'Relationship' || !attrs.Id) return;
      const type = attrs.Type?.split('/').at(-1).toLowerCase();
      const target = (attrs.Target || '').trim().replaceAll('\\', '/');
      const file = attrs.TargetMode === 'External' ? null : partName(path.resolve('/xl', target));
      if (ids.has(attrs.Id)) targets.set(attrs.Id, !type || type === 'worksheet' ? file : null);
      if ((type === 'sharedstrings' || type === 'styles') && parts.has(file)) {
        parts.set('xl/' + type + '.xml', parts.get(file));
      }
    } });
  } catch { /* Numbered worksheet files can still be read without relationships. */ }
  // Missing relationships can be reconstructed in numeric order. Never
  // substitute another (possibly hidden) sheet for a broken explicit target.
  const files = targets.size ? [] : [...parts.keys()].filter(key => WORKSHEET.test(key))
    .sort((a, b) => +WORKSHEET.exec(a)[1] - +WORKSHEET.exec(b)[1]);
  if (!isWorkbook && !files.length) throw invalidWorkbook();
  const sources = sheets.length ? sheets : files.map(() => ({}));
  const resolved = sources.map((sheet, index) => ({
    name: sheet.name || 'Sheet' + (index + 1), state: sheet.state,
    file: targets.size ? targets.get(sheet.id) : files[index],
  }));
  const available = visibleSheets(resolved).filter(sheet => parts.has(sheet.file)).slice(0, MAX_SHEETS);
  if (sources.length && !available.length) throw invalidWorkbook();
  return { date1904, sheets: available };
}

function dateFormat(id, code = '') {
  if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) ||
      (id >= 50 && id <= 58)) return true;
  // Ignore quoted/escaped units, locale codes, colors and conditions.
  const format = code.slice(0, 512).replace(/"[^"]*"|[\\_*]./g, '');
  return /\[[hms]+\]/i.test(format) || /[ymdhs]/i.test(format.replace(/\[[^\]]*\]/g, ''));
}

function readStyles(bytes) {
  const formats = new Map(), fonts = [], fills = [], styles = [];
  try {
    readXml(bytes, { open(name, attrs, parent) {
      if (name === 'numFmt' && parent === 'numFmts') formats.set(+attrs.numFmtId, attrs.formatCode);
      if (name === 'font' && parent === 'fonts') fonts.push({});
      if (name === 'b' && parent === 'font' && fonts.length) fonts.at(-1).bold = !/^(0|false)$/i.test(attrs.val);
      if (name === 'color' && parent === 'font' && fonts.length) fonts.at(-1).color = attrs.rgb;
      if (name === 'fill' && parent === 'fills') fills.push(null);
      if (name === 'fgColor' && parent === 'patternFill' && fills.length) fills[fills.length - 1] = attrs.rgb;
      if (name === 'xf' && parent === 'cellXfs') {
        styles.push({ numFmtId: +attrs.numFmtId, fontId: +attrs.fontId || 0, fillId: +attrs.fillId || 0 });
      }
      if (Math.max(formats.size, fonts.length, fills.length, styles.length) > 65535) return false;
    } });
  } catch { /* A broken style table must not hide otherwise readable cells. */ }
  return styles.map(({ numFmtId, fontId, fillId }) => ({
    ...fonts[fontId], fill: fills[fillId], date: dateFormat(numFmtId, formats.get(numFmtId)),
  }));
}

function excelDate(raw, date1904) {
  const days = Math.floor(Number(raw));
  if (!String(raw).trim() || !Number.isFinite(days)) return raw;
  // Excel's 1900 calendar includes a fictitious leap day at serial 60.
  if (!date1904 && days === 60) return '1900-02-29';
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : EXCEL_EPOCH + (days < 60 ? DAY_MS : 0);
  const date = new Date(epoch + days * DAY_MS);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : raw;
}

function readStrings(bytes, wanted) {
  const strings = new Map();
  if (!wanted.size) return strings;
  let index = -1, value;
  try {
    readXml(bytes, {
      open(name) {
        if (name === 'si') value = wanted.has(++index) ? '' : null;
      },
      text(text, name, parent) {
        if (value != null && name === 't' && (parent === 'si' || parent === 'r')) {
          value += text.slice(0, MAX_TEXT - value.length);
        }
      },
      close(name) {
        if (name !== 'si' || value == null) return;
        strings.set(index, value);
        if (strings.size === wanted.size) return false;
      },
    });
  } catch { /* Preserve completed strings and cells that do not use the table. */ }
  return strings;
}

function address(ref) {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(ref);
  if (!match) return null;
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
  return { row: +match[2], col };
}

function readSheet(bytes, wanted) {
  const cells = [];
  let row = 0, col = 0, rowCount = 0, colCount = 0, cell, dimension, worksheet = false;
  function inRange() {
    if (row <= MAX_ROWS) return true;
    // Do not parse another row just to count the rest of the sheet.
    rowCount = Math.max(row, dimension?.row || 0);
    colCount = Math.max(colCount, dimension?.col || 0);
    return false;
  }
  readXml(bytes, {
    open(name, attrs, parent) {
      if (!parent) worksheet = name === 'worksheet';
      if (name === 'dimension' && attrs.ref) dimension = address(attrs.ref.split(':').at(-1));
      if (name === 'row' && parent === 'sheetData') {
        row = /^[1-9]\d{0,6}$/.test(attrs.r) ? +attrs.r : row + 1;
        col = 0;
        return inRange();
      }
      if (name === 'c' && parent === 'row') {
        const position = address(attrs.r);
        row = position?.row ?? row;
        col = position?.col ?? col + 1;
        cell = { type: attrs.t, style: +attrs.s || 0, value: '', formula: '' };
        return inRange();
      }
    },
    text(text, name, parent) {
      if (!cell) return;
      if (name === 'f' && parent === 'c') cell.formula += text.slice(0, MAX_TEXT - cell.formula.length);
      if ((name === 'v' && parent === 'c') || (name === 't' && (parent === 'is' || parent === 'r'))) {
        cell.value += text.slice(0, MAX_TEXT - cell.value.length);
      }
    },
    close(name) {
      if (name === 'sheetData') return false;
      if (name !== 'c' || !cell) return;
      if (cell.value || cell.formula) {
        rowCount = Math.max(rowCount, row);
        colCount = Math.max(colCount, col);
      }
      if (col <= MAX_COLS) {
        if (cell.type === 's' && cell.value) wanted.add(+cell.value);
        (cells[row] ??= [])[col] = cell;
      }
      cell = null;
    },
  });
  if (!worksheet) throw invalidWorkbook();
  return { cells, rowCount, colCount };
}

function xmlCell(cell, strings, styles, date1904) {
  if (!cell) return previewCell('');
  const style = styles[cell.style];
  let text = cell.value;
  if (!text && cell.formula) text = '=' + cell.formula;
  else if (text && cell.type === 's') text = strings.get(+text);
  else if (text && cell.type === 'b') text = /^(1|true)$/i.test(text.trim()) ? 'TRUE' : 'FALSE';
  else if (text && style?.date && (!cell.type || cell.type === 'n')) text = excelDate(text, date1904);
  return previewCell(text, style?.bold, style?.color, style?.fill);
}

function xmlSheets(parts, { sheets, date1904 }) {
  // Collect only the shared string indices referenced by the bounded grids.
  const wanted = new Set(), grids = [];
  for (const { name, file } of sheets) {
    try { grids.push({ name, ...readSheet(parts.get(file), wanted) }); }
    catch { /* Keep other readable worksheets. */ }
  }
  if (!grids.length && sheets.length) throw invalidWorkbook();
  const strings = readStrings(parts.get('xl/sharedstrings.xml'), wanted);
  const styles = readStyles(parts.get('xl/styles.xml'));
  return grids.map(({ name, rowCount, colCount, cells }) =>
    sheetGrid(name, rowCount, colCount, (r, c) => xmlCell(cells[r]?.[c], strings, styles, date1904)));
}

async function workbookPreview(buffer, zipEntries) {
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (bytes.subarray(0, 8).equals(OLE_MAGIC)) rejectCompoundFile(bytes);
  // Only inspect verified ZIP members. Never retry a ZIP validation error.
  const parts = new Map(Object.entries(zipEntries(bytes)).map(([name, data]) => [partName(name), data]));
  const info = workbookInfo(parts);
  const sheets = xmlSheets(parts, info);
  return { kind: 'sheet', sheets, source: t("셀 내용 미리보기 · 시트당 최대 35행 × 12열"),
    note: t("최대 12개 시트 · 시트당 35행 × 12열 · 셀당 300자") + '\n' + t("차트·도형·정밀한 인쇄 배치는 생략됩니다. 수식은 저장된 결과를 표시합니다.") };
}

module.exports = { workbookPreview };
