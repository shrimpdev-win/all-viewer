const { inflateSync } = require('node:zlib');
const sharp = require('sharp');
const { t } = require('./i18n.cjs');

const MAX_FRAMES = 120;
const MAX_PIXELS = 4_000_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_WORK_PIXELS = 64_000_000;

function requireFormat(valid) {
  if (!valid) throw new Error(t("이미지를 읽지 못했습니다. 파일 형식이나 손상 여부를 확인해 주세요."));
}

function requireCapacity(valid) {
  if (!valid) throw new Error(t("이미지 크기가 미리보기 제한을 넘습니다."));
}

function readPalette(data, type, palette) {
  if (type === 0x2019) {
    requireFormat(data.length >= 20);
    const size = data.readUInt32LE(0);
    const first = data.readUInt32LE(4);
    const last = data.readUInt32LE(8);
    requireFormat(first <= last && last < size && (last - first + 1) * 6 <= data.length - 20);
    let pos = 20;
    for (let i = first; i <= last; i++) {
      requireFormat(pos + 6 <= data.length);
      const named = data.readUInt16LE(pos) & 1;
      if (i < 256) data.copy(palette, i * 4, pos + 2, pos + 6);
      pos += 6;
      if (named) {
        requireFormat(pos + 2 <= data.length);
        pos += 2 + data.readUInt16LE(pos);
        requireFormat(pos <= data.length);
      }
    }
    return;
  }
  const packets = data.readUInt16LE(0);
  let pos = 2;
  let index = 0;
  for (let packet = 0; packet < packets; packet++) {
    requireFormat(pos + 2 <= data.length);
    index += data[pos++];
    const count = data[pos++] || 256;
    requireFormat(index + count <= 256 && pos + count * 3 <= data.length);
    for (let i = 0; i < count; i++, index++) {
      for (let c = 0; c < 3; c++) {
        const value = data[pos++];
        palette[index * 4 + c] = type === 0x0011 ? Math.round(value * 255 / 63) : value;
      }
      palette[index * 4 + 3] = 255;
    }
  }
}

// Blend straight RGB components in the area covered by both layers.
const multiply = (b, s) => b * s / 255;
const screen = (b, s) => b + s - multiply(b, s);
const overlay = (b, s) => b < 127.5 ? 2 * multiply(b, s) : 255 - 2 * multiply(255 - b, 255 - s);
function softLight(back, source) {
  const b = back / 255, s = source / 255;
  if (s <= 0.5) return 255 * (b - (1 - 2 * s) * b * (1 - b));
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return 255 * (b + (2 * s - 1) * (d - b));
}
const blendFunctions = new Map([
  [1, multiply], [2, screen], [3, overlay], [4, Math.min], [5, Math.max],
  [8, (b, s) => overlay(s, b)], [9, softLight], [10, (b, s) => Math.abs(b - s)],
  [11, (b, s) => b + s - 2 * multiply(b, s)], [16, (b, s) => Math.min(255, b + s)],
  [17, (b, s) => Math.max(0, b - s)],
]);
const blendNames = ['Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'Color Dodge', 'Color Burn',
  'Hard Light', 'Soft Light', 'Difference', 'Exclusion', 'Hue', 'Saturation', 'Color', 'Luminosity',
  'Addition', 'Subtract', 'Divide'];

