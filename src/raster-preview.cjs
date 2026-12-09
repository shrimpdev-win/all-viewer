const { t } = require('./i18n.cjs');
const { checkPixels, rawResult } = require('./design-preview.cjs');

function parseMask(mask) {
  const unsigned = mask >>> 0;
  if (!unsigned) return { mask: 0, shift: 0, max: 0 };
  const shift = 31 - Math.clz32(unsigned & -unsigned);
  const bits = 32 - Math.clz32(unsigned >>> shift);
  return { mask: unsigned, shift, max: (1 << bits) - 1 };
}

function scaleChannel(value, field) {
  return field.max ? Math.round(((value & field.mask) >>> field.shift) * 255 / field.max) : 0;
}

function dibPixels(bytes, { icon = false, pixelOffset } = {}) {
  if (bytes.length < 40) throw new Error(t("DIB 헤더가 손상되었습니다."));
  const headerSize = bytes.readUInt32LE(0), width = bytes.readInt32LE(4), signedHeight = bytes.readInt32LE(8);
  const height = Math.abs(signedHeight) / (icon ? 2 : 1), depth = bytes.readUInt16LE(14), compression = bytes.readUInt32LE(16);
  checkPixels(width, height);
  const bitfields = compression === 3 && [16, 32].includes(depth);
  if (![1, 4, 8, 16, 24, 32].includes(depth) || (compression !== 0 && !bitfields) || headerSize < 40 || headerSize > bytes.length) throw new Error(t("이 DIB 압축 방식은 Windows 미리보기가 필요합니다."));
  const paletteSize = depth <= 8 ? (bytes.readUInt32LE(32) || 2 ** depth) : 0;
  if (paletteSize > 256) throw new Error(t("잘못된 DIB 색상표입니다."));
  const metaEnd = bitfields && headerSize < 52 ? 52 : headerSize + paletteSize * 4;
  if (metaEnd > bytes.length) throw new Error(t("DIB 픽셀 데이터가 누락되었습니다."));
  const rField = bitfields ? parseMask(bytes.readUInt32LE(40)) : depth === 16 ? parseMask(0x7c00) : null;
  const gField = bitfields ? parseMask(bytes.readUInt32LE(44)) : depth === 16 ? parseMask(0x03e0) : null;
  const bField = bitfields ? parseMask(bytes.readUInt32LE(48)) : depth === 16 ? parseMask(0x001f) : null;
  const aField = bitfields && headerSize >= 56 ? parseMask(bytes.readUInt32LE(52)) : null;
  const start = pixelOffset ?? metaEnd;
  const stride = Math.ceil(width * depth / 32) * 4;
  if (start < metaEnd || start + stride * height > bytes.length) throw new Error(t("DIB 픽셀 데이터가 누락되었습니다."));
  const output = new Uint8Array(width * height * 4);
  const sourceHasAlpha = (depth === 32 && !bitfields) || Boolean(aField?.max);
  let hasAlpha = false;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const row = start + (signedHeight > 0 ? height - 1 - y : y) * stride, target = (y * width + x) * 4;
    if (depth <= 8) {
      const paletteIndex = (bytes[row + Math.floor(x * depth / 8)] >> (8 - depth - ((x * depth) % 8))) & ((1 << depth) - 1);
      if (paletteIndex >= paletteSize) throw new Error(t("잘못된 DIB 색상 인덱스입니다."));
      const index = headerSize + paletteIndex * 4;
      output[target] = bytes[index + 2]; output[target + 1] = bytes[index + 1]; output[target + 2] = bytes[index]; output[target + 3] = 255;
    } else if (depth === 16 || bitfields) {
      const value = depth === 16 ? bytes.readUInt16LE(row + x * 2) : bytes.readUInt32LE(row + x * 4);
      output[target] = scaleChannel(value, rField);
      output[target + 1] = scaleChannel(value, gField);
      output[target + 2] = scaleChannel(value, bField);
      output[target + 3] = aField?.max ? scaleChannel(value, aField) : 255;
    } else {
      const index = row + x * (depth / 8);
      output[target] = bytes[index + 2]; output[target + 1] = bytes[index + 1]; output[target + 2] = bytes[index];
      output[target + 3] = depth === 32 ? bytes[index + 3] : 255;
    }
    if (sourceHasAlpha && output[target + 3] > 0) hasAlpha = true;
  }
  if (sourceHasAlpha && !hasAlpha) for (let i = 3; i < output.length; i += 4) output[i] = 255;
  if (icon && !hasAlpha) {
    const mask = start + stride * height, maskStride = Math.ceil(width / 32) * 4;
    if (mask + maskStride * height <= bytes.length) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const maskRow = signedHeight > 0 ? height - 1 - y : y;
      if ((bytes[mask + maskRow * maskStride + (x >> 3)] >> (7 - (x & 7))) & 1) output[(y * width + x) * 4 + 3] = 0;
    }
  }
  return { width, height, data: output };
}

