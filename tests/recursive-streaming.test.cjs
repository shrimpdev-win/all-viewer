const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { Library } = require('../src/library.cjs');
const { createService } = require('../src/service.cjs');

const supported = { recursive: true, supportedOnly: true };
const unsupported = { recursive: true, unsupportedOnly: true };
const library = new Library();
let temp, root, large;

before(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-stream-'));
  const folder = path.join(temp, 'mixed');
  for (const name of ['README', 'avatar.model3.JSON', 'nested/IMAGE.PNG', 'nested/notes.txt',
    'raw.BIN', 'nested/deeper/no-extension', '.hidden.bin', 'Thumbs.db', 'desktop.ini', '.hidden/skip.xyz']) {
    const file = path.join(folder, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, name);
  }
  large = path.join(temp, 'large');
  await fs.mkdir(large);
  for (let start = 0; start < 501; start += 32) {
    await Promise.all(Array.from({ length: Math.min(32, 501 - start) }, (_, i) =>
      fs.writeFile(path.join(large, `asset-${start + i}.bin`), '')));
  }
  await library.setRoot(temp);
  root = await fs.realpath(folder);
  large = await fs.realpath(large);
});

after(async () => {
  if (temp) await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
});

async function serviceFor(context, folder, native) {
  const profile = await fs.mkdtemp(path.join(temp, 'profile-'));
  const service = await createService({ profile, systemLocale: 'ko' }, native);
  context.after(() => service.shutdown());
  const reply = await service.dispatch('set-root', [folder]);
  assert.equal(reply.ok, true, reply.error);
  return service;
}

test('unsupported mode takes precedence and partitions visible files with supported mode', async () => {
  const all = await library.list(root, { recursive: true });
  const known = await library.list(root, supported);
  const unknown = await library.list(root, unsupported);
  assert.equal(known.unsupportedOnly, false);
  assert.equal(unknown.unsupportedOnly, true);
  assert.equal(all.unsupportedOnly, false);
  assert.deepEqual(known.items, all.items.filter(item => item.supported));
  assert.deepEqual(unknown.items, all.items.filter(item => !item.supported));
  assert.deepEqual(unknown.items.map(item => item.name).sort(), ['no-extension', 'raw.BIN']);
  assert.deepEqual(known.items.map(item => item.name).sort(), ['IMAGE.PNG', 'README', 'avatar.model3.JSON', 'notes.txt']);
  assert.equal(known.items.find(item => item.ext === 'json').category, 'subculture');
  assert.deepEqual(await library.list(root, { ...supported, ...unsupported }), unknown);
  assert.deepEqual(await library.list(root, { ...supported, unsupportedOnly: 'true' }), known);
});

test('recursive defaults and bounded overrides distinguish exact fits from omitted files', async () => {
  for (const mode of [supported, { recursive: true }]) {
    assert.equal((await library.list(root, mode)).maxFiles, 2000);
  }
  const limited = await library.list(large, { ...unsupported, maxFiles: 0 });
  assert.equal(limited.maxFiles, 500);
  assert.equal(limited.items.length, 500);
  assert.equal(limited.limitReason, 'fileLimit');
  assert.equal(limited.truncated, true);
  const exact = await library.list(large, { ...unsupported, maxFiles: 501 });
  assert.equal(exact.maxFiles, 501);
  assert.equal(exact.items.length, 501);
  assert.equal(exact.truncated, false);
  assert.equal((await library.list(root, { ...unsupported, maxFiles: 9999 })).maxFiles, 5000);
});

test('unsupported mode stops at depth 16 and explicit limits allow deeper scans', async () => {
  const start = path.join(temp, 'depth');
  const leaf = path.join(start, ...Array(17).fill('d'));
  await fs.mkdir(leaf, { recursive: true });
  await fs.writeFile(path.join(leaf, 'leaf.bin'), '');
  const shallow = await library.list(start, unsupported);
  assert.equal(shallow.limitReason, 'depthLimit');
  assert.equal(shallow.scannedDirs, 17);
  assert.equal(shallow.items.length, 0);
  for (const options of [{ ...unsupported, maxDepth: 17 }, { recursive: true }]) {
    const result = await library.list(start, options);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.items.map(item => item.name), ['leaf.bin']);
  }
});

