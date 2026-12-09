'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { t } = require('./i18n.cjs');
const { rawResult: defaultRawResult } = require('./design-preview.cjs');

const MAX_FILE = 64 * 1024 * 1024;
const MAX_PIXELS = 32 * 1024 * 1024;
const MAX_HEADER = 1024 * 1024;

function check(valid) {
  if (!valid) throw new Error(t('잘못된 파일 구조입니다.'));
}

function checkSize(width, height) {
  if (!(width > 0 && height > 0 && width * height <= MAX_PIXELS)) {
    throw new Error(t('이미지 해상도가 처리 범위를 넘습니다.'));
  }
}

function unsupported(label, width, height) {
  throw new Error(t('지원하지 않는 텍스처 형식입니다 · {0} ({1}×{2})', label, width, height));
}

function slice(buffer, start, length) {
  check(Number.isSafeInteger(start) && start >= 0 && length >= 0 && start + length <= buffer.length);
  return buffer.subarray(start, start + length);
}

async function readFile(filePath) {
  const file = await fs.open(filePath, 'r');
  try {
    const { size } = await file.stat();
    if (size > MAX_FILE) throw new Error(t('텍스처 파일이 64MB를 초과합니다.'));
    const data = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(data, offset, size - offset, offset);
      check(bytesRead);
      offset += bytesRead;
    }
    return data;
  } finally { await file.close(); }
}

function rgb565(color, palette, offset) {
  const r = color >>> 11, g = (color >>> 5) & 63, b = color & 31;
  palette[offset] = (r << 3) | (r >>> 2);
  palette[offset + 1] = (g << 2) | (g >>> 4);
  palette[offset + 2] = (b << 3) | (b >>> 2);
  palette[offset + 3] = 255;
}

function colorBlock(bytes, start, format, palette, tile) {
  const a = bytes.readUInt16LE(start), b = bytes.readUInt16LE(start + 2);
  rgb565(a, palette, 0);
  rgb565(b, palette, 4);
  const threeColors = format.startsWith('BC1') && a <= b;
  for (let c = 0; c < 3; c++) {
    const x = palette[c], y = palette[c + 4];
    palette[8 + c] = threeColors ? (x + y) / 2 : (2 * x + y) / 3;
    palette[12 + c] = threeColors ? 0 : (x + 2 * y) / 3;
  }
  palette[11] = 255;
  palette[15] = threeColors && format !== 'BC1 RGB' ? 0 : 255;
  let codes = bytes.readUInt32LE(start + 4);
  for (let p = 0; p < 64; p += 4) {
    const index = (codes & 3) * 4;
    for (let c = 0; c < 4; c++) tile[p + c] = palette[index + c];
    codes >>>= 2;
  }
}

function scalarBlock(bytes, start, signed, palette, tile, channel) {
  const a = signed ? Math.max(-127, bytes.readInt8(start)) : bytes[start];
  const b = signed ? Math.max(-127, bytes.readInt8(start + 1)) : bytes[start + 1];
  const denominator = a > b ? 7 : 5;
  palette[0] = a;
  palette[1] = b;
  for (let n = 1; n < denominator; n++) palette[n + 1] = (a * (denominator - n) + b * n) / denominator;
  if (denominator === 5) {
    palette[6] = signed ? -127 : 0;
    palette[7] = signed ? 127 : 255;
  }
  for (let half = 0; half < 2; half++) {
    let codes = bytes.readUIntLE(start + 2 + half * 3, 3);
    for (let i = 0; i < 8; i++) {
      const value = palette[codes & 7];
      tile[(half * 8 + i) * 4 + channel] = signed ? Math.round((value / 127 + 1) * 127.5) : value;
      codes >>>= 3;
    }
  }
}

// BPTC bit layouts and partition masks follow the Khronos Data Format specification,
// chapter 20. Each pair of bits selects one texel's subset, in raster order.
// Each set anchor bit marks an index with an implicit zero most-significant bit.
const partition2 = [
  0x50505050, 0x40404040, 0x54545454, 0x54505040, 0x50404000, 0x55545450, 0x55545040, 0x54504000,
  0x50400000, 0x55555450, 0x55544000, 0x54400000, 0x55555440, 0x55550000, 0x55555500, 0x55000000,
  0x55150100, 0x00004054, 0x15010000, 0x00405054, 0x00004050, 0x15050100, 0x05010000, 0x40505054,
  0x00404050, 0x05010100, 0x14141414, 0x05141450, 0x01155440, 0x00555500, 0x15014054, 0x05414150,
  0x44444444, 0x55005500, 0x11441144, 0x05055050, 0x05500550, 0x11114444, 0x41144114, 0x44111144,
  0x15055054, 0x01055040, 0x05041050, 0x05455150, 0x14414114, 0x50050550, 0x41411414, 0x00141400,
  0x00041504, 0x00105410, 0x10541000, 0x04150400, 0x50410514, 0x41051450, 0x05415014, 0x14054150,
  0x41050514, 0x41505014, 0x40011554, 0x54150140, 0x50505500, 0x00555050, 0x15151010, 0x54540404,
];
const anchors2 = [
  0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001,
  0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x8001,
  0x8001, 0x0005, 0x0101, 0x0005, 0x0005, 0x0101, 0x0101, 0x8001,
  0x0005, 0x0101, 0x0005, 0x0005, 0x0101, 0x0101, 0x0005, 0x0005,
  0x8001, 0x8001, 0x0041, 0x0101, 0x0005, 0x0101, 0x8001, 0x8001,
  0x0005, 0x0101, 0x0005, 0x0005, 0x0005, 0x8001, 0x8001, 0x0041,
  0x0041, 0x0005, 0x0041, 0x0101, 0x8001, 0x8001, 0x0005, 0x0005,
  0x8001, 0x8001, 0x8001, 0x8001, 0x8001, 0x0005, 0x0005, 0x8001,
];
const partition3 = [
  0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050,
  0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250,
  0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500,
  0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200,
  0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50,
  0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600,
  0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000,
  0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254,
];
const anchors3 = [
  0x8009, 0x0109, 0x8101, 0x8009, 0x8101, 0x8009, 0x8009, 0x8101,
  0x8101, 0x8101, 0x8041, 0x8041, 0x8041, 0x8021, 0x8009, 0x0109,
  0x8009, 0x0109, 0x8101, 0x8009, 0x8009, 0x0109, 0x8041, 0x0501,
  0x0029, 0x8101, 0x0141, 0x0441, 0x8101, 0x8021, 0x8401, 0x8101,
  0x8101, 0x8009, 0x8009, 0x0421, 0x0441, 0x0501, 0x0301, 0x8401,
  0x8041, 0x8009, 0x8101, 0x8021, 0x8009, 0x8041, 0x8041, 0x8101,
  0x8009, 0x8009, 0x8021, 0x8021, 0x8021, 0x8101, 0x8021, 0x8401,
  0x8021, 0x8401, 0x8101, 0xa001, 0x8009, 0x9001, 0x8009, 0x0109,
];

