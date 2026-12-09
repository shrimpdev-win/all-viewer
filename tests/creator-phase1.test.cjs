const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { crc32, deflateSync, brotliCompressSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { zipSync } = require('fflate');
const sharp = require('sharp');
const { imageResult, createPreview } = require('../src/preview.cjs');
const { procreatePreview, brushsetPreview, sutPreview, abrPreview, affinityPreview,
  mdpPreview, saiPreview, extractValidatedPng } = require('../src/brush-preview.cjs');
const { asepritePreview } = require('../src/aseprite-preview.cjs');
const { xdtsPreview } = require('../src/xdts-preview.cjs');
const { epubPreview, epubChapter } = require('../src/epub-preview.cjs');
const { setLanguage, t } = require('../src/i18n.cjs');
const { fontPreview } = require('../src/font-preview.cjs');
const { audioPreview } = require('../src/audio-preview.cjs');
const { model3dPreview, blendPreview } = require('../src/model3d-preview.cjs');

function solid(color, width = 24, height = width) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

function dataBytes(url) {
  assert.match(url, /^data:[^,]+;base64,/);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

async function pixel(url, x = 0, y = 0) {
  const data = await sharp(dataBytes(url)).removeAlpha().toColourspace('srgb')
    .extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer();
  return [...data];
}

function zip(entries) {
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(entries)
    .map(([name, bytes]) => [name, typeof bytes === 'string' ? Buffer.from(bytes) : bytes]))));
}

async function tempFile(context, name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-phase1-'));
  const file = path.join(dir, name);
  context.after(async () => {
    await fs.rm(file, { force: true });
    await fs.rmdir(dir);
  });
  return file;
}

test('embedded PNG extraction validates CRC, bounds, scanlines and container signatures', async () => {
  const small = await solid('red'), large = await solid('blue', 48);
  const corrupt = Buffer.from(large);
  corrupt[corrupt.length - 1] ^= 1;
  const payload = Buffer.concat([corrupt, small, large, large.subarray(0, -4)]);
  assert.deepEqual(extractValidatedPng(payload), large);
  assert.deepEqual(extractValidatedPng(payload, { preferLargest: false }), small);
  assert.equal(extractValidatedPng(large, { maxDim: 32 }), null);
  const badSize = Buffer.from(large);
  badSize.writeUInt32BE(16, 16);
  badSize.writeUInt32BE(crc32(badSize.subarray(12, 29)), 29);
  assert.equal(extractValidatedPng(badSize), null);
  for (const ext of ['afdesign', 'afphoto', 'afpub']) {
    const preview = await affinityPreview(Buffer.concat([Buffer.from([0, 255, 75, 65]), payload]), ext, imageResult);
    assert.deepEqual(await pixel(preview.dataUrl), [0, 0, 255]);
  }
  const mdp = await mdpPreview(Buffer.concat([Buffer.from('mdipack'), small]), imageResult);
  assert.deepEqual(await pixel(mdp.dataUrl), [255, 0, 0]);
  for (const ext of ['sai', 'sai2']) {
    const preview = await saiPreview(Buffer.concat([Buffer.from('SAI-CANVAS-TYPE0'), small]), ext, imageResult);
    assert.deepEqual(await pixel(preview.dataUrl), [255, 0, 0]);
    assert.equal(await saiPreview(Buffer.concat([Buffer.from('SAI-CANVAS-TYPE9'), small]), ext, imageResult), null);
  }
  assert.equal(await mdpPreview(small, imageResult), null);
  assert.equal(await affinityPreview(large, 'afdesign', imageResult), null);
});

test('Procreate prefers QuickLook and brush sets render one tile per brush', async () => {
  const [red, blue, green] = await Promise.all(['red', 'blue', 'lime'].map(color => solid(color)));
  const doc = zip({ 'Alternate.png': blue, 'QuickLook/Thumbnail.png': red });
  assert.deepEqual(await pixel((await procreatePreview(doc, imageResult)).dataUrl), [255, 0, 0]);
  const fallback = await procreatePreview(zip({ 'Layers/a.png': green }), imageResult);
  assert.deepEqual(await pixel(fallback.dataUrl), [0, 255, 0]);
  const brushes = zip({ 'a/Shape.png': blue, 'a/QuickLook/Thumbnail.png': red, 'b/Shape.png': green,
    'c/Shape.png': blue });
  const sheet = await brushsetPreview(brushes, imageResult);
  assert.deepEqual([sheet.totalBrushes, sheet.shownBrushes], [3, 3]);
  const more = zip(Object.fromEntries(Array.from({ length: 19 }, (_, i) => [i + '/Shape.png', green])));
  const limited = await brushsetPreview(more, imageResult);
  assert.deepEqual([limited.totalBrushes, limited.shownBrushes], [19, 16]);
  assert.match(limited.source, /19.*16/);
  assert.match(sheet.source, /3/);
  assert.deepEqual(await pixel(sheet.dataUrl, sheet.width / 4, sheet.height / 4), [255, 0, 0]);
  assert.deepEqual(await pixel(sheet.dataUrl, sheet.width * 3 / 4, sheet.height / 4), [0, 255, 0]);
  assert.deepEqual(await pixel(sheet.dataUrl, sheet.width / 4, sheet.height * 3 / 4), [0, 0, 255]);
  await assert.rejects(procreatePreview(zip({ '../QuickLook/Thumbnail.png': red }), imageResult));
});

