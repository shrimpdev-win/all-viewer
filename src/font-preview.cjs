const path = require('node:path');
const { inflateSync, brotliDecompressSync } = require('node:zlib');
const { t } = require('./i18n.cjs');

const MAX_FONT = 16 * 1024 * 1024;
const MAX_EXPANDED = 64 * 1024 * 1024;
const MAX_WOFF2_STREAM = 32 * 1024 * 1024;
const metadataTags = new Map([[4, 'maxp'], [5, 'name'], [10, 'glyf'], [11, 'loca']]);
const signatures = new Map([
  [0x00010000, 'ttf'], [0x74727565, 'ttf'], [0x4f54544f, 'otf'],
  [0x774f4646, 'woff'], [0x774f4632, 'woff2'],
]);
const unicode = new TextDecoder('utf-16be');
const macRoman = new TextDecoder('macintosh');

function check(condition) {
  if (!condition) throw new Error(t("글꼴 파일이 손상되었거나 지원하지 않는 형식입니다."));
}

function namesFrom(table) {
  const names = new Map();
  check(table.length >= 6 && table.readUInt16BE(0) <= 1);
  const count = table.readUInt16BE(2);
  const strings = table.readUInt16BE(4);
  check(strings >= 6 + count * 12 && strings <= table.length);
  for (let i = 0; i < count; i++) {
    const record = 6 + i * 12;
    const platform = table.readUInt16BE(record);
    const encoding = table.readUInt16BE(record + 2);
    const language = table.readUInt16BE(record + 4);
    const id = table.readUInt16BE(record + 6);
    const size = table.readUInt16BE(record + 8);
    const start = strings + table.readUInt16BE(record + 10);
    check(start + size <= table.length);
    if (![1, 2, 4, 16, 17].includes(id) || !size) continue;
    const windows = platform === 3 && [0, 1, 10].includes(encoding);
    const mac = platform === 1 && encoding === 0;
    if (!windows && !mac && platform !== 0) continue;
    const priority = (windows ? 4 : mac ? 0 : 2) + Number(language === 0x409 || language === 0);
    if (names.has(id) && priority <= names.get(id).priority) continue;
    if (!mac && size % 2) continue;
    const bytes = table.subarray(start, start + Math.min(size, 512));
    const name = (mac ? macRoman : unicode).decode(bytes).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (name) names.set(id, { name, priority });
  }
  return names;
}

function woff2Metadata(buffer, count, compressed) {
  // Collections have a separate directory and no single family for the whole file.
  check(buffer.toString('latin1', 4, 8) !== 'ttcf');
  let cursor = 48, expanded = 0;
  const lastDirectoryByte = buffer.length - compressed;
  function readLength() {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      check(cursor < lastDirectoryByte);
      const byte = buffer[cursor++];
      check(i || byte !== 0x80);
      value = value * 128 + (byte & 127);
      check(value <= 0xffffffff);
      if (!(byte & 128)) return value;
    }
    check(false);
  }
  const tables = new Map();
  for (let i = 0; i < count; i++) {
    check(cursor < lastDirectoryByte);
    const flags = buffer[cursor++];
    const code = flags & 63;
    let tag = metadataTags.get(code);
    if (code === 63) {
      check(cursor + 4 <= lastDirectoryByte);
      tag = buffer.toString('latin1', cursor, cursor + 4);
      cursor += 4;
    }
    const original = readLength();
    const transformed = (flags >>> 6) !== (tag === 'glyf' || tag === 'loca' ? 3 : 0);
    const stored = transformed ? readLength() : original;
    if (tag === 'name' || tag === 'maxp') {
      check(!transformed && !tables.has(tag));
      tables.set(tag, { start: expanded, end: expanded + stored });
    }
    expanded += stored;
    check(expanded <= MAX_WOFF2_STREAM);
  }
  const data = brotliDecompressSync(buffer.subarray(cursor, cursor + compressed), { maxOutputLength: MAX_WOFF2_STREAM });
  check(data.length === expanded);
  const name = tables.get('name'), maxp = tables.get('maxp');
  if (maxp) check(maxp.end - maxp.start >= 6);
  return {
    names: name ? namesFrom(data.subarray(name.start, name.end)) : new Map(),
    glyphCount: maxp ? data.readUInt16BE(maxp.start + 4) : null,
  };
}

function fontPreview(bytes, ext, fileName = '') {
  check(bytes instanceof Uint8Array && bytes.byteLength >= 12);
  if (bytes.byteLength > MAX_FONT) throw new Error(t("글꼴은 16MB까지 미리볼 수 있습니다."));
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = signatures.get(buffer.readUInt32BE(0));
  check(format && (!ext || format === ext.replace(/^\./, '').toLowerCase()));
  const web = format === 'woff' || format === 'woff2';
  const headerSize = web ? (format === 'woff2' ? 48 : 44) : 12;
  check(buffer.length >= headerSize);
  const count = buffer.readUInt16BE(web ? 12 : 4);
  check(count > 0);
  if (web) {
    const expanded = buffer.readUInt32BE(16);
    check(buffer.readUInt32BE(8) === buffer.length && !buffer.readUInt16BE(14) &&
      expanded >= 12 + 16 * count && expanded <= MAX_EXPANDED);
  }
  let names = new Map();
  let glyphCount = null;
  if (format === 'woff2') {
    const compressed = buffer.readUInt32BE(20);
    check(compressed > 0 && headerSize + count * 2 + compressed <= buffer.length);
    try { ({ names, glyphCount } = woff2Metadata(buffer, count, compressed)); }
    catch { /* Preserve the specimen and filename when metadata cannot be read. */ }
  } else {
    const recordSize = web ? 20 : 16;
    const directoryEnd = headerSize + count * recordSize;
    check(directoryEnd <= buffer.length);
    const seen = new Set();
    let expanded = 0;
    for (let record = headerSize; record < directoryEnd; record += recordSize) {
      const tag = buffer.toString('latin1', record, record + 4);
      const start = buffer.readUInt32BE(record + (web ? 4 : 8));
      const storedSize = buffer.readUInt32BE(record + (web ? 8 : 12));
      const rawSize = buffer.readUInt32BE(record + 12);
      expanded += rawSize;
      check(start >= directoryEnd && start + storedSize <= buffer.length && storedSize <= rawSize &&
        expanded <= MAX_EXPANDED && !seen.has(tag));
      seen.add(tag);
      if (tag !== 'name' && tag !== 'maxp') continue;
      check(rawSize <= MAX_FONT);
      let table = buffer.subarray(start, start + storedSize);
      if (storedSize < rawSize) {
        table = inflateSync(table, { maxOutputLength: rawSize });
        check(table.length === rawSize);
      }
      if (tag === 'name') names = namesFrom(table);
      else {
        check(table.length >= 6);
        glyphCount = table.readUInt16BE(4);
      }
    }
  }
  const label = format.toUpperCase();
  const fallback = path.parse(path.basename(fileName)).name || label;
  const family = names.get(16)?.name || names.get(1)?.name || names.get(4)?.name;
  return {
    kind: 'font', format: label, dataUrl: `data:font/${format};base64,${buffer.toString('base64')}`,
    family: family || fallback, familyUnknown: !family,
    subfamily: names.get(17)?.name || names.get(2)?.name || '', glyphCount,
    source: t("{0} 글꼴", label),
  };
}

module.exports = { fontPreview };
