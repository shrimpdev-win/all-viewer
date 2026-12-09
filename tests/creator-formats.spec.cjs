const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { zipSync } = require('fflate');
const sharp = require('sharp');
const { launch } = require('./desktop.cjs');
const { selectFilters } = require('./filter-helper.cjs');

function concat(...parts) {
  return Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
}
function int(value) { const b = Buffer.alloc(4); b.writeInt32LE(value); return b; }
function floats(...values) {
  const b = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => b.writeFloatLE(value, i * 4));
  return b;
}
function zip(entries) {
  return zipSync(Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, Buffer.from(data)])));
}

// A sampled Photoshop v1 brush with a 4x4 raw tip.
function brush() {
  const data = Buffer.alloc(15 + 19 + 16);
  data.writeUInt32BE(4, 15 + 8);
  data.writeUInt32BE(4, 15 + 12);
  data.writeUInt16BE(8, 15 + 16);
  data.fill(255, 34, 42);
  const header = Buffer.from([0, 1, 0, 1, 0, 2, 0, 0, 0, 0]);
  header.writeUInt32BE(data.length, 6);
  return concat(header, data);
}

function animation() {
  function chunk(type, data) {
    const header = Buffer.alloc(6);
    header.writeUInt32LE(6 + data.length);
    header.writeUInt16LE(type, 4);
    return concat(header, data);
  }
  function frame(color, first) {
    const chunks = [];
    if (first) {
      const layer = Buffer.alloc(19);
      layer.writeUInt16LE(1);
      layer[12] = 255;
      layer.writeUInt16LE(1, 16);
      layer[18] = 65;
      chunks.push(chunk(0x2004, layer));
    }
    const cel = Buffer.alloc(20);
    cel[6] = 255;
    cel.writeUInt16LE(1, 16);
    cel.writeUInt16LE(1, 18);
    chunks.push(chunk(0x2005, concat(cel, color)));
    const header = Buffer.alloc(16);
    header.writeUInt32LE(16 + Buffer.concat(chunks).length);
    header.writeUInt16LE(0xf1fa, 4);
    header.writeUInt16LE(chunks.length, 6);
    header.writeUInt16LE(100, 8);
    return concat(header, ...chunks);
  }
  const frames = concat(frame([255, 0, 0, 255], true), frame([0, 255, 0, 255], false));
  const header = Buffer.alloc(128);
  header.writeUInt32LE(header.length + frames.length);
  header.writeUInt16LE(0xa5e0, 4);
  header.writeUInt16LE(2, 6);
  header.writeUInt16LE(1, 8);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(1, 14);
  return concat(header, frames);
}

function audio() {
  const rate = 8000, frames = 4 * rate;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(8192 * Math.sin(i * Math.PI / 16)), 44 + i * 2);
  return wav;
}

function tarEntry(name, value) {
  const data = Buffer.from(value), header = Buffer.alloc(512);
  header.write(name);
  header.write('0000644\0', 100);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write('ustar\0', 257);
  header.write('00', 263);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
  return concat(header, data, Buffer.alloc((512 - data.length % 512) % 512));
}

function unreal(png) {
  const header = Buffer.alloc(256);
  header.writeUInt32LE(0x9e2a83c1);
  header.writeInt32LE(-7, 4);
  header.writeInt32LE(522, 12);
  header.writeInt32LE(268 + png.length, 24);
  return concat(header, int(16), int(16), int(png.length), png);
}

function dds() {
  const header = Buffer.alloc(128);
  header.write('DDS ');
  for (const [offset, value] of [[4, 124], [8, 0x81007], [12, 4], [16, 4], [20, 8], [76, 32], [80, 4], [108, 0x1000]]) {
    header.writeUInt32LE(value, offset);
  }
  header.write('DXT1', 84);
  return concat(header, [0, 248, 0, 0, 0, 0, 0, 0]);
}

