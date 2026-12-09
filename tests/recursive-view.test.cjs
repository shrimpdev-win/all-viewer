const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/library.cjs');
const { createService } = require('../src/service.cjs');

const recursive = { recursive: true, supportedOnly: true };
const supportedPaths = [
  '폴더A/폴더B/archive.ZIP', '폴더A/폴더B/원본/file.PDF', 'README',
  '폴더A/same.png', '폴더A/폴더B/same.png', '폴더C/same.png', '폴더A/안내.txt',
];
let temp, root, outside, library;

before(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'all-viewer-recursive-'));
  root = path.join(temp, '기준 폴더');
  outside = path.join(temp, 'outside');
  const paths = [...supportedPaths, 'unreadable.bin', '폴더A/skip.unknown',
    '.hidden/secret.png', '폴더A/.dot.png', '폴더A/Thumbs.db', 'DESKTOP.INI'];
  for (const relative of paths) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'data');
  }
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'external.png'), 'data');
  await fs.symlink(outside, path.join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.symlink(path.join(root, '폴더A'), path.join(root, 'internal'), process.platform === 'win32' ? 'junction' : 'dir');
  library = new Library();
  root = (await library.setRoot(root)).path;
});
after(async () => { if (temp) await fs.rm(temp, { recursive: true, force: true }); });

test('recursive results include supported files with relative directories and stable duplicate ordering', async () => {
  const result = await library.list(root, recursive);
  assert.equal(result.path, root);
  assert.equal(result.recursive, true);
  assert.equal(result.truncated, false);
  assert.equal(result.scannedDirs, 5);
  assert.equal(result.limitReason, null);
  assert.equal(result.skippedDirsCount, 0);
  const paths = result.items.map(item => path.posix.join(item.relativeDir, item.name));
  assert.deepEqual(paths.toSorted(), supportedPaths.toSorted());
  assert.deepEqual(result.items.filter(item => item.name === 'same.png').map(item => item.relativeDir),
    ['폴더A', '폴더A/폴더B', '폴더C']);
  assert.equal(result.items.find(item => item.name === 'README').relativeDir, '');
  for (const item of result.items) {
    assert.equal(item.isDirectory, false);
    assert.equal(item.supported, true);
    assert.equal(item.path, path.join(root, item.relativeDir, item.name));
    assert.equal(item.size, 4);
    assert.ok(Number.isFinite(item.modified));
  }
  assert.equal(result.items.find(item => item.name === 'README').category, 'text');
  assert.equal(result.items.find(item => item.ext === 'zip').category, 'archives');
  const nested = await library.list(path.join(root, '폴더A', '폴더B'), recursive);
  assert.deepEqual(nested.items.map(item => item.relativeDir), ['', '원본', '']);
});

test('unfiltered scans include unsupported files while excluding hidden entries, system files and links', async () => {
  const { items } = await library.list(root, { recursive: true });
  assert.deepEqual(items.filter(item => !item.supported).map(item => item.name), ['skip.unknown', 'unreadable.bin']);
  assert.equal(items.length, supportedPaths.length + 2);
  assert.ok(items.every(item => !item.isDirectory));
  assert.ok(items.every(item => !['secret.png', '.dot.png', 'Thumbs.db', 'DESKTOP.INI', 'external.png'].includes(item.name)));
});

test('file, depth and directory limits flag omissions and allow exact fits', async () => {
  const list = options => library.list(root, { ...recursive, ...options });
  const limited = await list({ maxFiles: 2 });
  assert.equal(limited.truncated, true);
  assert.equal(limited.limitReason, 'fileLimit');
  assert.equal(limited.items.length, 2);
  for (const options of [{ maxDepth: 0 }, { maxDirs: 1 }]) {
    const result = await list(options);
    assert.equal(result.scannedDirs, 1);
    assert.equal(result.truncated, true);
    assert.equal(result.limitReason, options.maxDirs ? 'dirLimit' : 'depthLimit');
    assert.deepEqual(result.items.map(item => item.name), ['README']);
  }
  assert.equal((await list({ maxFiles: supportedPaths.length, maxDepth: 3, maxDirs: 5 })).truncated, false);
  const defaults = await list({ maxFiles: 0, maxDepth: -1, maxDirs: 1.5 });
  assert.equal(defaults.truncated, false);
  assert.equal(defaults.items.length, supportedPaths.length);
});