test('one large folder streams verified batches before the scan ends and flushes its capped tail', async context => {
  context.mock.method(performance, 'now', () => 0);
  const { lstat } = fs;
  let filesRead = 0;
  context.mock.method(fs, 'lstat', (file, options) => {
    if (file.endsWith('.bin')) filesRead++;
    return lstat(file, options);
  });
  const chunks = [], reads = [];
  const result = await library.list(large, { ...unsupported, listId: 0, onChunk(chunk) {
    chunks.push(chunk);
    reads.push(filesRead);
  } });
  assert.deepEqual(reads, [16, 76, 136, 196, 256, 316, 376, 436, 496, 501]);
  assert.deepEqual(chunks.map(chunk => chunk.items.length), [16, 60, 60, 60, 60, 60, 60, 60, 60, 4]);
  assert.deepEqual(chunks.map(chunk => chunk.totalCount), [16, 76, 136, 196, 256, 316, 376, 436, 496, 500]);
  for (const { items, totalCount, scannedDirs, ...rest } of chunks) {
    assert.deepEqual(rest, { listId: 0, path: large, recursive: true, unsupportedOnly: true, maxFiles: 500, done: false });
    assert.equal(scannedDirs, 1);
    assert.ok(items.every(item => !item.supported && item.relativeDir === ''));
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  assert.deepEqual(chunks.flatMap(chunk => chunk.items).sort(byName), result.items.toSorted(byName));
});

test('a changed directory identity is rejected before publishing an in-folder batch', async context => {
  const { lstat } = fs;
  const replacement = await lstat(root, { bigint: true });
  let readFile = false;
  context.mock.method(fs, 'lstat', (file, options) => {
    if (file.endsWith('.bin')) readFile = true;
    if (readFile && file === large) return replacement;
    return lstat(file, options);
  });
  const onChunk = context.mock.fn();
  await assert.rejects(library.list(large, { ...unsupported, onChunk }), /기준 폴더/);
  assert.equal(readFile, true);
  assert.equal(onChunk.mock.callCount(), 0);
});

test('a sparse match is delivered on time even while filtered entries are still being read', async context => {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const ordered = ['README', 'raw.BIN', '.hidden.bin'].map(name => entries.find(entry => entry.name === name));
  const events = [];
  let now = 0, reads = 0;
  context.mock.method(performance, 'now', () => now);
  context.mock.method(fs, 'opendir', () => ({
    read() {
      if (reads === 1) now = 60;
      return ordered[reads++];
    },
    close() {},
  }));
  const result = await library.list(root, { ...supported, onChunk: p => events.push([reads, p.items]) });
  assert.deepEqual(result.items.map(item => item.name), ['README']);
  assert.deepEqual(events, [[2, result.items]]);
});

test('pending batches and empty-folder heartbeats arrive while the next directory is still opening', async context => {
  const start = path.join(temp, 'timed');
  await fs.mkdir(path.join(start, 'a', 'b', 'c'), { recursive: true });
  await fs.writeFile(path.join(start, '0.txt'), '');
  await fs.writeFile(path.join(start, 'a', '1.txt'), '');
  const events = [], beforeDeadline = [], delays = [0, 60, 120, 180];
  let now = 0, index = 0;
  const { opendir } = fs;
  context.mock.timers.enable({ apis: ['setTimeout'] });
  context.mock.method(performance, 'now', () => now);
  context.mock.method(fs, 'opendir', (...args) => {
    const delay = delays[index++];
    if (delay) {
      now += delay - 1;
      context.mock.timers.tick(delay - 1);
      beforeDeadline.push(events.length);
      now++;
      context.mock.timers.tick(1);
    }
    return opendir(...args);
  });
  const result = await library.list(start, { ...supported, onChunk: p => events.push([now, p]) });
  now += 1000;
  context.mock.timers.tick(1000);
  assert.deepEqual(beforeDeadline, [0, 1, 2]);
  assert.deepEqual(events.map(([time, p]) => [time, p.items.length, p.totalCount, p.scannedDirs]),
    [[60, 1, 1, 1], [180, 1, 2, 2], [360, 0, 2, 3]]);
  assert.ok(events.every(([, p]) => p.listId === null && p.recursive === true && p.maxFiles === 2000 && p.unsupportedOnly === false));
  assert.deepEqual(events.flatMap(([, p]) => p.items), result.items);
});

test('throwing, rejecting or stalled progress callbacks do not break or block listing', { timeout: 10000 }, async context => {
  context.mock.method(performance, 'now', () => 0);
  let calls = 0;
  const result = await library.list(large, { ...unsupported, onChunk() {
    if (++calls === 1) throw new Error('listener closed');
    if (calls === 2) return Promise.reject(new Error('IPC closed'));
    return new Promise(() => {});
  } });
  assert.equal(calls, 10);
  assert.equal(result.items.length, 500);
});

test('streaming is opt-in for recursive service requests and the client cannot set scan limits', async context => {
  const events = [];
  const service = await serviceFor(context, root, (method, payload) => events.push([method, payload]));
  const list = options => service.dispatch('list', [root, options]);
  for (const options of [unsupported, { ...supported, stream: 1 }, { stream: true }, { directoriesOnly: true, stream: true }]) {
    assert.equal((await list(options)).ok, true);
  }
  assert.deepEqual(events, []);
  const reply = await list({ ...unsupported, supportedOnly: true, stream: true, listId: 'scan',
    maxFiles: 1, maxDirs: 1, maxDepth: 0 });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.value, await library.list(root, unsupported));
  assert.equal(reply.value.maxFiles, 500);
  assert.equal(reply.value.items.length, 2);
  assert.ok(events.length > 0);
  assert.ok(events.every(([method, p]) => method === 'list-progress' && p.listId === 'scan'
    && p.recursive === true && p.unsupportedOnly && p.maxFiles === 500 && !p.done));
  assert.deepEqual(events.flatMap(([, p]) => p.items.map(item => item.path)).sort(),
    reply.value.items.map(item => item.path).sort());
});