function glb(thumbnail) {
  const triangle = floats(-1, 0, 0, 1, 0, 0, 0, 1, 0);
  const uv = floats(0, 0, 1, 0, 0.5, 1);
  const data = thumbnail ? concat(triangle, uv, thumbnail) : triangle;
  const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0.3, 0.1, 1], metallicFactor: 0 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: triangle.length }], buffers: [{ byteLength: data.length }],
  };
  if (thumbnail) {
    doc.bufferViews.push({ buffer: 0, byteOffset: triangle.length, byteLength: uv.length },
      { buffer: 0, byteOffset: triangle.length + uv.length, byteLength: thumbnail.length });
    doc.accessors.push({ bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' });
    doc.meshes[0].primitives[0].attributes.TEXCOORD_0 = 1;
    doc.images = [{ bufferView: 2, mimeType: 'image/png' }];
    doc.textures = [{ source: 0 }];
    doc.materials = [{ doubleSided: true, extensions: { KHR_materials_unlit: {} },
      pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }];
    doc.extensionsUsed = ['KHR_materials_unlit'];
    doc.extensions = { VRMC_vrm: { meta: { name: 'Avatar', authors: ['Studio'], version: '1', thumbnailImage: 0 } } };
  }
  function chunk(type, bytes, padding) {
    const padded = concat(bytes, Buffer.alloc((4 - bytes.length % 4) % 4, padding));
    return concat(int(padded.length), type, padded);
  }
  const chunks = concat(chunk('JSON', Buffer.from(JSON.stringify(doc)), 32), chunk('BIN\0', data, 0));
  return concat('glTF', int(2), int(12 + chunks.length), chunks);
}

function externalGltf() {
  const positions = floats(-1, 0, 0, 1, 0, 0, 0, 1, 0), uv = floats(0, 0, 1, 0, 0.5, 1);
  const buffer = concat(positions, uv);
  const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }],
    bufferViews: [{ buffer: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: uv.length }],
    buffers: [{ byteLength: buffer.length, uri: 'vertex%20data.bin' }],
    images: [{ uri: 'sheet.png' }], textures: [{ source: 0 }], extensionsUsed: ['KHR_materials_unlit'],
    materials: [{ doubleSided: true, extensions: { KHR_materials_unlit: {} },
      pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  };
  return { 'local.gltf': JSON.stringify(doc), 'vertex data.bin': buffer };
}

// A glTF whose 18 external textures are all absent: the service lists 16 sample
// names and the exact total, and the model must still render untextured.
function patchworkGltf() {
  const positions = floats(-1, 0, 0, 1, 0, 0, 0, 1, 0), uv = floats(0, 0, 1, 0, 0.5, 1);
  const buffer = concat(positions, uv);
  const names = Array.from({ length: 18 }, (_, i) => 'maps/patch-' + String(i + 1).padStart(2, '0') + '.png');
  const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }],
    bufferViews: [{ buffer: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: uv.length }],
    buffers: [{ byteLength: buffer.length, uri: 'data:application/octet-stream;base64,' + buffer.toString('base64') }],
    images: names.map(uri => ({ uri })), textures: names.map((_, source) => ({ source })),
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.2, 0.6, 1, 1], baseColorTexture: { index: 0 } } }],
  };
  return { 'patchwork.gltf': JSON.stringify(doc) };
}

function pmx() {
  const str = value => concat(int(Buffer.byteLength(value)), value);
  const vertices = [[0, 0], [1, 0], [0, 1]].map(([x, y]) =>
    concat(floats(x, y, 0, 0, 0, 1, x, y), [0, 0], floats(1)));
  return concat('PMX ', floats(2), [8, 1, 0, 1, 1, 1, 1, 1, 1],
    str('Triangle'), str('Triangle'), str(''), str(''), int(3), ...vertices, int(3), [0, 1, 2],
    int(1), str('sheet.png'), int(1), str('Orange'), str('Orange'), floats(1, 0.5, 0, 1),
    Buffer.alloc(12 + 4 + 12 + 1 + 16 + 4), [0, 255, 0, 1, 0], str(''), int(3), Buffer.alloc(20));
}