function readLayer(data, state) {
  requireFormat(data.length >= 18 && 18 + data.readUInt16LE(16) <= data.length);
  requireCapacity(state.layers.length < 1024);
  const flags = data.readUInt16LE(0);
  const type = data.readUInt16LE(2);
  if (type === 2) state.hasTilemap = true;
  const depth = data.readUInt16LE(4);
  const parents = state.ancestry;
  requireFormat(depth <= parents.length && (!depth || parents[depth - 1].type === 1));
  parents.length = depth;
  const layer = {
    type,
    visible: !!(flags & 1) && (!depth || parents[depth - 1].visible),
    background: !!(flags & 8),
    opacity: state.flags & 1 ? data[12] : 255,
    blendMode: data.readUInt16LE(10),
  };
  if (type === 1 && !(state.flags & 2)) layer.opacity = 255;
  if (!layer.opacity) layer.visible = false;
  if (layer.visible && type === 1 && (layer.opacity !== 255 || layer.blendMode)) {
    state.approximate = true;
  }
  if (layer.visible && layer.blendMode && !blendFunctions.has(layer.blendMode)) {
    state.unsupportedModes.add(blendNames[layer.blendMode] ?? String(layer.blendMode));
    state.approximate = true;
  }
  state.layers.push(layer);
  parents.push(layer);
}

function readCel(data, state, history, current) {
  requireFormat(data.length >= 16);
  const layer = data.readUInt16LE(0);
  const type = data.readUInt16LE(7);
  requireFormat(layer < state.layers.length && !current.has(layer));
  if (type === 3) {
    state.hasTilemap = true;
    return;
  }
  if (state.layers[layer].type !== 0 || !state.layers[layer].visible) return;
  let bitmap;
  if (type === 1) {
    requireFormat(data.length >= 18);
    bitmap = history[data.readUInt16LE(16)]?.get(layer)?.bitmap;
    requireFormat(bitmap);
  } else {
    requireFormat((type === 0 || type === 2) && data.length >= 20);
    const width = data.readUInt16LE(16);
    const height = data.readUInt16LE(18);
    const count = width * height;
    requireCapacity(count <= MAX_PIXELS);
    const expected = count * state.channels;
    requireFormat(expected > 0);
    state.decodedBytes += expected;
    requireCapacity(state.decodedBytes <= MAX_BYTES);
    const encoded = data.subarray(20);
    const pixels = type === 2 ? inflateSync(encoded, { maxOutputLength: expected }) : encoded;
    requireFormat(pixels.length === expected);
    bitmap = { width, height, pixels };
  }
  current.set(layer, {
    layer, bitmap, x: data.readInt16LE(2), y: data.readInt16LE(4),
    opacity: data[6], z: data.readInt16LE(9),
  });
}

function drawCel(target, cel, state) {
  const { width, height, pixels } = cel.bitmap;
  const layer = state.layers[cel.layer];
  const blend = blendFunctions.get(layer.blendMode);
  const opacity = cel.opacity * layer.opacity / (255 * 255);
  const left = Math.max(0, -cel.x), right = Math.min(width, state.width - cel.x);
  const top = Math.max(0, -cel.y), bottom = Math.min(height, state.height - cel.y);
  if (!opacity || left >= right || top >= bottom) return;
  state.work += (right - left) * (bottom - top);
  requireCapacity(state.work <= MAX_WORK_PIXELS);
  for (let y = top; y < bottom; y++) {
    let src = (y * width + left) * state.channels;
    let dst = ((cel.y + y) * state.width + cel.x + left) * 4;
    for (let x = left; x < right; x++, src += state.channels, dst += 4) {
      let r, g, b, a;
      if (state.channels === 4) {
        r = pixels[src]; g = pixels[src + 1]; b = pixels[src + 2]; a = pixels[src + 3];
      } else if (state.channels === 2) {
        r = g = b = pixels[src]; a = pixels[src + 1];
      } else {
        const index = pixels[src];
        if (!layer.background && index === state.transparentIndex) continue;
        const p = index * 4;
        r = state.palette[p]; g = state.palette[p + 1]; b = state.palette[p + 2]; a = state.palette[p + 3];
      }
      const alpha = a * opacity;
      if (!alpha) continue;
      state.hasDrawablePixels = true;
      if (blend && target[dst + 3]) {
        const coverage = target[dst + 3] / 255;
        r += coverage * (blend(target[dst], r) - r);
        g += coverage * (blend(target[dst + 1], g) - g);
        b += coverage * (blend(target[dst + 2], b) - b);
      }
      const under = target[dst + 3] * (1 - alpha / 255);
      const sum = alpha + under;
      target[dst] = Math.round((r * alpha + target[dst] * under) / sum);
      target[dst + 1] = Math.round((g * alpha + target[dst + 1] * under) / sum);
      target[dst + 2] = Math.round((b * alpha + target[dst + 2] * under) / sum);
      target[dst + 3] = Math.round(sum);
    }
  }
}

