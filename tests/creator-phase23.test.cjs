const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const { imageResult, createPreview } = require('../src/preview.cjs');
const { setLanguage, t } = require('../src/i18n.cjs');
const { rawResult } = require('../src/design-preview.cjs');
const { unityPackagePreview } = require('../src/unity-preview.cjs');
const { unrealAssetPreview } = require('../src/unreal-preview.cjs');
const { texturePreview } = require('../src/texture-preview.cjs');
const { spinePreview, live2dPreview } = require('../src/subculture-preview.cjs');
const { blendPreview, model3dPreview } = require('../src/model3d-preview.cjs');

let root, png;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-creators-'));
  png = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#124578' } }).png().toBuffer();
});
after(async () => { await fs.rm(root, { recursive: true, force: true }); });

async function file(name, data) {
  const target = path.join(root, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, data);
  return target;
}
const concat = (...parts) => Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
function int(value) { const out = Buffer.alloc(4); out.writeInt32LE(value); return out; }
function long(value) { const out = Buffer.alloc(8); out.writeBigUInt64LE(BigInt(value)); return out; }
function floats(...values) {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => out.writeFloatLE(value, 4 * index));
  return out;
}
const options = (archiveDepth = 0) => ({ root, archiveDepth });
async function pixels(image) {
  assert.equal(image?.kind, 'image', image?.reason);
  return sharp(Buffer.from(image.dataUrl.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer();
}
function tarEntry(name, value) {
  const bytes = Buffer.from(value), header = Buffer.alloc(512);
  header.write(name);
  header.write('0000644\0', 100);
  header.write(bytes.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write('ustar\0', 257);
  header.write('00', 263);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return concat(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
}

test('Unity tar paths, thumbnail priority, fallback images, metadata and listing cap', async () => {
  const entries = [
    tarEntry('a/pathname', 'Assets/Art/pic.png'),
    tarEntry('b/preview.png', png), tarEntry('b/pathname', 'Assets/Models/cat.fbx'),
    tarEntry('a/preview.png', png),
    tarEntry('d/pathname', 'Assets/fallback.jpg'), tarEntry('d/asset', await sharp(png).jpeg().toBuffer()),
    tarEntry('c/pathname', '../escape.png'), tarEntry('c/preview.png', png),
    tarEntry('../escape/pathname', 'Assets/escape.cs'),
  ];
  for (let i = 0; i < 205; i++) entries.push(tarEntry('s' + i + '/pathname', 'Assets/S' + i + '.cs'));
  const result = await unityPackagePreview(await file('art.unitypackage', zlib.gzipSync(concat(...entries, Buffer.alloc(1024)))));
  assert.equal(result.subtype, 'unitypackage');
  assert.deepEqual(result.gallery.map(image => image.label), ['cat.fbx', 'pic.png', 'fallback.jpg']);
  assert.equal(result.gallery[0].dataUrl, result.thumbnailDataUrl);
  assert.equal(result.sections[0].items.length, 200);
  assert.ok(result.note.includes('208'));
  assert.ok(result.meta.some(item => item.value === '205'));
  assert.ok(!JSON.stringify(result).includes('escape'));
  const invalidTar = tarEntry('b/pathname', 'Assets/fake');
  invalidTar[0] ^= 1;
  await assert.rejects(unityPackagePreview(await file('bad.unitypackage', zlib.gzipSync(invalidTar))));
});

test('Unity localizes gunzip size errors and preserves other decompression errors', async context => {
  const archive = await file('limit.unitypackage', zlib.gzipSync(Buffer.alloc(32)));
  const bad = await file('invalid-gzip.unitypackage', 'invalid gzip');
  const originalGunzip = zlib.gunzip;
  const gunzip = context.mock.method(zlib, 'gunzip', (input, options, callback) => {
    assert.equal(options.maxOutputLength, 128 * 1024 * 1024);
    return originalGunzip(input, { ...options, maxOutputLength: 16 }, callback);
  });
  setLanguage('en');
  context.after(() => setLanguage('ko'));
  const message = t('압축을 푼 크기가 미리보기 제한을 넘습니다.');
  await assert.rejects(unityPackagePreview(archive), { name: 'Error', message });
  await assert.rejects(unityPackagePreview(bad), { code: 'Z_DATA_ERROR' });
  gunzip.mock.mockImplementation((input, options, callback) => callback(new RangeError('buffer size')));
  await assert.rejects(unityPackagePreview(archive), { name: 'Error', message });
});

function unrealPackage(payload, width, height, { bigEndian = false, ue5 = false, cooked = false, table = true } = {}) {
  const output = Buffer.alloc(512 + payload.length);
  const put = (at, value) => bigEndian ? output.writeInt32BE(value, at) : output.writeInt32LE(value, at);
  put(0, 0x9e2a83c1 | 0);
  put(4, ue5 ? -8 : -7);
  put(12, 522);
  if (ue5) put(16, 1009);
  const shift = ue5 ? 4 : 0;
  put(24 + shift, output.length); // TotalHeaderSize follows an empty custom-version container.
  put(32 + shift, cooked ? 0x200 : 0); // Empty folder name.
  if (table) put(88 + shift + (ue5 ? 8 : 0), 128);
  put(128, 1);
  let pos = 132;
  for (const name of ['Texture2D', 'Art.Thumbnail']) {
    put(pos, name.length + 1);
    output.write(name, pos + 4);
    pos += 5 + name.length;
  }
  put(pos, 256);
  put(256, width); put(260, height); put(264, payload.length);
  payload.copy(output, 268);
  return output;
}
async function unreal(name, data) { return unrealAssetPreview(await file(name, data), imageResult, rawResult); }

test('Unreal thumbnail table decodes BGRA pixels in little- and big-endian packages', async () => {
  for (const opts of [{}, { bigEndian: true }, { ue5: true }]) {
    const result = await unreal('raw.umap', unrealPackage(Buffer.from([7, 12, 33, 56]), 1, 1, opts));
    assert.deepEqual([...(await pixels(result))], [33, 12, 7, 56]);
  }
});

test('Unreal fallback requires package magic, thumbnail dimensions and a decodable PNG/JPEG', async () => {
  for (const encoded of [png, await sharp(png).jpeg().toBuffer()]) {
    const data = unrealPackage(encoded, 16, 16, { table: false });
    assert.equal((await unreal('fallback.uasset', data)).width, 16);
    data.writeInt32LE(17, 256);
    assert.equal(await unreal('mismatch.uasset', data), null);
    data.fill(0, 0, 4);
    assert.equal(await unreal('false.uasset', data), null);
  }
  assert.equal(await unreal('cooked.uasset', unrealPackage(png, 16, 16, { cooked: true })), null);
  assert.equal(await unreal('empty.umap', unrealPackage(Buffer.alloc(0), 0, 0)), null);
});
function dds(code, payload, options = {}) {
  const header = Buffer.alloc(code === 'DX10' ? 148 : 128);
  header.write('DDS '); header.writeUInt32LE(124, 4);
  header.writeUInt32LE(0x1007 | (code ? 0x80000 : 8), 8);
  header.writeUInt32LE(options.height || 4, 12); header.writeUInt32LE(options.width || 4, 16);
  header.writeUInt32LE(options.pitch || payload.length, 20); header.writeUInt32LE(32, 76);
  header.writeUInt32LE(code ? 4 : 0x41, 80); header.writeUInt32LE(0x1000, 108);
  if (code) header.write(code, 84);
  else {
    header.writeUInt32LE(32, 88);
    [0xff, 0xff00, 0xff0000, 0xff000000].forEach((mask, i) => header.writeUInt32LE(mask, 92 + 4 * i));
  }
  if (code === 'DX10') {
    header.writeUInt32LE(options.dxgi, 128); header.writeUInt32LE(3, 132); header.writeUInt32LE(1, 140);
  }
  return concat(header, payload);
}
async function texture(name, data) { return texturePreview(await file(name, data), rawResult); }
test('grid textures use WebP without enlarging the top mip level', async () => {
  const input = await file('grid.dds', dds('DXT1', Buffer.from('00f8e00700000000', 'hex')));
  const result = await createPreview(input, { native: false, thumbnail: true });
  assert.equal(result.kind, 'image', result.reason);
  assert.match(result.dataUrl, /^data:image\/webp;base64,/);
  assert.deepEqual([result.width, result.height, result.originalWidth, result.originalHeight], [4, 4, 4, 4]);
});
test('DDS BC1/2/3/4/5, DX10 and uncompressed RGBA with row pitch', async () => {
  const red = Buffer.from([0, 248, 0, 0, 0, 0, 0, 0]);
  const gray = Buffer.from([128, 0, 0, 0, 0, 0, 0, 0]);
  for (const [code, block, expected, opts] of [
    ['DXT1', red, [255, 0, 0, 255]],
    ['DXT3', concat(Buffer.alloc(8, 0xaa), red), [255, 0, 0, 170]],
    ['DXT5', concat(gray, red), [255, 0, 0, 128]],
    ['ATI2', concat(gray, gray), [128, 128, 255, 255]],
    ['DX10', red, [255, 0, 0, 255], { dxgi: 71 }],
    ['', Buffer.from([20, 40, 60, 255, 0, 0, 0, 0, 9, 8, 7, 255, 0, 0, 0, 0]), [20, 40, 60, 255], { width: 1, height: 2, pitch: 8 }],
  ]) {
    const rgba = await pixels(await texture('sample.dds', dds(code, block, opts)));
    assert.deepEqual([...rgba.subarray(0, 4)], expected, code);
    if (!code) assert.deepEqual([...rgba.subarray(4, 8)], [9, 8, 7, 255]);
  }
  const bc4 = await pixels(await texture('r.dds', dds('ATI1', gray)));
  assert.equal(bc4[0], 128);
});

test('BC6H signed and unsigned and BC7 match Direct3D pixel values in every mode', async () => {
  // Golden RGBA digests from a D3D11 WARP float readback, after the viewer's HDR tone curve.
  const hashes = {
    95: 'd0d540f2a61dd97590d3172a55859ded14db7359931b019f2d5e46c2c7189c21',
    96: 'c4f976fc9df0ebf65616b7c420e8bb82e631c74ed72230531e9b73fb943e327b',
    98: '65633d3c642295edf57d78f172348a37d23b0d7388e0040f2767d6a0e95b04db',
  };
  for (const dxgi of [95, 96, 98, 99]) {
    const format = dxgi === 99 ? 98 : dxgi;
    const modes = format === 98 ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 6, 10, 14, 18, 22, 26, 30, 3, 7, 11, 15];
    const blocks = [];
    for (const mode of modes) {
      const bits = format === 98 ? mode + 1 : mode < 2 ? 2 : 5;
      for (let r = 0; r < 16; r++) {
        const block = createHash('sha256').update(`bptc/${format}/${mode}/${r}`).digest().subarray(0, 16);
        block[0] = (block[0] & ~((1 << bits) - 1)) | (format === 98 ? 1 << mode : mode);
        blocks.push(block);
      }
    }
    const input = dds('DX10', Buffer.concat(blocks), { dxgi, width: blocks.length * 4 });
    const result = await texturePreview(await file('modes.dds', input), raw => raw);
    assert.equal(createHash('sha256').update(result.data).digest('hex'), hashes[format], String(dxgi));
    assert.equal((await texture('short.dds', input.subarray(0, -1))).kind, 'unavailable');
    const vk = { 95: 143, 96: 144, 98: 145, 99: 146 }[dxgi];
    const compressed = ktx2(vk, Buffer.concat(blocks), 2);
    compressed.writeUInt32LE(blocks.length * 4, 20);
    const ktxImage = await texturePreview(await file('modes.ktx2', compressed), raw => raw);
    assert.deepEqual(ktxImage.data, result.data);
  }
});

test('Radiance uncompressed and per-channel RLE yield the same tone-mapped pixel', async () => {
  const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n';
  const rle = concat(header + '-Y 1 +X 8\n', [2, 2, 0, 8, 136, 128, 136, 64, 136, 0, 136, 129]);
  const plain = concat(header + '-Y 1 +X 1\n', [128, 64, 0, 129]);
  const a = await pixels(await texture('rle.hdr', rle));
  const b = await pixels(await texture('plain.hdr', plain));
  assert.deepEqual(a.subarray(0, 4), b);
  assert.ok(Math.abs(b[0] - 186) <= 1);
  assert.ok(Math.abs(b[1] - 155) <= 1);
  assert.equal(b[2], 0);
});

function exrAttribute(name, type, value) { return concat(name + '\0' + type + '\0', int(value.length), value); }

test('all four Radiance scan orders place the same colors at the top left and bottom right', async () => {
  const colors = [[128, 0, 0, 129], [0, 128, 0, 129], [0, 0, 128, 129], [0, 0, 0, 0]];
  for (const [y, x, order] of [['-', '+', [0, 1, 2, 3]], ['+', '+', [2, 3, 0, 1]],
    ['-', '-', [1, 0, 3, 2]], ['+', '-', [3, 2, 1, 0]]]) {
    const encoded = concat(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n${y}Y 2 ${x}X 2\n`, ...order.map(i => colors[i]));
    const raw = await texturePreview(await file('scan-order.hdr', encoded), raw => raw);
    assert.deepEqual([...raw.data], [186, 0, 0, 255, 0, 186, 0, 255, 0, 0, 186, 255, 0, 0, 0, 255]);
  }
});

function exr(compression, floatType) {
  const width = 48, height = compression === 3 ? 2 : 1;
  const channel = concat('Y\0', int(floatType), Buffer.alloc(4), int(1), int(1), [0]);
  const header = concat(Buffer.from('762f310102000000', 'hex'),
    exrAttribute('channels', 'chlist', channel),
    exrAttribute('compression', 'compression', Buffer.from([compression])),
    exrAttribute('dataWindow', 'box2i', concat(int(-2), int(4), int(width - 3), int(height + 3))),
    exrAttribute('displayWindow', 'box2i', concat(int(-2), int(4), int(width - 3), int(height + 3))),
    exrAttribute('lineOrder', 'lineOrder', Buffer.from([0])),
    exrAttribute('pixelAspectRatio', 'float', floats(1)),
    exrAttribute('screenWindowCenter', 'v2f', floats(0, 0)),
    exrAttribute('screenWindowWidth', 'float', floats(1)), [0]);
  const stride = floatType === 1 ? 2 : 4;
  const raw = Buffer.alloc(width * height * stride);
  for (let n = 0; n < width * height; n++) {
    const bright = n % width < 24;
    if (floatType === 1) raw.writeUInt16LE(bright ? 0x3c00 : 0x3400, n * stride);
    else raw.writeFloatLE(bright ? 1 : 0.25, n * stride);
  }
  let payload = raw;
  if (compression) {
    const filtered = Buffer.alloc(raw.length);
    for (let i = 0; i < raw.length; i++) filtered[(i % 2) * (raw.length / 2) + (i >> 1)] = raw[i];
    for (let i = filtered.length - 1; i > 0; i--) filtered[i] = filtered[i] - filtered[i - 1] + 128;
    if (compression === 1) {
      const runs = [];
      for (let i = 0; i < filtered.length;) {
        let n = 1;
        while (n < 128 && filtered[i + n] === filtered[i]) n++;
        runs.push(n - 1, filtered[i]); i += n;
      }
      payload = Buffer.from(runs);
    } else payload = zlib.deflateSync(filtered);
    if (payload.length >= raw.length) payload = raw;
  }
  return concat(header, long(header.length + 8), int(4), int(payload.length), payload);
}
test('OpenEXR HALF and FLOAT scanlines decode raw, RLE, ZIPS and multi-row ZIP', async () => {
  for (const compression of [0, 1, 2, 3]) for (const channelType of [1, 2]) {
    const image = await texture('scan.exr', exr(compression, channelType));
    const data = await pixels(image);
    for (const row of [0, image.height - 1]) {
      const pos = 4 * row * image.width;
      assert.ok(Math.abs(data[pos] - 186) <= 1, 'Reinhard(1)');
      assert.ok(Math.abs(data[pos + 4 * 24] - 123) <= 1, 'Reinhard(0.25)');
      assert.equal(data[pos], data[pos + 2]);
    }
  }
});

const ktxMagic = version => Buffer.from('ab4b545820' + version + 'bb0d0a1a0a', 'hex');
test('PIZ scanlines recover HALF and FLOAT RGBA across a partial last chunk', async () => {
  const { DataTexture, RGBAFormat, FloatType, HalfFloatType } = await import('three');
  const { EXRExporter, PIZ_COMPRESSION } = await import('three/examples/jsm/exporters/EXRExporter.js');
  const width = 65, height = 41;
  const values = new Float32Array(width * height * 4);
  for (let p = 0; p < width * height; p++) values.set([p % width < 25 ? 2 : 1, 0.5, 0.125, 0.75], 4 * p);
  const input = new DataTexture(values, width, height, RGBAFormat, FloatType);
  for (const type of [HalfFloatType, FloatType]) {
    const encoded = Buffer.from(await new EXRExporter().parse(input, { compression: PIZ_COMPRESSION, type }));
    assert.ok(encoded.length < values.length / 2);
    const result = await texturePreview(await file('piz.exr', encoded), raw => raw);
    assert.equal(result.width, width, result.reason);
    assert.equal(result.height, height);
    for (let p = 0; p < width * height; p++) {
      assert.deepEqual([...result.data.subarray(4 * p, 4 * p + 4)], [p % width < 25 ? 212 : 186, 155, 94, 191]);
    }
    assert.equal((await texture('short-piz.exr', encoded.subarray(0, -1))).kind, 'unavailable');
    // Follow the scanline offset table to the first PIZ chunk, then corrupt its bitmap.
    let pos = 8;
    while (encoded[pos]) {
      pos = encoded.indexOf(0, encoded.indexOf(0, pos) + 1) + 1;
      pos += 4 + encoded.readUInt32LE(pos);
    }
    const chunk = Number(encoded.readBigUInt64LE(pos + 1)) + 8;
    const invalid = Buffer.from(encoded);
    invalid.writeUInt16LE(8192, chunk + 2);
    assert.equal((await texture('invalid-piz.exr', invalid)).kind, 'unavailable');
  }
});
function ktx1(internal, payload, compressed = false) {
  const fields = [0x04030201, compressed ? 0 : 0x1401, 1, compressed ? 0 : 0x1908, internal, 0x1908,
    compressed ? 4 : 1, compressed ? 4 : 1, 0, 0, 1, 1, 0];
  return concat(ktxMagic('3131'), ...fields.map(int), int(payload.length), payload);
}
function ktx2(vk, payload, compression = 0, legacyZlib = false) {
  const level = compression === 2 && !legacyZlib ? zlib.zstdCompressSync(payload)
    : compression ? zlib.deflateSync(payload) : payload;
  const fields = [vk, 1, vk === 37 ? 1 : 4, vk === 37 ? 1 : 4, 0, 0, 1, 1, compression, 0, 0, 0, 0];
  return concat(ktxMagic('3230'), ...fields.map(int), long(0), long(0), long(104), long(level.length), long(payload.length), level);
}
test('KTX top mip pixels, BC payloads, zlib and unsupported formats', async () => {
  const pixel = Buffer.from([10, 90, 30, 255]), block = Buffer.from([0, 248, 0, 0, 0, 0, 0, 0]);
  for (const [name, data, color] of [
    ['pixel.ktx', ktx1(0x8058, pixel), pixel], ['pixel.ktx2', ktx2(37, pixel), pixel],
    ['zip.ktx2', ktx2(37, pixel, 3), pixel], ['zstd.ktx2', ktx2(37, pixel, 2), pixel],
    ['legacy.ktx2', ktx2(37, pixel, 2, true), pixel],
    ['bc.ktx', ktx1(0x83f1, block, true), [255, 0, 0, 255]], ['bc.ktx2', ktx2(133, block), [255, 0, 0, 255]],
  ]) assert.deepEqual([...(await pixels(await texture(name, data))).subarray(0, 4)], [...color], name);
  for (const [name, data] of [['astc.ktx', ktx1(0x93b0, block, true)], ['etc2.ktx2', ktx2(147, block)]]) {
    const result = await texture(name, data);
    assert.equal(result.kind, 'unavailable'); assert.match(result.reason, /4\s*[×x]\s*4/);
  }
});
const skelString = text => concat([Buffer.byteLength(text) + 1], text);
test('KTX2 bounds declared, inflated and truncated Zstandard levels', async () => {
  const sample = ktx2(37, Buffer.from([255, 0, 0, 255]), 2);
  const tooLarge = Buffer.from(sample);
  tooLarge.writeBigUInt64LE(64n * 1024n * 1024n + 1n, 96);
  const expandsPastLimit = ktx2(37, Buffer.alloc(4096), 2);
  expandsPastLimit.writeBigUInt64LE(4n, 96);
  const short = Buffer.from(sample.subarray(0, -1));
  short.writeBigUInt64LE(BigInt(short.length - 104), 88);
  for (const bytes of [tooLarge, expandsPastLimit, short]) {
    assert.equal((await texture('broken.ktx2', bytes)).kind, 'unavailable');
  }
});

test('KTX2 BC4 and BC5 signed and unsigned endpoints decode to RGBA', async () => {
  const first = Buffer.alloc(8), second = Buffer.alloc(8);
  first[0] = 128;
  for (const [vk, expected] of [[139, [128, 0, 0, 255]], [140, [0, 0, 0, 255]],
    [141, [128, 0, 128, 255]], [142, [0, 128, 128, 255]]]) {
    const bytes = ktx2(vk, vk < 141 ? first : concat(first, second));
    const raw = await texturePreview(await file('endpoints.ktx2', bytes), raw => raw);
    assert.deepEqual([...raw.data.subarray(0, 4)], expected);
  }
});

test('offline Basis transcodes a solid UASTC block with and without Zstandard', async () => {
  const { createDefaultContainer, write } = await import('three/examples/jsm/libs/ktx-parse.module.js');
  const container = createDefaultContainer();
  Object.assign(container, { pixelWidth: 4, pixelHeight: 4, levelCount: 1 });
  Object.assign(container.dataFormatDescriptor[0], {
    colorModel: 166, texelBlockDimension: [3, 3, 0, 0], bytesPlane: [16, 0, 0, 0, 0, 0, 0, 0],
    samples: [{ bitOffset: 0, bitLength: 127, channelType: 3, samplePosition: [0, 0, 0, 0], sampleLower: 0, sampleUpper: 0xffffffff }],
  });
  const block = Buffer.alloc(16);
  // Solid-color UASTC mode 8 has a five-bit prefix followed by four byte channels.
  block.writeBigUInt64LE(0x17n | (0xff563412n << 5n));
  for (const scheme of [0, 2]) {
    container.supercompressionScheme = scheme;
    container.levels = [{ levelData: scheme ? zlib.zstdCompressSync(block) : block, uncompressedByteLength: block.length }];
    const raw = await texturePreview(await file('solid.ktx2', write(container)), raw => raw);
    assert.equal(raw.width, 4, raw.reason);
    assert.deepEqual(raw.data, Buffer.alloc(64, Buffer.from([0x12, 0x34, 0x56, 0xff])));
  }
});

function asepriteLayers(layers) {
  const chunks = [];
  const chunk = (type, data) => {
    const header = Buffer.alloc(6);
    header.writeUInt32LE(6 + data.length);
    header.writeUInt16LE(type, 4);
    chunks.push(header, data);
  };
  for (const [index, { layerType, celType, blend = 0 }] of layers.entries()) {
    const layer = Buffer.alloc(layerType === 2 ? 22 : 18);
    layer.writeUInt16LE(1);
    layer.writeUInt16LE(layerType, 2);
    layer.writeUInt16LE(blend, 10);
    layer[12] = 255;
    chunk(0x2004, layer);
    const cel = Buffer.alloc(celType === 3 ? 48 : 24);
    cel.writeUInt16LE(index);
    cel[6] = 255;
    cel.writeUInt16LE(celType, 7);
    cel.writeUInt16LE(1, 16);
    cel.writeUInt16LE(1, 18);
    if (celType === 0) cel.fill(255, 20);
    chunk(0x2005, cel);
  }
  const header = Buffer.alloc(144);
  const frameSize = 16 + chunks.reduce((sum, part) => sum + part.length, 0);
  header.writeUInt32LE(128 + frameSize);
  header.writeUInt16LE(0xa5e0, 4);
  for (const offset of [6, 8, 10]) header.writeUInt16LE(1, offset);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(frameSize, 128);
  header.writeUInt16LE(0xf1fa, 132);
  header.writeUInt16LE(layers.length * 2, 134);
  return concat(header, ...chunks);
}

test('a static Aseprite grid preview keeps small pixel art at native size', async () => {
  const input = await file('grid.ase', asepriteLayers([{ layerType: 0, celType: 0 }]));
  const result = await createPreview(input, { native: false, thumbnail: true });
  assert.match(result.dataUrl, /^data:image\/webp;base64,/);
  assert.deepEqual([result.width, result.height, result.originalWidth, result.originalHeight], [1, 1, 1, 1]);
  assert.equal(result.fullResolution, false);
});

test('Aseprite labels skipped tilemap layers and cels, and names unsupported blends', async () => {
  const tile = { layerType: 2, celType: 3 };
  const decode = async layers => createPreview(await file('layers.ase', asepriteLayers(layers)), { native: false, fullResolution: true });
  for (const layer of [tile, { layerType: 0, celType: 3 }, { layerType: 2, celType: 0 }]) {
    const result = await decode([layer]);
    assert.equal(result.kind, 'unavailable');
    assert.match(result.reason, /타일맵/);
  }
  const mixed = await decode([tile, { layerType: 0, celType: 0, blend: 18 }]);
  assert.equal(mixed.kind, 'image');
  assert.match(mixed.note, /Divide/);
  assert.match(mixed.note, /타일맵/);
});
test('Spine atlas combines page sizes, regions and JSON skeleton metadata within the root', async () => {
  const atlas = await file('spine/hero.atlas', 'hero.png\nsize: 16,16\nfilter: Linear,Linear\nbody\n  bounds: 0,0,8,8\n\n../../secret.png\nsize: 2,2\n');
  await file('spine/hero.png', png);
  await file('spine/hero.json', JSON.stringify({ skeleton: { spine: '4.1.24' }, skins: [{ name: 'summer' }], animations: { walk: {} } }));
  const result = await spinePreview(atlas, options(), imageResult);
  assert.equal(result.subtype, 'spine');
  assert.deepEqual(result.gallery.map(g => g.label), ['hero.png']);
  const text = JSON.stringify(result.sections);
  for (const field of ['16 × 16', 'body', 'summer', 'walk']) assert.ok(text.includes(field), field);
  assert.ok(result.meta.some(pair => pair.value === '4.1.24'));
  const nested = await spinePreview(atlas, options(1), imageResult);
  assert.equal(nested.gallery.length, 0);
  assert.ok(!JSON.stringify(nested.sections).includes('summer'));
});

test('Spine binary versions, adjacent images and project fallback', async () => {
  for (const [version, hash] of [['3.8.99', skelString('abc')], ['4.2.17', Buffer.alloc(8)]]) {
    const skel = await file('skeleton/character.skel', concat(hash, skelString(version)));
    await file('skeleton/character.png', png);
    const result = await spinePreview(skel, options(), imageResult);
    assert.equal(result.gallery.length, 1);
    assert.ok(result.meta.some(pair => pair.value === version));
  }
  const project = await file('skeleton/character.spine', 'Spine 4.2.17\n');
  assert.equal((await spinePreview(project, options(), imageResult)).subtype, 'spine');
  const standalone = await spinePreview(project, options(1), imageResult);
  assert.deepEqual(standalone.gallery, []);
  assert.ok(standalone.meta.some(pair => pair.value === '4.2.17'));
  const bad = await file('skeleton/bad.skel', concat(skelString('a'), skelString('not-a-version')));
  assert.equal(await spinePreview(bad, options(), imageResult), null);
});

test('Live2D links a moc to its actual descriptor, lists motions and normalizes representative textures', async () => {
  const description = { Version: 3, FileReferences: {
    Moc: 'doll.moc3', Textures: ['t/main.png'], Physics: 'hair.physics3.json', Pose: 'base.pose3.json',
    Expressions: [{ Name: 'Smile', File: 'smile.exp3.json' }], Motions: { Idle: [{ File: 'idle.motion3.json' }] },
  } };
  await file('live/t/main.png', png);
  const descriptor = await file('live/character.model3.json', JSON.stringify(description));
  const moc = await file('live/doll.moc3', concat('MOC3', [4]));
  for (const input of [descriptor, moc]) {
    const result = await live2dPreview(input, options(), imageResult);
    assert.equal(result.subtype, 'live2d');
    assert.equal(result.gallery.length, 1);
    assert.ok(result.thumbnailDataUrl.startsWith('data:image/png;base64,'));
    const detail = JSON.stringify(result.sections);
    for (const label of ['Smile', 'Idle', 'idle.motion3.json', 'hair.physics3.json', 'base.pose3.json']) assert.ok(detail.includes(label), label);
  }
  await file('live/icon.png', png);
  const competing = await live2dPreview(descriptor, options(), imageResult);
  assert.deepEqual(competing.gallery.map(item => item.label), ['main.png', 'icon.png']);
  const isolated = await live2dPreview(moc, options(1), imageResult);
  assert.equal(isolated.thumbnailDataUrl, null);
  assert.ok(isolated.meta.some(item => item.value === '4.2'));
  for (const ext of ['can3', 'cmo3']) {
    const embedded = await file('live/source.' + ext, concat('Live2D', png, 'trailing bytes'));
    assert.equal((await live2dPreview(embedded, options(), imageResult)).width, 16);
    assert.equal(await live2dPreview(await file('live/empty.' + ext, 'empty'), options(), imageResult), null);
  }
});

function blend(bigEndian = false) {
  const header = Buffer.from(bigEndian ? 'BLENDER_V280' : 'BLENDER-v300');
  const block = Buffer.alloc(bigEndian ? 20 : 24);
  const i32 = value => { const out = Buffer.alloc(4); bigEndian ? out.writeInt32BE(value) : out.writeInt32LE(value); return out; };
  block.write('TEST'); i32(16).copy(block, 4);
  return concat(header, block, i32(1), i32(2), [0, 0, 255, 255, 255, 0, 0, 255]);
}
test('Blender renders vertically flipped thumbnails across both endians, pointer widths, gzip and Zstandard', async () => {
  const raw = blend();
  const frames = concat(zlib.zstdCompressSync(raw.subarray(0, 12)), zlib.zstdCompressSync(raw.subarray(12)));
  for (const source of [raw, blend(true), zlib.gzipSync(raw), zlib.zstdCompressSync(blend(true)), frames]) {
    const result = await blendPreview(await file('model.blend', source), imageResult, rawResult);
    assert.deepEqual([...(await pixels(result))], [255, 0, 0, 255, 0, 0, 255, 255]);
  }
  assert.equal((await blendPreview(await file('zstd.blend', Buffer.from('28b52ffd', 'hex')), imageResult, rawResult)).kind, 'unavailable');
});

function glb(doc, binary) {
  const paddedChunk = (type, bytes, pad) => {
    const payload = concat(bytes, Buffer.alloc((4 - bytes.length % 4) % 4, pad));
    return concat(int(payload.length), type, payload);
  };
  const chunks = [paddedChunk('JSON', Buffer.from(JSON.stringify(doc)), 32)];
  if (binary) chunks.push(paddedChunk('BIN\0', binary, 0));
  const body = concat(...chunks);
  return concat('glTF', int(2), int(12 + body.length), body);
}
async function model(name, data, opts = options()) { return model3dPreview(await file(name, data), opts); }

test('GLB preserves valid bytes and VRM 0.x and 1.0 resolve the correct embedded image', async () => {
  const base = { asset: { version: '2.0' }, buffers: [{ byteLength: 4 + png.length }],
    bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: png.length }], images: [{ bufferView: 0, mimeType: 'image/png' }] };
  for (const [ext, extension, title] of [
    ['glb', {}, ''], ['vrm', { VRM: { meta: { title: 'Legacy', author: 'Author', version: '1', texture: 0 } } }, 'Legacy'],
    ['vrm', { VRMC_vrm: { meta: { name: 'Modern', authors: ['Author'], version: '1', thumbnailImage: 0 } } }, 'Modern'],
  ]) {
    const data = glb({ ...base, textures: [{ source: 0 }], extensions: extension }, concat(int(0), png));
    const result = await model('avatar.' + ext, data);
    assert.equal(result.kind, 'model3d');
    assert.deepEqual(Buffer.from(result.bytes), data);
    if (title) {
      assert.equal(result.meta.title, title); assert.equal(result.meta.author, 'Author');
      assert.deepEqual(await sharp(Buffer.from(result.thumbnailDataUrl.split(',')[1], 'base64')).raw().toBuffer(), await sharp(png).raw().toBuffer());
    }
  }
});

test('glTF resolves escaped local names and removes unavailable, external and escaping URIs', async () => {
  const directory = path.join(root, 'scope');
  await file('outside.bin', 'secret');
  await file('scope/model data.bin', 'safe');
  const document = { asset: { version: '2.0' }, buffers: [
    { byteLength: 4, uri: 'model%20data.bin' }, { byteLength: 6, uri: '../outside.bin' },
    { byteLength: 6, uri: 'https://invalid.test/a.bin' }, { byteLength: 6, uri: '%2e%2e%2foutside.bin' },
  ] };
  const input = await file('scope/mesh.gltf', JSON.stringify(document));
  const result = await model3dPreview(input, { root: directory, archiveDepth: 0 });
  assert.deepEqual(Object.keys(result.resources), ['model%20data.bin']);
  assert.equal(result.resources['model%20data.bin'], 'data:application/octet-stream;base64,c2FmZQ==');
  const saved = Buffer.from(result.bytes).toString();
  assert.ok(!saved.includes('outside.bin') && !saved.includes('https:'));
  const nested = await model3dPreview(input, { root: directory, archiveDepth: 1 });
  assert.equal(Object.keys(nested.resources).length, 0);
});

test('Companion readers reject a directory symlink even if its target lies inside the root', async () => {
  await file('links/real/sheet.png', png);
  await fs.symlink(path.join(root, 'links/real'), path.join(root, 'links/alias'), 'junction');
  const descriptor = await file('links/link.model3.json', JSON.stringify({ Version: 3, FileReferences: { Textures: ['alias/sheet.png'] } }));
  assert.equal((await live2dPreview(descriptor, options(), imageResult)).gallery.length, 0);
  const gltf = await model('links/link.gltf', JSON.stringify({ asset: { version: '2.0' }, images: [{ uri: 'alias/sheet.png' }] }));
  assert.deepEqual(Object.keys(gltf.resources), []);
});

test('OBJ materials and diffuse maps resolve relative to the MTL and archive mode counts only geometry', async () => {
  const source = 'mtllib mat/hero.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  await file('obj/mat/hero.mtl', 'newmtl Main\nKd 1 0 0\nmap_Kd paint.png\n');
  await file('obj/mat/paint.png', png);
  const result = await model('obj/hero.obj', source);
  assert.equal(result.meta.vertices, 3);
  assert.equal(result.meta.faces, 1);
  assert.ok(result.resources['mat/hero.mtl'].startsWith('data:text/plain'));
  assert.ok(result.resources['mat/paint.png'].startsWith('data:image/png;base64,'));
  const nested = await model('obj/nested.obj', source, options(1));
  assert.equal(Object.keys(nested.resources).length, 0);
});

test('Binary and ASCII STL count facets and FBX validates its signature', async () => {
  const triangle = concat(Buffer.alloc(80), int(1), floats(0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0), [0, 0]);
  const ascii = 'solid Triangle\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid Triangle\n';
  for (const data of [triangle, ascii]) assert.equal((await model('geometry.stl', data)).meta.faces, 1);
  const invalid = await model('invalid.stl', triangle.subarray(0, 86));
  assert.equal(invalid.kind, 'unavailable');
  for (const data of [concat('Kaydara FBX Binary  \0\x1a\0', int(7400)), '; FBX 7.4.0 project file\nFBXHeaderExtension: {}']) {
    assert.equal((await model('model.fbx', data)).format, 'fbx');
  }
  assert.equal((await model('invalid.fbx', 'text')).kind, 'unavailable');
});
test('ASCII and binary FBX resolve companion image paths with bounded missing names', async () => {
  await file('fbx/textures/paint.png', png);
  const refs = ['textures\\paint.png', 'missing.jpg', 'missing.jpg'];
  const ascii = '; FBX 7.4.0 project file\n' + refs.map(name => 'RelativeFilename: "' + name + '"').join('\n');
  const header = concat('Kaydara FBX Binary  \0\x1a\0', int(7400));
  const nodes = [header];
  let offset = header.length;
  for (const value of refs) {
    const key = 'RelativeFilename', prop = concat('S', int(Buffer.byteLength(value)), value);
    offset += 13 + key.length + prop.length;
    nodes.push(concat(int(offset), int(1), int(prop.length), [key.length], key, prop));
  }
  for (const data of [ascii, Buffer.concat([...nodes, Buffer.alloc(13)])]) {
    const result = await model('fbx/model.fbx', data);
    assert.equal(result.format, 'fbx', result.reason);
    assert.equal(result.resources['textures/paint.png'], 'data:image/png;base64,' + png.toString('base64'));
    assert.deepEqual(result.missingTextures, ['missing.jpg']);
    const archive = await model('fbx/model.fbx', data, options(1));
    assert.deepEqual(Object.keys(archive.resources), []);
  }
});

test('unsupported KTX2 and malformed model use same-name companions while retaining their original errors', async () => {
  for (const [ext, data] of [['ktx2', ktx2(147, Buffer.alloc(16))], ['fbx', 'invalid']]) {
    const stem = 'fallback/' + ext;
    const input = await file(stem + '.' + ext, data);
    const failed = await createPreview(input, { ...options(), native: false });
    assert.equal(failed.kind, 'unavailable');
    assert.match(failed.reason, ext === 'ktx2' ? /KTX2 VkFormat 147/ : /3D/);
    await file(stem + '.png', png);
    const result = await createPreview(input, { ...options(), native: false });
    assert.equal(result.kind, 'image', result.reason);
    assert.equal(result.source, '같은 이름의 이미지 파일');
  }
});

function mmdVertices(pmx) {
  return [[0, 0, 0], [1, 0, 0], [0, 1, 0]].map(([x, y, z]) => concat(
    floats(x, y, z, 0, 0, 1, x, y), pmx ? concat([0, 0], floats(1)) : Buffer.from([0, 0, 0, 0, 100, 0])));
}
function pmx(utf16 = false) {
  function str(s) { const b = Buffer.from(s, utf16 ? 'utf16le' : 'utf8'); return concat(int(b.length), b); }
  return concat('PMX ', floats(utf16 ? 2.1 : 2), [8, utf16 ? 0 : 1, 0, 1, 1, 1, 1, 1, 1],
    str('모델'), str('Model'), str(''), str(''), int(3), ...mmdVertices(true), int(3), [0, 1, 2],
    int(1), str('paint.png'), int(1), str('천'), str('cloth'), floats(1, 0.5, 0, 1),
    Buffer.alloc(12 + 4 + 12 + 1 + 16 + 4), [0, 255, 0, 1, 0], str(''), int(3),
    int(0), int(0), int(0), int(0), int(0), ...(utf16 ? [int(0)] : []));
}
function pmd() {
  const title = Buffer.alloc(20); Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]).copy(title); // テスト
  const texture = Buffer.alloc(20); texture.write('paint.png');
  return concat('Pmd', floats(1), title, Buffer.alloc(256), int(3), ...mmdVertices(false), int(3),
    [0, 0, 1, 0, 2, 0], int(1), floats(1, 0.5, 0, 1), Buffer.alloc(30), int(3), texture,
    Buffer.alloc(2 + 2 + 2 + 1 + 1 + 4)); // Empty bone, IK, morph and display lists.
}

test('PMX 2.0/2.1 and PMD decode actual geometry, material ranges and local textures', async () => {
  await file('mmd/paint.png', png);
  for (const [ext, data, title] of [['pmx', pmx(), '모델'], ['pmx', pmx(true), '모델'], ['pmd', pmd(), 'テスト']]) {
    const result = await model('mmd/mesh.' + ext, data);
    assert.equal(result.kind, 'model3d', result.reason);
    assert.equal(result.bytes, null);
    assert.deepEqual(result.meta, { title, vertices: 3, faces: 1 });
    const mesh = result.meshData;
    assert.deepEqual(mesh.indices, [0, 1, 2]);
    assert.deepEqual(mesh.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
    assert.deepEqual(mesh.uvs, [0, 0, 1, 0, 0, 1]);
    assert.deepEqual(mesh.groups, [{ start: 0, count: 3, materialIndex: 0 }]);
    assert.deepEqual(mesh.materials[0].diffuse, [1, 0.5, 0, 1]);
    assert.ok(mesh.materials[0].textureDataUrl.startsWith('data:image/png;base64,'));
    const nested = await model('mmd/nested.' + ext, data, options(1));
    assert.equal(nested.meshData.materials[0].textureDataUrl, null);
  }
});

test('Binary parsers reject out-of-bounds structures, excessive declarations and sparse oversized files', async () => {
  const bigPixels = dds('DXT1', Buffer.alloc(8), { width: 100000, height: 100000 });
  for (const [name, bytes] of [['huge.dds', bigPixels], ['bad.hdr', '#?RGBE\n\n-Y 1 +X 8\n'],
    ['bad.exr', exr(3, 2).subarray(0, 30)], ['bad.ktx', ktx1(0x8058, Buffer.alloc(0))],
    ['bad.ktx2', ktx2(37, Buffer.alloc(0))]]) assert.equal((await texture(name, bytes)).kind, 'unavailable', name);
  for (const [name, bytes] of [['bad.pmx', pmx().subarray(0, 51)], ['bad.pmd', pmd().subarray(0, 283)],
    ['bad.glb', concat('glTF', int(2), int(22), int(10000), 'JSON', '{}')]]) {
    assert.equal((await model(name, bytes)).kind, 'unavailable', name);
  }
  const target = await file('oversize.obj', '');
  await fs.truncate(target, 64 * 1024 * 1024 + 1);
  const tooBig = await model3dPreview(target, options());
  assert.equal(tooBig.kind, 'unavailable'); assert.match(tooBig.reason, /64/);
  const textureFile = await file('oversize.dds', '');
  await fs.truncate(textureFile, 64 * 1024 * 1024 + 1);
  assert.equal((await texturePreview(textureFile, rawResult)).kind, 'unavailable');
});
test('Spine 3.8 binary alone exposes a named skin and animation from the skeleton tables', async () => {
  const skeleton = concat(skelString('hash'), skelString('3.8.99'), Buffer.alloc(16), [0],
    [1], skelString('winter'), [1], skelString('root'), Buffer.alloc(32), [0, 0],
    [0, 0, 0, 0], [0], [1, 1, 0, 0, 0, 0, 0], [0], [1], skelString('wave'), Buffer.alloc(8));
  const target = await file('binary/rig.skel', skeleton);
  await file('binary/sheet.png', png);
  const atlas = await file('binary/rig.atlas', 'sheet.png\nsize: 16,16\nbody\n  xy: 0,0\n');
  for (const input of [target, atlas]) {
    const result = await spinePreview(input, options(), imageResult);
    const items = result.sections.flatMap(section => section.items);
    assert.ok(items.includes('winter'), input);
    assert.ok(items.includes('wave'), input);
  }
});

test('3D resource policy permits sibling directories inside the root and bounds declared accessor allocation', async () => {
  await file('shared.bin', Buffer.alloc(4));
  const result = await model('parts/mesh.gltf', JSON.stringify({ asset: { version: '2.0' },
    buffers: [{ byteLength: 4, uri: '../shared.bin' }] }));
  assert.ok(result.resources['../shared.bin'].startsWith('data:application/octet-stream;'));
  const huge = await model('parts/count.gltf', JSON.stringify({ asset: { version: '2.0' },
    accessors: [{ componentType: 5126, type: 'MAT4', count: 0x7fffffff }] }));
  assert.equal(huge.kind, 'unavailable');
  const blocked = await model('parts/blocked.obj', 'mtllib https://example.invalid/texture.mtl\nv 0 0 0\n');
  assert.ok(!Buffer.from(blocked.bytes).toString().includes('https:'));
});
test('Companion file and aggregate byte limits apply before resource data is returned', async () => {
  const { companionReader } = require('../src/subculture-preview.cjs');
  const input = await file('budgets/avatar.gltf', '{}');
  await file('budgets/a.bin', '1234');
  await file('budgets/b.bin', '5678');
  const bytes = companionReader(input, options(), { totalBytes: 7, maxFiles: 2 });
  assert.deepEqual(await bytes.read('a.bin'), Buffer.from('1234'));
  assert.equal(await bytes.read('b.bin'), null);
  const count = companionReader(input, options(), { totalBytes: 20, maxFiles: 1 });
  assert.deepEqual(await count.read('a.bin'), Buffer.from('1234'));
  assert.equal(await count.read('b.bin'), null);
  const target = await file('budgets/oversize.bin', '');
  await fs.truncate(target, 16 * 1024 * 1024 + 1);
  const single = companionReader(input, options(), { totalBytes: 32 * 1024 * 1024, maxFiles: 1 });
  assert.equal(await single.read('oversize.bin'), null);
});
