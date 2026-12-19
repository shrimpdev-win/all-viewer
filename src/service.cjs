const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const { watch } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Library, within, AUDIO_EXTS, ARCHIVE_EXTS } = require('./library.cjs');
const { withArchiveContext } = require('./archive-preview.cjs');
const { SettingsStore, pathKey, THEMES } = require('./settings.cjs');
const { bookmarkState, editBookmarkState } = require('./bookmark-settings.cjs');
const { statTarget, writeExport } = require('./image-export.cjs');

const mediaTypes = {
  wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', asf: 'video/x-ms-asf', flv: 'video/x-flv', f4v: 'video/mp4', mpg: 'video/mpeg', mpeg: 'video/mpeg',
  mpe: 'video/mpeg', ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t', '3gp': 'video/3gpp', '3g2': 'video/3gpp2',
  ogv: 'video/ogg', vob: 'video/mpeg',
  pdf: 'application/pdf', ai: 'application/postscript', gif: 'image/gif', webp: 'image/webp',
  png: 'image/png', apng: 'image/apng', glb: 'model/gltf-binary', vrm: 'model/gltf-binary',
  fbx: 'application/octet-stream', stl: 'model/stl',
};
const DANGEROUS_EXTS = new Set(['exe', 'msi', 'msp', 'msix', 'appx', 'appinstaller', 'application', 'appref-ms',
  'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'vb', 'js', 'jse', 'wsf', 'wsh', 'ws', 'scr', 'lnk',
  'url', 'chm', 'hta', 'reg', 'com', 'pif', 'cpl', 'msc', 'jar', 'xll', 'scf', 'inf', 'diagcab',
  'settingcontent-ms', 'iso', 'img', 'vhd', 'vhdx', 'py', 'pyw', 'wsc', 'sct', 'mde', 'accde',
  'ps1xml', 'jnlp', 'gadget', 'mht', 'mhtml']);
const scratchPrefixes = ['all-viewer-archive', 'folder-preview', 'folder-preview-clip'].map(name => `${name}-${process.pid}-`);

