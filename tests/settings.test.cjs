const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { SettingsStore, pathKey } = require('../src/settings.cjs');

async function storeFor(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-preview-settings-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return new SettingsStore(path.join(directory, 'settings.json'));
}

test('old settings keep the last folder and gain an empty favorites list', async t => {
  const store = await storeFor(t), root = path.resolve('기존 폴더');
  await fs.writeFile(store.file, JSON.stringify({ root, extra: 'preserved' }));
  await store.load();
  assert.deepEqual(store.data, { root, favorites: [], extra: 'preserved' });
});

test('favorites retain unavailable folders and reject malformed or duplicate paths', async t => {
  const store = await storeFor(t), folder = path.resolve('연결 안 된 드라이브', '자료');
  const equivalent = process.platform === 'win32' ? folder.toUpperCase() : folder;
  await fs.writeFile(store.file, JSON.stringify({ favorites: [folder, null, {}, 1, 'relative', equivalent] }));
  await store.load();
  assert.deepEqual(store.data.favorites, [folder]);
  assert.equal(pathKey(folder), pathKey(equivalent));
});

test('concurrent folder and favorites updates merge and survive a fresh store', async t => {
  const store = await storeFor(t), first = path.resolve('첫 폴더'), second = path.resolve('다른 폴더');
  await store.load();
  await Promise.all([
    store.update(current => ({ favorites: [...current.favorites, first] })),
    store.update(() => ({ root: second })),
    store.update(current => ({ favorites: [...current.favorites, second] })),
  ]);
  const restored = new SettingsStore(store.file); await restored.load();
  assert.deepEqual(restored.data, { root: second, favorites: [first, second] });
});