const weights = [[], [], [0, 21, 43, 64], [0, 9, 18, 27, 37, 46, 55, 64],
  [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64]];

class BptcBlock {
  constructor(bytes) {
    this.bytes = bytes;
    this.endpoints = new Int32Array(24);
    this.primary = new Uint8Array(16);
    this.secondary = new Uint8Array(16);
  }

  begin(offset) {
    this.offset = offset;
    this.bit = 0;
    this.endpoints.fill(0);
  }

  read(count) {
    const shift = this.bit & 7;
    const byte = this.offset + (this.bit >>> 3);
    this.bit += count;
    check(this.bit <= 128);
    let value = this.bytes[byte];
    if (shift + count > 8) value |= this.bytes[byte + 1] << 8;
    if (shift + count > 16) value |= this.bytes[byte + 2] << 16;
    return (value >>> shift) & ((1 << count) - 1);
  }

  indices(count, anchors, target) {
    for (let p = 0; p < 16; p++) target[p] = weights[count][this.read(count - ((anchors >>> p) & 1))];
  }
}

// Subsets, partition bits, RGB bits, alpha bits, primary and secondary index widths.
const bc7Modes = [
  [3, 4, 4, 0, 3, 0], [2, 6, 6, 0, 3, 0], [3, 6, 5, 0, 2, 0], [2, 6, 7, 0, 2, 0],
  [1, 0, 5, 6, 2, 3], [1, 0, 7, 8, 2, 2], [1, 0, 7, 7, 4, 0], [2, 6, 5, 5, 2, 0],
];

function interpolate(a, b, weight) {
  return ((64 - weight) * a + weight * b + 32) >> 6;
}

function bc7Block(block, tile) {
  let mode = 0;
  while (mode < 8 && !block.read(1)) mode++;
  if (mode === 8) return tile.fill(0);
  const [subsets, partitionBits, rgbBits, alphaBits, primaryBits, secondaryBits] = bc7Modes[mode];
  const partition = partitionBits ? block.read(partitionBits) : 0;
  const mask = subsets === 3 ? partition3[partition] : subsets === 2 ? partition2[partition] : 0;
  const anchors = subsets === 3 ? anchors3[partition] : subsets === 2 ? anchors2[partition] : 1;
  const rotation = secondaryBits ? block.read(2) : 0;
  const swapIndices = mode === 4 && block.read(1);
  const endpoints = block.endpoints;
  const count = subsets * 2;
  for (let c = 0; c < 4; c++) {
    const bits = c === 3 ? alphaBits : rgbBits;
    if (bits) for (let e = 0; e < count; e++) endpoints[e * 4 + c] = block.read(bits);
  }
  const hasPbit = mode === 0 || mode === 1 || mode === 3 || mode === 6 || mode === 7;
  let pbit = 0;
  for (let e = 0; e < count; e++) {
    if (hasPbit && (mode !== 1 || !(e & 1))) pbit = block.read(1);
    for (let c = 0; c < 4; c++) {
      const i = e * 4 + c;
      if (c === 3 && !alphaBits) {
        endpoints[i] = 255;
        continue;
      }
      const bits = (c === 3 ? alphaBits : rgbBits) + Number(hasPbit);
      const code = hasPbit ? endpoints[i] * 2 + pbit : endpoints[i];
      const high = code << (8 - bits);
      endpoints[i] = high | (high >>> bits);
    }
  }
  block.indices(primaryBits, anchors, block.primary);
  if (secondaryBits) block.indices(secondaryBits, 1, block.secondary);
  for (let p = 0; p < 16; p++) {
    const e = ((mask >>> (p * 2)) & 3) * 8;
    const primary = block.primary[p], secondary = secondaryBits ? block.secondary[p] : primary;
    for (let c = 0; c < 4; c++) {
      const weight = (c === 3) !== Boolean(swapIndices) ? secondary : primary;
      tile[p * 4 + c] = interpolate(endpoints[e + c], endpoints[e + 4 + c], weight);
    }
    if (rotation) {
      const alpha = p * 4 + 3, color = p * 4 + rotation - 1;
      const saved = tile[color];
      tile[color] = tile[alpha];
      tile[alpha] = saved;
    }
  }
}