async function createLibrary(root) {
  const color = background => sharp({ create: { width: 16, height: 16, channels: 3, background } }).png().toBuffer();
  const [red, blue] = await Promise.all([color('#fa180a'), color('#1e44ef')]);
  const book = zip({
    'mimetype': 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
    'book.opf': '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Ink</dc:title><dc:creator>Kim</dc:creator></metadata><manifest><item id="cover" href="cover.png" properties="cover-image" media-type="image/png"/><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest></package>',
    'nav.xhtml': '<html><nav><ol><li><a href="one.xhtml">Chapter One</a></li></ol></nav></html>', 'cover.png': red,
    'one.xhtml': '<html><head><title>Chapter One</title></head><body><h1>Chapter One</h1><p>Ink flows at dawn.</p><p>The second line.</p></body></html>',
  });
  const shots = { duration: 2, timeTableHeaders: [{ fieldId: 0, names: ['Ink'] }],
    fields: [{ fieldId: 0, tracks: [{ trackNo: 0, frames: [{ frame: 0, data: [{ values: ['9'] }] }] }] }] };
  const files = {
    'drawing.procreate': zip({ 'QuickLook/Thumbnail.png': red }), 'brush.abr': brush(), 'loop.aseprite': animation(),
    'shots.xdts': 'exchangeDigitalTimeSheet Save Data\n' + JSON.stringify({ timeTables: [shots] }),
    'book.epub': book, 'shelf.zip': zip({ 'book.epub': book }), 'tone.wav': audio(), 'sheet.png': red,
    'specimen.ttf': await fs.readFile(path.resolve('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf')),
    'kit.unitypackage': gzipSync(concat(tarEntry('a/pathname', 'Assets/Warmer.png'), tarEntry('a/preview.png', red),
      tarEntry('b/pathname', 'Assets/Cooler.png'), tarEntry('b/preview.png', blue), Buffer.alloc(1024))),
    'texture.uasset': unreal(red), 'sky.dds': dds(), 'light.hdr': concat('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n', [128, 64, 0, 129]),
    'rig.atlas': 'sheet.png\nsize: 16,16\nfilter: Linear,Linear\ncape\n  bounds: 0,0,8,8\n',
    'doll.model3.json': JSON.stringify({ Version: 3, FileReferences: { Textures: ['sheet.png', 'https://example.invalid/missing.png'],
      Expressions: [{ Name: 'Smile', File: 'smile.exp3.json' }], Motions: { Idle: [{ File: 'idle.motion3.json' }] } } }),
    'sculpt.blend': concat('BLENDER-v300', 'TEST', int(12), Buffer.alloc(16), int(1), int(1), [255, 0, 0, 255]),
    'avatar.vrm': glb(blue), 'solid.glb': glb(null), 'dance.pmx': pmx(), ...externalGltf(), ...patchworkGltf(),
  };
  await fs.mkdir(root);
  await Promise.all(Object.entries(files).map(([name, data]) => fs.writeFile(path.join(root, name), data)));
  const db = new DatabaseSync(path.join(root, 'pencil.sut'));
  try {
    db.exec('CREATE TABLE Variant (Thumbnail BLOB)');
    db.prepare('INSERT INTO Variant VALUES (?)').run(red);
  } finally { db.close(); }
}

const test = base.extend({
  viewer: async ({}, use) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'creator-e2e-'));
    let app;
    try {
      const root = path.join(directory, 'Library');
      await createLibrary(root);
      app = await launch({ executablePath: process.env.VIEWER_EXE,
        env: { ...process.env, VIEWER_TEST_DATA: path.join(directory, 'profile') } });
      const page = await app.firstWindow();
      const errors = [], external = [];
      const trustedOrigins = new Set([new URL(page.url()).origin, 'http://ipc.localhost']);
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.route(url => /^https?:$/.test(url.protocol) && !trustedOrigins.has(url.origin), async route => {
        external.push(route.request().url());
        await route.abort();
      });
      // The CDP target appears before the module has attached the form's
      // submit listener. The engine version is set after the initial IPC call.
      await expect(page.locator('#engine-status')).toContainText('버전', { timeout: 20000 });
      await page.locator('#path-input').fill(root);
      await page.locator('#path-input').press('Enter');
      await expect(page.locator('#folder-name')).toHaveText('Library');
      await use(page);
      expect(external, 'External network requests').toEqual([]);
      expect(errors, 'WebView2 console and page errors').toEqual([]);
    } finally {
      try { await app?.close(); }
      finally { await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  },
});

function card(page, name) { return page.locator('.file-card[title="' + name + '"]'); }