test('failed writes preserve saved settings and subsequent writes can recover', async t => {
  const store = await storeFor(t), folder = path.resolve('자료');
  await store.update(() => ({ favorites: [folder] }));
  const original = await fs.readFile(store.file, 'utf8');
  const rename = t.mock.method(fs, 'rename', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  await assert.rejects(store.update(() => ({ favorites: [] })), { code: 'EBUSY' });
  assert.equal(rename.mock.callCount(), 5);
  assert.deepEqual(store.data.favorites, [folder]);
  assert.equal(await fs.readFile(store.file, 'utf8'), original);
  rename.mock.restore();
  assert.deepEqual((await fs.readdir(path.dirname(store.file))).sort(), ['settings.json', 'settings.json.bak']);
  assert.equal(await fs.readFile(store.file + '.bak', 'utf8'), original);
  await store.update(() => ({ favorites: [] }));
  const restored = new SettingsStore(store.file); await restored.load();
  assert.deepEqual(restored.data.favorites, []);
});

test('a repair between the first read and lock acquisition clears the diagnostic', async t => {
  const store = await storeFor(t);
  await fs.writeFile(store.file, '{broken');
  const lock = store.lock.bind(store);
  t.mock.method(store, 'lock', async (...args) => {
    if (!args.length) await fs.writeFile(store.file, JSON.stringify({ theme: 'dark' }));
    return lock(...args);
  });
  await store.load();
  assert.equal(store.data.theme, 'dark');
  assert.equal(store.corrupted, false);
  assert.equal(store.loadError, null);
  assert.deepEqual(await fs.readdir(path.dirname(store.file)), ['settings.json']);
});

test('atomic replacement retries a transient Windows sharing error', async t => {
  const store = await storeFor(t), rename = fs.rename;
  let attempts = 0;
  t.mock.method(fs, 'rename', (from, to) => {
    if (++attempts === 1) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    return rename(from, to);
  });
  await store.update(() => ({ theme: 'dark' }));
  assert.equal(attempts, 3);
  assert.equal(JSON.parse(await fs.readFile(store.file, 'utf8')).theme, 'dark');
  assert.deepEqual((await fs.readdir(path.dirname(store.file))).sort(), ['settings.json', 'settings.json.bak']);
});

test('a superseded settings write stops before retrying the rename', async t => {
  const store = await storeFor(t);
  await store.update(() => ({ theme: 'dark' }));
  let current = true;
  const rename = t.mock.method(fs, 'rename', () => {
    current = false;
    throw Object.assign(new Error('sharing violation'), { code: 'EACCES' });
  });
  await store.update(() => ({ theme: 'light' }), () => current);
  assert.equal(rename.mock.callCount(), 1);
  assert.equal(store.data.theme, 'dark');
  assert.equal(JSON.parse(await fs.readFile(store.file, 'utf8')).theme, 'dark');
});

test('independent stores merge changes under the file lock', async t => {
  const first = await storeFor(t), second = new SettingsStore(first.file);
  await Promise.all([first.load(), second.load()]);
  const folder = path.resolve('작업');
  await Promise.all([
    first.update(() => ({ language: 'ja' })),
    second.update(() => ({ favorites: [folder] })),
    first.update(() => ({ root: folder })),
  ]);
  await second.load();
  assert.deepEqual(second.data, { root: folder, favorites: [folder], language: 'ja' });
});

test('malformed settings are preserved once across independent writers', async t => {
  for (const raw of ['{broken', '[]', 'null', '17']) {
    const store = await storeFor(t), other = new SettingsStore(store.file);
    await fs.writeFile(store.file, raw);
    await Promise.all([store.load(), other.load()]);
    assert.equal(store.corrupted, true);
    assert.ok(store.loadError);
    const immediate = (await fs.readdir(path.dirname(store.file))).filter(name => name.endsWith('.bak'));
    assert.equal(immediate.length, 1);
    assert.equal(await fs.readFile(path.join(path.dirname(store.file), immediate[0]), 'utf8'), raw);
    await Promise.all([store.update(() => ({ language: 'ja' })), other.update(() => ({ favorites: [] }))]);
    const files = await fs.readdir(path.dirname(store.file));
    const backups = files.filter(name => /^settings\.json\.corrupt-\d+\.bak$/.test(name));
    assert.equal(backups.length, 1);
    assert.equal(await fs.readFile(path.join(path.dirname(store.file), backups[0]), 'utf8'), raw);
    assert.equal(store.corrupted, false);
  }
});

test('an abandoned lock older than five seconds allows a new write', async t => {
  const store = await storeFor(t);
  const lock = store.file + '.lock';
  const expired = new Date(Date.now() - 6000);
  for (const file of [lock, lock + '.reap']) {
    await fs.writeFile(file, '');
    await fs.utimes(file, expired, expired);
  }
  const other = new SettingsStore(store.file), folder = path.resolve('자료');
  await Promise.all([store.update(() => ({ language: 'en' })), other.update(() => ({ root: folder }))]);
  await store.load();
  assert.deepEqual(store.data, { favorites: [], language: 'en', root: folder });
  assert.deepEqual((await fs.readdir(path.dirname(store.file))).sort(), ['settings.json', 'settings.json.bak']);
});

test('missing or malformed settings start with usable defaults', async t => {
  const store = await storeFor(t);
  await store.load();
  assert.deepEqual(store.data, { root: null, favorites: [] });
  await fs.writeFile(store.file, '{broken');
  await store.load();
  assert.deepEqual(store.data, { root: null, favorites: [] });
});

test('a fresh live owner times out within four seconds and keeps its lease', async t => {
  const store = await storeFor(t);
  const release = await store.lock();
  const record = JSON.parse(await fs.readFile(store.file + '.lock', 'utf8'));
  assert.equal(record.pid, process.pid);
  assert.ok(record.nonce && record.createdAt);
  const start = performance.now();
  await assert.rejects(store.lock(), /잠금 대기 시간이 초과/);
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 3950 && elapsed < 4700, String(elapsed));
  assert.deepEqual(JSON.parse(await fs.readFile(store.file + '.lock', 'utf8')), record);
  await release();
});