// BC6H stores parts of multiple endpoints interleaved. These fields describe
// successive on-wire bits as channel, endpoint and destination bit range.
// Compile the standard's layout once, including descending destination ranges.
const bc6Layouts = {
  0: 'g2[4] b2[4] b3[4] r0[0..9] g0[0..9] b0[0..9] r1[0..4] g3[4] g2[0..3] g1[0..4] b3[0] g3[0..3] b1[0..4] b3[1] b2[0..3] r2[0..4] b3[2] r3[0..4] b3[3]',
  1: 'g2[5] g3[4..5] r0[0..6] b3[0..1] b2[4] g0[0..6] b2[5] b3[2] g2[4] b0[0..6] b3[3] b3[5..4] r1[0..5] g2[0..3] g1[0..5] g3[0..3] b1[0..5] b2[0..3] r2[0..5] r3[0..5]',
  2: 'r0[0..9] g0[0..9] b0[0..9] r1[0..4] r0[10] g2[0..3] g1[0..3] g0[10] b3[0] g3[0..3] b1[0..3] b0[10] b3[1] b2[0..3] r2[0..4] b3[2] r3[0..4] b3[3]',
  6: 'r0[0..9] g0[0..9] b0[0..9] r1[0..3] r0[10] g3[4] g2[0..3] g1[0..4] g0[10] g3[0..3] b1[0..3] b0[10] b3[1] b2[0..3] r2[0..3] b3[0] b3[2] r3[0..3] g2[4] b3[3]',
  10: 'r0[0..9] g0[0..9] b0[0..9] r1[0..3] r0[10] b2[4] g2[0..3] g1[0..3] g0[10] b3[0] g3[0..3] b1[0..4] b0[10] b2[0..3] r2[0..3] b3[1..2] r3[0..3] b3[4..3]',
  14: 'r0[0..8] b2[4] g0[0..8] g2[4] b0[0..8] b3[4] r1[0..4] g3[4] g2[0..3] g1[0..4] b3[0] g3[0..3] b1[0..4] b3[1] b2[0..3] r2[0..4] b3[2] r3[0..4] b3[3]',
  18: 'r0[0..7] g3[4] b2[4] g0[0..7] b3[2] g2[4] b0[0..7] b3[3..4] r1[0..5] g2[0..3] g1[0..4] b3[0] g3[0..3] b1[0..4] b3[1] b2[0..3] r2[0..5] r3[0..5]',
  22: 'r0[0..7] b3[0] b2[4] g0[0..7] g2[5..4] b0[0..7] g3[5] b3[4] r1[0..4] g3[4] g2[0..3] g1[0..5] g3[0..3] b1[0..4] b3[1] b2[0..3] r2[0..4] b3[2] r3[0..4] b3[3]',
  26: 'r0[0..7] b3[1] b2[4] g0[0..7] b2[5] g2[4] b0[0..7] b3[5..4] r1[0..4] g3[4] g2[0..3] g1[0..4] b3[0] g3[0..3] b1[0..5] b2[0..3] r2[0..4] b3[2] r3[0..4] b3[3]',
  30: 'r0[0..5] g3[4] b3[0..1] b2[4] g0[0..5] g2[5] b2[5] b3[2] g2[4] b0[0..5] g3[5] b3[3] b3[5..4] r1[0..5] g2[0..3] g1[0..5] g3[0..3] b1[0..5] b2[0..3] r2[0..5] r3[0..5]',
  3: 'r0[0..9] g0[0..9] b0[0..9] r1[0..9] g1[0..9] b1[0..9]',
  7: 'r0[0..9] g0[0..9] b0[0..9] r1[0..8] r0[10] g1[0..8] g0[10] b1[0..8] b0[10]',
  11: 'r0[0..9] g0[0..9] b0[0..9] r1[0..7] r0[11..10] g1[0..7] g0[11..10] b1[0..7] b0[11..10]',
  15: 'r0[0..9] g0[0..9] b0[0..9] r1[0..3] r0[15..10] g1[0..3] g0[15..10] b1[0..3] b0[15..10]',
};

const bc6Modes = {};
for (const [mode, layout] of Object.entries(bc6Layouts)) {
  const widths = new Uint8Array(12);
  const fields = layout.split(' ').map(field => {
    const [, color, endpoint, first, last = first] = /^([rgb])(\d)\[(\d+)(?:\.\.(\d+))?\]$/.exec(field);
    const index = Number(endpoint) * 3 + 'rgb'.indexOf(color);
    widths[index] = Math.max(widths[index], Math.max(+first, +last) + 1);
    return { index, bits: Math.abs(last - first) + 1, shift: Math.min(+first, +last), reverse: +last < +first };
  });
  bc6Modes[mode] = { fields, widths };
}

function signExtend(value, bits) {
  const shift = 32 - bits;
  return (value << shift) >> shift;
}

function unquantize(value, bits, signed) {
  if (bits === 16 || !value) return value;
  const magnitude = Math.abs(value);
  const limit = (1 << (bits - Number(signed))) - 1;
  const scaled = magnitude >= limit ? (signed ? 32767 : 65535)
    : ((magnitude << 15) + 16384) >> (bits - 1);
  return value < 0 ? -scaled : scaled;
}