async function select(page, name, kind) {
  await card(page, name).click();
  const detail = page.locator('#detail-preview');
  await expect(page.locator('#detail-name')).toHaveText(name);
  await expect(detail).toHaveAttribute('data-preview-kind', kind, { timeout: 20000 });
  return detail;
}
async function decoded(image) {
  await expect(image).toBeVisible({ timeout: 20000 });
  await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
}
async function imagePreview(page, name) {
  const detail = await select(page, name, 'image');
  await decoded(detail.locator('img'));
  await decoded(card(page, name).locator('.thumb img'));
}

test('illustrations, animated Aseprite, XDTS and EPUB produce their actual previews', async ({ viewer: page }) => {
  for (const name of ['drawing.procreate', 'pencil.sut', 'brush.abr', 'loop.aseprite']) await imagePreview(page, name);
  const animation = page.locator('#detail-preview');
  await expect(animation).toHaveAttribute('data-animated', 'true');
  const src = await animation.locator('img').getAttribute('src');
  const metadata = await sharp(Buffer.from(src.split(',')[1], 'base64'), { animated: true }).metadata();
  expect(metadata.pages).toBe(2);
  const sheet = await select(page, 'shots.xdts', 'sheet');
  await expect(sheet.locator('thead')).toContainText('Ink');
  await expect(sheet.locator('td').first()).toHaveText('9');
  const book = await select(page, 'book.epub', 'asset');
  await decoded(book.locator('.asset-hero img'));
  await expect(book.locator('.asset-sections')).toContainText('Chapter One');
});

test('font specimen accepts spaces and arrows, and audio stops on selection change', async ({ viewer: page }) => {
  const font = await select(page, 'specimen.ttf', 'font');
  await expect(card(page, 'specimen.ttf').locator('.font-thumb-family')).toContainText('Liberation');
  const input = font.locator('.font-specimen-input');
  await input.fill('Hello');
  await input.press('Space');
  await input.pressSequentially('world');
  await input.press('ArrowLeft');
  await expect(input).toHaveValue('Hello world');
  await expect(page.locator('#preview-dialog')).toBeHidden();
  await expect(font.locator('.font-sample-line')).toHaveText(Array(5).fill('Hello world'));
  const audio = await select(page, 'tone.wav', 'audio');
  await decoded(card(page, 'tone.wav').locator('.audio-thumb .audio-waveform'));
  await expect(card(page, 'tone.wav').locator('.audio-duration-pill')).toHaveText('00:04');
  const player = audio.locator('audio[controls]');
  await expect.poll(() => player.evaluate(node => node.readyState)).toBeGreaterThanOrEqual(1);
  const playing = await player.elementHandle();
  try {
    await playing.evaluate(async node => { node.muted = true; await node.play(); });
    await expect.poll(() => playing.evaluate(node => node.paused)).toBe(false);
    await select(page, 'book.epub', 'asset');
    expect(await playing.evaluate(node => node.paused && !node.getAttribute('src'))).toBe(true);
  } finally { await playing.dispose(); }
});

test('game textures, Unity gallery and Spine and Live2D companion resources open in the inspector', async ({ viewer: page }) => {
  const kit = await select(page, 'kit.unitypackage', 'asset');
  await expect(card(page, 'kit.unitypackage').locator('.asset-thumb-collage img')).toHaveCount(2);
  const choices = kit.locator('.asset-gallery-item');
  await expect(choices).toHaveCount(2);
  await decoded(kit.locator('.asset-hero img'));
  const original = await kit.locator('.asset-hero img').getAttribute('src');
  await choices.nth(1).click();
  await expect(choices.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(choices.first()).toHaveAttribute('aria-pressed', 'false');
  await expect(kit.locator('.asset-hero img')).not.toHaveAttribute('src', original);
  for (const name of ['texture.uasset', 'sky.dds', 'light.hdr']) await imagePreview(page, name);
  const spine = await select(page, 'rig.atlas', 'asset');
  await decoded(spine.locator('.asset-hero img'));
  await expect(spine.locator('.asset-sections')).toContainText('cape');
  const live = await select(page, 'doll.model3.json', 'asset');
  await decoded(live.locator('.asset-hero img'));
  await expect(card(page, 'doll.model3.json').locator('.type-badge.model3')).toHaveText('LIVE2D');
  await expect(page.locator('#detail-type.model3')).toHaveText('LIVE2D');
  await expect(live.locator('.asset-sections')).toContainText('Smile');
  await expect(live.locator('.asset-sections')).toContainText('idle.motion3.json');
  await page.locator('#expand-preview').click();
  await expect(page.locator('#modal-type.model3')).toHaveText('LIVE2D');
  await expect(page.locator('#modal-preview .asset-sections')).toContainText('Smile');
});

async function readyModel(container) {
  const stage = container.locator('.model3d-stage');
  await expect(stage).toHaveAttribute('data-state', 'ready', { timeout: 20000 });
  await expect(stage.locator('canvas.model3d-canvas')).toBeVisible();
  await expect(stage.locator('.model3d-meta-badge')).toContainText('3');
}

// Read the drawing buffer in the renderer's animation frame, before WebView2
// composites and clears it. DOM overlays and theme colors cannot affect it.
async function paintedPixels(canvas) {
  return canvas.evaluate(element => new Promise(resolve => requestAnimationFrame(() => {
    const gl = element.getContext('webgl2'), width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let count = 0, signature = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 127) { count++; signature = (Math.imul(signature, 31) + i) >>> 0; }
    }
    resolve({ count, signature });
  })));
}

