const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { crc32, inflateSync } = require('node:zlib');
const { openPreviewZip } = require('./epub-preview.cjs');
const sharp = require('sharp');
const { t } = require('./i18n.cjs');

const MiB = 1024 * 1024;
const MAX_FILE = 64 * MiB;
const MAX_IMAGE = 32 * MiB;
const MAX_TIPS = 16;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngDepths = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);
const pngChannels = [1, 0, 3, 1, 2, 0, 4];
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function boundedBuffer(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_FILE) return null;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function pngCandidate(bytes, start, minDim, maxDim, budget) {
  if (start + 33 > bytes.length || bytes.readUInt32BE(start + 8) !== 13 ||
      bytes.toString('latin1', start + 12, start + 16) !== 'IHDR') return null;
  const w = bytes.readUInt32BE(start + 16), h = bytes.readUInt32BE(start + 20);
  const depth = bytes[start + 24], color = bytes[start + 25], interlace = bytes[start + 28];
  if (Math.min(w, h) < minDim || Math.max(w, h) > maxDim || !w || !h ||
      !pngDepths.get(color)?.includes(depth) || bytes.readUInt16BE(start + 26) || interlace > 1) return null;
  const passes = [];
  let inflated = 0;
  for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
    const columns = Math.ceil((w - x) / dx), rows = Math.ceil((h - y) / dy);
    if (columns <= 0 || rows <= 0) continue;
    const stride = 1 + Math.ceil(columns * depth * pngChannels[color] / 8);
    inflated += stride * rows;
    passes.push({ stride, rows });
  }
  if (inflated > MAX_IMAGE) return null;
  let pos = start + 8, palette = false, endedData = false;
  const parts = [];
  for (let chunks = 0; chunks < 8192 && pos + 12 <= bytes.length; chunks++) {
    const size = bytes.readUInt32BE(pos), end = pos + 12 + size;
    if (end > bytes.length || end - start > MAX_IMAGE) return null;
    budget.left -= size + 12;
    if (budget.left < 0 || crc32(bytes.subarray(pos + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return null;
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    if (type === 'IHDR' && chunks !== 0) return null;
    if (type === 'PLTE') {
      if (parts.length || palette || size < 3 || size > 768 || size % 3) return null;
      palette = true;
    }
    if (type === 'IDAT') {
      if (endedData || (color === 3 && !palette)) return null;
      parts.push(bytes.subarray(pos + 8, end - 4));
    } else if (parts.length) {
      endedData = true;
    }
    if (type === 'IEND') {
      if (!parts.length || size || (budget.left -= inflated) < 0) return null;
      try {
        const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: inflated });
        if (raw.length !== inflated) return null;
        let row = 0;
        for (const pass of passes) {
          for (let i = 0; i < pass.rows; i++, row += pass.stride) if (raw[row] > 4) return null;
        }
      } catch { return null; }
      return { image: bytes.subarray(start, end), area: w * h };
    }
    pos = end;
  }
  return null;
}

function extractValidatedPng(buffer, { minDim = 16, maxDim = 8192, preferLargest = true } = {}) {
  const bytes = boundedBuffer(buffer);
  if (!bytes) return null;
  const budget = { left: 2 * MAX_FILE };
  let best = null;
  for (let at = 0; budget.left > 0 && (at = bytes.indexOf(PNG, at)) !== -1;) {
    const candidate = pngCandidate(bytes, at, minDim, maxDim, budget);
    if (candidate && !preferLargest) return candidate.image;
    if (candidate && (!best || candidate.area > best.area)) best = candidate;
    at += candidate?.image.length || PNG.length;
  }
  return best?.image ?? null;
}

function embeddedPreview(bytes, accepted, source, imageResult) {
  if (!bytes || !accepted) return null;
  const png = extractValidatedPng(bytes);
  return png ? imageResult(png, source) : null;
}

function affinityPreview(buffer, ext, imageResult) {
  const bytes = boundedBuffer(buffer);
  return embeddedPreview(bytes, bytes?.subarray(0, 4).equals(Buffer.from([0, 255, 75, 65])),
    t("Affinity 미리보기"), imageResult);
}

function mdpPreview(buffer, imageResult) {
  const bytes = boundedBuffer(buffer);
  return embeddedPreview(bytes, bytes?.toString('latin1', 0, 7) === 'mdipack', t("MediBang / FireAlpaca 미리보기"), imageResult);
}

function saiPreview(buffer, ext, imageResult) {
  const bytes = boundedBuffer(buffer);
  if (!bytes) return null;
  const header = bytes.toString('latin1', 0, 16);
  if (header === 'SAI-CANVAS-TYPE0') {
    return embeddedPreview(bytes, true, t("SAI 내장 미리보기"), imageResult);
  }
  // V1 uses encrypted pages. A SAI2 container can also have the .sai extension.
  if (ext === 'sai' && !header.startsWith('SAI-CANVAS-TYPE')) {
    return { kind: 'unavailable', reason: t('SAI 1 파일은 Windows 썸네일이나 같은 이름의 PNG로 미리볼 수 있습니다.') };
  }
  return null;
}