test('cancel-list during the first progress callback stops the scan and suppresses later chunks', async context => {
  const events = [];
  let cancel;
  const service = await serviceFor(context, large, (method, payload) => {
    events.push([method, payload.listId]);
    cancel = service.dispatch('cancel-list');
  });
  const reply = await service.dispatch('list', [large, { ...unsupported, stream: true, listId: 42 }]);
  assert.deepEqual(events, [['list-progress', 42]]);
  assert.equal((await cancel).ok, true);
  assert.equal(reply.ok, false);
  assert.match(reply.error, /취소/);
  assert.equal((await service.dispatch('list', [large, supported])).ok, true);
  assert.equal(events.length, 1);
});

test('cancel-list also suppresses a pending timed batch during slow directory I/O', async context => {
  const events = [];
  const service = await serviceFor(context, root, method => events.push(method));
  let now = 0, cancel;
  const { opendir } = fs;
  context.mock.timers.enable({ apis: ['setTimeout'] });
  context.mock.method(performance, 'now', () => now);
  context.mock.method(fs, 'opendir', (folder, options) => {
    if (folder === path.join(root, 'nested')) {
      cancel = service.dispatch('cancel-list');
      now = 500;
      context.mock.timers.tick(now);
    }
    return opendir(folder, options);
  });
  const reply = await service.dispatch('list', [root, { ...supported, stream: true }]);
  assert.equal((await cancel).ok, true);
  assert.match(reply.error, /취소/);
  assert.deepEqual(events, []);
});

test('switching the recursive filter on the same folder cancels stale preview jobs', { timeout: 10000 }, async context => {
  const service = await serviceFor(context, root);
  const started = Promise.withResolvers();
  context.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    started.resolve(() => this.emit('message', { jobId, kind: 'text', text: 'stale' }));
  });
  assert.equal((await service.dispatch('list', [root, supported])).ok, true);
  let settled = false;
  const preview = service.dispatch('preview', [path.join(root, 'README')]).finally(() => { settled = true; });
  const finish = await started.promise;
  assert.equal((await service.dispatch('list', [root, { ...supported, stream: true }])).ok, true);
  assert.equal(settled, false);
  assert.equal((await service.dispatch('list', [root, unsupported])).ok, true);
  finish();
  assert.equal((await preview).value.canceled, true);
});