test('Blender, VRM, GLB and PMX render embedded or generated thumbnails and interactive geometry', async ({ viewer: page }) => {
  await imagePreview(page, 'sculpt.blend');
  for (const name of ['avatar.vrm', 'solid.glb', 'dance.pmx', 'local.gltf']) {
    const model = card(page, name);
    await model.scrollIntoViewIfNeeded();
    const thumb = model.locator('.thumb img');
    await decoded(thumb);
    await expect(thumb).toHaveAttribute('src', /^data:image\/png;base64,/);
    expect(await thumb.evaluate(img => [img.naturalWidth, img.naturalHeight]))
      .toEqual(name === 'avatar.vrm' ? [16, 16] : [360, 270]);
    if (name === 'local.gltf') {
      const src = await thumb.getAttribute('src');
      const { data, info } = await sharp(Buffer.from(src.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let red = 0;
      for (let i = 0; i < data.length; i += info.channels) {
        if (data[i] > 150 && data[i + 1] < 100 && data[i + 2] < 100 && data[i + 3] > 200) red++;
      }
      expect(red, 'Pixels painted by the local glTF texture').toBeGreaterThan(100);
    }
    const detail = await select(page, name, 'model3d');
    await readyModel(detail);
    if (name !== 'solid.glb') continue;
    for (const view of ['detail', 'modal']) {
      if (view === 'modal') await page.locator('#expand-preview').click();
      const container = page.locator('#' + view + '-preview');
      await readyModel(container);
      const toolbar = container.locator('.model3d-toolbar');
      const control = name => toolbar.getByRole('button', { name, exact: true });
      const rotation = control('자동회전'), grid = control('격자'), wire = control('와이어프레임');
      if (await rotation.getAttribute('aria-pressed') === 'false') await rotation.click();
      await expect(rotation).toHaveAttribute('aria-pressed', 'true');
      await rotation.click();
      await expect(rotation).toHaveAttribute('aria-pressed', 'false');
      await control('초기화').click();
      const canvas = container.locator('canvas');
      const withGrid = await paintedPixels(canvas);
      await grid.click();
      await expect(grid).toHaveAttribute('aria-pressed', 'false');
      const filled = await paintedPixels(canvas);
      expect(filled.count).toBeGreaterThan(50);
      expect(withGrid.count).toBeGreaterThan(filled.count);
      await wire.click();
      await expect(wire).toHaveAttribute('aria-pressed', 'true');
      expect((await paintedPixels(canvas)).count).toBeLessThan(filled.count);
      await wire.click();
      const box = await canvas.boundingBox();
      const x = box.x + box.width * 0.5, y = box.y + box.height * 0.4;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 25, y + 12, { steps: 5 });
      await page.mouse.up();
      await expect(container.locator('.model3d-stage')).toHaveClass(/is-interacted/);
      expect((await paintedPixels(canvas)).signature).not.toBe(filled.signature);
      await control('초기화').click();
      await expect.poll(async () => (await paintedPixels(canvas)).signature).toBe(filled.signature);
      await expect(page.locator('#detail-name')).toHaveText('solid.glb');
    }
    await page.locator('#close-preview').click();
  }
});

test('a 3D model with missing external textures reports the exact total and still renders', async ({ viewer: page }) => {
  const detail = await select(page, 'patchwork.gltf', 'model3d');
  await readyModel(detail);
  const notice = detail.locator('.model3d-missing-textures');
  // 18 textures are missing but only 16 sample names are sent: the count
  // must come from missingTexturesTotal, never from the truncated list.
  await expect(notice).toHaveText('누락된 외부 텍스처 18개');
  await expect(notice).toHaveAttribute('role', 'note');
  await expect(notice).toHaveAttribute('data-missing-total', '18');
  const title = await notice.getAttribute('title');
  expect(title).toContain('patch-01.png');
  expect(title.endsWith(' +2'), 'Title ends with the count of unnamed textures').toBe(true);
  // A model whose only texture is present shows no notice.
  const local = await select(page, 'local.gltf', 'model3d');
  await readyModel(local);
  await expect(local.locator('.model3d-missing-textures')).toHaveCount(0);
});

test('EPUB chapters open their body text, and an EPUB inside an archive is an honest read-only list', async ({ viewer: page }) => {
  const book = await select(page, 'book.epub', 'asset');
  const chapter = book.getByRole('button', { name: 'Chapter One', exact: true });
  await expect(chapter).toHaveAttribute('aria-pressed', 'false');
  await expect(book.locator('.epub-read-only-note')).toHaveCount(0);
  await chapter.click();
  await expect(chapter).toHaveAttribute('aria-pressed', 'true');
  const reader = book.locator('.epub-chapter-reader');
  await expect(reader).toHaveAttribute('data-state', 'ready', { timeout: 20000 });
  await expect(reader.locator('.epub-chapter-title')).toHaveText('Chapter One');
  await expect(reader.locator('.epub-chapter-text')).toContainText('Ink flows at dawn.');
  await expect(reader.locator('.epub-chapter-text')).toContainText('The second line.');

  // Wide modal (>= 1100px grid layout): the chapter reader must take a full-width
  // row of the stage, not fall into a cramped implicit column-1 strip.
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.locator('#expand-preview').click();
  await expect(page.locator('#preview-dialog')).toBeVisible();
  const modal = page.locator('#modal-preview');
  const modalChapter = modal.getByRole('button', { name: 'Chapter One', exact: true });
  await expect(modalChapter).toBeVisible({ timeout: 20000 });
  await modalChapter.click();
  await expect(modalChapter).toHaveAttribute('aria-pressed', 'true');
  const modalReader = modal.locator('.asset-preview-stage > .epub-chapter-reader');
  await expect(modalReader).toHaveAttribute('data-state', 'ready', { timeout: 20000 });
  await expect(modalReader.locator('.epub-chapter-text')).toContainText('Ink flows at dawn.');
  const layout = await modalReader.evaluate(element => {
    const stage = element.parentElement.getBoundingClientRect(), box = element.getBoundingClientRect();
    return { innerWidth, display: getComputedStyle(element.parentElement).display, stage: stage.width, reader: box.width };
  });
  expect(layout.innerWidth).toBeGreaterThanOrEqual(1100);
  expect(layout.display).toBe('grid');
  expect(layout.stage).toBeGreaterThan(0);
  expect(layout.reader, JSON.stringify(layout)).toBeGreaterThan(layout.stage * 0.75);
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview-dialog')).toBeHidden();

  const shelf = await select(page, 'shelf.zip', 'asset');
  await decoded(shelf.locator('.asset-hero img'));
  await expect(shelf.locator('.asset-sections')).toContainText('Chapter One');
  // No buttons that would request a chapter from the archive path.
  await expect(shelf.locator('.epub-toc-btn')).toHaveCount(0);
  await expect(shelf.locator('.epub-chapter-reader')).toHaveCount(0);
  await expect(shelf.locator('.epub-toc-list.is-read-only li')).toHaveText(['Chapter One']);
  await expect(shelf.locator('.epub-read-only-note')).toHaveText('압축 파일 안의 전자책은 표지와 목차만 표시합니다.');
});

// Mean brightness of the grey-blue grid lines in the drawing buffer. The orange
// test triangle is saturated, so it is excluded by the chroma limit.
async function gridLevel(canvas) {
  return canvas.evaluate(element => new Promise(resolve => requestAnimationFrame(() => {
    const gl = element.getContext('webgl2'), width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let count = 0, total = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b, a] = pixels.subarray(i, i + 4);
      if (a < 200 || Math.max(r, g, b) - Math.min(r, g, b) > 40) continue;
      count++;
      total += (r + g + b) / 3;
    }
    resolve({ count, mean: count ? total / count : 0 });
  })));
}