// Inspect the directory first so a full-resolution canvas never displaces a QuickLook thumbnail.
function zipPictures(buffer, brushSet) {
  const bytes = boundedBuffer(buffer);
  if (!bytes || bytes.length < 22) return { total: 0, pictures: [] };
  const archive = openPreviewZip(bytes);
  const candidates = new Map();
  for (const name of archive.entries.keys()) {
    if (brushSet) {
      const match = /^(?:(.*)\/)?(QuickLook\/Thumbnail\.png|Shape\.png)$/i.exec(name);
      if (match) {
        const key = (match[1] || '').toLowerCase();
        if (!candidates.has(key) || /^quicklook/i.test(match[2])) candidates.set(key, name);
      }
    } else if (/\.(png|jpe?g)$/i.test(name)) candidates.set(name, name);
  }
  const names = [...candidates.values()];
  if (!brushSet) names.sort((a, b) => Number(/^QuickLook\/Thumbnail\.png$/i.test(b)) - Number(/^QuickLook\/Thumbnail\.png$/i.test(a)));
  function* pictures() {
    for (const name of names.slice(0, MAX_TIPS)) {
      const data = archive.read(name, MAX_IMAGE);
      if (data && (data.subarray(0, 8).equals(PNG) || data.subarray(0, 3).equals(Buffer.from([255, 216, 255])))) yield data;
    }
  }
  return { total: names.length, pictures: pictures() };
}

async function procreatePreview(buffer, imageResult) {
  for (const picture of zipPictures(buffer, false).pictures) {
    try { return await imageResult(picture, t("Procreate 썸네일")); } catch { /* Try the next embedded raster. */ }
  }
  return null;
}

async function tile(input) {
  return input.flatten({ background: 'white' }).resize(160, 160, { fit: 'contain', background: 'white' }).png().toBuffer();
}

async function contactSheet(tiles) {
  if (tiles.length === 1) return tiles[0];
  const columns = Math.ceil(Math.sqrt(tiles.length));
  const scale = 168;
  return sharp({ create: { width: columns * scale, height: columns * scale, channels: 3, background: '#eeeef0' } })
    .composite(tiles.map((input, i) => ({ input, left: 4 + i % columns * scale, top: 4 + Math.floor(i / columns) * scale })))
    .png().toBuffer();
}

async function brushSheet(tiles, totalBrushes, source, fullLabel, imageResult) {
  if (!tiles.length) return null;
  const label = totalBrushes > tiles.length ? t("{0} · {1}종 중 {2}종 표시", source, totalBrushes, tiles.length) : fullLabel;
  return { ...await imageResult(await contactSheet(tiles), label), totalBrushes, shownBrushes: tiles.length };
}

async function brushsetPreview(buffer, imageResult) {
  const tiles = [];
  const { total, pictures } = zipPictures(buffer, true);
  for (const picture of pictures) {
    try { tiles.push(await tile(sharp(picture, { limitInputPixels: 16 * MiB }))); } catch { /* Skip unreadable tips. */ }
  }
  return brushSheet(tiles, total, t("Procreate 브러시 세트"), t("Procreate 브러시 세트 · {0}종", total), imageResult);
}

function sqlName(name) { return '"' + name.replaceAll('"', '""') + '"'; }

function sqliteThumbnail(filePath) {
  const { DatabaseSync } = require('node:sqlite');
  const uri = pathToFileURL(filePath);
  uri.search = 'immutable=1';
  const db = new DatabaseSync(uri.href, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND lower(name) IN ('variant','node','materialfile','material','thumbnail') LIMIT 12").all();
    let scanned = 0;
    for (const { name } of tables) {
      const columns = db.prepare('SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden=0 LIMIT 128').all(name);
      for (const column of columns) {
        if (!/blob/i.test(column.type) && !/thumbnail|filedata|materialdata|imagedata/i.test(column.name)) continue;
        const key = sqlName(column.name);
        // Keep the row limit inside the subquery. OFFSET 0 prevents predicate
        // pushdown, so even a column with no candidate BLOBs has bounded work.
        const rows = db.prepare(`SELECT data FROM (SELECT ${key} AS data FROM ${sqlName(name)} NOT INDEXED LIMIT 64 OFFSET 0)
          WHERE typeof(data)='blob' AND length(data) BETWEEN 33 AND ${MAX_IMAGE}`);
        for (const { data } of rows.iterate()) {
          scanned += data.length;
          if (scanned > MAX_FILE) return null;
          const png = extractValidatedPng(data);
          if (png) return png;
        }
      }
    }
  } finally { db.close(); }
  return null;
}

async function sutPreview(filePath, imageResult) {
  const file = await fs.open(filePath, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_FILE || stat.size < 33) return null;
    let png;
    try { png = sqliteThumbnail(filePath); } catch { /* Some SUT containers have only an embedded raster. */ }
    if (!png) {
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      png = extractValidatedPng(bytes);
    }
    return png ? imageResult(png, t("CLIP STUDIO 브러시")) : null;
  } finally { await file.close(); }
}

