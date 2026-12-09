const sharp = require('sharp');
const { t } = require('./i18n.cjs');
const { readPreviewFile } = require('./subculture-preview.cjs');

const MiB = 1024 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');
const PKG_COOKED = 0x200;
const PKG_FILTER_EDITOR_ONLY = 0x80000000;

// FString uses a signed character count, including its terminating null.
function afterString(data, int, at, limit) {
  if (at < 0 || at + 4 > limit) return -1;
  const count = int(at);
  const length = count < 0 ? -count * 2 : count;
  const end = at + 4 + length;
  if (length > 65536 || end > limit || (length && data[end - 1] !== 0) ||
      (count < 0 && data[end - 2] !== 0)) return -1;
  return end;
}

function summary(data, int) {
  const legacy = int(4);
  if (legacy > -2 || legacy < -9) return null;
  let pos = legacy === -4 ? 8 : 12;
  const ue4 = int(pos);
  pos += 4;
  const ue5 = legacy <= -8 ? int(pos) : 0;
  if (legacy <= -8) pos += 4;
  pos += 4; // Licensee version.
  // Newer UE5 summaries place the saved hash and header size before custom versions.
  let headerSize;
  if (ue5 >= 1016) {
    pos += 20;
    headerSize = int(pos);
    pos += 4;
  }
  const customCount = int(pos);
  // The optimized custom version container consists of GUID/int32 pairs.
  if (customCount < 0 || customCount > 16384 || (customCount > 0 && legacy > -6)) return null;
  pos += 4 + customCount * 20;
  if (headerSize === undefined) {
    headerSize = int(pos);
    pos += 4;
  }
  if (headerSize <= pos || headerSize > data.length) return null;
  pos = afterString(data, int, pos, headerSize);
  if (pos < 0 || pos + 12 > headerSize) return null;
  const flags = int(pos);
  if (flags & PKG_COOKED) return { cooked: true };
  pos += 12; // Flags and name map.
  if (ue5 >= 1008) pos += 8; // Soft object path list.
  if (!(flags & PKG_FILTER_EDITOR_ONLY) && ue4 >= 516) {
    pos = afterString(data, int, pos, headerSize);
    if (pos < 0) return null;
  }
  if (ue4 >= 459) pos += 8; // Gatherable text data.
  pos += 16; // Export and import maps.
  if (ue5 >= 1015) pos += 16; // Cell export and import maps.
  if (ue5 >= 1014) pos += 4; // Package metadata.
  pos += 4; // Depends offset.
  if (ue4 >= 384) pos += 8; // Soft package references.
  if (ue4 >= 510) pos += 4; // Searchable names.
  return pos + 4 <= headerSize ? { table: int(pos) } : null;
}

async function unrealAssetPreview(filePath, imageResult, rawResult) {
  const data = await readPreviewFile(filePath, 64 * MiB);
  if (data.length < 16) return null;
  const magic = data.readUInt32LE(0);
  if (![0x9e2a83c1, 0xc1832a9e].includes(magic)) return null;
  const int = magic === 0x9e2a83c1 ? data.readInt32LE.bind(data) : data.readInt32BE.bind(data);
  let info;
  try { info = summary(data, int); } catch { /* An unfamiliar summary can still contain a thumbnail. */ }
  if (info?.cooked) return null;
  const source = t("Unreal 에셋 내장 썸네일");
  let decodeAttempts = 0;
  async function thumbnail(at, minDimension, allowRaw) {
    if (at < 4 || at + 12 > data.length) return null;
    const width = int(at), height = Math.abs(int(at + 4)), length = int(at + 8);
    if (width < minDimension || height < minDimension || width > 2048 || height > 2048 ||
        length < 1 || length > 16 * MiB || length > data.length - at - 12) return null;
    const bytes = data.subarray(at + 12, at + 12 + length);
    if (bytes.subarray(0, 8).equals(PNG) || bytes.subarray(0, 3).equals(JPEG)) {
      if (++decodeAttempts > 32) return null;
      try {
        const meta = await sharp(bytes, { limitInputPixels: 2048 ** 2 }).metadata();
        if (meta.width === width && meta.height === height) return await imageResult(bytes, source);
      } catch { /* Ignore malformed encoded images. */ }
      return null;
    }
    if (!allowRaw || length !== width * height * 4) return null;
    const rgba = Buffer.from(bytes);
    for (let i = 0; i < rgba.length; i += 4) {
      const blue = rgba[i];
      rgba[i] = rgba[i + 2];
      rgba[i + 2] = blue;
    }
    return rawResult({ width, height, channels: 4, data: rgba }, source);
  }
  const table = info?.table;
  if (table >= 12 && table <= data.length - 4) {
    const count = int(table);
    let cursor = table + 4;
    for (let i = 0; count <= 4096 && i < count && decodeAttempts < 32; i++) {
      cursor = afterString(data, int, cursor, data.length); // Object class.
      if (cursor < 0) break;
      cursor = afterString(data, int, cursor, data.length); // Object path without package name.
      if (cursor < 0 || cursor + 4 > data.length) break;
      const result = await thumbnail(int(cursor), 1, true);
      if (result) return result;
      cursor += 4;
    }
  }
  const tail = Math.max(16, data.length - 4 * MiB);
  for (const signature of [PNG, JPEG]) {
    let at = tail;
    while ((at = data.indexOf(signature, at)) !== -1 && decodeAttempts < 32) {
      const result = await thumbnail(at - 12, 16, false);
      if (result) return result;
      at += signature.length;
    }
  }
  return null;
}

module.exports = { unrealAssetPreview };