test('the 3D studio follows the dark and light theme live without remounting', async ({ viewer: page }) => {
  const detail = await select(page, 'solid.glb', 'model3d');
  await readyModel(detail);
  const toolbar = detail.locator('.model3d-toolbar');
  const control = name => toolbar.getByRole('button', { name, exact: true });
  const rotation = control('자동회전');
  if (await rotation.getAttribute('aria-pressed') === 'true') await rotation.click();
  await expect(rotation).toHaveAttribute('aria-pressed', 'false');
  const canvas = detail.locator('canvas.model3d-canvas');
  const mountedCanvas = await canvas.elementHandle();
  // Reset requests a fresh frame so the buffer is read while it is current.
  async function level() {
    await control('초기화').click();
    const value = await gridLevel(canvas);
    expect(value.count, 'Grid pixels in the drawing buffer').toBeGreaterThan(20);
    return value.mean;
  }
  const html = page.locator('html');
  const toggle = page.locator('#theme-toggle');
  try {
    const start = await html.getAttribute('data-theme');
    expect(['light', 'dark']).toContain(start);
    const before = await level();
    const flipped = start === 'dark' ? 'light' : 'dark';
    await toggle.click();
    await expect(html).toHaveAttribute('data-theme', flipped);
    await expect(detail.locator('.model3d-stage')).toHaveAttribute('data-state', 'ready');
    await expect.poll(async () => {
      const mean = await level();
      return flipped === 'dark' ? mean < before - 40 : mean > before + 40;
    }, { timeout: 5000 }).toBe(true);
    const after = await level();
    const [light, dark] = start === 'light' ? [before, after] : [after, before];
    expect(dark, 'Dark grid is a muted slate').toBeLessThan(110);
    expect(light, 'Light grid is a pale grey').toBeGreaterThan(120);
    // The same canvas and WebGL context kept drawing: no remount, no reload.
    expect(await mountedCanvas.evaluate(node => node.isConnected && node.closest('#detail-preview') !== null)).toBe(true);
    // A disposed viewer must not react to (or throw on) later theme changes;
    // the fixture fails the test on any page or console error.
    await imagePreview(page, 'sheet.png');
    await toggle.click();
    await expect(html).toHaveAttribute('data-theme', start);
  } finally {
    await mountedCanvas.dispose();
  }
});

