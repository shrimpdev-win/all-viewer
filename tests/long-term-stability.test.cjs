const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function override(context, object, key, value) {
  const old = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { value, configurable: true });
  context.after(() => old ? Object.defineProperty(object, key, old) : delete object[key]);
}

async function bridge(context, invoke) {
  const window = new EventTarget(), active = new Set();
  window.__TAURI__ = {
    core: { invoke },
    event: { listen: async name => { active.add(name); return () => active.delete(name); } },
  };
  override(context, globalThis, 'window', window);
  await import('../src/ui/tauri-bridge.js?' + encodeURIComponent(context.name));
  context.after(async () => {
    window.dispatchEvent(new Event('pagehide'));
    await Promise.resolve();
    assert.equal(active.size, 0);
  });
  assert.ok(active.has('viewer-dir-changed'));
  return window.viewer;
}

test('bridge decodes nested bytes through both paths and forwards clear-cache arguments', async context => {
  const calls = [];
  const viewer = await bridge(context, async (command, request) => {
    calls.push([command, request]);
    return { ok: true, value: [{ bytes: { __bytes: 'AAH+/w==' } }] };
  });
  let nativeCalls = 0;
  override(context, Uint8Array, 'fromBase64', data => {
    nativeCalls++;
    return new Uint8Array(Buffer.from(data, 'base64'));
  });
  assert.deepEqual((await viewer.preview('model')).value[0].bytes, Uint8Array.of(0, 1, 254, 255));
  assert.equal(nativeCalls, 1);
  override(context, Uint8Array, 'fromBase64', undefined);
  assert.deepEqual((await viewer.preview('model')).value[0].bytes, Uint8Array.of(0, 1, 254, 255));
  const options = { folder: '/docs', recursive: false, preserveUnchanged: true, selectedPath: '/docs/book.pdf' };
  await viewer.clearCache(options);
  await viewer.clearCache();
  assert.deepEqual(calls.slice(-2), [[options], []].map(args => ['viewer_request', { method: 'clear-cache', args }]));
});

test('avmedia assembles image blobs and rejects truncated or oversized responses', async context => {
  const viewer = await bridge(context, async () => ({ ok: true, value: { kind: 'image', streamMedia: true } }));
  const limit = 4 * 1024 ** 2;
  let size = limit + 3, truncate = false, reads = 0;
  override(context, globalThis, 'fetch', async (_, { method, headers }) => {
    if (method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(size), 'Content-Type': 'image/png', ETag: '"v1"' } });
    assert.equal(headers['If-Match'], '"v1"');
    const [, first, last] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
    reads++;
    return new Response(Buffer.alloc(last - first + (truncate ? 0 : 1), reads), {
      status: 206, headers: { 'Content-Range': 'bytes ' + first + '-' + last + '/' + size },
    });
  });
  const { imageBlob } = (await viewer.preview('/image')).value;
  assert.equal(imageBlob.type, 'image/png');
  assert.equal(imageBlob.size, size);
  assert.deepEqual([...new Uint8Array(await imageBlob.slice(limit - 1).arrayBuffer())], [1, 2, 2, 2]);
  truncate = true;
  assert.equal((await viewer.preview('/image')).ok, false);
  size = 128 * 1024 ** 2 + 1;
  assert.equal((await viewer.preview('/image')).ok, false);
  assert.equal(reads, 3);
});

test('creator disposal releases both players in order and clears audio fallback handlers', async () => {
  const { disposeCreatorPreview } = await import('../src/ui/creator-preview.js');
  const actions = [];
  const players = ['audio', 'video'].map(kind => ({
    onerror() {}, pause() { actions.push(kind); },
    removeAttribute(key) { actions.push(key); }, load() { actions.push('load'); },
  }));
  disposeCreatorPreview({ querySelectorAll: selector => selector === 'audio, video' ? players : [] });
  assert.deepEqual(actions, ['audio', 'src', 'load', 'video', 'src', 'load']);
  assert.ok(players.every(player => !player.onerror));
});