test('ZIP previews validate the declared size and checksum against decoded data', async () => {
  const data = zip({ 'QuickLook/Thumbnail.png': await solid('red') });
  const entry = data.indexOf(Buffer.from([80, 75, 1, 2]));
  assert.ok(entry > 0);
  const shortened = Buffer.from(data);
  shortened.writeUInt32LE(16, entry + 24);
  assert.equal(await procreatePreview(shortened, imageResult), null);
  const badCrc = Buffer.from(data);
  badCrc[entry + 16] ^= 1;
  assert.equal(await procreatePreview(badCrc, imageResult), null);
});

test('SUT reads a multi-page SQLite BLOB without changing the source and falls back to embedded PNG', async context => {
  const file = await tempFile(context, 'brush.sut');
  const samples = Buffer.alloc(128 * 128 * 3);
  for (let i = 0; i < samples.length; i++) samples[i] = (i * 89 + (i >>> 5) * 137) % 251;
  const original = await sharp(samples, { raw: { width: 128, height: 128, channels: 3 } }).png().toBuffer();
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA page_size=512; CREATE TABLE Variant (Thumbnail BLOB)');
    db.prepare('INSERT INTO Variant VALUES (?)').run(original);
  } finally { db.close(); }
  const before = await fs.readFile(file);
  assert.equal(extractValidatedPng(before), null);
  const preview = await sutPreview(file, imageResult);
  const raw = await sharp(dataBytes(preview.dataUrl)).raw().toBuffer();
  assert.deepEqual(raw, samples);
  assert.deepEqual(await fs.readFile(file), before);
  const tiny = await solid('blue');
  await fs.writeFile(file, Buffer.concat([Buffer.from('thumbnail'), tiny]));
  assert.deepEqual(await pixel((await sutPreview(file, imageResult)).dataUrl), [0, 0, 255]);
});

function be16(value) { const b = Buffer.alloc(2); b.writeUInt16BE(value); return b; }
function be32(value) { const b = Buffer.alloc(4); b.writeUInt32BE(value); return b; }
function le16(value) { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; }
function le32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; }

