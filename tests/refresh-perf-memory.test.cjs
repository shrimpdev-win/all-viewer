const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once, on, getEventListeners } = require('node:events');
const { Worker } = require('node:worker_threads');
const { createService } = require('../src/service.cjs');
const { Library, listCollator } = require('../src/library.cjs');

async function fixture(t, names = []) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-refresh-')));
  const service = await createService({ profile: root, systemLocale: 'ko', hasMediaProtocol: true });
  t.after(async () => {
    await service.shutdown();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const file = name => path.join(root, name);
  const call = async (method, ...args) => {
    const reply = await service.dispatch(method, args);
    assert.equal(reply.ok, true, reply.error);
    return reply.value;
  };
  await call('set-root', root);
  for (const name of names) {
    await fs.mkdir(path.dirname(file(name)), { recursive: true });
    await fs.writeFile(file(name), name);
  }
  const preview = (name, options) => call('preview', file(name), options);
  const clear = options => call('clear-cache', { folder: file('a'), preserveUnchanged: true, ...options });
  return { root, file, call, preview, clear, service };
}

function pauseCall(t, object, method, matches) {
  const original = object[method];
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const hook = t.mock.method(object, method, async function(...args) {
    if (matches(...args)) {
      hook.mock.restore();
      entered.resolve();
      await resume.promise;
    }
    return original.apply(this, args);
  });
  return { entered: entered.promise, resume: resume.resolve };
}

async function subscribe(t, service, file, options) {
  const { signal } = new AbortController();
  const joined = Promise.withResolvers(), add = signal.addEventListener.bind(signal);
  t.mock.method(signal, 'addEventListener', (...args) => { add(...args); joined.resolve(); });
  const reply = service.dispatch('preview', [file, options], { signal });
  await joined.promise;
  return { reply };
}

test('F5 retries joined requests when a previously missing companion appears during decode', { timeout: 10000 }, async t => {
  const { file, service, preview, clear } = await fixture(t, ['a/poster.fla']);
  const started = Promise.withResolvers();
  const calls = t.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    if (calls.mock.callCount() === 0) {
      started.resolve(() => this.emit('message', { jobId, kind: 'image', text: 'old JPG',
        dependencies: [{ path: file('a/poster.png'), missing: true }] }));
    } else this.emit('message', { jobId, kind: 'image', text: 'new PNG' });
  });
  const options = { thumbnail: true };
  const first = preview('a/poster.fla', options);
  const finish = await started.promise;
  await fs.writeFile(file('a/poster.png'), 'new');
  await clear();
  const a = await subscribe(t, service, file('a/poster.fla'), options);
  const b = await subscribe(t, service, file('a/poster.fla'), options);
  finish();
  assert.equal((await first).canceled, true);
  for (const response of await Promise.all([a.reply, b.reply])) assert.equal(response.value.text, 'new PNG');
  assert.equal((await preview('a/poster.fla', options)).text, 'new PNG');
  assert.equal(calls.mock.callCount(), 2);
});

test('hard refresh discards a late cross-folder dependency despite unchanged stat and shares unrelated work', { timeout: 10000 }, async t => {
  const { file, preview, clear, service } = await fixture(t, ['a/style.css', 'b/page.html', 'b/keep.txt']);
  const css = file('a/style.css'), stat = await fs.stat(css);
  const jobs = new Map(), ready = Promise.withResolvers();
  const calls = t.mock.method(Worker.prototype, 'postMessage', function({ filePath, jobId }) {
    if (jobs.has(filePath)) return this.emit('message', { jobId, kind: 'text', text: 'new' });
    jobs.set(filePath, dependencies => this.emit('message', { jobId, kind: 'text', text: 'old', dependencies }));
    if (jobs.size === 2) ready.resolve();
  });
  const old = preview('b/page.html'), other = preview('b/keep.txt');
  await ready.promise;
  await clear({ preserveUnchanged: false });
  await clear();
  const kept = await subscribe(t, service, file('b/keep.txt'));
  jobs.get(file('b/page.html'))([{ path: css, size: stat.size, modified: stat.mtimeMs }]);
  jobs.get(file('b/keep.txt'))([]);
  assert.equal((await old).canceled, true);
  assert.equal((await other).text, 'old');
  assert.equal((await kept.reply).value.text, 'old');
  assert.deepEqual(await clear(), { cleared: 0, remaining: 1 });
  assert.equal((await preview('b/page.html')).text, 'new');
  assert.equal(calls.mock.callCount(), 3);
});