async function cleanOrphanArchives() {
  const temporary = await fs.realpath(os.tmpdir());
  for (const entry of await fs.readdir(temporary, { withFileTypes: true })) {
    const match = /^(?:all-viewer-archive|folder-preview(?:-clip)?)-([1-9]\d*)-[\w-]+$/.exec(entry.name);
    if (!match || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    try { process.kill(Number(match[1]), 0); }
    catch (error) {
      if (error.code !== 'ESRCH') continue;
      const folder = path.join(temporary, entry.name);
      if (path.dirname(folder) === temporary && await fs.realpath(folder).catch(() => null) === folder) {
        await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
}

async function createService(config, native) {
const { setLanguage } = require('./i18n.cjs');
const handlers = new Map();
const app = { getVersion: () => config.version, getPath: () => config.documents };
const dialog = { showOpenDialog: options => native('open-dialog', options), showSaveDialog: options => native('save-dialog', options) };
const shell = { showItemInFolder: path => native('reveal', { path }), openPath: path => native('open', { path }) };
const clipboard = { writeText: text => native('clipboard', { text }) };
const renderFla = async (payload, canceled) => {
  if (canceled?.()) return null;
  const result = await native('render', { kind: 'fla', payload });
  if (result) result.source = t('FLA 장면 미리보기 · 장면 {0}, 프레임 {1}{2}', result.scene || 1, result.frame || 1, payload.legacy ? t(' · 구형 FLA는 일부 요소가 다를 수 있음') : '');
  return result;
};
const renderSwf = async (payload, canceled) => {
  if (canceled?.()) return null;
  const result = await native('render', { kind: 'swf', payload });
  if (result) result.source = t('SWF 장면 썸네일 · 시작 부분 · 일부 Flash 기능은 다르게 보일 수 있음');
  return result;
};
const library = new Library();
const settings = new SettingsStore(path.join(config.profile, 'settings.json'));
let ghostscript = null;
const cache = new Map(), pending = new Map(), workers = new Set(), idleWorkers = [];
const preparing = new Set();
let previewOrder = 0;
const retryPreview = Symbol('retryPreview');
const detailQueue = [], thumbnailQueue = [];
const maxWorkers = 3, idleTimeout = 45000, maxWorkerJobs = 300;
const retiring = new Set();
const maxLiveWorkers = 2 * maxWorkers, shutdownGrace = 2500;
const archiveProcesses = new Set();
const workerPids = new Map();
const requestSignal = new AsyncLocalStorage();
const cleanups = new Set();
const orphanCleanup = cleanOrphanArchives().catch(() => {});
let cacheBytes = 0, active = 0, cacheGeneration = 0, quitting = false;
let rootSeq = 0, listSeq = 0, previewSeq = 0, lastListScope = null, scan = null, watcher = null, watchTimer, activeRoot = null;
const runningPreviews = new Set();

function readableError(error) {
  if (!error?.code) return error?.message || t("요청을 처리하지 못했습니다.");
  if (error.code === 'UNKNOWN' && String(error.path || '').startsWith('\\\\')) return t("네트워크 폴더에 연결할 수 없습니다. 연결 상태를 확인해 주세요.");
  const errors = {
    ENOENT: t("폴더 또는 파일을 찾을 수 없습니다. 경로를 확인해 주세요."), ENOTDIR: t("폴더 경로를 입력해 주세요."),
    EACCES: t("이 폴더 또는 파일에 접근할 권한이 없습니다."), EPERM: t("이 폴더 또는 파일에 접근할 권한이 없습니다."),
    EBUSY: t("다른 프로그램이 파일 또는 폴더를 사용 중입니다."), EINVAL: t("경로 형식이 올바르지 않습니다."),
    ENAMETOOLONG: t("경로가 너무 깁니다."), ELOOP: t("경로에 순환 링크가 있습니다."),
    ETIMEDOUT: t("연결 시간이 초과되었습니다."), EHOSTUNREACH: t("네트워크 폴더에 연결할 수 없습니다. 연결 상태를 확인해 주세요."),
  };
  return errors[error.code] || t("요청을 처리하지 못했습니다. (오류 코드 {0})", error.code);
}

function estimateSize(value) {
  if (typeof value === 'string') return 16 + value.length * 2;
  if (value === null || typeof value !== 'object') return 8;
  if (ArrayBuffer.isView(value)) return 32 + value.byteLength;
  let size = 32;
  if (Array.isArray(value)) {
    for (const item of value) size += 8 + estimateSize(item);
  } else {
    for (const [key, item] of Object.entries(value)) size += 16 + key.length * 2 + estimateSize(item);
  }
  return size;
}

function handle(name, action) { handlers.set(name, action); }

async function bookmarkFolder(input) {
  const scope = new Library();
  const folder = await scope.setRoot(input);
  if (folder.selectPath) throw new Error(t("파일이 아닌 폴더를 선택해 주세요."));
  return scope;
}

async function addFavorite(input) {
  const { root } = await bookmarkFolder(input);
  const saved = await settings.update(current => ({
    favorites: current.favorites.some(value => pathKey(value) === pathKey(root))
      ? current.favorites : [...current.favorites, root],
  }));
  return bookmarkState(saved);
}

function cancelPreviews() {
  previewSeq++;
  pending.clear();
  for (const queue of [detailQueue, thumbnailQueue]) {
    for (let index = queue.length - 1; index >= 0; index--) {
      if (queue[index].isCanceled()) queue.splice(index, 1)[0].cancel();
    }
  }
  for (const cancelIfStale of runningPreviews) cancelIfStale();
}

function cancelList(dropPreviews = true) {
  listSeq++;
  if (scan) scan.aborted = true;
  scan = null;
  if (dropPreviews) cancelPreviews();
}

function stopWatching() {
  clearTimeout(watchTimer);
  watcher?.handle.close();
  watcher = null;
}

function watchFolder(folder, recursive = false) {
  if (config.disableWatcher === true) return;
  recursive = process.platform === 'win32' && Boolean(recursive);
  if ((watcher?.path === folder && watcher.recursive === recursive) || !native || quitting) return;
  stopWatching();
  try {
    let firstChange, lastSent = -Infinity, sending = false;
    function schedule() {
      const now = performance.now();
      firstChange ??= now;
      if (sending) return;
      if (watcher?.handle !== handle) return;
      clearTimeout(watchTimer);
      // Debounce bursts, but keep reporting sustained writes without starving the last change.
      const due = Math.max(lastSent + 500, Math.min(now + 175, firstChange + 750));
      watchTimer = setTimeout(async () => {
        if (watcher?.handle !== handle) return;
        firstChange = undefined;
        lastSent = performance.now();
        sending = true;
        try { await native('dir-changed', { path: folder }); } catch { /* IPC closed. */ }
        finally {
          sending = false;
          if (firstChange !== undefined) schedule();
        }
      }, due - now).unref();
    }
    const handle = watch(folder, { persistent: false, recursive }, schedule);
    watcher = { path: folder, recursive, handle };
    handle.on('error', () => { if (watcher?.handle === handle) stopWatching(); });
  } catch { /* Some network drives do not support notifications. */ }
}

async function setRoot(input) {
  const signal = requestSignal.getStore();
  if (signal?.aborted) return { superseded: true };
  const seq = ++rootSeq;
  const current = () => seq === rootSeq && !quitting && !signal?.aborted;
  // Keep the previous authorization scope intact while waiting for the settings lock.
  const result = await new Library().setRoot(input, current);
  if (!current()) return { superseded: true };
  let timer, expired = false, previousRoot;
  const saving = settings.update(base => {
    previousRoot = base.root ?? null;
    return { root: result.path };
  }, () => !expired && current());
  try {
    await Promise.race([
      saving,
      new Promise((_, reject) => {
        timer = setTimeout(() => { expired = true; reject(new Error(t("설정 파일 잠금 대기 시간이 초과되었습니다."))); }, 2500);
      }),
    ]);
  }
  catch (error) { if (current()) result.persistError = readableError(error); }
  finally { clearTimeout(timer); }
  if (!current()) {
    // A submitted rename cannot be interrupted. Restore only this request's
    // root under the settings lock, preserving any subsequent writer's changes.
    if (signal?.aborted && previousRoot !== undefined && previousRoot !== result.path) {
      await saving.catch(() => {});
      if (seq === rootSeq && settings.data.root === result.path) {
        await settings.update(base => base.root === result.path ? { root: previousRoot } : {}, () => seq === rootSeq);
      }
    }
    return { superseded: true };
  }
  library.commitRoot(result.path);
  activeRoot = result;
  lastListScope = null;
  cancelList(true);
  stopWatching();
  clearCache();
  return result;
}

function evict(key, entry) {
  if (cache.get(key) !== entry) return 0;
  cache.delete(key);
  cacheBytes -= entry.size;
  return 1;
}

function cancelPending(matches, replacedBy) {
  for (const request of preparing) {
    if (matches(request)) request.canceled = true;
  }
  for (const [key, entry] of pending) {
    if (!matches(entry)) continue;
    pending.delete(key);
    entry.replacedBy = replacedBy;
    entry.controller.abort();
  }
}

async function clearCache(options) {
  if (options == null) {
    const cleared = cache.size;
    cache.clear();
    cacheBytes = 0;
    cacheGeneration++;
    return { cleared, remaining: 0 };
  }
  const absoluteKey = value => typeof value === 'string' && path.isAbsolute(value) ? pathKey(path.resolve(value)) : null;
  const folder = absoluteKey(options.folder), selected = absoluteKey(options.selectedPath);
  const preserve = options.preserveUnchanged === true;
  const inScope = key => folder && (options.recursive === true ? within(folder, key) : path.dirname(key) === folder);
  const mustClear = ({ fileKey }) => (selected && fileKey === selected) || (!preserve && inScope(fileKey));
  cancelPending(mustClear);
  // Dependencies are unknown until the worker replies. Remember only scopes
  // crossed by live decodes, coalescing repeated refreshes of the same folder.
  if (folder) {
    const scope = JSON.stringify([folder, options.recursive === true]);
    for (const entry of pending.values()) {
      entry.refreshed = true;
      if (!preserve || !entry.refreshes.has(scope)) entry.refreshes.set(scope, { inScope, preserve });
    }
  }
  let cleared = 0;
  const checks = new Map();
  for (const [key, entry] of cache) {
    const local = inScope(entry.fileKey);
    const related = local ? entry.dependencies : entry.dependencies.filter(dep => inScope(pathKey(dep.path)));
    if (mustClear(entry) || (!preserve && related.length) ||
        (local && (entry.result.kind === 'unavailable' || entry.result.thumbFailed))) {
      cleared += evict(key, entry);
    } else if (local || related.length) {
      // Share metadata checks across thumbnails, details and archive pages.
      for (const dep of local ? [entry.source, ...related] : related) {
        if (!checks.has(dep.path)) checks.set(dep.path, []);
        checks.get(dep.path).push({ key, entry, dep });
      }
    }
  }
  const files = [...checks.keys()];
  for (let i = 0; i < files.length; i += 16) {
    await Promise.all(files.slice(i, i + 16).map(async file => {
      const stat = await readMetadata(file);
      for (const { key, entry, dep } of checks.get(file)) {
        if (!metadataMatches(dep, stat)) cleared += evict(key, entry);
      }
    }));
  }
  return { cleared, remaining: cache.size };
}

async function authorizeLocation(input, bookmarkRoot, allowMissingBookmark = false) {
  if (!bookmarkRoot) return library.authorize(input);
  const registered = typeof bookmarkRoot === 'string' && settings.data.favorites.find(value => pathKey(value) === pathKey(bookmarkRoot));
  if (!registered) throw new Error(t("등록된 북마크를 선택해 주세요."));
  if (allowMissingBookmark && typeof input === 'string' && pathKey(input) === pathKey(registered)) return registered;
  const scope = await bookmarkFolder(registered);
  return scope.authorize(input);
}

function killPid(pid) {
  try { process.kill(pid); } catch { /* Already exited. */ }
}

function clearWorkerPids(worker) {
  for (const pid of workerPids.get(worker) || []) killPid(pid);
  workerPids.delete(worker);
}

function removeWorker(worker) {
  clearTimeout(worker.idleTimer);
  clearWorkerPids(worker);
  workers.delete(worker);
  const index = idleWorkers.indexOf(worker);
  if (index >= 0) idleWorkers.splice(index, 1);
  worker.stdout.unpipe(process.stderr);
  worker.stderr.unpipe(process.stderr);
}

function retireWorker(worker) {
  removeWorker(worker);
  if (worker.threadId === -1) return Promise.resolve();
  retiring.add(worker);
  // An exit event can precede settlement of terminate(). Count the worker
  // against the live limit until it actually stops, even after a rejection.
  return new Promise(resolve => {
    const stopped = () => {
      worker.off('exit', stopped);
      retiring.delete(worker);
      resolve();
    };
    worker.once('exit', stopped);
    worker.terminate().then(stopped, () => {});
  });
}

function trackCleanup(task) {
  cleanups.add(task);
  task.finally(() => cleanups.delete(task));
}

function parkWorker(worker) {
  idleWorkers.push(worker);
  worker.idleTimer = setTimeout(() => trackCleanup(retireWorker(worker)), idleTimeout).unref();
}

function acquireWorker() {
  while (idleWorkers.length) {
    const candidate = idleWorkers.pop();
    clearTimeout(candidate.idleTimer);
    candidate.idleTimer = null;
    if (workers.has(candidate)) return candidate;
  }
  if (workers.size + retiring.size >= maxLiveWorkers) return null;
  const worker = new Worker(path.join(__dirname, 'preview-worker.cjs'), { resourceLimits: { maxOldGenerationSizeMb: 256 }, stdout: true, stderr: true });
  // Decoder diagnostics must never share the private JSON protocol stream.
  worker.stdout.pipe(process.stderr, { end: false }); worker.stderr.pipe(process.stderr, { end: false });
  workers.add(worker);
  worker.completedJobs = 0;
  workerPids.set(worker, new Set());
  worker.on('message', message => {
    if (message?.type !== 'worker-process' || !Number.isInteger(message.pid) || message.pid <= 0) return;
    const pids = workerPids.get(worker);
    if (!message.running) pids?.delete(message.pid);
    else if (pids) pids.add(message.pid);
    else killPid(message.pid);
  });
  worker.once('error', () => removeWorker(worker));
  worker.once('exit', () => removeWorker(worker));
  return worker;
}

function runQueued() {
  while (active < maxWorkers && (detailQueue.length || thumbnailQueue.length)) {
    const job = detailQueue.shift() || thumbnailQueue.shift();
    active++;
    job.run().finally(() => { active--; runQueued(); });
  }
}

let nextJobId = 1;
function activeLocale() {
  const language = settings.data.language;
  return language && language !== 'system' ? language : config.systemLocale;
}

function canceledResult() {
  return { kind: 'unavailable', canceled: true, reason: t("미리보기 요청이 취소되었습니다.") };
}

function extract(filePath, extraOptions = {}, stale, signal = requestSignal.getStore()) {
  const queue = extraOptions.thumbnail === true ? thumbnailQueue : detailQueue;
  const isCanceled = () => quitting || signal?.aborted || stale?.();
  const options = { ghostscript, root: library.root, language: settings.data.language || 'system', systemLocale: config.systemLocale,
    locale: activeLocale(), hasMediaProtocol: config.hasMediaProtocol === true,
    hasNativeShellThumbnail: config.hasNativeShellThumbnail === true, ...extraOptions };
  return new Promise(resolve => {
    const cancel = () => {
      signal?.removeEventListener('abort', cancelQueued);
      resolve(canceledResult());
    };
    const cancelQueued = () => {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      cancel();
    };
    const run = () => new Promise(done => {
      signal?.removeEventListener('abort', cancelQueued);
      if (isCanceled()) {
        cancel();
        done();
        return;
      }
      let worker;
      try { worker = acquireWorker(); }
      catch { resolve({ kind: 'unavailable', reason: t("미리보기 처리를 완료하지 못했습니다.") }); done(); return; }
      // Do not cache a transient failure when both generations are still alive.
      if (!worker) { cancel(); done(); return; }
      const jobId = nextJobId++;
      const childPids = new Set(), archiveDirectories = new Set();
      let settled = false;
      const cleanupDirectories = async () => {
        for (const directory of archiveDirectories) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      };
      const finish = (result, healthy = false) => {
        if (settled) return;
        settled = true;
        runningPreviews.delete(cancelIfStale);
        signal?.removeEventListener('abort', cancelIfStale);
        clearTimeout(timer);
        worker.off('error', onError);
        worker.off('exit', onExit);
        for (const pid of childPids) { killPid(pid); archiveProcesses.delete(pid); }
        let cleanup;
        if (healthy && !quitting && ++worker.completedJobs < maxWorkerJobs && idleWorkers.length < maxWorkers) {
          worker.off('message', onMessage);
          parkWorker(worker);
          cleanup = cleanupDirectories();
        } else {
          // A PID or scratch registration can race cancellation. Drain until exit.
          cleanup = retireWorker(worker).then(() => {
            worker.off('message', onMessage);
            return cleanupDirectories();
          });
        }
        trackCleanup(cleanup);
        resolve(result && typeof result === 'object' ? result : { kind: 'unavailable', reason: t("미리보기 처리를 완료하지 못했습니다.") });
        done();
      };
      const timer = setTimeout(() => finish({ kind: 'unavailable', reason: t("미리보기 처리 시간이 초과되었습니다. 탐색기에서 원본을 확인해 주세요.") }, false), 30000);
      const cancelIfStale = () => { if (isCanceled()) finish(canceledResult()); };
      runningPreviews.add(cancelIfStale);
      signal?.addEventListener('abort', cancelIfStale);
      const onMessage = message => {
        if (message?.type === 'worker-process') return;
        if (message?.type === 'shell-thumbnail-request') {
          const reply = data => {
            if (settled || quitting) return;
            try { worker.postMessage({ type: 'shell-thumbnail-reply', reqId: message.reqId, data: data || null }); } catch {}
          };
          if (!native || isCanceled() || typeof message.filePath !== 'string') {
            reply(null);
            return;
          }
          Promise.resolve(native('shell-thumbnail', { path: message.filePath })).then(
            res => reply(typeof res?.data === 'string' && res.data ? res.data : null),
            () => reply(null),
          );
          return;
        }
        if (message?.type === 'archive-process' && Number.isInteger(message.pid) && message.pid > 0) {
          if (settled && message.running) killPid(message.pid);
          else if (message.running) { childPids.add(message.pid); archiveProcesses.add(message.pid); }
          else { childPids.delete(message.pid); archiveProcesses.delete(message.pid); }
        } else if (message?.type === 'archive-directory' && typeof message.path === 'string') {
          const directory = path.resolve(message.path);
          if (path.dirname(directory) === path.resolve(os.tmpdir()) && scratchPrefixes.some(prefix => path.basename(directory).startsWith(prefix))) {
            if (message.active) archiveDirectories.add(directory); else archiveDirectories.delete(directory);
          }
        } else if (!message || message.jobId === undefined || message.jobId === jobId) {
          if (message && typeof message === 'object') delete message.jobId;
          finish(message, true);
        }
      };
      const onError = () => finish({ kind: 'unavailable', reason: t("파일을 읽는 중 오류가 발생했습니다.") }, false);
      const onExit = () => finish({ kind: 'unavailable', reason: t("미리보기 처리를 완료하지 못했습니다.") }, false);
      worker.on('message', onMessage);
      worker.once('error', onError);
      worker.once('exit', onExit);
      try { worker.postMessage({ jobId, filePath, options }); } catch { onError(); }
    });
    const job = { run, isCanceled, cancel };
    if (isCanceled()) { cancel(); return; }
    signal?.addEventListener('abort', cancelQueued);
    queue.push(job);
    runQueued();
  });
}

async function readMetadata(file) {
  try { return await fs.stat(file); }
  catch (error) { return error.code === 'ENOENT' ? null : undefined; }
}

function metadataMatches(dep, stat) {
  if (dep.missing) return stat === null;
  return Boolean(stat && stat.size === dep.size && stat.mtimeMs === dep.modified &&
    (dep.directory ? stat.isDirectory() : stat.isFile()));
}

async function dependenciesCurrent(dependencies) {
  for (let i = 0; i < dependencies.length; i += 16) {
    const checks = await Promise.all(dependencies.slice(i, i + 16).map(async dep =>
      metadataMatches(dep, await readMetadata(dep.path))));
    if (!checks.every(Boolean)) return false;
  }
  return true;
}

function refreshChecks(entry, source, result) {
  const checks = new Set();
  const dependencies = result.dependencies || [];
  for (const { inScope, preserve } of entry.refreshes.values()) {
    if (inScope(entry.fileKey)) {
      if (!preserve || result.kind === 'unavailable' || result.thumbFailed) return null;
      checks.add(source);
      for (const dep of dependencies) checks.add(dep);
    } else {
      for (const dep of dependencies) {
        if (!inScope(pathKey(dep.path))) continue;
        if (!preserve) return null;
        checks.add(dep);
      }
    }
  }
  entry.refreshes.clear();
  return [...checks];
}

// A model may have rewritten resources, and an animation may be a companion
// image. Compare in bounded chunks before substituting a URL to the original.
async function matchesOriginal(file, payload, fileSize, isCanceled) {
  const encoded = typeof payload === 'string';
  const header = encoded && /^data:image\/(?:gif|webp|png);base64,/.exec(payload);
  if (encoded && !header) return false;
  const data = encoded ? payload.slice(header[0].length) : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  const length = encoded ? Buffer.byteLength(data, 'base64') : data.length;
  if (length !== fileSize || isCanceled()) return false;
  let handle;
  try {
    handle = await fs.open(file, 'r');
    if ((await handle.stat()).size !== length) return false;
    // A multiple of three keeps each base64 slice aligned to full input bytes.
    const chunk = Buffer.allocUnsafe(Math.min(192 * 1024, length));
    for (let offset = 0; offset < length; offset += chunk.length) {
      if (isCanceled()) return false;
      const part = chunk.subarray(0, Math.min(chunk.length, length - offset));
      for (let filled = 0; filled < part.length;) {
        const { bytesRead } = await handle.read(part, filled, part.length - filled, offset + filled);
        if (!bytesRead) return false;
        filled += bytesRead;
      }
      if (encoded) {
        if (!data.startsWith(part.toString('base64'), offset / 3 * 4)) return false;
      } else if (!part.equals(data.subarray(offset, offset + part.length))) return false;
    }
    return true;
  } catch { return false; }
  finally { await handle?.close(); }
}

function validateArchiveIndex(ext, index) {
  if (!ARCHIVE_EXTS.has(ext) || !Number.isInteger(index) || index < 0 || index >= 500) {
    throw new Error(t("유효한 압축 파일 항목을 선택해 주세요."));
  }
}

// Each IPC caller owns a subscription. Cancel the shared decode when the last caller leaves.
function waitForPreview(entry, signal) {
  entry.waiters++;
  let abort;
  const aborted = signal && new Promise(resolve => {
    abort = () => resolve(canceledResult());
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  return (aborted ? Promise.race([entry.promise, aborted]) : entry.promise).finally(() => {
    signal?.removeEventListener('abort', abort);
    if (--entry.waiters === 0 && signal?.aborted) entry.controller.abort();
  });
}

async function preview(input, forceOrOptions = false, archiveEntryIndex) {
  // No cache key exists until authorization and stat complete. Keep invalidations
  // local to live requests so visiting many folders doesn't grow a version map.
  const request = { fileKey: typeof input === 'string' ? pathKey(path.resolve(input)) : '', canceled: false, order: ++previewOrder };
  preparing.add(request);
  try { return await loadPreview(input, forceOrOptions, archiveEntryIndex, request); }
  finally { preparing.delete(request); }
}

async function loadPreview(input, forceOrOptions, archiveEntryIndex, request) {
  const signal = requestSignal.getStore();
  const opts = typeof forceOrOptions === 'boolean' ? { force: forceOrOptions } : forceOrOptions || {};
  const options = { fullResolution: Boolean(opts.fullResolution), preferSheet: Boolean(opts.preferSheet), thumbnail: opts.thumbnail === true };
  if (archiveEntryIndex === undefined) archiveEntryIndex = opts.archiveEntryIndex;
  const version = library.rootVersion;
  const generation = cacheGeneration, pSeq = previewSeq;
  const stale = () => request.canceled || version !== library.rootVersion || generation !== cacheGeneration || pSeq !== previewSeq || quitting;
  const filePath = await library.authorize(input);
  const fileKey = request.fileKey = pathKey(filePath);
  if (stale() || signal?.aborted) return canceledResult();
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (AUDIO_EXTS.has(ext)) options.includeAudio = !config.hasMediaProtocol && Boolean(opts.interactive);
  if (archiveEntryIndex !== undefined) {
    validateArchiveIndex(ext, archiveEntryIndex);
    options.archiveEntryIndex = archiveEntryIndex;
  }
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error(t("파일을 선택해 주세요."));
  const key = `${generation}:${filePath}:${stat.size}:${stat.mtimeMs}:${JSON.stringify(options)}`;
  if (stale() || signal?.aborted) return canceledResult();
  if (opts.force) {
    cancelPending(entry => entry.order < request.order && entry.fileKey === fileKey, request.order);
    for (const [cacheKey, entry] of cache) {
      if (entry.order < request.order && entry.fileKey === fileKey) evict(cacheKey, entry);
    }
  }
  while (cache.has(key)) {
    const hit = cache.get(key);
    if ((!hit.dependencies.length || await dependenciesCurrent(hit.dependencies)) && cache.get(key) === hit) {
      cache.delete(key); cache.set(key, hit);
      return stale() || signal?.aborted ? canceledResult() : hit.result;
    }
    evict(key, hit);
    if (stale() || signal?.aborted) return canceledResult();
  }
  if (stale() || signal?.aborted) return canceledResult();
  preparing.delete(request);
  const existing = pending.get(key);
  if (existing && !existing.controller.signal.aborted) {
    const joinedAfterRefresh = existing.refreshed;
    const result = await waitForPreview(existing, signal);
    // A late subscriber may have joined an older decode before a delayed
    // regeneration finished its stat. Only that subscriber follows the replacement.
    const followReplacement = existing.replacedBy !== undefined && existing.replacedBy < request.order;
    if (result !== retryPreview && !followReplacement) return result;
    if ((!joinedAfterRefresh && !followReplacement) || stale() || signal?.aborted) return canceledResult();
    preparing.add(request);
    return loadPreview(input, { ...opts, force: false }, archiveEntryIndex, request);
  }
  const entry = { filePath, fileKey, order: request.order, controller: new AbortController(), waiters: 0,
    refreshed: false, refreshes: new Map() };
  const source = { path: filePath, size: stat.size, modified: stat.mtimeMs };
  const decodeSignal = entry.controller.signal;
  const isCanceled = () => stale() || decodeSignal.aborted;
  const decode = extra => extract(filePath, { ...options, ...extra }, stale, decodeSignal);
  entry.promise = decode().then(async result => {
    if (isCanceled()) return canceledResult();
    const archive = result.archiveEntry ? result : null;
    if (result.kind === 'fla') result = await renderFla(result, isCanceled) || (isCanceled() ? canceledResult() : await decode({ skipFlaRender: true }));
    if (result.kind === 'swf') result = await renderSwf(result, isCanceled) || (isCanceled() ? canceledResult() : await decode({ skipSwfRender: true }));
    if (archive && !result.archiveEntry) {
      result = withArchiveContext(result, archive.archiveEntry, archive.archiveFormat, {
        entries: archive.archiveEntries, index: archive.archiveEntryIndex, count: archive.archiveEntryCount,
      });
    }
    if (isCanceled()) return canceledResult();
    if (config.hasMediaProtocol && !archive && !result.streamMedia) {
      let originalBytes = result.kind === 'pdf';
      if (result.kind === 'model3d' && result.bytes) {
        originalBytes = ['stl', 'fbx'].includes(ext) ||
          (['glb', 'vrm'].includes(ext) && await matchesOriginal(filePath, result.bytes, stat.size, isCanceled));
      }
      if (result.bytes && originalBytes) {
        delete result.bytes;
        result.streamMedia = true;
      } else if (result.kind === 'image' && result.animated && ['gif', 'webp', 'png', 'apng'].includes(ext) &&
          typeof result.dataUrl === 'string' && await matchesOriginal(filePath, result.dataUrl, stat.size, isCanceled)) {
        delete result.dataUrl;
        result.streamMedia = true;
      }
    }
    if (isCanceled()) return canceledResult();
    // Another refresh can arrive while stat is pending. Drain the new scopes
    // before publishing, without yielding between the last check and cache.set.
    while (entry.refreshes.size) {
      const checks = refreshChecks(entry, source, result);
      const valid = checks && (!checks.length || await dependenciesCurrent(checks));
      if (isCanceled()) return canceledResult();
      if (!valid) return retryPreview;
    }
    // Raw documents, model buffers and expanded mesh arrays are short-lived.
    if ((result.streamMedia || (result.kind !== 'pdf' && result.kind !== 'model3d')) && !result.canceled) {
      const limit = 64 * 1024 * 1024;
      const size = estimateSize(result);
      if (size > limit) return result;
      if (cache.has(key)) evict(key, cache.get(key));
      cache.set(key, { filePath, fileKey, order: entry.order, source, dependencies: result.dependencies || [], result, size }); cacheBytes += size;
      while (cacheBytes > limit || cache.size > 150) {
        const oldest = cache.keys().next().value;
        cacheBytes -= cache.get(oldest).size; cache.delete(oldest);
      }
    }
    return result;
  }).finally(() => { if (pending.get(key) === entry) pending.delete(key); });
  pending.set(key, entry);
  const result = await waitForPreview(entry, signal);
  return result === retryPreview ? canceledResult() : result;
}

async function findGhostscript() {
  const candidates = [];
  if (process.env.GS_PATH && path.isAbsolute(process.env.GS_PATH)) candidates.push(process.env.GS_PATH);
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
    const directory = path.join(base, 'gs');
    try {
      const versions = await fs.readdir(directory);
      for (const version of versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
        candidates.push(path.join(directory, version, 'bin', 'gswin64c.exe'), path.join(directory, version, 'bin', 'gswin32c.exe'));
      }
    } catch { /* Optional installation. */ }
  }
  for (const directory of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) candidates.push(path.join(directory, process.platform === 'win32' ? 'gswin64c.exe' : 'gs'));
  for (const candidate of candidates) {
    try { if ((await fs.stat(candidate)).isFile()) return candidate; } catch { /* Try the next installation. */ }
  }
  return null;
}


  setLanguage('system', config.systemLocale);
  const detectGhostscript = findGhostscript();
  let settingsError = null;
  try { await settings.load(); } catch (error) { settingsError = readableError(error); }
  setLanguage(settings.data.language, config.systemLocale);
  settingsError ??= settings.loadError;
  ghostscript = await detectGhostscript;
  handle('initial', () => ({ root: activeRoot, pendingRoot: activeRoot ? null : config.root || settings.data.root || null,
    favorites: settings.data.favorites, favoriteLabels: settings.data.favoriteLabels || {}, settingsError, dangerousExtensions: [...DANGEROUS_EXTS],
    ghostscript: Boolean(ghostscript), version: app.getVersion(), theme: settings.data.theme || 'system', language: settings.data.language || 'system', systemLocale: config.systemLocale, runtime: 'Tauri 2' }));
  handle('choose-root', async () => {
    const result = await dialog.showOpenDialog({ title: t("미리 볼 기준 폴더 선택"), properties: ['openDirectory'], defaultPath: library.root || app.getPath('documents') });
    return result.canceled || !result.filePaths?.[0] ? null : setRoot(result.filePaths[0]);
  });
  handle('set-root', setRoot);
  handle('set-theme', async theme => {
    if (!THEMES.has(theme)) throw new Error(t("지원하는 테마를 선택해 주세요."));
    await settings.update(() => ({ theme }));
    return { theme };
  });
  handle('set-language', async language => {
    if (!['system', 'en', 'ko', 'zh', 'ja'].includes(language)) throw new Error('Unsupported language');
    await settings.update(() => ({ language }));
    setLanguage(language, config.systemLocale); clearCache();
    return { language, systemLocale: config.systemLocale };
  });
  handle('add-favorite', addFavorite);
  handle('choose-favorite', async () => {
    const result = await dialog.showOpenDialog({ title: t("북마크에 추가할 폴더 선택"), properties: ['openDirectory'], defaultPath: library.root || app.getPath('documents') });
    return result.canceled || !result.filePaths?.[0] ? null : addFavorite(result.filePaths[0]);
  });
  handle('remove-favorite', async input => {
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error(t("즐겨찾기 폴더를 선택해 주세요."));
    // Missing folders must remain removable, including disconnected external drives.
    const saved = await settings.update(current => editBookmarkState(current, input, { type: 'remove' }));
    return bookmarkState(saved);
  });
  handle('bookmark-state', () => bookmarkState(settings.data));
  handle('edit-bookmark', async (input, edit) => {
    if (edit?.type === 'retarget') {
      const folder = await bookmarkFolder(edit.target);
      edit = { type: 'retarget', target: folder.root };
    }
    return bookmarkState(await settings.update(current => editBookmarkState(current, input, edit)));
  });
  handle('choose-bookmark-target', async input => {
    await authorizeLocation(input, input, true);
    const result = await dialog.showOpenDialog({ title: t("북마크에 연결할 폴더 선택"), properties: ['openDirectory'], defaultPath: input });
    if (result.canceled || !result.filePaths?.[0]) return null;
    const folder = await bookmarkFolder(result.filePaths[0]);
    return bookmarkState(await settings.update(current => editBookmarkState(current, input, { type: 'retarget', target: folder.root })));
  });
  handle('cancel-list', () => cancelList(true));
  handle('list', async (input, options) => {
    const caller = requestSignal.getStore();
    const recursive = options?.recursive === true;
    const unsupportedOnly = recursive && options?.unsupportedOnly === true;
    const supportedOnly = recursive && !unsupportedOnly && options?.supportedOnly === true;
    const directoriesOnly = !recursive && (options === true || options?.directoriesOnly === true);
    const stream = !directoriesOnly && options?.stream === true;
    const locale = options?.locale ?? activeLocale();
    const signal = { aborted: Boolean(caller?.aborted), listId: options?.listId };
    const abort = () => { signal.aborted = true; };
    const check = () => { if (signal.aborted) throw new Error(t("폴더 탐색이 취소되었습니다.")); };
    check();
    caller?.addEventListener('abort', abort, { once: true });
    try {
      if (directoriesOnly) {
        if (scan && signal.listId !== undefined && signal.listId !== scan.listId) cancelList(false);
      } else {
        const scopePath = typeof input === 'string' && input ? pathKey(path.resolve(input)) : null;
        const switchedScope = Boolean(lastListScope && (scopePath !== lastListScope.path
          || recursive !== lastListScope.recursive || unsupportedOnly !== lastListScope.unsupportedOnly));
        cancelList(switchedScope);
        lastListScope = { path: scopePath, recursive, unsupportedOnly };
        scan = signal;
      }
      const seq = listSeq;
      const result = await library.list(input, {
        directoriesOnly, recursive, supportedOnly, unsupportedOnly, signal, locale, listId: signal.listId,
        onChunk: stream && native ? payload => {
          if (signal.aborted || seq !== listSeq || quitting) return;
          Promise.resolve(native('list-progress', payload)).catch(() => {});
        } : undefined,
      });
      check();
      if (!directoriesOnly && seq === listSeq) {
        lastListScope = { path: pathKey(result.path), recursive, unsupportedOnly };
        watchFolder(result.path, recursive);
      }
      return result;
    } finally {
      caller?.removeEventListener('abort', abort);
      if (scan === signal) scan = null;
    }
  });
  handle('bookmark-folders', async (root, input) => {
    if (typeof root !== 'string' || !settings.data.favorites.some(value => pathKey(value) === pathKey(root))) {
      throw new Error(t("등록된 북마크 폴더를 선택해 주세요."));
    }
    // Browsing a bookmark must not change the active library or its authorization.
    const bookmark = await bookmarkFolder(root);
    return bookmark.list(input, true);
  });
  handle('preview', (input, options) => preview(input, options));
  handle('archive-entry', (input, index) => preview(input, false, index ?? null));
  handle('authorize-media', async input => {
    const file = await library.authorize(input);
    const ext = path.extname(file).slice(1).toLowerCase();
    const stat = await fs.stat(file);
    if (!stat.isFile() || !Object.hasOwn(mediaTypes, ext)) throw new Error(t("스트리밍을 지원하는 파일을 선택해 주세요."));
    return { path: file, size: stat.size, mime: mediaTypes[ext] };
  });
  handle('epub-chapter', async (input, href) => {
    const file = await library.authorize(input);
    if (path.extname(file).toLowerCase() !== '.epub' || !(await fs.stat(file)).isFile()) throw new Error(t("EPUB 파일을 선택해 주세요."));
    if (typeof href !== 'string') throw new Error(t("요청을 처리하지 못했습니다."));
    const chapter = await extract(file, { epubChapter: href });
    if (chapter.kind === 'unavailable') throw new Error(chapter.reason);
    return chapter;
  });
  handle('regenerate-preview', input => preview(input, true));
  handle('prepare-image-export', async (input, archiveEntryIndex) => {
    const file = await library.authorize(input);
    if (!(await fs.stat(file)).isFile()) throw new Error(t("파일을 선택해 주세요."));
    const options = { prepareImageExport: true };
    if (archiveEntryIndex != null) {
      validateArchiveIndex(path.extname(file).slice(1).toLowerCase(), archiveEntryIndex);
      options.archiveEntryIndex = archiveEntryIndex;
    }
    const result = await extract(file, options);
    return ['fla', 'swf'].includes(result.kind) ? { ...await preview(file, false, options.archiveEntryIndex), exportScope: 'preview' } : result;
  });
  handle('export-image', async (input, format, dataUrl) => {
    const file = await library.authorize(input);
    if (!['png', 'jpg'].includes(format)) throw new Error(t("PNG 또는 JPG 형식을 선택해 주세요."));
    if (typeof dataUrl !== 'string' || dataUrl.length > 90 * 1024 * 1024) throw new Error(t("저장할 이미지 크기가 처리 범위를 넘습니다."));
    const encoded = await extract(file, { encodeImage: { format, dataUrl } });
    if (encoded.kind !== 'encoded-image') throw new Error(encoded.reason || t("이미지를 변환하지 못했습니다."));
    const choice = await dialog.showSaveDialog({
      title: t("{0}로 저장 · {1} × {2}", format.toUpperCase(), encoded.width, encoded.height),
      defaultPath: path.join(path.dirname(file), t("{0}-변환.{1}", path.parse(file).name, format)),
      filters: [{ name: format === 'png' ? t("PNG 이미지") : t("JPG 이미지"), extensions: format === 'png' ? ['png'] : ['jpg', 'jpeg'] }],
      properties: ['showOverwriteConfirmation'],
    });
    if (choice.canceled || !choice.filePath) return null;
    const expectedTarget = await statTarget(choice.filePath);
    const extension = path.extname(choice.filePath).toLowerCase();
    if (!(format === 'png' ? ['.png'] : ['.jpg', '.jpeg']).includes(extension)) throw new Error(t("파일 이름 끝에 .{0} 확장자를 지정해 주세요.", format));
    // Re-authorize after the native dialog and always protect the original file.
    await library.authorize(file);
    const saved = await writeExport(file, choice.filePath, encoded.bytes, expectedTarget);
    return { path: saved, width: encoded.width, height: encoded.height, format };
  });
  handle('clear-cache', clearCache);
  handle('reveal', async (input, bookmarkRoot) => shell.showItemInFolder(await authorizeLocation(input, bookmarkRoot)));
  handle('open-default', async (input, options) => {
    const file = await library.authorize(input);
    if (!(await fs.stat(file)).isFile()) throw new Error(t("파일을 선택해 주세요."));
    if (DANGEROUS_EXTS.has(path.extname(file).slice(1).toLowerCase()) && options?.confirmedExecutable !== true) {
      throw Object.assign(new Error('EXECUTABLE_CONFIRM_REQUIRED: ' + t("보안을 위해 실행 가능한 파일은 확인 후에만 열 수 있습니다.")), { code: 'EXECUTABLE_CONFIRM_REQUIRED' });
    }
    const error = await shell.openPath(file); if (error) throw new Error(error);
  });
  handle('copy-location', async (input, kind, bookmarkRoot) => {
    if (!['path', 'name'].includes(kind)) throw new Error(t("복사할 항목을 선택해 주세요."));
    const location = await authorizeLocation(input, bookmarkRoot, true);
    await clipboard.writeText(kind === 'name' ? path.basename(location) : location);
  });
  handle('copy-text', async text => {
    if (typeof text !== 'string' || text.length > 8192) throw new Error(t("복사할 항목을 선택해 주세요."));
    await clipboard.writeText(text);
  });

return {
  async dispatch(method, args = [], { signal } = {}) {
    try {
      const handler = handlers.get(method);
      if (!handler || !Array.isArray(args)) throw new Error('Unsupported request');
      return { ok: true, value: await requestSignal.run(signal, handler, ...args) };
    } catch (error) {
      if (error.code === 'EXECUTABLE_CONFIRM_REQUIRED') return { ok: false, error: error.message, code: error.code };
      return { ok: false, error: readableError(error) };
    }
  },
  async shutdown() {
    quitting = true; idleWorkers.length = 0;
    cancelList();
    stopWatching();
    for (const pid of archiveProcesses) { try { process.kill(pid); } catch {} }
    const draining = Promise.allSettled([...workers].map(retireWorker).concat([...cleanups]));
    let timer;
    try {
      await Promise.race([draining, new Promise(resolve => { timer = setTimeout(resolve, shutdownGrace); })]);
    } finally { clearTimeout(timer); }
    await Promise.allSettled([orphanCleanup, settings.pending]);
  },
};
}
module.exports = { createService };