// Full-canvas ANMF chunks preserve the delay of every cel, including identical held frames.
// Encoding one lossless frame at a time also avoids a tall, uncompressed animation buffer.
function riffChunk(name, contents) {
  const chunk = Buffer.alloc(8 + contents.length + (contents.length % 2));
  chunk.write(name, 0, 'ascii');
  chunk.writeUInt32LE(contents.length, 4);
  contents.copy(chunk, 8);
  return chunk;
}

function webpFrame(still, width, height, delay) {
  requireFormat(still.toString('ascii', 12, 16) === 'VP8L');
  const header = Buffer.alloc(16);
  header.writeUIntLE(width - 1, 6, 3);
  header.writeUIntLE(height - 1, 9, 3);
  header.writeUIntLE(delay, 12, 3);
  header[15] = 2;
  return riffChunk('ANMF', Buffer.concat([header, still.subarray(12)]));
}

function animatedWebp(frames, width, height) {
  const flags = Buffer.alloc(10);
  flags[0] = 0x12;
  flags.writeUIntLE(width - 1, 4, 3);
  flags.writeUIntLE(height - 1, 7, 3);
  const parts = [Buffer.from('WEBP'), riffChunk('VP8X', flags), riffChunk('ANIM', Buffer.alloc(6)), ...frames];
  const header = Buffer.from('RIFF\0\0\0\0');
  header.writeUInt32LE(parts.reduce((sum, part) => sum + part.length, 0), 4);
  return Buffer.concat([header, ...parts]);
}

async function pixelArtImage(canvas, width, height, scale) {
  if (scale === 1) return sharp(canvas, { raw: { width, height, channels: 4 } });
  // Resize independent byte planes so libvips cannot round RGB during alpha premultiplication.
  const area = width * height;
  const planes = Buffer.allocUnsafe(canvas.length);
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i < area; i++) planes[c * area + i] = canvas[i * 4 + c];
  }
  const outW = width * scale, outH = height * scale;
  const enlarged = await sharp(planes, { raw: { width, height: height * 4, channels: 1 } })
    .resize(outW, outH * 4, { kernel: 'nearest' }).toColourspace('b-w').raw().toBuffer();
  const pixels = Buffer.allocUnsafe(enlarged.length);
  const outArea = outW * outH;
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i < outArea; i++) pixels[i * 4 + c] = enlarged[c * outArea + i];
  }
  return sharp(pixels, { raw: { width: outW, height: outH, channels: 4 } });
}