test('canceling set-root during resolution, lock acquisition or settings replacement preserves authorization and settings', async t => {
  const { file, service, call } = await fixture(t, ['a/one', 'b/two']);
  await call('set-root', file('a'));
  for (const [object, method, matches] of [
    [fs, 'realpath', name => name === file('b')],
    [require('../src/settings.cjs').SettingsStore.prototype, 'lock', () => true],
    [fs, 'rename', (_, target) => target === file('settings.json')],
    [fs, 'rename', (_, target) => target === file('settings.json.bak')],
  ]) {
    const gate = pauseCall(t, object, method, matches);
    const controller = new AbortController();
    const next = service.dispatch('set-root', [file('b')], controller);
    await gate.entered;
    controller.abort();
    gate.resume();
    assert.deepEqual((await next).value, { superseded: true });
    assert.equal((await call('initial')).root.path, file('a'));
    assert.equal((await call('list', file('a'))).path, file('a'));
    assert.equal((await service.dispatch('list', [file('b')])).ok, false);
    assert.equal(JSON.parse(await fs.readFile(file('settings.json'))).root, file('a'));
    assert.equal(JSON.parse(await fs.readFile(file('settings.json.bak'))).root, file('a'));
  }
});

test('a slow regenerate cannot cancel newer detail, full-resolution or archive requests or overwrite a newer hit', { timeout: 10000 }, async t => {
  const { file, service, call, preview } = await fixture(t, ['a/book.zip']);
  const book = file('a/book.zip');
  const gate = pauseCall(t, fs, 'stat', name => name === book);
  const { signal } = new AbortController();
  const joined = Promise.withResolvers(), add = signal.addEventListener.bind(signal);
  t.mock.method(signal, 'addEventListener', (...args) => { add(...args); joined.resolve(); });
  const regen = service.dispatch('regenerate-preview', [book], { signal });
  await gate.entered;
  const release = [], started = Promise.withResolvers();
  const calls = t.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    release.push(() => this.emit('message', { jobId, kind: 'text', text: 'newer' }));
    if (release.length === 3) started.resolve();
  });
  const newer = [preview('a/book.zip'), preview('a/book.zip', { fullResolution: true }), call('archive-entry', book, 2)];
  await started.promise;
  gate.resume();
  await joined.promise;
  for (const finish of release) finish();
  assert.equal((await regen).value.text, 'newer');
  for (const result of await Promise.all(newer)) assert.equal(result.text, 'newer');
  assert.equal(calls.mock.callCount(), 3);
  await call('clear-cache');
  calls.mock.mockImplementation(function({ jobId }) {
    this.emit('message', { jobId, kind: 'text', text: 'newer' });
  });
  const delayed = pauseCall(t, fs, 'stat', name => name === book);
  const older = call('regenerate-preview', book);
  await delayed.entered;
  assert.equal((await preview('a/book.zip')).text, 'newer');
  delayed.resume();
  assert.equal((await older).text, 'newer');
  assert.equal(calls.mock.callCount(), 4);
});