test('font eviction balances document.fonts and counts two bytes per URL character', async context => {
  const { renderFontPreview, disposeCreatorPreview } = await import('../src/ui/creator-preview.js?fonts');
  const fonts = new Set();
  const element = () => ({ isConnected: true, append(child) { this.child = child; }, setAttribute() {},
    querySelectorAll: () => [], addEventListener() {}, style: { setProperty(key, value) { this[key] = value; } } });
  class TestFont {
    constructor(family) { this.family = family; }
    async load() { return this; }
  }
  override(context, globalThis, 'window', { FontFace: TestFont });
  override(context, globalThis, 'FontFace', TestFont);
  override(context, globalThis, 'document', { fonts, createElement: element });
  const ready = () => new Promise(resolve => setImmediate(resolve));
  const sample = (dataUrl, mode = 'thumb') => {
    const container = element();
    renderFontPreview(container, { dataUrl, family: 'Test', format: 'TTF' }, mode, { t: key => key });
    return container;
  };
  for (let i = 0; i < 65; i++) {
    const thumb = sample('small-' + i);
    await ready();
    disposeCreatorPreview(thumb);
  }
  assert.equal(fonts.size, 60);
  const body = 'x'.repeat(13 * 1024 ** 2);
  const detail = sample('A' + body, 'detail');
  const thumb = sample('A' + body);
  await ready();
  const face = [...fonts].find(font => detail.child.style['--specimen-font'] === font.family + ', sans-serif');
  assert.ok(face);
  const pending = sample('B' + body, 'detail');
  const last = sample('C' + body);
  await ready();
  assert.equal(fonts.size, 3);
  assert.ok([...fonts].some(font => pending.child.style['--specimen-font'] === font.family + ', sans-serif'));
  disposeCreatorPreview(thumb);
  disposeCreatorPreview(thumb);
  assert.ok(fonts.has(face));
  disposeCreatorPreview(detail);
  assert.ok(!fonts.has(face));
  disposeCreatorPreview(pending);
  disposeCreatorPreview(last);
  assert.equal(fonts.size, 1);
});

test('extension aggregation preserves per-file categories, support and Live2D suffixes', async () => {
  const { countPresetMatches, matchesFilterKey } = await import('../src/ui/type-filter.js');
  const files = Array.from({ length: 20000 }, (_, i) => ({
    ext: i % 3 ? 'json' : 'png', supported: i % 4 !== 0,
    category: i % 5 ? 'text' : 'archives', name: i % 7 ? 'doc.json' : 'demo.MODEL3.JSON',
  }));
  for (const [key, count] of countPresetMatches(files)) {
    assert.equal(count, files.filter(file => matchesFilterKey(file, key)).length, key);
  }
});