async function iconPreview(bytes, imageResult, renderRaw = rawResult) {
  if (bytes.length < 6 || bytes.readUInt16LE(0) !== 0 || ![1, 2].includes(bytes.readUInt16LE(2))) throw new Error(t("ICO/CUR 헤더를 읽을 수 없습니다."));
  const count = bytes.readUInt16LE(4);
  if (count < 1 || count > 256 || 6 + count * 16 > bytes.length) throw new Error(t("ICO/CUR 이미지 목록이 손상되었습니다."));
  const entries = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    entries.push({ width: bytes[at] || 256, height: bytes[at + 1] || 256, size: bytes.readUInt32LE(at + 8), offset: bytes.readUInt32LE(at + 12) });
  }
  for (const entry of entries.sort((a, b) => b.width * b.height - a.width * a.height)) {
    if (!entry.size || entry.offset < 6 + count * 16 || entry.offset + entry.size > bytes.length) continue;
    try {
      const image = bytes.subarray(entry.offset, entry.offset + entry.size);
      if (image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return await imageResult(image, t("ICO/CUR 이미지"));
      return await renderRaw(dibPixels(image, { icon: true }), t("ICO/CUR 이미지"));
    } catch { /* Try a smaller image. */ }
  }
  throw new Error(t("ICO/CUR의 이미지 데이터를 읽지 못했습니다."));
}

function tgaPixels(bytes) {
  if (bytes.length < 18) throw new Error(t("TGA 헤더가 손상되었습니다."));
  const type = bytes[2], width = bytes.readUInt16LE(12), height = bytes.readUInt16LE(14), depth = bytes[16];
  checkPixels(width, height);
  if (![1, 2, 3, 9, 10, 11].includes(type) || ![8, 16, 24, 32].includes(depth)) throw new Error(t("지원하지 않는 TGA 형식입니다."));
  const gray = type === 3 || type === 11, mapped = type === 1 || type === 9, rle = type >= 9;
  if (!(mapped || gray ? [8, 16] : [16, 24, 32]).includes(depth)) throw new Error(t("지원하지 않는 TGA 색상 깊이입니다."));
  let position = 18 + bytes[0];
  const paletteStart = bytes.readUInt16LE(3), paletteCount = bytes.readUInt16LE(5), paletteDepth = bytes[7];
  function readColor(bits, grayscale = false) {
    const count = bits / 8;
    if (position + count > bytes.length) throw new Error(t("TGA 이미지 데이터가 누락되었습니다."));
    const at = position; position += count;
    if (grayscale) return [bytes[at], bytes[at], bytes[at], bits === 16 ? bytes[at + 1] : 255];
    if (bits === 16) { const v = bytes.readUInt16LE(at); return [((v >> 10) & 31) * 255 / 31, ((v >> 5) & 31) * 255 / 31, (v & 31) * 255 / 31, (bytes[17] & 15) ? ((v & 0x8000) ? 255 : 0) : 255]; }
    return [bytes[at + 2], bytes[at + 1], bytes[at], bits === 32 && (bytes[17] & 15) ? bytes[at + 3] : 255];
  }
  const palette = [];
  if (mapped) {
    if (bytes[1] !== 1 || ![16, 24, 32].includes(paletteDepth)) throw new Error(t("TGA 색상표를 읽지 못했습니다."));
    for (let i = 0; i < paletteCount; i++) palette[paletteStart + i] = readColor(paletteDepth);
  } else if (bytes[1]) position += paletteCount * Math.ceil(paletteDepth / 8);
  const output = new Uint8Array(width * height * 4);
  let pixel = 0;
  function readPixel() {
    if (!mapped) return readColor(depth, gray);
    if (position + depth / 8 > bytes.length) throw new Error(t("TGA 인덱스가 누락되었습니다."));
    const index = depth === 8 ? bytes[position++] : bytes.readUInt16LE(position); if (depth !== 8) position += 2;
    if (!palette[index]) throw new Error(t("잘못된 TGA 색상 인덱스입니다."));
    return palette[index];
  }
  function write(color) {
    if (pixel >= width * height) throw new Error(t("잘못된 TGA 패킷 길이입니다."));
    let x = pixel % width, y = Math.floor(pixel / width); pixel++;
    if (!(bytes[17] & 32)) y = height - 1 - y;
    if (bytes[17] & 16) x = width - 1 - x;
    output.set(color, (y * width + x) * 4);
  }
  while (pixel < width * height) {
    if (rle) {
      if (position >= bytes.length) throw new Error(t("TGA 패킷이 누락되었습니다."));
      const packet = bytes[position++], length = (packet & 127) + 1;
      if (packet & 128) { const color = readPixel(); for (let i = 0; i < length; i++) write(color); }
      else for (let i = 0; i < length; i++) write(readPixel());
    } else write(readPixel());
  }
  return { width, height, data: output };
}

module.exports = { dibPixels, iconPreview, tgaPixels };