let halfTone;
function bc6Block(block, tile, signed) {
  let mode = block.read(2);
  if (mode >= 2) mode |= block.read(3) << 2;
  const layout = bc6Modes[mode];
  if (!layout) {
    tile.fill(0);
    for (let p = 3; p < 64; p += 4) tile[p] = 255;
    return;
  }
  const endpoints = block.endpoints, widths = layout.widths;
  for (const field of layout.fields) {
    let value = block.read(field.bits);
    if (field.reverse) {
      let reversed = 0;
      for (let i = 0; i < field.bits; i++) reversed = (reversed << 1) | ((value >>> i) & 1);
      value = reversed;
    }
    endpoints[field.index] |= value << field.shift;
  }
  const twoSubsets = (mode & 3) !== 3;
  const partition = twoSubsets ? block.read(5) : 0;
  const mask = twoSubsets ? partition2[partition] : 0;
  const transformed = mode !== 3 && mode !== 30;
  const count = twoSubsets ? 12 : 6;
  for (let i = 0; i < count; i++) {
    const bits = widths[i % 3];
    let value = endpoints[i];
    if (signed || (transformed && i >= 3)) value = signExtend(value, widths[i]);
    if (i >= 3 && transformed) {
      value = (endpoints[i % 3] + value) & ((1 << bits) - 1);
      if (signed) value = signExtend(value, bits);
    }
    endpoints[i] = value;
  }
  for (let i = 0; i < count; i++) endpoints[i] = unquantize(endpoints[i], widths[i % 3], signed);
  block.indices(twoSubsets ? 3 : 4, twoSubsets ? anchors2[partition] : 1, block.primary);
  halfTone ??= Uint8Array.from({ length: 0x7c00 }, (_, i) => tone(halfFloat(i)));
  for (let p = 0; p < 16; p++) {
    const e = ((mask >>> (p * 2)) & 3) * 6;
    for (let c = 0; c < 3; c++) {
      const value = interpolate(endpoints[e + c], endpoints[e + 3 + c], block.primary[p]);
      tile[4 * p + c] = value <= 0 ? 0 : halfTone[(value * 31) >> (signed ? 5 : 6)];
    }
    tile[4 * p + 3] = 255;
  }
}

function blockBytes(format) {
  return /^(BC1|BC4)/.test(format) ? 8 : 16;
}

function decodeBlocks(bytes, width, height, format) {
  const stride = blockBytes(format);
  check(bytes.length >= Math.ceil(width / 4) * Math.ceil(height / 4) * stride);
  const data = Buffer.allocUnsafe(width * height * 4);
  const tile = Buffer.alloc(64);
  const palette = new Uint8Array(16);
  const scalars = new Float64Array(8);
  const bc4 = format.startsWith('BC4'), bc5 = format.startsWith('BC5');
  const signed = format.endsWith('SNORM');
  const bptc = /^BC[67]/.test(format) ? new BptcBlock(bytes) : null;
  let offset = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4, offset += stride) {
      if (bptc) {
        bptc.begin(offset);
        if (format.startsWith('BC7')) bc7Block(bptc, tile);
        else bc6Block(bptc, tile, format === 'BC6H SF16');
      } else if (bc4 || bc5) {
        scalarBlock(bytes, offset, signed, scalars, tile, 0);
        if (bc5) scalarBlock(bytes, offset + 8, signed, scalars, tile, 1);
        for (let p = 0; p < 64; p += 4) {
          if (bc5) {
            const nx = tile[p] / 127.5 - 1, ny = tile[p + 1] / 127.5 - 1;
            tile[p + 2] = Math.round(127.5 * (1 + Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))));
          }
          tile[p + 3] = 255;
        }
      } else {
        colorBlock(bytes, offset + stride - 8, format, palette, tile);
        if (format === 'BC2') {
          for (let i = 0; i < 16; i++) tile[i * 4 + 3] = ((bytes[offset + (i >>> 1)] >>> (4 * (i & 1))) & 15) * 17;
        } else if (format === 'BC3') {
          scalarBlock(bytes, offset, false, scalars, tile, 3);
        }
      }
      const rowBytes = 4 * Math.min(4, width - x);
      for (let row = 0; row < 4 && y + row < height; row++) {
        tile.copy(data, ((y + row) * width + x) * 4, row * 16, row * 16 + rowBytes);
      }
    }
  }
  return { width, height, channels: 4, data };
}

const pixelOrders = {
  RGBA8: [0, 1, 2, 3], BGRA8: [2, 1, 0, 3], RGBX8: [0, 1, 2, -1], BGRX8: [2, 1, 0, -1],
  RGB8: [0, 1, 2], BGR8: [2, 1, 0], L8: [0], R8: [0],
};

function decodeLevel(bytes, width, height, format, pitch) {
  if (format.startsWith('BC')) return decodeBlocks(bytes, width, height, format);
  const order = pixelOrders[format];
  const rowBytes = width * order.length;
  pitch ??= rowBytes;
  check(pitch >= rowBytes && bytes.length >= (height - 1) * pitch + rowBytes);
  if (format === 'RGBA8' && pitch === rowBytes) return { width, height, channels: 4, data: bytes.subarray(0, rowBytes * height) };
  const data = Buffer.allocUnsafe(width * height * 4);
  let out = 0;
  for (let y = 0; y < height; y++) {
    for (let p = y * pitch, end = p + rowBytes; p < end; p += order.length, out += 4) {
      const r = bytes[p + order[0]];
      data[out] = r;
      data[out + 1] = order.length > 1 ? bytes[p + order[1]] : format === 'L8' ? r : 0;
      data[out + 2] = order.length > 1 ? bytes[p + order[2]] : format === 'L8' ? r : 0;
      data[out + 3] = order[3] >= 0 ? bytes[p + order[3]] : 255;
    }
  }
  return { width, height, channels: 4, data };
}

const dxgi = {
  28: 'RGBA8', 29: 'RGBA8', 61: 'R8', 71: 'BC1', 72: 'BC1', 74: 'BC2', 75: 'BC2',
  77: 'BC3', 78: 'BC3', 80: 'BC4', 81: 'BC4 SNORM', 83: 'BC5', 84: 'BC5 SNORM',
  87: 'BGRA8', 88: 'BGRX8', 91: 'BGRA8', 93: 'BGRX8',
  95: 'BC6H UF16', 96: 'BC6H SF16', 98: 'BC7', 99: 'BC7 sRGB',
};
const fourCCFormats = {
  DXT1: 'BC1', DXT3: 'BC2', DXT5: 'BC3', ATI1: 'BC4', BC4U: 'BC4', BC4S: 'BC4 SNORM',
  ATI2: 'BC5', BC5U: 'BC5', BC5S: 'BC5 SNORM',
};