async function modelFolder(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-model-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function redTga() {
  const header = Buffer.alloc(18);
  header[2] = 2;
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(1, 14);
  header[16] = 24;
  return Buffer.concat([header, Buffer.from([0, 0, 255])]);
}

function greenDds() {
  const header = Buffer.alloc(128);
  header.write('DDS ');
  header.writeUInt32LE(124, 4);
  header.writeUInt32LE(4, 12);
  header.writeUInt32LE(4, 16);
  header.writeUInt32LE(32, 76);
  header.writeUInt32LE(4, 80);
  header.write('DXT1', 84);
  return Buffer.concat([header, Buffer.from([0xe0, 0x07, 0, 0, 0, 0, 0, 0])]);
}

test('glTF reports unresolved local buffers and images and preserves required extensions', async context => {
  const file = await tempFile(context, 'scene.gltf');
  const extensionsRequired = ['EXT_meshopt_compression'];
  await fs.writeFile(file, JSON.stringify({
    asset: { version: '2.0' }, extensionsRequired,
    buffers: [{ byteLength: 4, uri: 'geometry.bin' }],
    images: [{ uri: 'paint%20map.png' }, { uri: 'paint%20map.png' }, { uri: 'https://example.invalid/remote.png' }],
  }));
  const result = await model3dPreview(file, { root: path.dirname(file) });
  assert.deepEqual(result.meta.extensionsRequired, extensionsRequired);
  assert.deepEqual(result.missingTextures, ['geometry.bin', 'paint map.png']);
  assert.equal(result.missingTexturesTotal, 2);
});

test('OBJ retains supported MTL maps and reports missing libraries and textures', async context => {
  const root = await modelFolder(context);
  const file = path.join(root, 'mesh.obj');
  await fs.writeFile(file, 'mtllib absent.mtl\nmtllib paint.mtl\nv 0 0 0\n');
  await fs.writeFile(path.join(root, 'paint.tga'), redTga());
  const maps = ['map_Kd', 'map_Bump -bm 2', 'bump', 'map_Ks', 'map_Ns', 'map_d', 'map_Ke'];
  const kept = maps.map(map => map + ' paint.tga');
  await fs.writeFile(path.join(root, 'paint.mtl'), ['newmtl paint', ...kept, 'map_Ks missing.png'].join('\n'));
  const result = await model3dPreview(file, { root });
  assert.deepEqual(dataBytes(result.resources['paint.mtl']).toString().split('\n'), ['newmtl paint', ...kept]);
  assert.deepEqual(await pixel(result.resources['paint.tga']), [255, 0, 0]);
  assert.deepEqual(result.missingTextures, ['absent.mtl', 'missing.png']);
  assert.equal(result.missingTexturesTotal, 2);
});

function mmdTextureModel(format, names) {
  const pmx = format === 'pmx';
  const str = text => Buffer.concat([le32(Buffer.byteLength(text)), Buffer.from(text)]);
  const version = Buffer.alloc(4);
  version.writeFloatLE(pmx ? 2 : 1);
  const parts = pmx ? [Buffer.from('PMX '), version, Buffer.from([8, 1, 0, 1, 1, 1, 1, 1, 1]), Buffer.alloc(16)]
    : [Buffer.from('Pmd'), version, Buffer.alloc(276)];
  parts.push(le32(3), Buffer.alloc(3 * 38), le32(3 * names.length));
  const triangle = Buffer.from(pmx ? [0, 1, 2] : [0, 0, 1, 0, 2, 0]);
  parts.push(...names.map(() => triangle));
  if (pmx) parts.push(le32(names.length), ...names.map(str));
  parts.push(le32(names.length));
  for (const [index, name] of names.entries()) {
    if (pmx) parts.push(str(name), str(''), Buffer.alloc(16 + 49), Buffer.from([index, 255, 0, 1, 0]), str(''), le32(3));
    else {
      const field = Buffer.alloc(20);
      field.write(name);
      parts.push(Buffer.alloc(16 + 30), le32(3), field);
    }
  }
  return Buffer.concat(parts);
}

test('PMX and PMD decode TGA and DDS, and count missing or uncached materials past 64 slots', async context => {
  const root = await modelFolder(context);
  const absent = Array.from({ length: 62 }, (_, i) => 'missing' + i + '.png');
  const names = ['red.tga', ...absent, 'green.dds', 'over-cap.tga'];
  for (const name of names.filter(name => name.endsWith('.tga'))) await fs.writeFile(path.join(root, name), redTga());
  await fs.writeFile(path.join(root, 'green.dds'), greenDds());
  for (const format of ['pmx', 'pmd']) {
    const file = path.join(root, 'mesh.' + format);
    await fs.writeFile(file, mmdTextureModel(format, names));
    const result = await model3dPreview(file, { root });
    assert.equal(result.kind, 'model3d', result.reason);
    const materials = result.meshData.materials;
    assert.deepEqual(await pixel(materials[0].textureDataUrl), [255, 0, 0]);
    assert.deepEqual(await pixel(materials[63].textureDataUrl), [0, 255, 0]);
    assert.equal(materials[1].textureDataUrl, null);
    assert.equal(materials.at(-1).textureDataUrl, null);
    assert.equal(result.missingTexturesTotal, absent.length + 1);
    assert.deepEqual(result.missingTextures, absent.slice(0, 16));
  }
});

test('FBX decodes a companion DDS into a PNG resource', async context => {
  const root = await modelFolder(context);
  const file = path.join(root, 'scene.fbx');
  await fs.writeFile(file, '; FBX 7.4.0 project file\nRelativeFilename: "green.dds"');
  await fs.writeFile(path.join(root, 'green.dds'), greenDds());
  const result = await model3dPreview(file, { root });
  assert.equal(result.kind, 'model3d', result.reason);
  assert.match(result.resources['green.dds'], /^data:image\/png;base64,/);
  assert.deepEqual(await pixel(result.resources['green.dds']), [0, 255, 0]);
  assert.equal(result.missingTexturesTotal, 0);
});

test('FBX missing textures count distinct names beyond the sample and read limits', async context => {
  const file = await tempFile(context, 'scene.fbx');
  const names = Array.from({ length: 140 }, (_, i) => 'paint' + i + '.png');
  const lines = [...names, names[0]].map(name => 'RelativeFilename: "' + name + '"');
  await fs.writeFile(file, ['; FBX 7.4.0 project file', ...lines].join('\n'));
  const result = await model3dPreview(file, { root: path.dirname(file) });
  assert.deepEqual(result.missingTextures, names.slice(0, 16));
  assert.equal(result.missingTexturesTotal, names.length);
});

test('Blender extended headers read 64-bit block lengths and skip preceding blocks', async context => {
  const file = await tempFile(context, 'scene.blend');
  function block(code, data) {
    const header = Buffer.alloc(32);
    header.write(code);
    header.writeBigInt64LE(BigInt(data.length), 16);
    return Buffer.concat([header, data]);
  }
  const thumbnail = Buffer.concat([le32(1), le32(1), Buffer.from([17, 32, 128, 255])]);
  for (const version of ['0405', '0500']) {
    await fs.writeFile(file, Buffer.concat([Buffer.from('BLENDER17-01v' + version), block('REND', Buffer.alloc(4)), block('TEST', thumbnail)]));
    const result = await blendPreview(file, null, (pixels, source) => ({ ...pixels, source }));
    assert.deepEqual([...result.data], [17, 32, 128, 255]);
    assert.ok(result.source.includes(version === '0405' ? '4.5' : '5.0'));
  }
});

test('binary STL larger than 32 MiB renders and files over 64 MiB report the new limit', async context => {
  const file = await tempFile(context, 'large.stl');
  const faces = Math.ceil(32 * 1024 * 1024 / 50);
  const header = Buffer.alloc(84);
  header.writeUInt32LE(faces, 80);
  await fs.writeFile(file, header);
  await fs.truncate(file, 84 + faces * 50);
  assert.equal((await model3dPreview(file)).meta.faces, faces);
  await fs.truncate(file, 64 * 1024 * 1024 + 1);
  assert.match((await model3dPreview(file)).reason, /64/);
});

function abr(version, minor, depth, rle) {
  const width = 16, height = 16;
  const rows = Array.from({ length: height }, (_, i) => {
    const sample = depth === 16 ? be16(i < 8 ? 0x8000 : 0) : Buffer.from([i < 8 ? 255 : 0]);
    const row = Buffer.concat(Array(width).fill(sample));
    if (!rle) return row;
    if (depth === 8) return Buffer.from([257 - width, sample[0]]);
    return Buffer.concat([Buffer.from([row.length - 1]), row]);
  });
  const bitmap = Buffer.concat([be32(0), be32(0), be32(height), be32(width), be16(depth),
    Buffer.from([Number(rle)]), ...(rle ? rows.map(row => be16(row.length)) : []), ...rows]);
  if (version < 6) {
    const name = version === 2 ? Buffer.concat([be32(1), be16(65)]) : Buffer.alloc(0);
    const data = Buffer.concat([Buffer.alloc(6), name, Buffer.alloc(9), bitmap]);
    return Buffer.concat([be16(version), be16(1), be16(2), be32(data.length), data]);
  }
  const id = Buffer.from('03688b64-369b-4ffc-bff1-f7f17d7d96c4');
  const tip = Buffer.concat([Buffer.from([id.length]), id, Buffer.alloc(minor === 1 ? 10 : 264), bitmap]);
  const section = Buffer.concat([be32(tip.length), tip, Buffer.alloc((4 - tip.length % 4) % 4)]);
  return Buffer.concat([be16(version), be16(minor), Buffer.from('8BIMsamp'), be32(section.length), section]);
}

test('ABR decodes legacy and modern samples, raw and PackBits, with 8/16-bit ink polarity', async () => {
  for (const [version, minor, depth, rle] of [[1, 0, 8, false], [2, 0, 8, true], [6, 1, 8, true], [6, 2, 16, true], [7, 2, 16, false]]) {
    const bytes = abr(version, minor, depth, rle);
    const tip = await abrPreview(bytes, imageResult);
    assert.deepEqual(await pixel(tip.dataUrl, tip.width / 2, tip.height / 4), [0, 0, 0]);
    assert.deepEqual(await pixel(tip.dataUrl, tip.width / 2, tip.height * 3 / 4), [255, 255, 255]);
    assert.equal(await abrPreview(bytes.subarray(0, -8), imageResult), null);
  }
});

function aseChunk(type, data) { return Buffer.concat([le32(data.length + 6), le16(type), data]); }

function layer(flags = 1, blendMode = 0) {
  const data = Buffer.alloc(19);
  data.writeUInt16LE(flags);
  data.writeUInt16LE(blendMode, 10);
  data[12] = 255;
  data.writeUInt16LE(1, 16);
  data[18] = 65;
  return aseChunk(0x2004, data);
}

function cel(type, data, index = 0, x = 0) {
  const header = Buffer.alloc(16);
  header.writeUInt16LE(index);
  header.writeInt16LE(x, 2);
  header[6] = 255;
  header.writeUInt16LE(type, 7);
  return aseChunk(0x2005, Buffer.concat([header, ...(type === 1 ? [] : [le16(2), le16(1)]), data]));
}

function aseFrame(delay, chunks) {
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + chunks.reduce((n, part) => n + part.length, 0));
  header.writeUInt16LE(0xf1fa, 4);
  header.writeUInt16LE(chunks.length, 6);
  header.writeUInt16LE(delay, 8);
  return Buffer.concat([header, ...chunks]);
}