test('a child directory read failure leaves accessible siblings in the result', async context => {
  const opendir = fs.opendir;
  context.mock.method(fs, 'opendir', (folder, options) => {
    if (folder === path.join(root, '폴더A')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return opendir(folder, options);
  });
  const result = await library.list(root, recursive);
  assert.deepEqual(result.items.map(item => item.path), [path.join(root, 'README'), path.join(root, '폴더C', 'same.png')]);
  assert.equal(result.scannedDirs, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.limitReason, null);
  assert.equal(result.skippedDirsCount, 1);
});

test('canceling an in-flight scan closes the directory and prevents further traversal', async context => {
  const signal = { aborted: false }, opened = [];
  const opendir = fs.opendir;
  context.mock.method(fs, 'opendir', async folder => {
    opened.push(folder);
    const dir = await opendir(folder);
    signal.aborted = true;
    return dir;
  });
  await assert.rejects(library.list(root, { ...recursive, signal }), /취소/);
  await assert.rejects(library.list(root, { ...recursive, signal }), /취소/);
  assert.deepEqual(opened, [root]);
});

test('a root change during file metadata reads invalidates the running scan', async context => {
  const scope = new Library();
  await scope.setRoot(root);
  const lstat = fs.lstat;
  context.mock.method(fs, 'lstat', async (file, options) => {
    if (file === path.join(root, 'README')) await scope.setRoot(outside);
    return lstat(file, options);
  });
  await assert.rejects(scope.list(root, recursive), /기준 폴더/);
});

test('recursive starts reject an internal junction at the leaf or in a parent component', async () => {
  const alias = path.join(root, 'internal');
  assert.equal(await library.authorize(alias), path.join(root, '폴더A'));
  await assert.rejects(library.list(alias, recursive), /기준 폴더/);
  await assert.rejects(library.list(path.join(alias, '폴더B'), recursive), /기준 폴더/);
});

test('entries reclassified as links or directories do not consume the recursive file limit', async context => {
  const directory = await fs.mkdtemp(path.join(temp, 'metadata-'));
  const scope = new Library();
  const { path: folder } = await scope.setRoot(directory);
  for (const name of ['a.png', 'b.png', 'c.png']) await fs.writeFile(path.join(folder, name), 'data');
  const dirStat = await fs.lstat(folder);
  const linkStat = await fs.lstat(path.join(root, 'internal'));
  const lstat = fs.lstat;
  context.mock.method(fs, 'lstat', (file, options) => {
    if (file === path.join(folder, 'a.png')) return linkStat;
    if (file === path.join(folder, 'b.png')) return dirStat;
    return lstat(file, options);
  });
  const result = await scope.list(folder, { ...recursive, maxFiles: 1 });
  assert.deepEqual(result.items.map(item => item.name), ['c.png']);
  assert.equal(result.truncated, false);
  const flat = await scope.list(folder);
  assert.deepEqual(flat.items.map(item => [item.name, item.isDirectory]), [['b.png', true], ['c.png', false]]);
});

test('a changed directory identity invalidates that folder before its items are committed', async context => {
  const child = path.join(root, '폴더A');
  const otherIdentity = await fs.lstat(outside, { bigint: true });
  const lstat = fs.lstat;
  let readChildFile = false;
  context.mock.method(fs, 'lstat', (file, options) => {
    if (file === path.join(child, 'same.png')) readChildFile = true;
    if (file === child && readChildFile) return otherIdentity;
    return lstat(file, options);
  });
  const result = await library.list(root, recursive);
  assert.equal(readChildFile, true);
  assert.deepEqual(result.items.map(item => item.path), [path.join(root, 'README'), path.join(root, '폴더C', 'same.png')]);
  assert.equal(result.scannedDirs, 2);
});

test('a directory reported as a link after opening is closed without reading its entries', async context => {
  const child = path.join(root, '폴더A');
  const linkStat = await fs.lstat(path.join(root, 'internal'), { bigint: true });
  const { opendir, lstat } = fs;
  let opened = false, closed = false, reads = 0;
  context.mock.method(fs, 'opendir', folder => {
    if (folder !== child) return opendir(folder);
    opened = true;
    return { read: () => { reads++; return null; }, close: () => { closed = true; } };
  });
  context.mock.method(fs, 'lstat', (file, options) => file === child && opened ? linkStat : lstat(file, options));
  const result = await library.list(root, recursive);
  assert.ok(opened && closed);
  assert.equal(reads, 0);
  assert.equal(result.scannedDirs, 2);
});

test('service validates list options, preserves folder-only queries and enforces the active root', async context => {
  const service = await createService({ profile: temp, documents: temp, root, version: 'test', systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  const initial = (await service.dispatch('initial')).value;
  assert.equal(initial.root, null);
  assert.equal(initial.pendingRoot, root);
  assert.equal((await service.dispatch('set-root', [initial.pendingRoot])).ok, true);
  const list = (...args) => service.dispatch('list', args);
  const result = await list(root, recursive);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, await library.list(root, recursive));
  assert.deepEqual(await list(root, { ...recursive, maxFiles: 1, maxDepth: 0, maxDirs: 1 }), result);
  assert.equal((await list(outside, recursive)).ok, false);
  assert.equal((await list(path.join(root, 'external'), recursive)).ok, false);
  const legacy = await list(root, true);
  assert.deepEqual(legacy.value.items.map(item => item.name), ['폴더A', '폴더C']);
  assert.deepEqual(await list(root, { directoriesOnly: true }), legacy);
  const flat = await list(root);
  assert.deepEqual(Object.keys(flat.value).sort(), ['items', 'limitReason', 'path', 'skippedEntriesCount', 'truncated']);
  assert.equal(flat.value.skippedEntriesCount, 0);
  assert.equal(flat.value.truncated, false);
  assert.equal(flat.value.limitReason, null);
  assert.deepEqual(await list(root, { recursive: 'true', directoriesOnly: 1 }), flat);
});

test('a delayed root request cannot replace a later quoted file selection or its saved root', async context => {
  const profile = await fs.mkdtemp(path.join(temp, 'profile-'));
  const file = path.join(root, 'README');
  const service = await createService({ profile, documents: temp, root: outside, systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const original = fs.realpath;
  context.mock.method(fs, 'realpath', async input => {
    if (input === outside) { started.resolve(); await release.promise; }
    return original(input);
  });
  const old = service.dispatch('set-root', [outside]);
  await started.promise;
  try {
    for (const quote of ['"', "'"]) {
      const next = await service.dispatch('set-root', [quote + file + quote]);
      assert.deepEqual(next.value, { path: root, name: path.basename(root), selectPath: file });
    }
  } finally { release.resolve(); }
  assert.deepEqual((await old).value, { superseded: true });
  assert.equal((await service.dispatch('initial')).value.root.selectPath, file);
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'settings.json'))).root, root);
});