function dds(bytes) {
  check(bytes.length >= 128 && bytes.toString('latin1', 0, 4) === 'DDS ' && bytes.readUInt32LE(4) === 124 && bytes.readUInt32LE(76) === 32);
  const height = bytes.readUInt32LE(12), width = bytes.readUInt32LE(16);
  checkSize(width, height);
  const flags = bytes.readUInt32LE(80), bits = bytes.readUInt32LE(88);
  let offset = 128, format, description;
  if (flags & 4) {
    const code = bytes.toString('latin1', 84, 88);
    if (code === 'DX10') {
      const header = slice(bytes, offset, 20);
      const id = header.readUInt32LE(0);
      format = dxgi[id];
      description = 'DXGI ' + id;
      offset += 20;
    } else {
      format = fourCCFormats[code];
      description = code;
    }
  } else {
    const r = bytes.readUInt32LE(92), g = bytes.readUInt32LE(96), b = bytes.readUInt32LE(100), a = bytes.readUInt32LE(104);
    if (bits === 8 && r === 255 && !g && !b) format = flags & 0x20000 ? 'L8' : 'R8';
    if ((bits === 24 || bits === 32) && g === 0xff00 && (!a || a === 0xff000000)) {
      const suffix = bits === 24 ? '8' : a ? 'A8' : 'X8';
      if (r === 255 && b === 0xff0000) format = 'RGB' + suffix;
      if (r === 0xff0000 && b === 255) format = 'BGR' + suffix;
    }
    description = bits + ' bit';
  }
  if (!format) unsupported('DDS ' + description, width, height);
  const pitch = bytes.readUInt32LE(8) & 8 ? bytes.readUInt32LE(20) : undefined;
  return [decodeLevel(bytes.subarray(offset), width, height, format, pitch), t('DDS 텍스처 · {0}', format)];
}

function tone(value) {
  if (!(value > 0)) return 0;
  if (!Number.isFinite(value)) return 255;
  return Math.round(255 * (value / (1 + value)) ** (1 / 2.2));
}

function hdr(bytes) {
  const header = bytes.toString('latin1', 0, Math.min(bytes.length, 65536));
  check(/^#\?(RADIANCE|RGBE)\r?\n/.test(header));
  const res = /\r?\n\r?\n([+-])Y[ \t]+(\d+)[ \t]+([+-])X[ \t]+(\d+)[ \t]*\r?\n/.exec(header);
  check(res);
  const height = Number(res[2]), width = Number(res[4]);
  checkSize(width, height);
  let offset = res.index + res[0].length;
  const data = Buffer.allocUnsafe(width * height * 4);
  let row;
  for (let y = 0; y < height; y++) {
    const prefix = slice(bytes, offset, 4);
    const rle = width >= 8 && width <= 32767 && prefix[0] === 2 && prefix[1] === 2 && !(prefix[2] & 128);
    if (rle) {
      check(prefix.readUInt16BE(2) === width);
      offset += 4;
      row ??= Buffer.allocUnsafe(width * 4);
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < width) {
          check(offset < bytes.length);
          const code = bytes[offset++], run = code > 128, count = run ? code - 128 : code;
          check(count && x + count <= width);
          const group = slice(bytes, offset, run ? 1 : count);
          offset += group.length;
          for (let i = 0; i < count; i++, x++) row[x * 4 + c] = group[run ? 0 : i];
        }
      }
    } else {
      row = slice(bytes, offset, width * 4);
      offset += row.length;
    }
    const rowStart = (res[1] === '-' ? y : height - 1 - y) * width;
    for (let x = 0; x < width; x++) {
      const p = 4 * x, out = (rowStart + (res[3] === '+' ? x : width - 1 - x)) * 4;
      const scale = row[p + 3] ? 2 ** (row[p + 3] - 136) : 0;
      for (let c = 0; c < 3; c++) data[out + c] = tone(row[p + c] * scale);
      data[out + 3] = 255;
    }
    // A flat scanline is a view of the input and must never become writable scratch space.
    if (!rle) row = undefined;
  }
  return [{ width, height, channels: 4, data }, t('HDR 이미지 · 톤매핑')];
}

function halfFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >>> 10) & 31, fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  if (!exponent) return sign * fraction * 2 ** -24;
  return sign * (1024 + fraction) * 2 ** (exponent - 25);
}

function cString(data, pos) {
  const window = data.subarray(pos, pos + 256);
  const length = window.indexOf(0);
  check(length >= 0);
  return window.toString('latin1', 0, length);
}

function readChannels(bytes) {
  const channels = [];
  let at = 0;
  while (at < bytes.length && bytes[at]) {
    const name = cString(bytes, at);
    at += name.length + 1;
    const channel = slice(bytes, at, 16);
    const type = channel.readInt32LE(0);
    check(channels.length < 128 && [0, 1, 2].includes(type) && channel.readInt32LE(8) === 1 && channel.readInt32LE(12) === 1);
    channels.push({ name, type, bytes: type === 1 ? 2 : 4 });
    at += 16;
  }
  check(channels.length && at === bytes.length - 1 && bytes[at] === 0);
  return channels;
}