function ase(depth, frames) {
  const header = Buffer.alloc(128);
  header.writeUInt32LE(128 + frames.reduce((n, part) => n + part.length, 0));
  header.writeUInt16LE(0xa5e0, 4);
  header.writeUInt16LE(frames.length, 6);
  header.writeUInt16LE(2, 8);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(depth, 12);
  header.writeUInt32LE(1, 14);
  return Buffer.concat([header, ...frames]);
}

test('Aseprite integer scaling preserves pixel boundaries, grayscale, indexed palettes and visibility', async () => {
  const redGreen = Buffer.from([253, 0, 0, 255, 0, 251, 0, 255]);
  const frame = aseFrame(40, [layer(), layer(0), cel(0, redGreen), cel(0, Buffer.alloc(8, 255), 1)]);
  const rgba = await asepritePreview(ase(32, [frame]), imageResult);
  assert.equal(rgba.kind, 'image');
  assert.equal(rgba.width, 512);
  assert.deepEqual([rgba.originalWidth, rgba.originalHeight], [2, 1]);
  const actual = await asepritePreview(ase(32, [frame]), imageResult, { fullResolution: true });
  assert.deepEqual([actual.width, actual.height, actual.fullResolution], [2, 1, true]);
  assert.deepEqual(await pixel(rgba.dataUrl, 255), [253, 0, 0]);
  assert.deepEqual(await pixel(rgba.dataUrl, 256), [0, 251, 0]);
  const gray = await asepritePreview(ase(16, [aseFrame(0, [layer(), cel(2, deflateSync(Buffer.from([50, 255, 133, 255])))])]), imageResult);
  assert.deepEqual(await pixel(gray.dataUrl, 511), [133, 133, 133]);
  const old = aseChunk(4, Buffer.concat([le16(1), Buffer.from([0, 2, 0, 0, 0, 25, 30, 35])]));
  const palette = aseChunk(0x2019, Buffer.concat([le32(2), le32(1), le32(1), Buffer.alloc(8), le16(0), Buffer.from([42, 54, 66, 255])]));
  for (const [paletteChunks, rgb] of [[[old], [25, 30, 35]], [[old, palette], [42, 54, 66]]]) {
    const indexed = await asepritePreview(ase(8, [aseFrame(40, [layer(), ...paletteChunks, cel(0, Buffer.from([0, 1]))])]), imageResult);
    assert.deepEqual(await pixel(indexed.dataUrl, 511), rgb);
    assert.equal((await sharp(dataBytes(indexed.dataUrl)).raw().toBuffer())[3], 0);
  }
});

test('Aseprite blends white Multiply over opaque blue and reports unsupported modes', async () => {
  const background = Buffer.from([0, 0, 255, 255, 0, 0, 0, 0]);
  for (const mode of [1, 18]) {
    const frame = aseFrame(40, [layer(), layer(1, mode), cel(0, background), cel(0, Buffer.alloc(8, 255), 1)]);
    const result = await asepritePreview(ase(32, [frame]), imageResult);
    if (mode === 1) {
      assert.deepEqual(await pixel(result.dataUrl), [0, 0, 255]);
      assert.deepEqual(await pixel(result.dataUrl, 511), [255, 255, 255]);
      assert.equal(result.note, undefined);
    } else assert.match(result.note, /Divide/);
  }
});