test('creator filters combine at the minimum window size without toolbar overflow', async ({ viewer: page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  const groups = {
    brushes: ['drawing.procreate', 'brush.abr', 'pencil.sut'], fonts: ['specimen.ttf'], audio: ['tone.wav'],
    models3d: ['sculpt.blend', 'avatar.vrm', 'solid.glb', 'dance.pmx', 'local.gltf', 'patchwork.gltf'], gameAssets: ['kit.unitypackage', 'texture.uasset'],
    subculture: ['rig.atlas', 'doll.model3.json'],
  };
  const keys = [], expected = [];
  for (const [key, names] of Object.entries(groups)) {
    keys.push(key);
    expected.push(...names);
    await selectFilters(page, keys);
    await expect.poll(async () => (await page.locator('.card-name').allTextContents()).sort()).toEqual([...expected].sort());
  }
  await expect(page.locator('.active-filter-chip')).toHaveCount(keys.length);
  expect(await page.locator('.toolbar').evaluate(toolbar => {
    const rect = toolbar.getBoundingClientRect();
    return innerWidth === 760 && document.documentElement.scrollWidth <= innerWidth && [...toolbar.children].every(child => {
      const box = child.getBoundingClientRect();
      return !box.width || (box.left >= rect.left - 1 && box.right <= rect.right + 1);
    });
  })).toBe(true);
});