test('a later subscriber cannot shield a pre-regeneration decode from invalidation', { timeout: 10000 }, async t => {
  const { file, preview, service, call } = await fixture(t, ['a/item']);
  const started = Promise.withResolvers();
  let oldWorker;
  const calls = t.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    if (!oldWorker) {
      oldWorker = this;
      started.resolve();
    } else this.emit('message', { jobId, kind: 'text', text: 'fresh' });
  });
  const first = preview('a/item');
  await started.promise;
  const gate = pauseCall(t, fs, 'stat', name => name === file('a/item'));
  const regen = call('regenerate-preview', file('a/item'));
  await gate.entered;
  const later = await subscribe(t, service, file('a/item'));
  gate.resume();
  assert.equal((await first).canceled, true);
  assert.equal((await regen).text, 'fresh');
  assert.equal((await later.reply).value.text, 'fresh');
  assert.equal(calls.mock.callCount(), 2);
});

test('soft refresh preserves valid variants, drops selected, changed, deleted and failed entries, and respects folder boundaries', async t => {
  const names = ['a/fresh', 'a/selected', 'a/changed', 'a/gone', 'a/unavailable', 'a/thumbFailed', 'a/sub/nested', 'ab/other'];
  const { file, preview, clear, call } = await fixture(t, names);
  let count = 0;
  t.mock.method(Worker.prototype, 'postMessage', function({ filePath, jobId }) {
    const name = path.basename(filePath);
    this.emit('message', { jobId, kind: name === 'unavailable' ? name : 'text', thumbFailed: name === 'thumbFailed', count: ++count });
  });
  for (const name of names) await preview(name);
  await preview('a/selected', { thumbnail: true });
  await preview('a/fresh', { thumbnail: true });
  await fs.writeFile(file('a/changed'), 'replacement');
  await fs.unlink(file('a/gone'));
  const stat = t.mock.method(fs, 'stat');
  assert.deepEqual(await clear({ selectedPath: file('a/selected') }), { cleared: 6, remaining: 4 });
  assert.equal(stat.mock.calls.filter(c => c.arguments[0] === file('a/fresh')).length, 1);
  assert.equal((await preview('a/fresh')).count, 1);
  assert.equal((await preview('ab/other')).count, 8);
  assert.equal((await preview('a/selected')).count, 11);
  assert.deepEqual(await clear({ preserveUnchanged: false }), { cleared: 3, remaining: 2 });
  assert.deepEqual(await clear({ recursive: true, preserveUnchanged: false }), { cleared: 1, remaining: 1 });
  assert.equal((await preview('ab/other')).count, 8);
  assert.deepEqual(await call('clear-cache'), { cleared: 1, remaining: 0 });
  assert.equal((await preview('ab/other')).count, 12);
});

test('dependency changes, new missing resources and hard refresh invalidate cross-folder consumers only', async t => {
  const { file, preview, clear } = await fixture(t, ['a/style.css', 'b/page.html', 'b/keep.txt']);
  await fs.writeFile(file('a/style.css'), 'p { color: red }');
  await fs.writeFile(file('b/page.html'), '<link rel="stylesheet" href="../a/style.css"><img src="../a/new.png"><p>abc</p>');
  await preview('b/keep.txt');
  const page = () => preview('b/page.html');
  const initial = await page();
  assert.match(initial.html, /red/);
  assert.ok(initial.dependencies.some(dep => dep.path === file('a/new.png') && dep.missing));
  assert.deepEqual(await clear(), { cleared: 0, remaining: 2 });
  await fs.writeFile(file('a/new.png'), 'png');
  assert.deepEqual(await clear(), { cleared: 1, remaining: 1 });
  assert.match((await page()).html, /data:image\/png/);
  await fs.writeFile(file('a/style.css'), 'p { color: green }');
  assert.deepEqual(await clear(), { cleared: 1, remaining: 1 });
  assert.match((await page()).html, /green/);
  assert.deepEqual(await clear({ preserveUnchanged: false }), { cleared: 1, remaining: 1 });
});