test('the service cancels recursive scans on cancel-list and replacement requests', async context => {
  const service = await createService({ profile: temp, systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const opendir = fs.opendir;
  for (const method of ['cancel-list', 'list']) {
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const mock = context.mock.method(fs, 'opendir', async folder => {
      started.resolve();
      await release.promise;
      return opendir(folder);
    });
    const old = service.dispatch('list', [root, { ...recursive, listId: 1 }]);
    await started.promise;
    mock.mock.restore();
    try {
      assert.equal((await service.dispatch(method, method === 'list' ? [root, { ...recursive, listId: 2 }] : [])).ok, true);
    } finally { release.resolve(); }
    assert.match((await old).error, /취소/);
  }
});

test('media authorization checks the active root, file type and extension', async context => {
  const folder = await fs.mkdtemp(path.join(temp, 'media-'));
  const media = path.join(folder, 'audio.MP3'), text = path.join(folder, 'notes.txt');
  await fs.writeFile(media, 'media');
  await fs.writeFile(text, 'text');
  await fs.mkdir(path.join(folder, 'dir.mp4'));
  const service = await createService({ profile: temp, systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const authorize = file => service.dispatch('authorize-media', [file]);
  assert.deepEqual((await authorize(media)).value, { path: media, mime: 'audio/mpeg', size: 5 });
  for (const [ext, mime] of Object.entries({ pdf: 'application/pdf', ai: 'application/postscript', gif: 'image/gif',
    webp: 'image/webp', png: 'image/png', apng: 'image/apng', glb: 'model/gltf-binary', vrm: 'model/gltf-binary',
    fbx: 'application/octet-stream', stl: 'model/stl' })) {
    const file = path.join(folder, 'asset.' + ext);
    await fs.writeFile(file, 'binary');
    assert.deepEqual((await authorize(file)).value, { path: file, mime, size: 6 });
  }
  for (const file of [text, path.join(folder, 'dir.mp4'), path.join(root, 'README')]) assert.equal((await authorize(file)).ok, false);
});

test('a root save failure keeps the selected folder and returns a localized persistence error', async context => {
  const profile = path.join(temp, 'not-a-directory');
  await fs.writeFile(profile, 'data');
  const service = await createService({ profile, systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  const reply = await service.dispatch('set-root', [outside]);
  assert.equal(reply.ok, true);
  assert.equal(reply.value.path, outside);
  assert.ok(reply.value.persistError);
  assert.equal((await service.dispatch('initial')).value.root.path, outside);
});

test('bookmark service replies include aliases and undo restores the deleted entry', async context => {
  const profile = await fs.mkdtemp(path.join(temp, 'bookmarks-'));
  const service = await createService({ profile, systemLocale: 'ko-KR' }, async () => ({ filePaths: [outside] }));
  context.after(() => service.shutdown());
  assert.deepEqual((await service.dispatch('add-favorite', [root])).value, { favorites: [root], labels: {} });
  assert.equal((await service.dispatch('add-favorite', [path.join(root, 'README')])).ok, false);
  await service.dispatch('edit-bookmark', [root, { type: 'rename', name: '자료' }]);
  const snapshot = (await service.dispatch('choose-favorite')).value;
  assert.deepEqual(snapshot.favorites, [root, outside]);
  assert.deepEqual(Object.values(snapshot.labels), ['자료']);
  assert.deepEqual((await service.dispatch('remove-favorite', [root])).value, { favorites: [outside], labels: {} });
  assert.deepEqual((await service.dispatch('edit-bookmark', [root, { type: 'restore', ...snapshot }])).value, snapshot);
});

test('EPUB chapter requests use the authorized book and return sanitized chapter text', async context => {
  const { zipSync, strToU8 } = require('fflate');
  const folder = await fs.mkdtemp(path.join(temp, 'epub-'));
  const book = path.join(folder, 'book.epub');
  await fs.writeFile(book, zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
    'book.opf': strToU8('<package><manifest><item id="c" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'),
    'chapter.xhtml': strToU8('<html><body><h1>Title</h1><p>First chapter.</p><script>alert(1)</script></body></html>'),
  }));
  const service = await createService({ profile: temp, systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const chapter = await service.dispatch('epub-chapter', [book, 'chapter.xhtml']);
  assert.equal(chapter.ok, true, chapter.error);
  assert.match(chapter.value.text, /First chapter/);
  assert.doesNotMatch(chapter.value.text, /alert/);
  assert.equal((await service.dispatch('epub-chapter', [book, '../chapter.xhtml'])).ok, false);
});

test('filesystem notifications follow the open folder and debounce changes', async context => {
  const folder = await fs.mkdtemp(path.join(temp, 'watch-'));
  const child = path.join(folder, 'child');
  await fs.mkdir(child);
  const notifications = [];
  const service = await createService({ profile: temp, systemLocale: 'ko-KR' }, async (method, args) => notifications.push([method, args]));
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  await service.dispatch('list', [folder]);
  await service.dispatch('list', [child]);
  await service.dispatch('list', [folder, true]);
  await fs.writeFile(path.join(folder, 'old.txt'), 'old');
  await fs.writeFile(path.join(child, 'new.txt'), 'new');
  await fs.writeFile(path.join(child, 'new.txt'), 'changed');
  const delay = require('node:timers/promises').setTimeout;
  for (let i = 0; !notifications.length && i < 40; i++) await delay(50);
  assert.deepEqual(notifications, [['dir-changed', { path: child }]]);
  if (process.platform === 'win32') {
    await service.dispatch('list', [folder]);
    await service.dispatch('list', [folder, { recursive: true }]);
    await fs.writeFile(path.join(child, 'nested.txt'), 'new');
    for (let i = 0; notifications.length < 2 && i < 40; i++) await delay(50);
    assert.deepEqual(notifications[1], ['dir-changed', { path: folder }]);
    await service.dispatch('list', [folder]);
    await fs.writeFile(path.join(child, 'nested.txt'), 'flat again');
    await delay(650);
    assert.equal(notifications.length, 2);
  }
  const count = notifications.length;
  await service.shutdown();
  await fs.writeFile(path.join(child, 'new.txt'), 'later');
  await delay(600);
  assert.equal(notifications.length, count);
});

test('a cached HTML preview reflects an updated embedded stylesheet', async context => {
  const folder = await fs.mkdtemp(path.join(temp, 'document-'));
  const document = path.join(folder, 'page.html'), stylesheet = path.join(folder, 'style.css');
  await fs.writeFile(document, '<link rel="stylesheet" href="style.css"><p>Document</p>');
  await fs.writeFile(stylesheet, 'p { color: red }');
  const service = await createService({ profile: temp, systemLocale: 'ko-KR' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const preview = async () => (await service.dispatch('preview', [document])).value;
  const first = await preview();
  assert.equal(first.dependencies[0].path, stylesheet);
  await fs.writeFile(stylesheet, 'p { color: blue }');
  const second = await preview();
  assert.notEqual(first.html, second.html);
  assert.match(second.html, /blue/);
});

test('sidecar startup leaves a saved root pending and graceful shutdown removes only dead-owner archives', async () => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const sandbox = await fs.mkdtemp(path.join(temp, 'sidecar-'));
  const exited = spawn(process.execPath, ['-e', ''], { windowsHide: true, stdio: 'ignore' });
  const deadPid = exited.pid;
  await once(exited, 'exit');
  const dead = await fs.mkdtemp(path.join(sandbox, `all-viewer-archive-${deadPid}-`));
  const deadScratch = await Promise.all(['folder-preview', 'folder-preview-clip'].map(prefix =>
    fs.mkdtemp(path.join(sandbox, `${prefix}-${deadPid}-`))));
  const liveScratch = await fs.mkdtemp(path.join(sandbox, `folder-preview-clip-${process.pid}-`));
  const live = await fs.mkdtemp(path.join(sandbox, `all-viewer-archive-${process.pid}-`));
  const unrelated = await fs.mkdtemp(path.join(sandbox, 'unrelated-'));
  const child = spawn(process.execPath, [path.resolve('src/sidecar.cjs')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: sandbox, TMP: sandbox, TEMP: sandbox },
  });
  const closed = once(child, 'close');
  const replies = require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function request(id, method, ...args) {
    child.stdin.write(JSON.stringify({ id, method, args }) + '\n');
    const reply = JSON.parse((await replies.next()).value);
    assert.equal(reply.id, id);
    return reply.value;
  }
  try {
    const missing = path.join(sandbox, 'missing');
    await fs.writeFile(path.join(sandbox, 'settings.json'), JSON.stringify({ root: missing }));
    assert.equal((await request(1, '__init', { profile: sandbox, systemLocale: 'ko-KR' })).ok, true);
    const initial = (await request(2, 'initial')).value;
    assert.equal(initial.root, null);
    assert.equal(initial.pendingRoot, missing);
    assert.equal((await request(3, '__shutdown')).ok, true);
    await assert.rejects(fs.stat(dead), { code: 'ENOENT' });
    for (const folder of deadScratch) await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
    assert.ok((await fs.stat(liveScratch)).isDirectory());
    assert.ok((await fs.stat(live)).isDirectory());
    assert.ok((await fs.stat(unrelated)).isDirectory());
  } finally {
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0);
  }
});

test('sidecar drains complete large replies and services a concurrent native dialog', { timeout: 30_000 }, async context => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { createInterface } = require('node:readline');
  const folder = await fs.mkdtemp(path.join(temp, 'ipc-'));
  const child = spawn(process.execPath, [path.resolve('src/sidecar.cjs')], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  context.after(() => { if (child.exitCode === null) child.kill(); });
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await replies.next()).value);
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const version = '가'.repeat(96 * 1024);
  send({ id: 1, method: '__init', args: [{ profile: folder, version }] });
  assert.equal((await next()).value.ok, true);
  child.stdout.pause();
  send({ id: 2, method: 'choose-root', args: [] });
  const ids = Array.from({ length: 8 }, (_, i) => i + 3);
  for (const id of ids) send({ id, method: 'initial', args: [] });
  await new Promise(resolve => setTimeout(resolve, 100));
  child.stdout.resume();
  const pending = new Set(ids);
  let dialogCompleted = false;
  while (pending.size || !dialogCompleted) {
    const reply = await next();
    if (reply.nativeId) {
      assert.equal(reply.method, 'open-dialog');
      send({ nativeId: reply.nativeId, value: { canceled: true } });
    } else if (reply.id === 2) {
      assert.deepEqual(reply.value, { ok: true, value: null });
      dialogCompleted = true;
    } else {
      assert.ok(pending.delete(reply.id));
      assert.equal(reply.value.value.version, version);
    }
  }
  child.stdin.end();
  assert.equal((await closed)[0], 0);
});

test('flat and recursive listings sort names with the requested locale', async () => {
  const folder = await fs.mkdtemp(path.join(temp, 'sort-')), scope = new Library();
  await scope.setRoot(folder);
  for (const name of ['ä.txt', 'z.txt']) await fs.writeFile(path.join(folder, name), '');
  for (const recursive of [true, false]) {
    assert.deepEqual((await scope.list(folder, { recursive, locale: 'sv' })).items.map(item => item.name), ['z.txt', 'ä.txt']);
    assert.deepEqual((await scope.list(folder, { recursive, locale: 'de' })).items.map(item => item.name), ['ä.txt', 'z.txt']);
  }
});

test('a replacement flat list cancels a pending flat scan before its next metadata batch', async context => {
  const folder = await fs.mkdtemp(path.join(temp, 'flat-'));
  await Promise.all(Array.from({ length: 70 }, (_, i) => fs.writeFile(path.join(folder, String(i)), '')));
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers(), original = fs.lstat;
  let count = 0;
  const hook = context.mock.method(fs, 'lstat', async (...args) => {
    count++; entered.resolve(); await resume.promise;
    return original(...args);
  });
  const old = service.dispatch('list', [folder]);
  await entered.promise;
  hook.mock.restore();
  try { assert.equal((await service.dispatch('list', [folder])).value.items.length, 70); }
  finally { resume.resolve(); }
  assert.match((await old).error, /취소/);
  assert.equal(count, 32);
});

test('flat listing reports unreadable entries and stops reading after the first excess item', async context => {
  const stat = await fs.lstat(path.join(root, 'README'));
  const entry = { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
  let reads = 0, closed = false, count = 50_001;
  context.mock.method(fs, 'opendir', async function* () {
    try {
      for (let i = 0; i < count; i++) {
        reads++;
        yield { ...entry, name: String(i) };
      }
    } finally { closed = true; }
  });
  // Avoid retaining mock call histories for over 100,000 synthetic metadata reads.
  const originalLstat = fs.lstat;
  context.after(() => { fs.lstat = originalLstat; });
  fs.lstat = async file => {
    if (path.basename(file) === '0') throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return stat;
  };
  for (const excess of [false, true]) {
    count = excess ? 60_000 : 50_001;
    reads = 0; closed = false;
    const result = await library.list(root);
    assert.equal(result.items.length, 50_000);
    assert.equal(result.skippedEntriesCount, 1);
    assert.equal(result.truncated, excess);
    assert.equal(result.limitReason, excess ? 'files' : null);
    assert.equal(reads, excess ? 50_002 : 50_001);
    assert.ok(closed);
  }
});

test('interactive mode alone reuses the cached detail decode for non-audio files', async context => {
  const { zipSync, strToU8 } = require('fflate');
  const { Worker } = require('node:worker_threads');
  const folder = await fs.mkdtemp(path.join(temp, 'cache-'));
  const png = await require('sharp')({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer();
  const files = [['sample.png', png, 'image'], ['sample.txt', 'hello', 'text'], ['sample.zip', zipSync({ 'sample.txt': strToU8('archive') }), 'text']];
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const post = context.mock.method(Worker.prototype, 'postMessage');
  for (const [name, data, kind] of files) {
    const file = path.join(folder, name);
    await fs.writeFile(file, data);
    const before = post.mock.callCount();
    const call = interactive => service.dispatch('preview', [file, { interactive }]);
    const thumbnail = await call(false);
    assert.equal(thumbnail.value.kind, kind, thumbnail.value.reason);
    assert.deepEqual(await call(true), thumbnail);
    assert.equal(post.mock.callCount() - before, 1);
    assert.equal(Object.hasOwn(post.mock.calls.at(-1).arguments[0].options, 'includeAudio'), false);
  }
});

test('worker-lifetime PIDs survive job completion and are released on error and shutdown', async context => {
  const { Worker } = require('node:worker_threads');
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const kills = [];
  const kill = process.kill;
  context.mock.method(process, 'kill', (pid, signal) => {
    if ([81001, 81002, 81003].includes(pid)) { kills.push(pid); return true; }
    return kill(pid, signal);
  });
  let worker, jobs = 0;
  context.mock.method(Worker.prototype, 'postMessage', function(job) {
    if (++jobs === 1) {
      worker = this;
      worker.emit('message', { type: 'worker-process', pid: 81001, running: true });
      worker.emit('message', { type: 'archive-process', pid: 81002, running: true });
    } else if (jobs === 2) {
      assert.equal(this, worker);
      this.emit('error', new Error('worker failed'));
      return;
    } else {
      assert.notEqual(this, worker);
      this.emit('message', { type: 'worker-process', pid: 81003, running: true });
    }
    this.emit('message', { kind: 'text', jobId: job.jobId });
  });
  const preview = () => service.dispatch('regenerate-preview', [path.join(root, 'README')]);
  assert.equal((await preview()).value.kind, 'text');
  assert.deepEqual(kills, [81002]);
  assert.equal((await preview()).value.kind, 'unavailable');
  assert.deepEqual(kills, [81002, 81001]);
  assert.equal((await preview()).value.kind, 'text');
  await service.shutdown();
  assert.deepEqual(kills, [81002, 81001, 81003]);
});

test('sidecar cancel-request terminates an in-flight preview and the next request succeeds', { timeout: 30000 }, async context => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const child = spawn(process.execPath, ['-e', `
    const { Worker } = require('node:worker_threads');
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(job) {
      Worker.prototype.postMessage = post;
      this.once('exit', () => process.send('terminated'));
      process.send('decoding');
    };
    require('./src/sidecar.cjs');`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  const closed = once(child, 'close');
  context.after(() => { if (child.exitCode === null) child.kill(); });
  const replies = require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const next = async () => JSON.parse((await replies.next()).value);
  send({ id: 1, method: '__init', args: [{ profile: temp, systemLocale: 'ko' }] });
  assert.ok((await next()).value.ok);
  send({ id: 2, method: 'set-root', args: [root] });
  assert.ok((await next()).value.ok);
  const args = [path.join(root, 'README')];
  const started = once(child, 'message');
  send({ id: 3, method: 'preview', args });
  assert.equal((await started)[0], 'decoding');
  const stopped = once(child, 'message');
  send({ type: 'cancel-request', id: 3 });
  const canceled = await next();
  assert.equal(canceled.id, 3);
  assert.ok(canceled.value.value.canceled);
  assert.equal((await stopped)[0], 'terminated');
  send({ id: 4, method: 'preview', args });
  assert.equal((await next()).value.value.kind, 'text');
  child.stdin.end();
  assert.equal((await closed)[0], 0);
});

test('canceling one subscriber preserves the decode used by another', async context => {
  const { Worker } = require('node:worker_threads');
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const started = Promise.withResolvers(), subscribed = Promise.withResolvers();
  const post = context.mock.method(Worker.prototype, 'postMessage', function({ jobId }) {
    started.resolve(() => this.emit('message', { kind: 'text', text: 'shared', jobId }));
  });
  const args = [path.join(root, 'README')];
  const first = new AbortController(), second = new AbortController();
  const subscribe = second.signal.addEventListener.bind(second.signal);
  context.mock.method(second.signal, 'addEventListener', (...args) => {
    subscribe(...args);
    subscribed.resolve();
  });
  const leaving = service.dispatch('preview', args, { signal: first.signal });
  const complete = await started.promise;
  const staying = service.dispatch('preview', args, { signal: second.signal });
  await subscribed.promise;
  first.abort();
  assert.equal((await leaving).value.canceled, true);
  complete();
  assert.equal((await staying).value.text, 'shared');
  assert.equal(post.mock.callCount(), 1);
});

test('copy-text passes bounded text to the native clipboard', async context => {
  const native = context.mock.fn();
  const service = await createService({ profile: temp, systemLocale: 'ko' }, native);
  context.after(() => service.shutdown());
  const text = 'x'.repeat(8192);
  assert.ok((await service.dispatch('copy-text', [text])).ok);
  for (const invalid of [text + 'x', null]) assert.equal((await service.dispatch('copy-text', [invalid])).ok, false);
  assert.deepEqual(native.mock.calls.map(call => call.arguments), [['clipboard', { text }]]);
});

test('thumbnail and archive detail options have independent cache entries', async context => {
  const { Worker } = require('node:worker_threads');
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const file = path.join(root, supportedPaths[0]);
  const calls = context.mock.method(Worker.prototype, 'postMessage', function({ jobId, options }) {
    this.emit('message', { jobId, kind: 'text', options });
  });
  for (const thumbnail of [true, false, true, false]) {
    const options = { thumbnail, preferSheet: true, fullResolution: true, archiveEntryIndex: 1 };
    const { value } = await service.dispatch('preview', [file, options]);
    for (const [key, expected] of Object.entries(options)) assert.equal(value.options[key], expected);
  }
  assert.equal(calls.mock.callCount(), 2);
});

test('cancel-list releases running previews and evicts queued requests without starting workers for them', async context => {
  const { Worker } = require('node:worker_threads');
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const ready = Promise.withResolvers();
  let sent = 0;
  const hook = context.mock.method(Worker.prototype, 'postMessage', () => { if (++sent === 3) ready.resolve(); });
  const calls = supportedPaths.map(name => service.dispatch('preview', [path.join(root, name)]));
  await ready.promise;
  await service.dispatch('cancel-list');
  for (const reply of await Promise.all(calls)) assert.match(reply.value.reason, /취소/);
  assert.equal(sent, 3);
  hook.mock.restore();
  assert.equal((await service.dispatch('preview', [path.join(root, 'README')])).value.kind, 'text');
});

test('canceling a preview removes each registered scratch directory and preserves released ones', async context => {
  const { Worker } = require('node:worker_threads');
  const dirs = [];
  context.after(() => Promise.all(dirs.map(dir => fs.rm(dir, { recursive: true, force: true }))));
  for (const prefix of ['all-viewer-archive', 'folder-preview', 'folder-preview-clip', 'folder-preview-clip']) {
    dirs.push(await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-${process.pid}-`)));
  }
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const registered = Promise.withResolvers();
  context.mock.method(Worker.prototype, 'postMessage', function () {
    for (const dir of dirs) this.emit('message', { type: 'archive-directory', path: dir, active: true });
    this.emit('message', { type: 'archive-directory', path: dirs.at(-1), active: false });
    registered.resolve();
  });
  const pending = service.dispatch('preview', [path.join(root, 'README')]);
  await registered.promise;
  await service.dispatch('cancel-list');
  assert.ok((await pending).value.canceled);
  await service.shutdown();
  for (const dir of dirs.slice(0, -1)) await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
  assert.ok((await fs.stat(dirs.at(-1))).isDirectory());
});

test('archive entry dispatch validates the active root and forwards a bounded integer to the worker', async context => {
  const { Worker } = require('node:worker_threads');
  const file = path.join(root, supportedPaths[0]);
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [root]);
  const hook = context.mock.method(Worker.prototype, 'postMessage', function(job) {
    queueMicrotask(() => this.emit('message', { jobId: job.jobId, kind: 'text', archiveEntryIndex: job.options.archiveEntryIndex }));
  });
  for (const index of [undefined, null, -1, 500, '1', 1.5]) assert.equal((await service.dispatch('archive-entry', [file, index])).ok, false);
  for (const invalid of [path.join(root, 'README'), path.join(outside, 'external.png')]) {
    assert.equal((await service.dispatch('archive-entry', [invalid, 0])).ok, false);
  }
  for (const index of [0, 499]) assert.equal((await service.dispatch('archive-entry', [file, index])).value.archiveEntryIndex, index);
  assert.equal(hook.mock.callCount(), 2);
});

test('selecting another ZIP member decodes its contents and returns its page index', async context => {
  const { zipSync, strToU8 } = require('fflate');
  const folder = await fs.mkdtemp(path.join(temp, 'archive-page-'));
  const file = path.join(folder, 'pages.zip');
  await fs.writeFile(file, zipSync({ 'a.txt': strToU8('first'), 'b.txt': strToU8('second') }));
  const service = await createService({ profile: temp, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const reply = await service.dispatch('archive-entry', [file, 1]);
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.value.text, 'second');
  assert.equal(reply.value.archiveEntryIndex, 1);
  assert.equal(reply.value.archiveEntryCount, 2);
  assert.deepEqual(reply.value.archiveEntries, ['a.txt', 'b.txt']);
});

test('ZIP page order follows the system locale and then the selected display language', async context => {
  const { zipSync, strToU8 } = require('fflate');
  const folder = await fs.mkdtemp(path.join(temp, 'archive-locale-'));
  const file = path.join(folder, 'pages.zip');
  await fs.writeFile(file, zipSync({ 'ä.txt': strToU8('A'), 'z.txt': strToU8('Z') }));
  const service = await createService({ profile: folder, systemLocale: 'sv-SE' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  for (const [language, first] of [['system', 'z.txt'], ['en', 'ä.txt']]) {
    assert.ok((await service.dispatch('set-language', [language])).ok);
    const { value, error } = await service.dispatch('archive-entry', [file, 0]);
    assert.equal(value?.archiveEntry, first, error || value?.reason);
  }
});

test('opening executable types requires explicit boolean confirmation before native open', async context => {
  const folder = await fs.mkdtemp(path.join(temp, 'open-')), opened = [];
  const service = await createService({ profile: temp, systemLocale: 'ko' }, (method, args) => { opened.push([method, args]); });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  const extensions = 'exe msi msp msix appx appinstaller application appref-ms bat cmd ps1 psm1 psd1 vbs vbe vb js jse wsf wsh ws scr lnk url chm hta reg com pif cpl msc jar xll scf inf diagcab settingcontent-ms iso img vhd vhdx py pyw wsc sct mde accde ps1xml jnlp gadget mht mhtml'.split(' ');
  const initial = (await service.dispatch('initial')).value;
  assert.deepEqual(initial.dangerousExtensions.toSorted(), extensions.toSorted());
  for (const ext of extensions) {
    const file = path.join(folder, 'example.' + ext.toUpperCase());
    await fs.writeFile(file, '');
    for (const options of [undefined, { confirmedExecutable: 'true' }]) {
      const result = await service.dispatch('open-default', [file, options]);
      assert.equal(result.code, 'EXECUTABLE_CONFIRM_REQUIRED');
      assert.match(result.error, /^EXECUTABLE_CONFIRM_REQUIRED: .*확인/);
      assert.equal(opened.length, 0);
    }
    assert.equal((await service.dispatch('open-default', [file, { confirmedExecutable: true }])).ok, true);
    assert.deepEqual(opened.splice(0), [['open', { path: file }]]);
  }
});

test('theme IPC validates preferences and restores the saved theme in a new service', async context => {
  const profile = await fs.mkdtemp(path.join(temp, 'theme-'));
  const service = await createService({ profile, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  assert.equal((await service.dispatch('initial')).value.theme, 'system');
  assert.deepEqual((await service.dispatch('set-theme', ['dark'])).value, { theme: 'dark' });
  assert.equal((await service.dispatch('set-theme', ['anything'])).ok, false);
  const fresh = await createService({ profile, systemLocale: 'ko' });
  context.after(() => fresh.shutdown());
  assert.equal((await fresh.dispatch('initial')).value.theme, 'dark');
});

test('set-root responds within the save budget when a live owner holds the settings lock', async context => {
  const profile = await fs.mkdtemp(path.join(temp, 'busy-'));
  const service = await createService({ profile, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  const lock = path.join(profile, 'settings.json.lock');
  await fs.writeFile(lock, JSON.stringify({ pid: process.pid, createdAt: Date.now(), nonce: 'holder' }));
  const start = performance.now();
  try {
    const { value } = await service.dispatch('set-root', [root]);
    assert.equal(value.path, root);
    assert.match(value.persistError, /시간/);
    assert.ok(performance.now() - start < 3300);
  } finally { await fs.unlink(lock); }
  assert.equal((await service.dispatch('list', [root])).ok, true);
});

test('streamed PDFs omit inline bytes and Tauri audio shares its thumbnail decode', async context => {
  const { Worker } = require('node:worker_threads');
  const folder = await fs.mkdtemp(path.join(temp, 'stream-'));
  const pdf = path.join(folder, 'sample.pdf'), audio = path.join(folder, 'sample.wav');
  const raw = Buffer.from('%PDF-1.7\n%%EOF');
  await fs.writeFile(pdf, raw);
  // Mono 8-bit PCM, 256 silent samples at 8000 Hz.
  const waveHeader = Buffer.from('524946462401000057415645666d74201000000001000100401f0000401f0000010008006461746100010000', 'hex');
  await fs.writeFile(audio, Buffer.concat([waveHeader, Buffer.alloc(256, 128)]));
  const post = context.mock.method(Worker.prototype, 'postMessage');
  for (const hasMediaProtocol of [false, true]) {
    const service = await createService({ profile: temp, hasMediaProtocol, systemLocale: 'ko' });
    context.after(() => service.shutdown());
    await service.dispatch('set-root', [folder]);
    const { value } = await service.dispatch('preview', [pdf]);
    assert.equal(value.kind, 'pdf');
    if (hasMediaProtocol) { assert.equal(value.streamMedia, true); assert.equal(value.bytes, undefined); }
    else assert.deepEqual(Buffer.from(value.bytes), raw);
    const before = post.mock.callCount();
    for (const interactive of [false, true]) {
      const reply = await service.dispatch('preview', [audio, { interactive }]);
      assert.equal(reply.value.kind, 'audio', reply.value.reason);
      assert.equal(Boolean(reply.value.audioDataUrl), !hasMediaProtocol && interactive);
    }
    const modes = post.mock.calls.slice(before).map(call => call.arguments[0].options.includeAudio);
    assert.deepEqual(modes, hasMediaProtocol ? [false] : [false, true]);
  }
});

test('Windows STA thumbnail batch replies per UTF-8 line and preserves single-file output', {
  skip: process.platform !== 'win32', timeout: 30000,
}, async context => {
  const { execFileSync, spawn } = require('node:child_process');
  const { once } = require('node:events');
  const folder = await fs.mkdtemp(path.join(temp, 'shell-'));
  const file = path.join(folder, '테스트 썸네일.png');
  await require('sharp')({ create: { width: 48, height: 48, channels: 3, background: 'red' } }).png().toFile(file);
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('src/shell-thumbnail.ps1')];
  const single = execFileSync('powershell.exe', [...args, '-LiteralFile', file], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(Buffer.from(single, 'base64').subarray(1, 4).toString(), 'PNG');
  const child = spawn('powershell.exe', [...args, '-Batch'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  context.after(() => { if (child.exitCode === null) child.kill(); });
  const closed = once(child, 'close');
  const lines = require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  for (const input of [file, path.join(folder, 'missing'), file]) {
    child.stdin.write(input + '\n', 'utf8');
    const { value, done } = await lines.next();
    assert.equal(done, false);
    if (input === file) {
      const thumbnail = require('sharp')(Buffer.from(value, 'base64'));
      const { width, height, format } = await thumbnail.metadata();
      assert.deepEqual([width, height, format], [48, 48, 'png']);
      const [red, green, blue] = await thumbnail.extract({ left: 24, top: 24, width: 1, height: 1 }).raw().toBuffer();
      assert.ok(red > 200 && green < 30 && blue < 30);
    } else assert.equal(value, '');
  }
  child.stdin.end();
  assert.equal((await closed)[0], 0);
});

test('stream substitution preserves companion animation and rewritten model payloads', async context => {
  const { Worker } = require('node:worker_threads');
  const folder = await fs.mkdtemp(path.join(temp, 'stream-source-'));
  const source = Buffer.alloc(250001, 37), changed = Buffer.from(source);
  changed[changed.length - 1]++;
  const service = await createService({ profile: temp, hasMediaProtocol: true, systemLocale: 'ko' });
  context.after(() => service.shutdown());
  await service.dispatch('set-root', [folder]);
  context.mock.method(Worker.prototype, 'postMessage', function(job) {
    const payload = path.basename(job.filePath).startsWith('changed') ? changed : source;
    const result = job.filePath.endsWith('.gif')
      ? { kind: 'image', animated: true, dataUrl: 'data:image/gif;base64,' + payload.toString('base64') }
      : { kind: 'model3d', bytes: payload };
    queueMicrotask(() => this.emit('message', { ...result, jobId: job.jobId }));
  });
  for (const ext of ['gif', 'glb', 'vrm']) {
    for (const name of ['original', 'changed']) {
      const file = path.join(folder, name + '.' + ext);
      await fs.writeFile(file, source);
      const { value } = await service.dispatch('preview', [file]);
      assert.equal(Boolean(value.streamMedia), name === 'original');
      assert.equal(Boolean(value.bytes || value.dataUrl), name === 'changed');
    }
  }
});