test('a slow single directory with filtered entries emits verified heartbeats every 180ms', async context => {
  const entry = { name: 'skip.bin', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
  const events = [];
  let now = 0, reads = 0;
  context.mock.method(performance, 'now', () => now);
  context.mock.method(fs, 'opendir', () => ({
    read() {
      if (reads === 0) { reads++; now = 179; return entry; }
      if (reads === 1) { reads++; now = 180; return entry; }
      if (reads === 2) { reads++; now = 360; return entry; }
      return null;
    },
    close() {},
  }));
  const result = await library.list(root, { ...supported, listId: 7, onChunk: p => events.push([now, p]) });
  assert.equal(result.items.length, 0);
  assert.equal(result.scannedDirs, 1);
  assert.deepEqual(events.map(([time, p]) => [time, p.items.length, p.totalCount, p.scannedDirs, p.recursive, p.done]), [
    [180, 0, 0, 1, true, false],
    [360, 0, 0, 1, true, false],
  ]);
});

test('flat large-folder streaming flushes first 16 items early, skips <=32 folders, and keeps flat result keys', async context => {
  const small = path.join(temp, 'flat-32');
  await fs.mkdir(small, { recursive: true });
  await Promise.all(Array.from({ length: 32 }, (_, i) => fs.writeFile(path.join(small, `f-${i}.txt`), '')));
  const smallChunks = [];
  const smallResult = await library.list(small, { listId: 1, onChunk: c => smallChunks.push(c) });
  assert.equal(smallResult.items.length, 32);
  assert.deepEqual(smallChunks, []);
  assert.deepEqual(Object.keys(smallResult).sort(), ['items', 'limitReason', 'path', 'skippedEntriesCount', 'truncated']);

  context.mock.method(performance, 'now', () => 0);
  const { lstat } = fs;
  let filesRead = 0;
  context.mock.method(fs, 'lstat', (file, options) => {
    if (file.endsWith('.bin')) filesRead++;
    return lstat(file, options);
  });
  const chunks = [], reads = [];
  const result = await library.list(large, { listId: 5, onChunk(chunk) {
    chunks.push(chunk);
    reads.push(filesRead);
  } });
  assert.deepEqual(Object.keys(result).sort(), ['items', 'limitReason', 'path', 'skippedEntriesCount', 'truncated']);
  assert.equal(result.items.length, 501);
  assert.deepEqual(reads, [16, 76, 136, 196, 256, 316, 376, 436, 496, 501]);
  assert.deepEqual(chunks.map(chunk => chunk.items.length), [16, 60, 60, 60, 60, 60, 60, 60, 60, 5]);
  assert.deepEqual(chunks.map(chunk => chunk.totalCount), [16, 76, 136, 196, 256, 316, 376, 436, 496, 501]);
  for (const { items, totalCount, ...rest } of chunks) {
    assert.deepEqual(rest, {
      listId: 5, path: large, scannedDirs: 1, recursive: false, unsupportedOnly: false, maxFiles: 50_000, done: false,
    });
    assert.ok(items.length > 0 && totalCount <= 501);
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  assert.deepEqual(chunks.flatMap(chunk => chunk.items).sort(byName), result.items.toSorted(byName));
});

test('cancel-list during the first flat progress callback stops the flat scan and suppresses later chunks', async context => {
  const events = [];
  let cancel;
  const service = await serviceFor(context, large, (method, payload) => {
    events.push([method, payload.listId, payload.recursive, payload.items.length]);
    cancel = service.dispatch('cancel-list');
  });
  const reply = await service.dispatch('list', [large, { stream: true, listId: 99 }]);
  assert.deepEqual(events, [['list-progress', 99, false, 16]]);
  assert.equal((await cancel).ok, true);
  assert.equal(reply.ok, false);
  assert.match(reply.error, /취소/);
  assert.equal(events.length, 1);
});

test('sidecar forwards recursive and flat list-progress as fire-and-forget notifications before final reply', { timeout: 20_000 }, async context => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { createInterface } = require('node:readline');
  const profile = await fs.mkdtemp(path.join(temp, 'sidecar-stream-'));
  const child = spawn(process.execPath, [path.resolve('src/sidecar.cjs')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  context.after(() => { if (child.exitCode === null) child.kill(); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');

  send({ id: 1, method: '__init', args: [{ profile, systemLocale: 'ko' }] });
  assert.equal((await next()).value.ok, true);
  send({ id: 2, method: 'set-root', args: [large] });
  assert.equal((await next()).value.ok, true);

  for (const [id, options, expectedRecursive, expectedTotal] of [
    [3, { recursive: true, unsupportedOnly: true, stream: true, listId: 11 }, true, 500],
    [4, { stream: true, listId: 12 }, false, 501],
  ]) {
    send({ id, method: 'list', args: [large, options] });
    const notifies = [];
    let finalReply = null;
    while (!finalReply) {
      const msg = await next();
      if (msg.notify) {
        assert.equal(msg.notify, 'list-progress');
        assert.equal(msg.nativeId, undefined);
        notifies.push(msg.args);
      } else {
        assert.equal(msg.id, id);
        finalReply = msg.value;
      }
    }
    assert.equal(finalReply.ok, true, finalReply.error);
    assert.ok(notifies.length >= 2, 'expected multiple streamed notifications before final reply');
    assert.equal(notifies[0].items.length, 16);
    assert.equal(notifies[0].recursive, expectedRecursive);
    assert.equal(notifies[0].listId, options.listId);
    assert.equal(notifies[0].done, false);
    assert.equal(notifies.flatMap(n => n.items).length, expectedTotal);
    assert.equal(finalReply.value.items.length, expectedTotal);
  }

  send({ id: 5, method: '__shutdown', args: [] });
  assert.equal((await next()).value.ok, true);
  child.stdin.end();
  assert.equal((await closed)[0], 0);
});