// PIZ Huffman codes are MSB-first. Code lengths may reach 58 bits.
// Build the canonical tree bottom-up to avoid truncating long codes to JS integers.
function pizHuffman(bytes, words) {
  check(bytes.length >= 20);
  const first = bytes.readUInt32LE(0), last = bytes.readUInt32LE(4);
  const tableBytes = bytes.readUInt32LE(8), payloadBits = bytes.readUInt32LE(12);
  check(first < last && last <= 65536 && 20 + tableBytes + Math.ceil(payloadBits / 8) === bytes.length);
  let bit = 20 * 8, limit = bit + tableBytes * 8;
  function read(count) {
    check(bit + count <= limit);
    const at = bit >>> 3, shift = bit & 7;
    bit += count;
    return (((bytes[at] << 8) | (shift + count > 8 ? bytes[at + 1] : 0)) >>> (16 - shift - count)) & ((1 << count) - 1);
  }
  const levels = Array.from({ length: 59 }, () => []);
  let leaves = 0;
  for (let symbol = first; symbol <= last;) {
    const length = read(6);
    if (length > 58) {
      symbol += length === 63 ? read(8) + 6 : length - 57;
      check(symbol <= last + 1);
    } else {
      if (length) {
        levels[length].push(~symbol);
        leaves++;
      }
      symbol++;
    }
  }
  check(Math.ceil(bit / 8) === 20 + tableBytes && leaves >= 2 && leaves <= words.length + 1);
  const children = new Int32Array(2 * (leaves - 1));
  let parents = [], nextNode = 0;
  for (let depth = 58; depth > 0; depth--) {
    const nodes = parents.concat(levels[depth]);
    check(nodes.length % 2 === 0);
    parents = [];
    for (let i = 0; i < nodes.length; i += 2) {
      check(nextNode + 1 < children.length);
      children[nextNode] = nodes[i];
      children[nextNode + 1] = nodes[i + 1];
      parents.push(nextNode);
      nextNode += 2;
    }
  }
  check(parents.length === 1);
  bit = limit;
  limit += payloadBits;
  let out = 0;
  while (bit < limit) {
    let node = parents[0];
    while (node >= 0) node = children[node + read(1)];
    const symbol = ~node;
    if (symbol === last) {
      const repeat = read(8);
      check(out > 0 && out + repeat <= words.length);
      words.fill(words[out - 1], out, out + repeat);
      out += repeat;
    } else {
      check(out < words.length);
      words[out++] = symbol;
    }
  }
  check(out === words.length);
}

function invertWavelet(words, start, width, height, stride, wide) {
  function pair(low, high) {
    const mean = words[low], difference = words[high];
    if (wide) {
      const b = (mean - (difference >>> 1)) & 65535;
      words[low] = difference + b - 32768;
      words[high] = b;
    } else {
      const delta = signExtend(difference, 16);
      const a = signExtend(mean, 16) + ((delta + 1) >> 1);
      words[low] = a;
      words[high] = a - delta;
    }
  }
  const row = width * stride;
  for (let span = 2 ** Math.floor(Math.log2(Math.min(width, height))); span >= 2; span /= 2) {
    const step = span / 2, dx = step * stride, dy = step * row;
    let y = 0;
    for (; y + span <= height; y += span) {
      let pos = start + y * row, x = 0;
      for (; x + span <= width; x += span, pos += 2 * dx) {
        pair(pos, pos + dy);
        pair(pos + dx, pos + dx + dy);
        pair(pos, pos + dx);
        pair(pos + dy, pos + dy + dx);
      }
      if (width & step) pair(pos, pos + dy);
    }
    if (height & step) {
      for (let x = 0; x + span <= width; x += span) {
        const pos = start + y * row + x * stride;
        pair(pos, pos + dx);
      }
    }
  }
}

function unpackPiz(bytes, expected, width, lines, channels) {
  check(bytes.length >= 8);
  const first = bytes.readUInt16LE(0), last = bytes.readUInt16LE(2);
  check(first < 8192 && last < 8192);
  const bitmapSize = Math.max(0, last - first + 1);
  const bitmap = slice(bytes, 4, bitmapSize);
  const lut = new Uint16Array(Math.min(65536, bitmapSize * 8 + 1));
  let entries = 1; // Zero is implicit, even when the bitmap is empty.
  for (let i = 0; i < bitmap.length; i++) {
    if (!bitmap[i]) continue;
    for (let b = 0; b < 8; b++) {
      const value = (first + i) * 8 + b;
      if (value && (bitmap[i] & (1 << b))) lut[entries++] = value;
    }
  }
  check(8 + bitmapSize <= bytes.length && bytes.readUInt32LE(4 + bitmapSize) === bytes.length - bitmapSize - 8);
  const words = new Uint16Array(expected / 2);
  pizHuffman(bytes.subarray(8 + bitmapSize), words);
  const raw = Buffer.allocUnsafe(expected);
  let start = 0, channelOffset = 0;
  for (const channel of channels) {
    const stride = channel.bytes / 2, rowWords = width * stride;
    for (let plane = 0; plane < stride; plane++) {
      invertWavelet(words, start + plane, width, lines, stride, entries > 16384);
    }
    for (let y = 0; y < lines; y++) {
      let out = y * (expected / lines) + channelOffset;
      for (let i = 0; i < rowWords; i++, out += 2) {
        const code = words[start++];
        check(code < entries);
        raw.writeUInt16LE(lut[code], out);
      }
    }
    channelOffset += rowWords * 2;
  }
  return raw;
}

function unpackExr(bytes, expected, compression, width, lines, channels) {
  if (bytes.length === expected) return bytes;
  check(compression && bytes.length < expected && expected <= MAX_FILE);
  if (compression === 4) return unpackPiz(bytes, expected, width, lines, channels);
  let predicted;
  if (compression === 1) {
    predicted = Buffer.allocUnsafe(expected);
    let src = 0, out = 0;
    while (src < bytes.length) {
      const code = bytes.readInt8(src++);
      const length = code < 0 ? -code : code + 1;
      check(out + length <= expected);
      if (code < 0) {
        slice(bytes, src, length).copy(predicted, out);
        src += length;
      } else {
        check(src < bytes.length);
        predicted.fill(bytes[src++], out, out + length);
      }
      out += length;
    }
    check(out === expected);
  } else {
    predicted = zlib.inflateSync(bytes, { maxOutputLength: expected });
    check(predicted.length === expected);
  }
  for (let i = 1; i < predicted.length; i++) predicted[i] = predicted[i - 1] + predicted[i] - 128;
  const result = Buffer.allocUnsafe(expected);
  let even = 0, odd = Math.ceil(expected / 2);
  for (let i = 0; i < expected; i += 2) {
    result[i] = predicted[even++];
    if (i + 1 < expected) result[i + 1] = predicted[odd++];
  }
  return result;
}