test('Aseprite lossless animation preserves delays, linked images and per-frame position', async () => {
  const pixels = Buffer.from([80, 60, 40, 255, 0, 0, 0, 0]);
  const bytes = ase(32, [aseFrame(76, [layer(), cel(2, deflateSync(pixels))]), aseFrame(137, [cel(1, le16(0), 0, 1)])]);
  const result = await asepritePreview(bytes, imageResult);
  assert.equal(result.animated, true);
  assert.equal(result.frames, 2);
  const encoded = dataBytes(result.dataUrl);
  const metadata = await sharp(encoded, { animated: true }).metadata();
  assert.equal(metadata.pages, 2);
  assert.deepEqual(metadata.delay, [76, 137]);
  const second = await sharp(encoded, { page: 1 }).ensureAlpha().raw().toBuffer();
  assert.equal(second[3], 0);
  assert.deepEqual([...second.subarray(256 * 4, 256 * 4 + 4)], [80, 60, 40, 255]);
  await assert.rejects(asepritePreview(bytes.subarray(0, -2), imageResult));
  const overlong = ase(32, [aseFrame(50, [layer(), cel(2, deflateSync(Buffer.alloc(9)))])]);
  await assert.rejects(asepritePreview(overlong, imageResult));
});

test('Aseprite caps playback at 120 frames, preserves holds and clamps very short delays', async () => {
  const first = aseFrame(1, [layer(), cel(0, Buffer.alloc(8, 255))]);
  const held = aseFrame(0, [cel(1, le16(0))]);
  const bytes = ase(32, [first, ...Array(120).fill(held)]);
  bytes.writeUInt16LE(256, 8);
  const result = await asepritePreview(bytes, imageResult);
  assert.match(result.note, /121/);
  const meta = await sharp(dataBytes(result.dataUrl), { animated: true }).metadata();
  assert.equal(meta.pages, 120);
  assert.equal(meta.delay[0], 20);
  assert.equal(meta.delay[119], 100);
});

test('XDTS keeps cell and camera instructions, exposure symbols and capped sheet dimensions', () => {
  const symbols = ['SYMBOL_NULL_CELL', 'SYMBOL_TICK_1', 'SYMBOL_TICK_2', 'SYMBOL_HYPHEN'];
  const table = { name: 'Take 1', duration: 601, timeTableHeaders: [
    { fieldId: 0, names: ['A'] }, { fieldId: 3, names: ['Camera'] },
  ], fields: [
    { fieldId: 0, tracks: [{ trackNo: 0, frames: symbols.map((value, frame) => ({ frame, data: [{ values: [value] }] })) }] },
    { fieldId: 3, tracks: [{ trackNo: 0, frames: [{ frame: 0, data: [{ values: ['Pan'] }] }] }] },
  ] };
  const input = Buffer.from('exchangeDigitalTimeSheet Save Data\r\n' + JSON.stringify({ timeTables: [table] }));
  const result = xdtsPreview(input);
  assert.equal(result.kind, 'sheet');
  const sheet = result.sheets[0];
  assert.deepEqual(sheet.columns, ['A', 'Camera']);
  assert.deepEqual(sheet.rows.slice(0, 4).map(row => row[0].text), ['×', '○', '●', '│']);
  assert.equal(sheet.rows[0][1].text, 'Pan');
  assert.equal(sheet.rows.length, 600);
  assert.equal(sheet.rowCount, 601);
  assert.match(result.note, /600/);
  assert.equal(xdtsPreview(input.subarray(0, -1)), null);
  const wide = { duration: 1, timeTableHeaders: [{ fieldId: 0, names: Array(25).fill('A') }] };
  const capped = xdtsPreview(Buffer.from('exchangeDigitalTimeSheet Save Data\n' + JSON.stringify({
    timeSheets: [{ timeTables: Array(13).fill(wide) }],
  })));
  assert.equal(capped.sheets.length, 12);
  assert.equal(capped.sheets[11].columns.length, 24);
  assert.equal(capped.sheets[11].colCount, 25);
});

function epubEntries(useNav) {
  const cover = '<item id="jacket" href="Art/front.png" media-type="image/png"' + (useNav ? ' properties="cover-image"' : '') + '/>';
  const toc = useNav ? '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>' :
    '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>';
  return {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    'OPS/book.opf': '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Pen &amp; Ink</dc:title>' +
      '<dc:creator>Kim</dc:creator><dc:language>ko</dc:language><dc:publisher>Press</dc:publisher>' +
      (useNav ? '' : '<meta name="cover" content="jacket"/>') + '</metadata><manifest>' + cover + toc +
      '</manifest><spine toc="toc"/></package>',
    'OPS/nav.xhtml': '<html><nav><ol><li><a href="ch1.xhtml">Part <b>One</b></a></li></ol></nav></html>',
    'OPS/toc.ncx': '<ncx><navMap><navPoint><navLabel><text>Part One</text></navLabel></navPoint></navMap></ncx>',
  };
}