test('a higher priority same-stem image replaces a cached companion on F5', async t => {
  const { file, preview, clear } = await fixture(t, ['a/pic.unknown']);
  const original = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, 'postMessage', function(job) {
    return original.call(this, { ...job, options: { ...job.options, native: false } });
  });
  const image = width => require('sharp')({ create: { width, height: 2, channels: 3, background: 'red' } });
  await image(3).jpeg().toFile(file('a/pic.jpg'));
  assert.equal((await preview('a/pic.unknown')).width, 3);
  assert.deepEqual(await clear(), { cleared: 0, remaining: 1 });
  await image(5).png().toFile(file('a/pic.png'));
  assert.deepEqual(await clear(), { cleared: 1, remaining: 0 });
  assert.equal((await preview('a/pic.unknown')).width, 5);
});

test('refresh while stat is blocked cannot let an earlier request register a stale decode', async t => {
  const { file, preview, clear } = await fixture(t, ['a/item']);
  const stat = fs.stat;
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const hook = t.mock.method(fs, 'stat', async (...args) => {
    if (args[0] === file('a/item')) {
      entered.resolve();
      await resume.promise;
    }
    return stat(...args);
  });
  const calls = t.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    this.emit('message', { jobId, kind: 'text', text: 'current' });
  });
  const early = preview('a/item');
  await entered.promise;
  hook.mock.restore();
  await clear({ selectedPath: file('a/item') });
  resume.resolve();
  assert.equal((await early).canceled, true);
  assert.equal((await preview('a/item')).text, 'current');
  assert.equal(calls.mock.callCount(), 1);
});

test('original animation and GLB stream without a service-side reread, rewritten GLB stays inline', async t => {
  const { file, preview, root } = await fixture(t, ['source.bin']);
  await require('../scripts/animation-fixtures.cjs').animationFixtures(root);
  function glb(uri) {
    const json = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri, byteLength: 10 }] });
    const chunk = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4, ' '));
    const header = Buffer.alloc(20);
    header.write('glTF');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(20 + chunk.length, 8);
    header.writeUInt32LE(chunk.length, 12);
    header.write('JSON', 16);
    return Buffer.concat([header, chunk]);
  }
  await fs.writeFile(file('model.glb'), glb('source.bin'));
  await fs.writeFile(file('missing.glb'), glb('missing.bin'));
  const reads = t.mock.method(fs, 'open');
  const animation = await preview('01 애니메이션.gif');
  assert.ok(animation.streamMedia && !animation.dataUrl);
  const model = await preview('model.glb');
  assert.ok(model.streamMedia && !model.bytes);
  assert.ok(model.dependencies.some(dep => dep.path === file('source.bin')));
  assert.equal(reads.mock.callCount(), 0);
  const rewritten = await preview('missing.glb');
  assert.ok(!rewritten.streamMedia && rewritten.bytes);
  assert.ok(!Buffer.from(rewritten.bytes).includes('missing.bin'));
});

test('selected pending decode is detached while an unrelated request still populates its cache', async t => {
  const { file, preview, clear } = await fixture(t, ['a/item', 'b/item']);
  const ready = Promise.withResolvers(), jobs = new Map();
  t.mock.method(Worker.prototype, 'postMessage', function({ jobId, filePath }) {
    const finish = text => this.emit('message', { jobId, kind: 'text', text });
    if (jobs.has(filePath)) return finish('new');
    jobs.set(filePath, finish);
    if (jobs.size === 2) ready.resolve();
  });
  const old = preview('a/item'), other = preview('b/item');
  await ready.promise;
  await clear({ selectedPath: file('a/item') });
  assert.ok((await old).canceled);
  assert.equal((await preview('a/item')).text, 'new');
  jobs.get(file('b/item'))('kept');
  assert.equal((await other).text, 'kept');
  assert.equal((await preview('b/item')).text, 'kept');
});