// Both ABR families store the same bitmap after their respective record headers.
function* sampledBitmaps(bytes) {
  if (bytes.length < 4) return;
  const version = bytes.readUInt16BE(0), minorOrCount = bytes.readUInt16BE(2);
  let pos = 4;
  if (version === 1 || version === 2) {
    for (let i = 0; i < minorOrCount && pos + 6 <= bytes.length; i++) {
      const type = bytes.readUInt16BE(pos), size = bytes.readUInt32BE(pos + 2);
      const start = pos + 6, end = start + size;
      if (end > bytes.length) return;
      if (type === 2 && size >= 15) {
        const nameSize = version === 2 ? 4 + bytes.readUInt32BE(start + 6) * 2 : 0;
        if (15 + nameSize <= size) yield bytes.subarray(start + 15 + nameSize, end);
      }
      pos = end;
    }
    return;
  }
  if (version < 6 || ![1, 2].includes(minorOrCount)) return;
  let records = 0;
  while (pos + 12 <= bytes.length && ++records <= 65536) {
    if (bytes.toString('latin1', pos, pos + 4) !== '8BIM') return;
    const tag = bytes.toString('latin1', pos + 4, pos + 8);
    const size = bytes.readUInt32BE(pos + 8);
    const end = pos + 12 + size;
    if (end > bytes.length) return;
    if (tag === 'samp') {
      for (let tip = pos + 12; tip + 4 <= end && ++records <= 65536;) {
        const length = bytes.readUInt32BE(tip), start = tip + 4;
        if (start + length > end) return;
        const header = 1 + bytes[start] + (minorOrCount === 1 ? 10 : 264);
        if (header < length) yield bytes.subarray(start + header, start + length);
        tip = start + Math.ceil(length / 4) * 4;
      }
    }
    pos = end + (4 - size % 4) % 4;
  }
}

function unpackRows(bytes, width, height, stride) {
  let input = 2 * height;
  if (input > bytes.length) return null;
  const rowBytes = width * stride;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const end = input + bytes.readUInt16BE(2 * y);
    if (end > bytes.length) return null;
    let out = y * rowBytes;
    const limit = out + rowBytes;
    while (input < end) {
      const control = bytes.readInt8(input++);
      if (control === -128) continue;
      const size = 1 + Math.abs(control);
      if (out + size > limit) return null;
      if (control < 0) {
        if (input === end) return null;
        raw.fill(bytes[input++], out, out + size);
      } else {
        if (input + size > end) return null;
        bytes.copy(raw, out, input, input + size);
        input += size;
      }
      out += size;
    }
    if (out !== limit) return null;
  }
  return raw;
}

function tipGeometry(record) {
  if (record.length < 19) return null;
  const height = record.readInt32BE(8) - record.readInt32BE(0);
  const width = record.readInt32BE(12) - record.readInt32BE(4);
  const depth = record.readUInt16BE(16), compression = record[18];
  if (height <= 0 || width <= 0 || Math.max(width, height) > 8192 || width * height > 8 * MiB ||
      ![8, 16].includes(depth) || compression > 1) return null;
  const stride = depth / 8;
  const minimum = compression ? height * (2 + 2 * Math.ceil(width * stride / 128)) : width * height * stride;
  return minimum <= record.length - 19 ? { width, height, stride, compression } : null;
}

function decodeTip(record, { width, height, stride, compression }) {
  const data = record.subarray(19);
  const raw = compression ? unpackRows(data, width, height, stride) : data;
  if (!raw) return null;
  const gray = Buffer.alloc(width * height);
  if (stride === 1) {
    for (let i = 0; i < gray.length; i++) gray[i] = 255 - raw[i];
  } else {
    // Photoshop commonly represents full opacity as 32768, some exporters use 65535.
    let range = 32768;
    for (let i = 0; i < gray.length; i++) {
      if (raw.readUInt16BE(i * 2) > range) { range = 65535; break; }
    }
    for (let i = 0; i < gray.length; i++) gray[i] = 255 - Math.round(raw.readUInt16BE(i * 2) * 255 / range);
  }
  return sharp(gray, { raw: { width, height, channels: 1 } });
}

async function abrPreview(buffer, imageResult) {
  const bytes = boundedBuffer(buffer);
  if (!bytes) return null;
  const tiles = [];
  let total = 0, decoded = 0;
  for (const record of sampledBitmaps(bytes)) {
    const geometry = tipGeometry(record);
    if (!geometry) continue;
    total++;
    if (tiles.length < MAX_TIPS) {
      decoded += geometry.width * geometry.height * geometry.stride;
      if (decoded > 128 * MiB) continue;
      const input = decodeTip(record, geometry);
      if (!input) continue;
      tiles.push(await tile(input));
    }
  }
  return brushSheet(tiles, total, t("Photoshop 브러시"), t("Photoshop 브러시 · {0}종", total), imageResult);
}

module.exports = { procreatePreview, brushsetPreview, sutPreview, abrPreview, affinityPreview, mdpPreview, saiPreview, extractValidatedPng };