test('EPUB OPF metadata, both cover conventions and EPUB 2/3 navigation decode from ZIP', async () => {
  for (const useNav of [false, true]) {
    const entries = epubEntries(useNav);
    const book = await epubPreview(zip({ ...entries, 'OPS/Art/front.png': await solid('lime') }));
    assert.equal(book.kind, 'asset');
    assert.equal(book.subtype, 'epub');
    assert.equal(book.title, 'Pen & Ink');
    assert.equal(book.subtitle, 'Kim');
    assert.deepEqual(book.meta.map(item => item.value), ['Kim', 'ko', 'Press']);
    assert.deepEqual(book.sections[0].items, ['Part One']);
    assert.deepEqual(await pixel(book.thumbnailDataUrl), [0, 255, 0]);
    const coverless = await epubPreview(zip(entries));
    assert.equal(coverless.thumbnailDataUrl, null);
    assert.deepEqual(coverless.sections, book.sections);
  }
  const entries = epubEntries(true);
  entries['META-INF/container.xml'] = '<container><rootfile full-path="../secret.opf"/></container>';
  assert.equal(await epubPreview(zip(entries)), null);
  await assert.rejects(epubPreview(zip({ ...entries, '../secret.opf': 'escape' })));
});

test('EPUB chapter links resolve relative to NAV and NCX and return bounded plain paragraphs', async context => {
  const file = await tempFile(context, 'reader.epub');
  for (const nav of [true, false]) {
    const parts = epubEntries(nav);
    const toc = Array.from({ length: 60 }, (_, i) => {
      const href = 'ch%20' + (i + 1) + '.xhtml#start';
      parts['OPS/ch ' + (i + 1) + '.xhtml'] = '<p>Chapter ' + (i + 1) + '</p>';
      return nav ? '<li><a href="' + href + '">Part ' + i + '</a></li>' :
        '<navPoint><navLabel><text>Part ' + i + '</text></navLabel><content src="' + href + '"/></navPoint>';
    }).join('');
    parts[nav ? 'OPS/nav.xhtml' : 'OPS/toc.ncx'] = nav ? '<nav><ol>' + toc + '</ol></nav>' : '<ncx><navMap>' + toc + '</navMap></ncx>';
    parts['OPS/ch 1.xhtml'] = '<html><head><title>Chapter &amp; One</title></head><body><p>One <b>word</b>.</p>' +
      '<script>hidden text</script><p>Two &amp; three.</p></body></html>';
    parts['OPS/big.html'] = '<p>' + 'x'.repeat(200005) + '</p>';
    parts['OPS/oversize.html'] = 'x'.repeat(2 * 1024 * 1024 + 1);
    await fs.writeFile(file, zip(parts));
    const book = await createPreview(file, { native: false });
    assert.deepEqual([book.totalTocCount, book.tocEntries.length, book.tocTruncated], [60, 60, false]);
    assert.deepEqual(book.tocEntries[59], { label: 'Part 59', href: 'OPS/ch%2060.xhtml' });
    assert.equal((await epubChapter(file, book.tocEntries[59].href)).text, 'Chapter 60');
    assert.deepEqual(book.tocEntries[0], { label: 'Part 0', href: 'OPS/ch%201.xhtml' });
    const chapter = await epubChapter(file, book.tocEntries[0].href);
    assert.deepEqual(chapter, { title: 'Chapter & One', text: 'One word.\n\nTwo & three.', truncated: false });
    assert.deepEqual(await epubChapter(file, 'OPS/Art/.././ch%201.xhtml#section1'), chapter);
    if (nav) {
      const { Worker } = require('node:worker_threads');
      const { once } = require('node:events');
      const worker = new Worker(require.resolve('../src/preview-worker.cjs'));
      try {
        const reply = once(worker, 'message');
        worker.postMessage({ filePath: file, jobId: 27, options: { epubChapter: book.tocEntries[0].href } });
        assert.deepEqual((await reply)[0], { ...chapter, jobId: 27 });
      } finally { await worker.terminate(); }
    }
    const large = await epubChapter(file, 'OPS/big.html');
    assert.equal(large.text.length, 200000);
    assert.equal(large.truncated, true);
    for (const invalid of ['../OPS/big.html', '%2e%2e/secret.html', 'https://example.invalid/a', 'OPS/oversize.html#section1', 'OPS/%5csecret.html', 'OPS/%00.html']) {
      await assert.rejects(epubChapter(file, invalid));
    }
  }
});

test('EPUB TOC above the display limit keeps the first 200 fragment-only links', async context => {
  const file = await tempFile(context, 'navigation.epub');
  const entries = epubEntries(true);
  entries['OPS/nav.xhtml'] = '<html><head><title>Guide</title></head><body><nav><ol>' +
    Array.from({ length: 201 }, (_, i) => '<li><a href="#part' + i + '">Part ' + i + '</a></li>').join('') +
    '</ol></nav></body></html>';
  const bytes = zip(entries);
  await fs.writeFile(file, bytes);
  const book = await epubPreview(bytes);
  assert.deepEqual([book.tocEntries.length, book.totalTocCount, book.tocTruncated], [200, 201, true]);
  assert.deepEqual(book.tocEntries[199], { label: 'Part 199', href: 'OPS/nav.xhtml' });
  assert.equal((await epubChapter(file, book.tocEntries[199].href)).title, 'Guide');
});

test('EPUB localizes malformed XML and XML limit errors in required documents', async context => {
  context.after(() => setLanguage('ko'));
  const entries = epubEntries(true);
  const cases = [
    ['META-INF/container.xml', '<container>'],
    ['OPS/book.opf', '<package>&x;</package>'],
    ['OPS/book.opf', '<package>' + '<item/>'.repeat(40000) + '</package>'],
    ['OPS/book.opf', '<package>' + '<item>'.repeat(64) + '</item>'.repeat(64) + '</package>'],
  ];
  for (const locale of ['ko', 'en']) {
    setLanguage(locale);
    const message = t('{0} 파일의 데이터를 읽을 수 없습니다.', 'EPUB');
    for (const [file, xml] of cases) {
      await assert.rejects(epubPreview(zip({ ...entries, [file]: xml })), { name: 'Error', message });
    }
  }
});