test('detail and regeneration run before queued thumbnails, preserving FIFO within each priority', async t => {
  const { file, service } = await fixture(t, ['1', '2', '3', '4', '5', '6', '7']);
  const started = [], release = [];
  t.mock.method(Worker.prototype, 'postMessage', function({ jobId, filePath }) {
    started.push(path.basename(filePath));
    const finish = () => this.emit('message', { jobId, kind: 'text' });
    if (started.length <= 3) release.push(finish);
    else finish();
  });
  const calls = [];
  for (let i = 1; i <= 7; i++) {
    const { signal } = new AbortController();
    const subscribed = Promise.withResolvers(), add = signal.addEventListener.bind(signal);
    t.mock.method(signal, 'addEventListener', (...args) => { add(...args); subscribed.resolve(); });
    calls.push(service.dispatch(i === 7 ? 'regenerate-preview' : 'preview',
      [file(String(i)), i < 6 ? { thumbnail: true } : { fullResolution: true }], { signal }));
    await subscribed.promise;
  }
  assert.deepEqual(started, ['1', '2', '3']);
  for (const finish of release) finish();
  await Promise.all(calls);
  assert.deepEqual(started, ['1', '2', '3', '6', '7', '4', '5']);
});

test('slow termination and scratch removal free execution slots but bound replacement workers', { timeout: 15000 }, async t => {
  const names = ['a/1', 'a/2', 'a/3'];
  const { preview, clear } = await fixture(t, [...names, 'b/next']);
  const stop = Promise.withResolvers(), remove = Promise.withResolvers(), allRemoving = Promise.withResolvers();
  const terminate = Worker.prototype.terminate, rm = fs.rm;
  const workers = new Set(), scratch = new Set(), removed = new Set();
  const retire = t.mock.method(Worker.prototype, 'terminate', async function() {
    await stop.promise;
    return terminate.call(this);
  });
  t.mock.method(fs, 'rm', async (directory, options) => {
    if (!scratch.has(directory)) return rm(directory, options);
    removed.add(directory);
    if (removed.size === 6) allRemoving.resolve();
    await remove.promise;
  });
  let ready;
  t.mock.method(Worker.prototype, 'postMessage', function({ jobId, filePath }) {
    workers.add(this);
    if (path.basename(filePath) === 'next') return this.emit('message', { jobId, kind: 'text', text: 'ok' });
    const directory = path.join(os.tmpdir(), 'folder-preview-' + process.pid + '-' + jobId);
    scratch.add(directory);
    this.emit('message', { type: 'archive-directory', path: directory, active: true });
    if (scratch.size % 3 === 0) ready.resolve();
  });
  try {
    for (let i = 1; i <= 2; i++) {
      ready = Promise.withResolvers();
      const batch = names.map(name => preview(name));
      await ready.promise;
      await clear({ preserveUnchanged: false });
      for (const result of await Promise.all(batch)) assert.equal(result.canceled, true);
      assert.equal(retire.mock.callCount(), i * 3);
    }
    assert.equal((await preview('b/next')).canceled, true);
    assert.equal(workers.size, 6);
    stop.resolve();
    await allRemoving.promise;
    assert.equal((await preview('b/next')).text, 'ok');
    assert.deepEqual(removed, scratch);
  } finally {
    stop.resolve();
    remove.resolve();
  }
});