async function asepritePreview(buffer, imageResult, { fullResolution = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 128 || buffer.readUInt16LE(4) !== 0xa5e0) return null;
  const end = buffer.readUInt32LE(0);
  requireFormat(end >= 128 && end <= buffer.length);
  requireCapacity(buffer.length <= MAX_BYTES);
  const width = buffer.readUInt16LE(8), height = buffer.readUInt16LE(10);
  const declaredFrames = buffer.readUInt16LE(6);
  const count = Math.min(declaredFrames, MAX_FRAMES);
  const channels = buffer.readUInt16LE(12) / 8;
  requireFormat(width && height && count && [1, 2, 4].includes(channels));
  requireCapacity(width * height <= MAX_PIXELS && width * height * count <= MAX_WORK_PIXELS);
  const largest = Math.max(width, height);
  const scale = !fullResolution && largest < 256 ? Math.floor(512 / largest) : 1;
  const outW = width * scale, outH = height * scale;
  const state = {
    width, height, channels, flags: buffer.readUInt32LE(14), transparentIndex: buffer[28],
    palette: Buffer.alloc(256 * 4), layers: [], ancestry: [], decodedBytes: 0, work: 0, approximate: false, unsupportedModes: new Set(),
  };
  const history = [], frames = [];
  let pos = 128, chunksRead = 0, outputBytes = 0;
  let single;
  for (let f = 0; f < count; f++) {
    requireFormat(pos + 16 <= end && buffer.readUInt16LE(pos + 4) === 0xf1fa);
    const frameEnd = pos + buffer.readUInt32LE(pos);
    requireFormat(frameEnd >= pos + 16 && frameEnd <= end);
    const chunks = buffer.readUInt32LE(pos + 12) || buffer.readUInt16LE(pos + 6);
    const delay = Math.max(20, buffer.readUInt16LE(pos + 8) || buffer.readUInt16LE(18) || 100);
    chunksRead += chunks;
    requireCapacity(chunksRead <= 100_000);
    pos += 16;
    const current = new Map();
    let newPalette = false;
    for (let i = 0; i < chunks; i++) {
      requireFormat(pos + 6 <= frameEnd);
      const next = pos + buffer.readUInt32LE(pos);
      requireFormat(next >= pos + 6 && next <= frameEnd);
      const type = buffer.readUInt16LE(pos + 4);
      const data = buffer.subarray(pos + 6, next);
      if (type === 0x2004) readLayer(data, state);
      if (type === 0x2005) readCel(data, state, history, current);
      if (type === 0x2019 || (!newPalette && (type === 0x0004 || type === 0x0011))) {
        readPalette(data, type, state.palette);
        newPalette ||= type === 0x2019;
      }
      pos = next;
    }
    requireFormat(pos === frameEnd);
    history.push(current);
    const canvas = Buffer.alloc(width * height * 4);
    const order = [...current.values()].sort((a, b) => (a.layer + a.z) - (b.layer + b.z) || a.z - b.z);
    for (const cel of order) drawCel(canvas, cel, state);
    const input = await pixelArtImage(canvas, width, height, scale);
    if (count === 1) {
      single = await imageResult(await input.png().toBuffer(), t("Aseprite 이미지 · {0}×{1}", width, height));
    } else {
      const still = await input.webp({ lossless: true, effort: 1 }).toBuffer();
      const frame = webpFrame(still, outW, outH, delay);
      outputBytes += frame.length;
      requireCapacity(outputBytes <= 32 * 1024 * 1024);
      frames.push(frame);
    }
  }
  const tilemapNote = state.hasTilemap ? t("Aseprite 타일맵 레이어는 아직 미리보기를 지원하지 않습니다.") : '';
  if (tilemapNote && !state.hasDrawablePixels) return { kind: 'unavailable', reason: tilemapNote };
  requireFormat(state.layers.some(layer => layer.type === 0));
  const result = count === 1 ? single : {
    kind: 'image', dataUrl: 'data:image/webp;base64,' + animatedWebp(frames, outW, outH).toString('base64'),
    source: t("Aseprite 애니메이션 · {0}×{1} · {2}프레임", width, height, count),
    width: outW, height: outH, animated: true, frames: count,
  };
  result.originalWidth = width;
  result.originalHeight = height;
  result.fullResolution = fullResolution;
  const notes = [];
  if (tilemapNote) notes.push(tilemapNote);
  if (declaredFrames > count) notes.push(t("전체 {0}프레임 중 앞 {1}프레임을 표시합니다.", declaredFrames, count));
  if (state.approximate) notes.push(t("일반 이미지 레이어를 기본 합성 방식으로 표시합니다."));
  if (state.unsupportedModes.size) notes.push(t("지원하지 않는 블렌드 모드: {0}", [...state.unsupportedModes].join(', ')));
  if (notes.length) result.note = notes.join(' ');
  return result;
}

module.exports = { asepritePreview };