// Run the real DOM and GPU lifecycle checks on machines with Edge installed.
if (process.env.VIEWER_STABILITY_EDGE === '1') test('Edge preview lifecycle stress', async context => {
  const { chromium } = require('@playwright/test');
  const browser = await chromium.launch({ channel: 'msedge' });
  context.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', entry => { if (/Too many active WebGL contexts/i.test(entry.text())) errors.push(entry.text()); });
  await page.route('http://viewer.test/**', route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file === 'bootstrap.js') return route.fulfill({ contentType: 'text/javascript', body: '' });
    if (file.startsWith('engines/three/')) return route.fulfill({ body: ' ' });
    if (!/^[\w-]+\.(html|js|css)$/.test(file)) return route.abort();
    return route.fulfill({ path: path.resolve(__dirname, '../src/ui', file) });
  });
  await page.goto('http://viewer.test/index.html');

  const rail = await page.evaluate(async () => {
    const { createLargeView } = await import('./large-view.js');
    const revoked = [], requested = [];
    URL.revokeObjectURL = url => revoked.push(url);
    let intersect, resolve;
    window.IntersectionObserver = class {
      constructor(callback) { intersect = (target, isIntersecting = true) => callback([{ target, isIntersecting }]); }
      observe() {} unobserve() {} disconnect() {}
    };
    const view = createLargeView({ pdf: {
      info: () => ({ pageCount: 3, pageNumber: 1 }), outline: async () => [{ title: 'title', page: 3 }],
      thumbnail: () => new Promise(done => { resolve = done; }), go() {},
    } });
    const list = document.querySelector('#modal-rail-list');
    for (const mode of ['load', 'error', 'missing', 'tab', 'hide', 'scroll', 'close', 'delayed']) {
      localStorage.removeItem('large-view-rail');
      view.update({ isPdf: true, pageCount: 3 }, { key: mode });
      const button = list.firstElementChild;
      intersect(button);
      if (mode === 'missing') button.remove();
      if (mode === 'delayed') view.closed();
      requested.push('blob:' + mode);
      resolve({ url: requested.at(-1), ratio: 1 });
      await Promise.resolve();
      const image = list.querySelector('img');
      if (mode === 'load' || mode === 'error') image.dispatchEvent(new Event(mode));
      if (mode === 'tab') document.querySelector('[data-rail-tab=outline]').click();
      if (mode === 'hide') view.toggleRail();
      if (mode === 'scroll') {
        intersect(button, false);
        if (button.querySelector('img')) throw new Error('Offscreen thumbnail retained');
      }
      if (mode !== 'close' && revoked.at(-1) !== requested.at(-1)) throw new Error(mode);
      view.closed();
      image?.dispatchEvent(new Event('error'));
    }
    return { revoked, requested, remaining: list.childElementCount };
  });
  assert.deepEqual(rail.revoked, rail.requested);
  assert.equal(rail.remaining, 0);

  await page.reload();
  const limit = await page.evaluate(async () => {
    const { createLargeView } = await import('./large-view.js');
    const list = document.querySelector('#modal-rail-list');
    const pending = [], revoked = [];
    let calls = 0, peak = 0, intersect;
    URL.revokeObjectURL = url => revoked.push(url);
    window.IntersectionObserver = class {
      constructor(callback) { intersect = () => callback([...list.children].map(target => ({ target, isIntersecting: true }))); }
      observe() {} disconnect() {}
    };
    const view = createLargeView({ pdf: {
      info: () => ({ pageCount: 3, pageNumber: 1 }), outline: async () => [{ title: 'title', page: 3 }],
      thumbnail: () => new Promise(resolve => {
        const url = 'blob:page-' + ++calls;
        pending.push(() => resolve({ url, ratio: 1 }));
        peak = Math.max(peak, pending.length);
      }),
    } });
    localStorage.removeItem('large-view-rail');
    view.update({ isPdf: true, pageCount: 3 }, { key: 'slow' });
    await Promise.resolve();
    const pages = document.querySelector('[data-rail-tab=pages]');
    for (let i = 0; i < 6; i++) {
      intersect();
      const first = list.firstElementChild;
      pages.click();
      if (list.firstElementChild !== first) throw new Error('Selected tab was rebuilt');
      document.querySelector('[data-rail-tab=outline]').click();
      pages.click();
      view.toggleRail(); view.toggleRail();
    }
    intersect();
    while (pending.length) {
      pending.shift()();
      await Promise.resolve(); await Promise.resolve();
    }
    const images = list.querySelectorAll('img').length;
    view.closed();
    return { calls, peak, images, released: new Set(revoked).size };
  });
  assert.deepEqual(limit, { calls: 5, peak: 2, images: 3, released: 5 });

  await page.reload();
  const menus = await page.evaluate(async () => {
    const { createTypeFilter } = await import('./type-filter.js');
    const { createContextMenu } = await import('./context-menu.js');
    const { createBookmarks } = await import('./bookmarks.js');
    const { createImageExporter } = await import('./image-export.js');
    const $ = selector => document.querySelector(selector);
    const icon = () => document.createElement('span');
    const contextMenu = createContextMenu({ icon });
    const bookmarks = createBookmarks({ icon, contextMenu, getCurrent: () => '/docs' });
    bookmarks.initialize(['/docs']);
    const filter = createTypeFilter({ trigger: $('#type-filter'), popover: $('#type-filter-popover'),
      chipsBar: $('#active-filter-bar'), icon, t: s => s });
    filter.setItems([{ ext: 'png' }]);
    for (let i = 0; i < 100; i++) {
      filter.open(); filter.close();
      $('#bookmark-add').click(); bookmarks.close();
      contextMenu.show({ target: $('#bookmark-add') }, [{ label: 'item', children: [{ label: 'sub' }] }]);
      $('.context-item').click();
      contextMenu.close();
    }
    const blob = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
    const open = createImageExporter({ icon, api: async () => ({ kind: 'image', imageBlob: blob }) });
    const canvases = [], draw = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      canvases.push(this);
      return draw.apply(this, args);
    };
    for (let i = 0; i < 10; i++) {
      await open({ name: 'sample.png', path: '/sample.png' }, 'jpg');
      const dialog = $('#image-export-dialog');
      const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      dialog.close(); await closed;
    }
    return {
      remaining: document.querySelectorAll('.context-menu, .bookmark-menu, .type-filter-body input, #image-export-dialog img[src]').length,
      cleared: canvases.filter(canvas => !canvas.width && !canvas.height).length,
    };
  });
  assert.deepEqual(menus, { remaining: 0, cleared: 20 });

  await page.reload();
  const zoom = await page.evaluate(async () => {
    const { createModalZoom } = await import('./modal-zoom.js');
    const dialog = document.querySelector('#preview-dialog');
    dialog.showModal();
    const image = document.createElement('img');
    document.querySelector('#modal-preview').append(image);
    const imageBlob = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
    const afterResize = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    let closedUpdates = 0;
    const view = createModalZoom({
      getResult: () => ({ kind: 'image', width: 10, height: 10, originalWidth: 300, originalHeight: 150 }),
      loadFull: async () => ({ kind: 'image', imageBlob }),
      onChange: () => { if (!dialog.open) closedUpdates++; },
      reportError: error => { throw error; },
    });
    view.changeZoom('actual');
    await Promise.resolve();
    await image.decode();
    const url = view.original.dataUrl;
    const before = (await fetch(url)).ok;
    await afterResize();
    dialog.close();
    view.resetZoom();
    const released = await fetch(url).then(() => false, () => true);
    await afterResize();
    return { before, released, cleared: view.original === null, closedUpdates };
  });
  assert.deepEqual(zoom, { before: true, released: true, cleared: true, closedUpdates: 0 });

  await page.reload();
  const { write } = await import('three/addons/libs/ktx-parse.module.js');
  const textures = [1, 2, 3].map(id => 'data:image/ktx2;base64,' + Buffer.from(write({
    vkFormat: 0, typeSize: 1, pixelWidth: 4, pixelHeight: 4, faceCount: 1, levelCount: 1, supercompressionScheme: 0,
    dataFormatDescriptor: [{ descriptorType: 0, versionNumber: 2, colorModel: 166, samples: [],
      texelBlockDimension: [3, 3, 0, 0], bytesPlane: [16] }],
    levels: [{ levelData: new Uint8Array(16).fill(id), uncompressedByteLength: 16 }],
  })).toString('base64'));
  const failures = await page.evaluate(async textures => {
    const { renderModelThumbnail } = await import('./model3d-bundle.js');
    const encode = text => new TextEncoder().encode(text);
    const obj = { format: 'obj', bytes: encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n') };
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uri = 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...new Uint8Array(positions.buffer)));
    const gltf = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      buffers: [{ uri, byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    };
    const draco = { ...gltf, extensionsUsed: ['KHR_draco_mesh_compression'],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, extensions: {
        KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } },
      } }] }] };
    const ktx = { ...gltf, extensionsUsed: ['KHR_texture_basisu'],
      images: textures.map(uri => ({ uri, mimeType: 'image/ktx2' })),
      textures: textures.map((_, source) => ({ extensions: { KHR_texture_basisu: { source } } })),
      materials: textures.map((_, index) => ({ pbrMetallicRoughness: { baseColorTexture: { index } } })),
      meshes: [{ primitives: textures.map((_, material) => ({ attributes: { POSITION: 0 }, material })) }],
    };
    let mode, terminated = 0, idle = 0, decodes = 0, transcodes = 0;
    const schedule = window.setTimeout;
    window.setTimeout = (callback, ms, ...args) => {
      if (ms === 30000) idle++;
      return schedule(callback, ms === 15000 ? 100 : ms, ...args);
    };
    window.Worker = class extends EventTarget {
      postMessage({ type }) {
        if (type === 'init') return;
        if (type === 'decode') decodes++;
        if (type === 'transcode') transcodes++;
        const event = mode;
        if (event !== 'timeout') schedule(() => this.dispatchEvent(new Event(event)), 15);
      }
      terminate() { terminated++; }
    };
    for (const model of [draco, ktx]) {
      for (mode of ['error', 'messageerror', 'timeout']) {
        const bad = renderModelThumbnail({ format: 'gltf', bytes: encode(JSON.stringify(model)) });
        const good = renderModelThumbnail(obj);
        const [first, next] = await Promise.race([Promise.all([bad, good]), new Promise((_, reject) =>
          schedule(() => reject(new Error('Decoder stalled: ' + mode)), 4000))]);
        if (first !== null || !next?.startsWith('data:image/png;base64,')) throw new Error('Queue failed: ' + mode);
      }
    }
    return { decodes, transcodes, terminated, idle };
  }, textures);
  assert.deepEqual(failures, { decodes: 3, transcodes: 6, terminated: 9, idle: 15 });

  await page.reload();
  const result = await page.evaluate(async () => {
    const { mountModelViewer, renderModelThumbnail } = await import('./model3d-bundle.js');
    const model = { format: 'obj', bytes: new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n') };
    const stages = new Set(), getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      const gl = getContext.call(this, type, ...args);
      if (type === 'webgl2') stages.add(this);
      return gl;
    };
    let idle;
    const schedule = window.setTimeout;
    window.setTimeout = (callback, ms, ...args) => ms === 30000 ? (idle = callback, 0) : schedule(callback, ms, ...args);
    for (let i = 0; i < 100; i++) {
      const thumb = await renderModelThumbnail(model);
      if (!thumb?.startsWith('data:image/png;base64,')) throw new Error('Thumbnail ' + i);
      if (!i) {
        const sample = new Image();
        sample.src = thumb;
        await sample.decode();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(sample, 0, 0, 64, 48);
        const pixels = ctx.getImageData(0, 0, 64, 48).data;
        if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) throw new Error('Empty thumbnail');
      }
    }
    const shared = stages.size;
    idle();
    for (let i = 0; i < 24; i++) {
      const canvas = document.createElement('canvas');
      const controller = new AbortController();
      const pending = mountModelViewer(canvas, model, { signal: controller.signal });
      if (i % 2) {
        controller.abort();
        if (canvas.width !== 0) throw new Error('Renderer survived abort');
        await pending.then(() => { throw new Error('Unexpected mount'); }, e => { if (e.name !== 'AbortError') throw e; });
      } else {
        const viewer = await pending;
        viewer.setTheme('dark');
        viewer.setPaused(true);
        viewer.dispose();
        viewer.dispose();
      }
      stages.delete(canvas);
      if (canvas.width || canvas.height) throw new Error('Canvas still allocated');
    }
    return { shared, released: [...stages].every(canvas => !canvas.width && !canvas.height) };
  });
  assert.deepEqual(result, { shared: 1, released: true });
  assert.deepEqual(errors, []);
});