test('an expired live PID is reclaimed and its old release cannot remove the replacement', async t => {
  const store = await storeFor(t), lock = store.file + '.lock';
  const first = await store.lock();
  const record = JSON.parse(await fs.readFile(lock, 'utf8'));
  await fs.writeFile(lock, JSON.stringify({ ...record, createdAt: Date.now() - 6000 }));
  const second = await store.lock();
  await first();
  assert.notEqual(JSON.parse(await fs.readFile(lock, 'utf8')).nonce, record.nonce);
  await second();
});

test('an incomplete replacement lock cannot authorize a commit or be released by its former owner', async t => {
  const store = await storeFor(t);
  const release = await store.lock();
  for (const record of ['', '{incomplete', 'null']) {
    await fs.writeFile(store.file + '.lock', record);
    const commit = t.mock.fn();
    await assert.rejects(release.commit(commit), /잠금/);
    assert.equal(commit.mock.callCount(), 0);
    await release();
    assert.equal(await fs.readFile(store.file + '.lock', 'utf8'), record);
  }
});

test('a fresh store recovers the last clean backup and preserves it on the next edit', async t => {
  const store = await storeFor(t);
  const saved = await store.update(() => ({ language: 'ja', theme: 'dark' }));
  await fs.writeFile(store.file, '');
  const restored = new SettingsStore(store.file);
  await restored.load();
  assert.deepEqual(restored.data, saved);
  assert.match(restored.loadError, /백업에서 복구/);
  await restored.update(() => ({ theme: 'light' }));
  for (const file of [store.file, store.file + '.bak']) {
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { ...saved, theme: 'light' });
  }
});

test('corruption backups retain the ten newest distinct versions', async t => {
  const store = await storeFor(t);
  for (let i = 0; i < 12; i++) {
    await fs.writeFile(store.file, 'broken'.repeat(i + 1));
    await store.load();
  }
  const dir = path.dirname(store.file);
  const names = (await fs.readdir(dir)).filter(name => name.includes('.corrupt-')).sort();
  assert.equal(names.length, 10);
  assert.equal(await fs.readFile(path.join(dir, names[0]), 'utf8'), 'broken'.repeat(3));
  assert.equal(await fs.readFile(path.join(dir, names.at(-1)), 'utf8'), 'broken'.repeat(12));
});

test('lock release retries temporary Windows sharing errors', async t => {
  const store = await storeFor(t), release = await store.lock(), unlink = fs.unlink;
  let attempts = 0;
  t.mock.method(fs, 'unlink', file => {
    if (file === store.file + '.lock' && ++attempts <= 2) {
      throw Object.assign(new Error('busy'), { code: attempts === 1 ? 'EPERM' : 'EBUSY' });
    }
    return unlink(file);
  });
  await release();
  assert.equal(attempts, 3);
});

test('lock acquire retries transient Windows delete-pending EPERM errors', async t => {
  const store = await storeFor(t), open = fs.open;
  let attempts = 0;
  t.mock.method(fs, 'open', (file, flags, ...rest) => {
    if (file === store.file + '.lock' && flags === 'wx' && ++attempts <= 2) {
      throw Object.assign(new Error('delete pending'), { code: attempts === 1 ? 'EPERM' : 'EBUSY' });
    }
    return open(file, flags, ...rest);
  });
  const release = await store.lock();
  assert.equal(attempts, 3);
  await release();
});

test('theme values persist and an invalid saved theme normalizes to system', async t => {
  const store = await storeFor(t);
  for (const [theme, expected] of [['dark', 'dark'], ['light', 'light'], ['system', 'system'], ['unknown', 'system']]) {
    await store.update(() => ({ theme }));
    const restored = new SettingsStore(store.file);
    await restored.load();
    assert.equal(restored.data.theme, expected);
  }
});