function fontTables() {
  const labels = [[1, 'Legacy'], [2, 'Regular'], [4, 'Studio Regular'], [16, 'Studio Sans']];
  const records = [], strings = [];
  let offset = 0;
  for (const [id, text] of labels) {
    const encoded = Buffer.from(text, 'utf16le').swap16();
    records.push(Buffer.concat([be16(3), be16(1), be16(0x409), be16(id), be16(encoded.length), be16(offset)]));
    strings.push(encoded);
    offset += encoded.length;
  }
  const name = Buffer.concat([be16(0), be16(labels.length), be16(6 + labels.length * 12), ...records, ...strings]);
  return [['maxp', Buffer.concat([be32(0x5000), be16(37)])], ['name', name]];
}

function sampleFont(format) {
  const tables = fontTables();
  const aligned = bytes => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
  const flavor = be32(0x10000);
  const sfntSize = 12 + tables.length * 16 + tables.reduce((n, [, data]) => n + aligned(data).length, 0);
  if (format === 'woff2') {
    const padding = Buffer.alloc(130, 21);
    const body = brotliCompressSync(Buffer.concat([padding, ...tables.map(([, bytes]) => bytes)]));
    const nameSize = tables[1][1].length;
    const directory = Buffer.from([
      63, ...Buffer.from('TEST'), 0x81, 2, // Explicit tag with a 130-byte table.
      4, 6, 5, ...(nameSize >= 128 ? [0x81, nameSize - 128] : [nameSize]),
    ]);
    const header = Buffer.alloc(48);
    header.write('wOF2');
    flavor.copy(header, 4);
    header.writeUInt32BE(header.length + directory.length + body.length, 8);
    header.writeUInt16BE(tables.length + 1, 12);
    header.writeUInt32BE(sfntSize + 16 + aligned(padding).length, 16);
    header.writeUInt32BE(body.length, 20);
    return Buffer.concat([header, directory, body]);
  }
  const woff = format === 'woff';
  const header = Buffer.alloc(woff ? 44 : 12);
  if (woff) {
    header.write('wOFF');
    flavor.copy(header, 4);
    header.writeUInt16BE(tables.length, 12);
    header.writeUInt32BE(sfntSize, 16);
  } else {
    (format === 'otf' ? Buffer.from('OTTO') : flavor).copy(header);
    header.writeUInt16BE(tables.length, 4);
    header.writeUInt16BE(32, 6);
    header.writeUInt16BE(1, 8);
  }
  const directory = [], contents = [];
  let offset = header.length + tables.length * (woff ? 20 : 16);
  for (const [tag, bytes] of tables) {
    const compressed = woff ? deflateSync(bytes) : bytes;
    const stored = compressed.length < bytes.length ? compressed : bytes;
    const padded = aligned(bytes);
    let checksum = 0;
    for (let pos = 0; pos < padded.length; pos += 4) checksum = (checksum + padded.readUInt32BE(pos)) >>> 0;
    const fields = woff ? [offset, stored.length, bytes.length, checksum] : [checksum, offset, bytes.length];
    directory.push(Buffer.concat([Buffer.from(tag), ...fields.map(be32)]));
    contents.push(aligned(stored));
    offset += contents.at(-1).length;
  }
  if (woff) header.writeUInt32BE(offset, 8);
  return Buffer.concat([header, ...directory, ...contents]);
}

test('font containers preserve playback bytes, decode metadata and reject out-of-range tables', () => {
  for (const ext of ['ttf', 'otf', 'woff', 'woff2']) {
    const bytes = sampleFont(ext);
    const font = fontPreview(bytes, '.' + ext, 'Poster.' + ext);
    assert.equal(font.kind, 'font');
    assert.equal(font.format, ext.toUpperCase());
    assert.equal(font.family, 'Studio Sans');
    assert.equal(font.familyUnknown, false);
    assert.equal(font.glyphCount, 37);
    assert.equal(font.subfamily, 'Regular');
    assert.deepEqual(dataBytes(font.dataUrl), bytes);
    assert.throws(() => fontPreview(bytes.subarray(0, 14), ext));
  }
  const invalid = sampleFont('ttf');
  invalid.writeUInt32BE(0xffffffff, 20);
  assert.throws(() => fontPreview(invalid, 'ttf'));
});