test('oversized safe image and stylesheet become visible on F5 without tracking links or outside paths', async t => {
  const { file, preview, clear, call } = await fixture(t, ['docs/a/page.html', 'docs/a/page.md', 'outside.png']);
  await call('set-root', file('docs'));
  const folder = file('docs/a'), image = file('docs/a/pic.png'), style = file('docs/a/style.css');
  await fs.writeFile(image, Buffer.alloc(601 * 1024));
  await fs.writeFile(style, Buffer.alloc(257 * 1024));
  await fs.mkdir(file('docs/assets'));
  await fs.writeFile(file('docs/assets/blocked.png'), Buffer.alloc(601 * 1024));
  await fs.symlink(file('docs/assets'), file('docs/a/link'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.writeFile(file('docs/a/page.html'), '<link rel="stylesheet" href="style.css"><img src="pic.png">' +
    '<img src="link/blocked.png"><img src="../../outside.png"><p>text</p>');
  await fs.writeFile(file('docs/a/page.md'), '![img](pic.png)');
  const html = await preview('docs/a/page.html'), md = await preview('docs/a/page.md');
  const direct = await require('../src/text-preview.cjs').textPreview(file('docs/a/page.html'), { root: file('docs') });
  assert.deepEqual(direct.dependencies, html.dependencies);
  for (const [result, paths] of [[html, [image, style]], [md, [image]]]) {
    assert.doesNotMatch(result.html, /data:image/);
    assert.deepEqual(result.dependencies.map(dep => dep.path).sort(), paths.sort());
    for (const dep of result.dependencies) {
      const stat = await fs.stat(dep.path);
      assert.deepEqual(dep, { path: dep.path, size: stat.size, modified: stat.mtimeMs });
    }
  }
  assert.deepEqual(await clear({ folder }), { cleared: 0, remaining: 2 });
  await fs.writeFile(style, 'p{color:green}');
  assert.deepEqual(await clear({ folder }), { cleared: 1, remaining: 1 });
  assert.match((await preview('docs/a/page.html')).html, /green/);
  await fs.writeFile(image, await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer());
  assert.deepEqual(await clear({ folder }), { cleared: 2, remaining: 0 });
  for (const ext of ['html', 'md']) assert.match((await preview('docs/a/page.' + ext)).html, /data:image\/png/);
});

test('individual IPC abort reaches active flat, recursive and tree scans and removes listeners', async t => {
  const { file, service } = await fixture(t, ['a/dir/one']);
  for (const options of [{}, { recursive: true }, { directoriesOnly: true }, true]) {
    const gate = pauseCall(t, fs, 'opendir', () => true);
    const controller = new AbortController();
    const request = service.dispatch('list', [file('a'), options], controller);
    await gate.entered;
    controller.abort();
    gate.resume();
    assert.match((await request).error, /취소/);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    const next = new AbortController();
    assert.equal((await service.dispatch('list', [file('a'), options], next)).ok, true);
    assert.equal(getEventListeners(next.signal, 'abort').length, 0);
  }
});

test('sidecar cancel-request after dispatch prevents even a late successful scan from registering a watch', { timeout: 15000 }, async t => {
  const { root } = await fixture(t);
  const child = require('node:child_process').spawn(process.execPath, ['-e', String.raw`
    let watches = 0;
    require('node:fs').watch = () => { watches++; throw new Error('unexpected watch'); };
    const ready = Promise.withResolvers();
    require('./src/library.cjs').Library.prototype.list = async (input, { signal }) => {
      process.send('started');
      await ready.promise;
      process.send({ aborted: signal?.aborted });
      return { path: input, items: [] };
    };
    const service = require('./src/service.cjs'), create = service.createService;
    service.createService = async (...args) => {
      const backend = await create(...args);
      return {
        dispatch(method, ...args) {
          if (method === 'initial') ready.resolve();
          return backend.dispatch(method, ...args);
        },
        async shutdown() { process.send({ watches }); await backend.shutdown(); },
      };
    };
    require('./src/sidecar.cjs');
  `], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const closed = once(child, 'close');
  const messages = on(child, 'message', { signal: t.signal });
  const lines = require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  send({ id: 1, method: '__init', args: [{ profile: root, systemLocale: 'ko' }] });
  assert.equal((await read()).value.ok, true);
  send({ id: 2, method: 'list', args: [root, { recursive: true }] });
  assert.equal((await messages.next()).value[0], 'started');
  send({ type: 'cancel-request', id: 2 });
  send({ id: 3, method: 'initial', args: [] });
  assert.deepEqual((await messages.next()).value[0], { aborted: true });
  const responses = [await read(), await read()];
  assert.match(responses.find(msg => msg.id === 2).value.error, /취소/);
  child.stdin.end();
  assert.deepEqual((await messages.next()).value[0], { watches: 0 });
  assert.equal((await closed)[0], 0);
});

test('worker retirement clears idle timers and stderr pipes after reuse and recycling', async t => {
  const { file, call, service } = await fixture(t, ['sample']);
  const timers = [], workers = new Set();
  const counts = () => ['close', 'finish', 'error', 'unpipe'].map(event => process.stderr.listenerCount(event));
  const before = counts();
  const timeout = global.setTimeout;
  t.mock.method(global, 'setTimeout', (callback, ms, ...args) => {
    const timer = timeout(callback, ms, ...args);
    if (ms === 45000) timers.push({ callback, timer });
    return timer;
  });
  t.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    workers.add(this);
    this.emit('message', { jobId, kind: 'text' });
  });
  const regenerate = () => call('regenerate-preview', file('sample'));
  for (let i = 0; i < 301; i++) await regenerate();
  assert.equal(workers.size, 2);
  assert.equal(timers.length, 300);
  assert.ok(timers.every(({ timer }) => !timer.hasRef()));
  const idle = timers.at(-1);
  idle.callback();
  assert.deepEqual(counts(), before);
  await regenerate();
  assert.equal(workers.size, 3);
  await service.shutdown();
  assert.deepEqual(counts(), before);
});

test('tree listing reuses collation and retains directory metadata while skipping file stats', async t => {
  const { file } = await fixture(t, ['a/2/test', 'a/10/test', 'a/file']);
  assert.equal(listCollator('sv'), listCollator('sv'));
  assert.notEqual(listCollator('sv'), listCollator('de'));
  const scope = new Library();
  await scope.setRoot(file('a'));
  const stat = t.mock.method(fs, 'lstat');
  const { items } = await scope.list(file('a'), { directoriesOnly: true });
  assert.equal(stat.mock.callCount(), 2);
  assert.deepEqual(items.map(i => i.name), ['2', '10']);
  assert.ok(items.every(i => i.isDirectory && Number.isFinite(i.modified) && Number.isFinite(i.size)));
});

test('sidecar handles cancellation and native replies while stdout awaits drain', { timeout: 15000 }, async t => {
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, ['-e', String.raw`
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = line => {
      write(line);
      if (JSON.parse(line).id !== 4) return true;
      process.send('blocked');
      return false;
    };
    process.on('message', () => process.stdout.emit('drain'));
    require('./src/service.cjs').createService = async (_, native) => ({
      async dispatch(method, args, { signal }) {
        if (method === 'choose-root') {
          await native('open-dialog', {});
          process.send('native');
        }
        if (method === 'preview') {
          await new Promise(resolve => signal.addEventListener('abort', resolve));
          process.send('aborted');
        }
        if (method === 'cancel-list') process.send('list');
        return { ok: true };
      },
      async shutdown() {},
    });
    require('./src/sidecar.cjs');
  `], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const closed = once(child, 'close');
  const messages = on(child, 'message', { signal: t.signal });
  const replies = require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await replies.next()).value);
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  send({ id: 1, method: '__init', args: [{}] });
  assert.equal((await read()).id, 1);
  send({ id: 2, method: 'choose-root', args: [] });
  const { nativeId } = await read();
  send({ id: 3, method: 'preview', args: [] });
  send({ id: 4, method: 'initial', args: [] });
  assert.equal((await messages.next()).value[0], 'blocked');
  send({ id: 5, method: 'initial', args: [] });
  send({ id: 7, method: 'export-image', args: ['test', 'png', 'x'.repeat(8 * 1024 * 1024)] });
  send({ id: 8, method: 'preview', args: [] });
  send({ type: 'cancel-request', id: 3 });
  send({ id: 6, method: 'cancel-list', args: [] });
  send({ nativeId, value: {} });
  const received = new Set();
  for (let i = 0; i < 3; i++) received.add((await messages.next()).value[0]);
  assert.deepEqual(received, new Set(['aborted', 'list', 'native']));
  child.send('resume');
  assert.equal((await read()).id, 4);
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const { id, value } = await read();
    ids.push(id);
    assert.equal(value.ok, true, value.error);
    if (id === 8) assert.equal(value.value.canceled, true);
  }
  assert.deepEqual(ids.sort(), [2, 3, 5, 6, 7, 8]);
  child.stdin.end();
  assert.equal((await closed)[0], 0);
});