function exr(bytes) {
  check(bytes.length >= 9 && bytes.readUInt32LE(0) === 0x01312f76);
  const flags = bytes.readUInt32LE(4);
  check((flags & ~0x600) === 2);
  let channels, compression, window, at = 8;
  let attrCount = 0;
  while (at < bytes.length && bytes[at]) {
    check(++attrCount <= 1024 && at < MAX_HEADER);
    const name = cString(bytes, at);
    at += name.length + 1;
    const type = cString(bytes, at);
    at += type.length + 1;
    const size = bytes.readUInt32LE(at);
    const attr = slice(bytes, at + 4, size);
    at += 4 + size;
    if (name === 'channels' && type === 'chlist') channels = readChannels(attr);
    if (name === 'compression' && type === 'compression' && size === 1) compression = attr[0];
    if (name === 'dataWindow' && type === 'box2i' && size === 16) window = attr;
  }
  check(at < bytes.length && at <= MAX_HEADER && channels && window && compression !== undefined);
  const top = window.readInt32LE(4);
  const width = window.readInt32LE(8) - window.readInt32LE(0) + 1, height = window.readInt32LE(12) - top + 1;
  checkSize(width, height);
  if (flags & 0x200) unsupported('EXR tiled', width, height);
  if (compression > 4) {
    const names = { 5: 'PXR24', 6: 'B44', 7: 'B44A', 8: 'DWAA', 9: 'DWAB' };
    unsupported('EXR ' + (names[compression] || 'compression ' + compression), width, height);
  }
  const bytesPerLine = width * channels.reduce((sum, c) => sum + c.bytes, 0);
  check(bytesPerLine * height <= 512 * 1024 * 1024);
  const hasColor = channels.some(c => ['R', 'G', 'B'].includes(c.name));
  const dest = { R: 0, G: 1, B: 2, A: 3, Y: hasColor ? -1 : 4 };
  for (const c of channels) c.dest = Object.hasOwn(dest, c.name) ? dest[c.name] : -1;
  check(hasColor || channels.some(c => c.name === 'Y'));
  const rowsPerBlock = compression === 4 ? 32 : compression === 3 ? 16 : 1;
  const chunks = Math.ceil(height / rowsPerBlock);
  const offsets = slice(bytes, at + 1, chunks * 8);
  const firstChunk = at + 1 + offsets.length;
  const seen = new Uint8Array(chunks);
  const data = Buffer.alloc(width * height * 4);
  for (let k = 3; k < data.length; k += 4) data[k] = 255;
  for (let i = 0; i < chunks; i++) {
    const offset = Number(offsets.readBigUInt64LE(i * 8));
    check(offset >= firstChunk && offset <= bytes.length - 8);
    const y = bytes.readInt32LE(offset) - top;
    check(y >= 0 && y < height && y % rowsPerBlock === 0 && !seen[y / rowsPerBlock]);
    seen[y / rowsPerBlock] = 1;
    const lines = Math.min(rowsPerBlock, height - y);
    const chunk = slice(bytes, offset + 8, bytes.readUInt32LE(offset + 4));
    const raw = unpackExr(chunk, lines * bytesPerLine, compression, width, lines, channels);
    let position = 0;
    for (let row = y; row < y + lines; row++) {
      for (const channel of channels) {
        if (channel.dest >= 0) {
          for (let x = 0, p = position; x < width; x++, p += channel.bytes) {
            const value = channel.type === 1 ? halfFloat(raw.readUInt16LE(p))
              : channel.type === 2 ? raw.readFloatLE(p) : raw.readUInt32LE(p);
            const out = 4 * (row * width + x);
            if (channel.dest === 4) {
              data[out] = data[out + 1] = data[out + 2] = tone(value);
            } else if (channel.dest === 3) {
              data[out + 3] = Math.round(255 * Math.max(0, Math.min(1, value)));
            } else {
              data[out + channel.dest] = tone(value);
            }
          }
        }
        position += width * channel.bytes;
      }
    }
  }
  return [{ width, height, channels: 4, data }, t('EXR 이미지 · 톤매핑')];
}

const ktx1Magic = Buffer.from('ab4b5458203131bb0d0a1a0a', 'hex');
const ktx2Magic = Buffer.from('ab4b5458203230bb0d0a1a0a', 'hex');
const glBlockFormat = {
  0x83f0: 'BC1 RGB', 0x83f1: 'BC1', 0x83f2: 'BC2', 0x83f3: 'BC3',
  0x8c4c: 'BC1 RGB', 0x8c4d: 'BC1', 0x8c4e: 'BC2', 0x8c4f: 'BC3',
};
const vkFormat = {
  23: 'RGB8', 29: 'RGB8', 30: 'BGR8', 36: 'BGR8', 37: 'RGBA8', 43: 'RGBA8', 44: 'BGRA8', 50: 'BGRA8',
  131: 'BC1 RGB', 132: 'BC1 RGB', 133: 'BC1', 134: 'BC1', 135: 'BC2', 136: 'BC2', 137: 'BC3', 138: 'BC3',
  139: 'BC4', 140: 'BC4 SNORM', 141: 'BC5', 142: 'BC5 SNORM',
  143: 'BC6H UF16', 144: 'BC6H SF16', 145: 'BC7', 146: 'BC7 sRGB',
};