test('WOFF2 skips transformed outline lengths and falls back for invalid Brotli or Base128 metadata', () => {
  // FontTools-generated TrueType specimen: .notdef and a square outline, with transformed glyf/loca.
  const specimen = Buffer.from(
    'd09GMgABAAAAAAFgAAoAAAAAA0QAAAEYAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAoYNgE2AiQDBgsGAAQgBYIvBy0b' +
    'pQIgngV2w3XDAmIchFbrKZr54Wo89C3dn91JQispDrorujUhEapbpKpKYc+IeHj+0Kdu84ZiNT6Ut6J0PTJE8EcFe+AP' +
    'UlfmIWqb7XgwndiTpF5iu+s8CAKadZd1sQ0w8AFFmN6wHeJUZI/DJ+V1NdpITzLZQleV/W/pKnfHBHsN/0ZBxVAVGEpb' +
    'SCnY/+46BL4jAAUkAokeIAGR8zFv2DQNEAh+Ykvn/zPUP/i9eF59Q0w1qAoIWggYrWFkUwEAiGgxFChSgAIAgBmvCIRl' +
    'yDqwnCJNjB19Y4eqyFlhw50UxZIHpCNvre/A+1pIfjtNDX5pyirMLAUsPxWq61MPsHsHDIsBV8D0bYq+yGojJQeRD4Uo/TEAAA==',
    'base64');
  const font = fontPreview(specimen, 'woff2', 'Fallback.woff2');
  assert.deepEqual([font.familyUnknown, font.family, font.subfamily, font.glyphCount], [false, 'Square Specimen', 'Regular', 2]);
  const bytes = sampleFont('woff2');
  const badLength = Buffer.from(bytes), badStream = Buffer.from(bytes);
  badLength[53] = 0x80;
  badStream.fill(0xff, badStream.length - badStream.readUInt32BE(20));
  for (const corrupt of [badLength, badStream]) {
    const fallback = fontPreview(corrupt, 'woff2', 'Fallback.woff2');
    assert.deepEqual([fallback.familyUnknown, fallback.family, fallback.glyphCount], [true, 'Fallback', null]);
  }
});

test('export rechecks the source and output after writing and removes rejected temporary files', async context => {
  const { writeExport } = require('../src/image-export.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-export-recheck-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'art.png'), output = path.join(directory, 'copy.png');
  await fs.writeFile(source, 'original');
  async function* changeTarget() {
    yield Buffer.from('new');
    await fs.link(source, output);
  }
  await assert.rejects(writeExport(source, output, changeTarget()), /원본/);
  assert.equal(await fs.readFile(output, 'utf8'), 'original');
  await fs.unlink(output);
  async function* replaceSource() {
    yield Buffer.from('new');
    await fs.rename(source, source + '.old');
    await fs.writeFile(source, 'replacement');
  }
  await assert.rejects(writeExport(source, output, replaceSource()), /변경/);
  assert.equal(await fs.readFile(source, 'utf8'), 'replacement');
  assert.deepEqual((await fs.readdir(path.dirname(source))).sort(), ['art.png', 'art.png.old']);
});

function sineWav() {
  const rate = 16000, samples = rate * 1.25;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF');
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(20000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  return buffer;
}

test('PCM sine wave produces a visible 900×220 waveform, duration, playback bytes and stream metadata', async context => {
  const file = await tempFile(context, 'tone.wav');
  const bytes = sineWav();
  await fs.writeFile(file, bytes);
  const audio = await audioPreview(file);
  assert.equal(audio.kind, 'audio');
  assert.equal(audio.codec, 'pcm_s16le');
  assert.equal(audio.sampleRate, 16000);
  assert.equal(audio.channels, 1);
  assert.equal(audio.duration, 1.25);
  assert.equal(audio.durationText, '00:01');
  assert.deepEqual(dataBytes(audio.audioDataUrl), bytes);
  const card = await createPreview(file, { native: false, includeAudio: false });
  assert.equal(card.audioDataUrl, null);
  assert.equal(card.duration, audio.duration);
  assert.equal(card.waveformDataUrl, audio.waveformDataUrl);
  const wave = sharp(dataBytes(audio.waveformDataUrl));
  const { width, height } = await wave.metadata();
  assert.deepEqual([width, height], [900, 220]);
  const { channels } = await wave.stats();
  assert.ok(channels.some(channel => channel.max > channel.min && channel.stdev > 0));
  await fs.writeFile(file, Buffer.from('invalid waveform'));
  await assert.rejects(audioPreview(file));
});

test('compressed audio produces a PNG and the matching original audio MIME type', async context => {
  const ffmpeg = require('ffmpeg-static');
  for (const [ext, encoder, mime, codec] of [
    ['mp3', 'libmp3lame', 'mpeg', 'mp3'], ['ogg', 'libvorbis', 'ogg', 'vorbis'], ['flac', 'flac', 'flac', 'flac'],
    ['m4a', 'aac', 'mp4', 'aac'], ['aac', 'aac', 'aac', 'aac'], ['opus', 'libopus', 'opus', 'opus'],
  ]) {
    const file = await tempFile(context, 'tone.' + ext);
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-f', 'wav',
      '-i', 'pipe:0', '-threads', '1', '-c:a', encoder, file], { input: sineWav(), timeout: 15000, windowsHide: true });
    const audio = await audioPreview(file, '.' + ext);
    assert.ok(audio.audioDataUrl.startsWith('data:audio/' + mime + ';base64,'));
    assert.equal(audio.codec, codec);
    assert.equal((await sharp(dataBytes(audio.waveformDataUrl)).metadata()).format, 'png');
    assert.equal(audio.channels, 1);
    assert.ok(audio.duration > 0);
  }
});

test('WAVs exceeding the playback limit retain their waveform and metadata', async context => {
  const file = await tempFile(context, 'large.wav');
  const bytes = Buffer.alloc(16 * 1024 * 1024 + 44);
  sineWav().copy(bytes, 0, 0, 44);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  await fs.writeFile(file, bytes);
  const preview = await audioPreview(file);
  assert.equal(preview.audioDataUrl, null);
  assert.match(preview.note, /16MB/);
  const card = await audioPreview(file, 'wav', { includeAudio: false });
  assert.doesNotMatch(card.note || '', /16MB/);
  assert.equal(preview.sampleRate, 16000);
  assert.equal((await sharp(dataBytes(preview.waveformDataUrl)).metadata()).width, 900);
});