function ktx(bytes) {
  check(bytes.length >= 68 && bytes.subarray(0, 12).equals(ktx1Magic));
  const endian = bytes.readUInt32LE(12);
  check(endian === 0x04030201 || endian === 0x01020304);
  const u32 = endian === 0x04030201 ? p => bytes.readUInt32LE(p) : p => bytes.readUInt32BE(p);
  const width = u32(36), height = u32(40);
  checkSize(width, height);
  const type = u32(16), glFormat = u32(24), internal = u32(28);
  const rawFormats = { 0x1907: 'RGB8', 0x1908: 'RGBA8', 0x80e0: 'BGR8', 0x80e1: 'BGRA8' };
  let format;
  if (type === 0 && glFormat === 0) format = glBlockFormat[internal];
  if (type === 0x1401 && u32(20) === 1) format = rawFormats[glFormat];
  if (!format) unsupported('KTX GL 0x' + internal.toString(16), width, height);
  const offset = 64 + u32(60);
  check(offset <= bytes.length - 4);
  const level = slice(bytes, offset + 4, u32(offset));
  const pitch = pixelOrders[format] && Math.ceil(width * pixelOrders[format].length / 4) * 4;
  return [decodeLevel(level, width, height, format, pitch), t('KTX 텍스처 · {0}', format)];
}

let basisModule;
async function loadBasis() {
  let directory = path.join(__dirname, '../engines/basis');
  try { await fs.access(directory); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    directory = path.join(__dirname, '../node_modules/three/examples/jsm/libs/basis');
  }
  // Three ships CommonJS glue in a package marked as ESM. Give the bundled
  // script the same CommonJS bindings in the source and installed layouts.
  const filename = path.join(directory, 'basis_transcoder.js');
  const [source, wasmBinary] = await Promise.all([
    fs.readFile(filename, 'utf8'), fs.readFile(path.join(directory, 'basis_transcoder.wasm')),
  ]);
  const glue = { exports: {} };
  require('node:vm').compileFunction(source, ['module', 'exports', 'require', '__dirname', '__filename'], { filename })(
    glue, glue.exports, require, directory, filename);
  const BASIS = glue.exports;
  const module = await BASIS({ wasmBinary });
  module.initializeBasis();
  return module;
}

async function basisLevel(bytes, width, height) {
  const module = await (basisModule ??= loadBasis());
  const file = new module.KTX2File(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  try {
    check(file.isValid() && file.getWidth() === width && file.getHeight() === height && file.getLevels() > 0);
    check(file.isETC1S() || file.isUASTC());
    const rgba32 = 13;
    check(file.startTranscoding());
    check(file.getImageTranscodedSizeInBytes(0, 0, 0, rgba32) === width * height * 4);
    const rgba = new Uint8Array(width * height * 4);
    check(file.transcodeImage(rgba, 0, 0, 0, rgba32, 0, -1, -1));
    const data = Buffer.from(rgba.buffer);
    return [{ width, height, channels: 4, data }, t('KTX2 텍스처 · {0}', file.isETC1S() ? 'ETC1S' : 'UASTC')];
  } finally {
    try { file.close(); } finally { file.delete(); }
  }
}

function ktx2(bytes) {
  check(bytes.length >= 104 && bytes.subarray(0, 12).equals(ktx2Magic));
  const id = bytes.readUInt32LE(12), width = bytes.readUInt32LE(20), height = bytes.readUInt32LE(24);
  checkSize(width, height);
  const format = vkFormat[id];
  const scheme = bytes.readUInt32LE(44);
  const levels = Math.max(1, bytes.readUInt32LE(40));
  check(levels <= 32 && 80 + 24 * levels <= bytes.length);
  const offset = Number(bytes.readBigUInt64LE(80));
  const length = Number(bytes.readBigUInt64LE(88));
  const rawLength = Number(bytes.readBigUInt64LE(96));
  check(offset >= 80 + 24 * levels);
  let data = slice(bytes, offset, length);
  if (id === 0) {
    const descriptor = slice(bytes, bytes.readUInt32LE(48), bytes.readUInt32LE(52));
    if (scheme === 1 || (descriptor[12] === 166 && [0, 2].includes(scheme))) {
      check(rawLength <= MAX_FILE);
      return basisLevel(bytes, width, height);
    }
  }
  if (!format || ![0, 2, 3].includes(scheme)) unsupported('KTX2 VkFormat ' + id + ', supercompression ' + scheme, width, height);
  if (scheme) {
    // KTX2 assigns 3 to zlib. Some exporters used 2 with a zlib stream.
    const zlibHeader = data.length >= 2 && (data[0] & 15) === 8 && data.readUInt16BE(0) % 31 === 0;
    const minBytes = format.startsWith('BC') ? Math.ceil(width / 4) * Math.ceil(height / 4) * blockBytes(format)
      : width * height * pixelOrders[format].length;
    check(rawLength >= minBytes && rawLength <= MAX_FILE);
    data = scheme === 2 && !zlibHeader
      ? require('./model3d-preview.cjs').decompressZstdFrames(data, rawLength)
      : zlib.inflateSync(data, { maxOutputLength: rawLength });
    check(data.length === rawLength);
  }
  return [decodeLevel(data, width, height, format), t('KTX2 텍스처 · {0}', format)];
}

const readers = { '.dds': dds, '.hdr': hdr, '.exr': exr, '.ktx': ktx, '.ktx2': ktx2 };

async function texturePreview(filePath, rawResult = defaultRawResult) {
  const decode = readers[path.extname(filePath).toLowerCase()];
  if (!decode) return null;
  try {
    const [pixels, source] = await decode(await readFile(filePath));
    return await rawResult(pixels, source);
  } catch (error) {
    return { kind: 'unavailable', reason: error.message || t('잘못된 파일 구조입니다.') };
  }
}

module.exports = { texturePreview };
