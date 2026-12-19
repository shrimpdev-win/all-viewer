const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

const IMAGE_EXTS = new Set(['png', 'apng', 'jpg', 'jpeg', 'jpe', 'jfif', 'webp', 'gif', 'bmp', 'dib', 'tif', 'tiff', 'avif', 'svg', 'svgz', 'heic', 'heif', 'ico', 'cur', 'tga']);
const DOCUMENT_EXTS = new Set(['pdf', 'ai', 'eps', 'hwp', 'hwpx', 'xlsx', 'tdts', 'xdts', 'fla', 'swf', 'psd', 'psb', 'clip', 'lip', 'kra', 'ora', 'pur']);
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'asf', 'flv', 'f4v', 'mpg', 'mpeg', 'mpe', 'ts', 'mts', 'm2ts', '3gp', '3g2', 'ogv', 'vob']);
const TEXT_EXTS = new Set(['txt', 'text', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'srt', 'vtt', 'ass', 'ssa', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sql', 'c', 'cpp', 'h', 'hpp', 'cs', 'java', 'go', 'rs', 'sh', 'bat', 'cmd', 'ps1']);
const TEXT_NAMES = new Set(['readme', 'license', 'licence', 'notice', 'changelog', 'authors', 'copying', 'makefile', 'dockerfile']);
const ARCHIVE_EXTS = new Set(['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'cbz', 'cbr', 'cb7']);
const BRUSH_EXTS = new Set(['procreate', 'brushset', 'sut', 'abr', 'afphoto', 'afdesign', 'afpub', 'mdp', 'sai', 'sai2']);
const ASEPRITE_EXTS = new Set(['ase', 'aseprite']);
const FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2']);
const AUDIO_EXTS = new Set(['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'opus']);
const EBOOK_EXTS = new Set(['epub']);
const TEXTURE_EXTS = new Set(['dds', 'ktx', 'ktx2', 'exr', 'hdr']);
const GAME_ASSET_EXTS = new Set(['unitypackage', 'uasset', 'umap']);
const SUBCULTURE_EXTS = new Set(['atlas', 'skel', 'spine', 'moc3', 'cmo3', 'can3']);
const MODEL3D_EXTS = new Set(['blend', 'vrm', 'glb', 'gltf', 'obj', 'stl', 'fbx', 'pmx', 'pmd']);
const SUPPORTED = new Set([...IMAGE_EXTS, ...DOCUMENT_EXTS, ...VIDEO_EXTS, ...TEXT_EXTS, ...ARCHIVE_EXTS,
  ...BRUSH_EXTS, ...ASEPRITE_EXTS, ...FONT_EXTS, ...AUDIO_EXTS, ...EBOOK_EXTS, ...TEXTURE_EXTS,
  ...GAME_ASSET_EXTS, ...SUBCULTURE_EXTS, ...MODEL3D_EXTS]);
function isTextFile(name) { return TEXT_EXTS.has(path.extname(name).slice(1).toLowerCase()) || TEXT_NAMES.has(path.basename(name).toLowerCase()); }
const sortOptions = { numeric: true, sensitivity: 'base' };
const koreanCollator = new Intl.Collator('ko', sortOptions);
const collators = new Map();
function listCollator(locale) {
  if (typeof locale !== 'string' || locale === 'system' || locale === 'ko' || locale.length > 128) return koreanCollator;
  if (!collators.has(locale)) {
    let collator;
    try { collator = new Intl.Collator(locale, sortOptions); } catch { return koreanCollator; }
    if (collators.size >= 16) collators.delete(collators.keys().next().value);
    collators.set(locale, collator);
  }
  return collators.get(locale);
}

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function visibleEntry(entry) {
  const lower = entry.name.toLowerCase();
  return !entry.name.startsWith('.') && lower !== 'thumbs.db' && lower !== 'desktop.ini'
    && !entry.isSymbolicLink() && (entry.isDirectory() || entry.isFile());
}

function isSupportedEntry(name) {
  return SUPPORTED.has(path.extname(name).slice(1).toLowerCase()) || isTextFile(name);
}

function matchesMode(fileMode, supported) {
  return fileMode === 'all' || (fileMode === 'supported' ? supported : !supported);
}

function recursiveLimit(value, fallback, ceiling, minimum = 1) {
  return Number.isInteger(value) && value >= minimum ? Math.min(value, ceiling) : fallback;
}

async function readItem(directory, entry, filesOnly = false) {
  const itemPath = path.join(directory, entry.name);
  const ext = path.extname(entry.name).slice(1).toLowerCase();
  const isModel3 = entry.name.toLowerCase().endsWith('.model3.json');
  const text = isTextFile(entry.name) && !isModel3;
  const stat = await fs.lstat(itemPath);
  if (stat.isSymbolicLink() || (!stat.isFile() && (filesOnly || !stat.isDirectory()))) return null;
  return { name: entry.name, path: itemPath, isDirectory: stat.isDirectory(), ext,
    supported: SUPPORTED.has(ext) || text, category: isModel3 ? 'subculture' : ARCHIVE_EXTS.has(ext) ? 'archives' : text ? 'text' : null,
    size: stat.size, modified: stat.mtimeMs };
}

async function directoryIdentity(root, folder) {
  const relative = path.relative(root, folder);
  let current = root;
  let stat;
  for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    stat = await fs.lstat(current, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
  }
  return stat;
}

async function scanFolder(root, folder, fileMode, remainingFiles, remainingDirs, checkRoot, progress) {
  const identity = await directoryIdentity(root, folder);
  const verifyFolder = async () => {
    const current = await directoryIdentity(root, folder);
    checkRoot();
    if (identity.dev !== current.dev || identity.ino !== current.ino) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
  };
  const children = [], items = [], batch = [];
  let skippedDirs = false;
  async function readBatch(final = false) {
    checkRoot();
    const files = await Promise.all(batch.map(entry => readItem(folder, entry, true).catch(() => null)));
    for (const item of files) {
      if (item && matchesMode(fileMode, item.supported)) items.push(item);
    }
    batch.length = 0;
    checkRoot();
    // A large folder can fill several chunks. Validate each one before exposing its paths.
    if (!final && progress && items.length <= remainingFiles && progress.due(items.length)) {
      await verifyFolder();
      // A timed flush may have emptied the previous folder's buffer during verification.
      if (progress.due(items.length)) {
        remainingFiles -= items.length;
        progress.publish(items);
        items.length = 0;
      }
    }
  }
  checkRoot();
  const handle = await fs.opendir(folder, { bufferSize: 128 });
  try {
    await verifyFolder();
    let entry;
    while (items.length <= remainingFiles && (entry = await handle.read())) {
      checkRoot();
      if (visibleEntry(entry)) {
        if (entry.isDirectory()) {
          if (children.length < remainingDirs) children.push(entry.name);
          else skippedDirs = true;
        } else if (fileMode === 'all' || matchesMode(fileMode, isSupportedEntry(entry.name))) {
          batch.push(entry);
        }
      }
      // A long run of filtered entries must not hold a small batch until the end of the directory.
      const pending = items.length + batch.length;
      if (batch.length === 32 || pending > remainingFiles || (pending && progress?.due(pending))) await readBatch();
      else if (!pending && progress) {
        progress.flushBuffered?.();
        if (progress.heartbeatDue?.()) {
          await verifyFolder();
          if (progress.heartbeatDue()) progress.heartbeat();
        }
      }
    }
    if (batch.length) await readBatch(true);
    // Commit this folder's names and metadata only if the path still denotes the directory we scanned.
    await verifyFolder();
    const fileLimit = items.length > remainingFiles;
    if (fileLimit) items.length = remainingFiles;
    return { children, items, skippedDirs, fileLimit };
  } finally {
    await handle.close();
  }
}

class Library {
  constructor() { this.root = null; this.rootVersion = 0; }

  async setRoot(input, isCurrent = () => true) {
    if (typeof input !== 'string' || !input.trim()) throw new Error(t("폴더 경로를 입력해 주세요."));
    let candidate = input.trim().replace(/^(["'])(.*)\1$/, '$2');
    if (process.platform === 'win32' && /^[A-Za-z]:$/.test(candidate)) candidate += '\\';
    if (!path.isAbsolute(candidate)) throw new Error(t("드라이브 이름이 포함된 전체 경로를 입력해 주세요."));
    const resolved = await fs.realpath(candidate);
    const stat = await fs.stat(resolved);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error(t("파일이 아닌 폴더를 선택해 주세요."));
    if (!isCurrent()) return { superseded: true };
    const root = stat.isFile() ? path.dirname(resolved) : resolved;
    this.commitRoot(root);
    return { path: root, name: path.basename(root) || root, ...(stat.isFile() ? { selectPath: resolved } : {}) };
  }

  commitRoot(root) {
    if (this.root !== root) this.rootVersion++;
    this.root = root;
  }

  async authorize(input) {
    const root = this.root;
    if (!root) throw new Error(t("먼저 기준 폴더를 선택해 주세요."));
    if (typeof input !== 'string' || !path.isAbsolute(input) || !within(root, path.resolve(input))) {
      throw new Error(t("지정한 기준 폴더 안의 경로만 열 수 있습니다."));
    }
    const resolved = await fs.realpath(input);
    if (!within(root, resolved) || root !== this.root) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
    return resolved;
  }

  async list(input, options = false) {
    const version = this.rootVersion;
    const checkRoot = () => {
      if (options?.signal?.aborted) throw new Error(t("폴더 탐색이 취소되었습니다."));
      if (version !== this.rootVersion) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
    };
    checkRoot();
    const directory = await this.authorize(input);
    checkRoot();
    if (options && typeof options === 'object' && options.recursive === true) {
      const requested = path.resolve(input);
      if (requested !== directory) {
        await directoryIdentity(this.root, requested);
        if (path.relative(requested, directory) !== '') throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
        checkRoot();
      }
      return this.#listRecursive(directory, options, checkRoot);
    }
    const directoriesOnly = options === true || options?.directoriesOnly === true;
    const limit = 50_000;
    const streaming = !directoriesOnly && typeof options?.onChunk === 'function';
    const flatStreamThreshold = 32;
    const items = [], batch = [];
    let skippedEntriesCount = 0;
    let knownLarge = false, firstChunk = true, lastEmit = streaming ? performance.now() : 0;
    let chunkBuffer = [];
    const emitFlatChunk = () => {
      if (!chunkBuffer.length) return;
      checkRoot();
      const emittedItems = chunkBuffer;
      chunkBuffer = [];
      firstChunk = false;
      lastEmit = performance.now();
      try {
        Promise.resolve(options.onChunk({
          listId: options.listId ?? null, path: directory, items: emittedItems,
          totalCount: Math.min(items.length, limit), scannedDirs: 1,
          recursive: false, unsupportedOnly: false, maxFiles: limit, done: false,
        })).catch(() => {});
      } catch { /* Progress is best effort. */ }
      checkRoot();
    };
    const readBatch = async (count = batch.length) => {
      const slice = count === batch.length ? batch.splice(0) : batch.splice(0, count);
      const results = await Promise.allSettled(slice.map(entry => readItem(directory, entry)));
      checkRoot();
      for (const result of results) {
        if (result.status === 'rejected') skippedEntriesCount++;
        else if (result.value && (!directoriesOnly || result.value.isDirectory)) {
          const item = result.value;
          items.push(item);
          if (streaming && items.length <= limit) chunkBuffer.push(item);
        }
      }
      if (knownLarge && chunkBuffer.length && (
        chunkBuffer.length >= (firstChunk ? 16 : 60)
        || performance.now() - lastEmit >= (firstChunk ? 60 : 120)
      )) {
        emitFlatChunk();
      }
    };
    const batchSize = directoriesOnly ? 64 : 32;
    for await (const entry of await fs.opendir(directory, { bufferSize: 128 })) {
      checkRoot();
      if (!visibleEntry(entry) || (directoriesOnly && !entry.isDirectory())) {
        if (knownLarge && (chunkBuffer.length || batch.length) && performance.now() - lastEmit >= (firstChunk ? 60 : 120)) {
          if (batch.length) await readBatch(Math.min(batchSize, batch.length, limit + 1 - items.length));
          else emitFlatChunk();
          if (items.length > limit) break;
        }
        continue;
      }
      batch.push(entry);
      if (streaming) {
        if (!knownLarge) {
          if (batch.length > flatStreamThreshold) {
            knownLarge = true;
            await readBatch(16);
          }
        } else {
          const target = firstChunk ? 16 : 60;
          const remaining = limit + 1 - items.length;
          const pending = chunkBuffer.length + batch.length;
          const due = pending >= target || (pending > 0 && performance.now() - lastEmit >= (firstChunk ? 60 : 120));
          if (batch.length >= Math.min(batchSize, remaining) || (due && batch.length > 0)) {
            await readBatch(Math.min(batchSize, batch.length, remaining));
          }
        }
      } else if (batch.length >= Math.min(batchSize, limit + 1 - items.length)) {
        await readBatch();
      }
      if (items.length > limit) break;
    }
    while (batch.length && items.length <= limit) {
      checkRoot();
      await readBatch(Math.min(batchSize, batch.length, limit + 1 - items.length));
    }
    checkRoot();
    if (knownLarge && chunkBuffer.length) emitFlatChunk();
    const truncated = items.length > limit;
    if (truncated) items.length = limit;
    const collator = listCollator(options?.locale);
    items.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || collator.compare(a.name, b.name));
    return { path: directory, items, skippedEntriesCount, truncated, limitReason: truncated ? 'files' : null };
  }

  async #listRecursive(directory, options, checkRoot) {
    const unsupportedOnly = options.unsupportedOnly === true;
    const fileMode = unsupportedOnly ? 'unsupported' : options.supportedOnly === true ? 'supported' : 'all';
    const maxFiles = recursiveLimit(options.maxFiles, unsupportedOnly ? 500 : 2000, 5000);
    const maxDirs = recursiveLimit(options.maxDirs, unsupportedOnly ? 1000 : 1500, 2000);
    // An explicit zero still means the starting directory only.
    const maxDepth = recursiveLimit(options.maxDepth, unsupportedOnly ? 16 : 32, 32, 0);
    const folders = [{ folder: directory, relativeDir: '', depth: 0 }];
    const items = [];
    let limitReason = null, scannedDirs = 0, skippedDirsCount = 0;
    const streaming = typeof options.onChunk === 'function';
    let chunkBuffer = [], firstChunk = true, lastEmit = streaming ? performance.now() : 0, lastReportedDirs = 0, progressTimer;
    const chunkDelay = () => firstChunk ? 60 : 120;
    const heartbeatDelay = 180;
    const capacity = () => (firstChunk ? 16 : 60) - chunkBuffer.length;
    const due = pending => pending >= capacity()
      || (pending + chunkBuffer.length > 0 && performance.now() - lastEmit >= chunkDelay());
    const heartbeatDue = () => !chunkBuffer.length && performance.now() - lastEmit >= heartbeatDelay;
    function emitChunk(reportedDirs = scannedDirs) {
      checkRoot();
      clearTimeout(progressTimer);
      const emittedItems = chunkBuffer;
      chunkBuffer = [];
      if (emittedItems.length) firstChunk = false;
      lastEmit = performance.now();
      lastReportedDirs = Math.max(lastReportedDirs, reportedDirs);
      try {
        Promise.resolve(options.onChunk({
          listId: options.listId ?? null, path: directory, items: emittedItems, totalCount: items.length,
          scannedDirs: reportedDirs, recursive: true, unsupportedOnly, maxFiles, done: false,
        })).catch(() => {});
      } catch { /* Progress is best effort. */ }
      checkRoot();
    }
    // Keep reporting verified results while the next directory is waiting on I/O.
    function reportProgress(final = false) {
      if (!streaming || (!chunkBuffer.length && scannedDirs <= lastReportedDirs)) return;
      const delay = (chunkBuffer.length ? chunkDelay() : heartbeatDelay) - (performance.now() - lastEmit);
      if (delay <= 0 || capacity() <= 0 || (final && chunkBuffer.length)) {
        emitChunk();
      } else if (!final) {
        clearTimeout(progressTimer);
        progressTimer = setTimeout(() => {
          try { reportProgress(); } catch { /* The scan propagates cancellation and root changes. */ }
        }, Math.ceil(delay)).unref();
      }
    }
    for (const { folder, relativeDir, depth } of folders) {
      checkRoot();
      reportProgress();
      const remainingFiles = maxFiles - items.length;
      const remainingDirs = depth === maxDepth ? 0 : maxDirs - folders.length;
      const folderNumber = scannedDirs + 1;
      const collect = (files, completed = false) => {
        // Count the folder once, starting with its first verified batch or completion.
        if (completed || files.length) scannedDirs = folderNumber;
        for (const file of files) {
          const item = { ...file, relativeDir };
          items.push(item);
          if (streaming) chunkBuffer.push(item);
        }
      };
      let result;
      try {
        // list() just authorized the starting path. Reauthorize every queued child.
        if (relativeDir && await this.authorize(folder) !== folder) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
        checkRoot();
        result = await scanFolder(this.root, folder, fileMode, remainingFiles, remainingDirs, checkRoot,
          streaming ? {
            due,
            heartbeatDue,
            flushBuffered() { if (chunkBuffer.length && performance.now() - lastEmit >= chunkDelay()) emitChunk(); },
            heartbeat() { emitChunk(folderNumber); },
            publish(files) { collect(files); emitChunk(); },
          } : null);
      } catch (error) {
        checkRoot();
        if (!relativeDir) throw error;
        skippedDirsCount++;
        continue;
      } finally {
        clearTimeout(progressTimer);
      }
      checkRoot();
      collect(result.items, true);
      if (result.fileLimit) {
        limitReason = 'fileLimit';
        break;
      }
      if (result.skippedDirs) limitReason ??= depth === maxDepth ? 'depthLimit' : 'dirLimit';
      for (const name of result.children) {
        folders.push({ folder: path.join(folder, name), relativeDir: relativeDir ? `${relativeDir}/${name}` : name, depth: depth + 1 });
      }
    }
    checkRoot();
    reportProgress(true);
    const collator = listCollator(options.locale);
    items.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.relativeDir, b.relativeDir));
    return { path: directory, items, recursive: true, truncated: limitReason !== null, limitReason,
      scannedDirs, skippedDirsCount, maxFiles, unsupportedOnly };
  }
}

module.exports = { Library, within, listCollator, IMAGE_EXTS, DOCUMENT_EXTS, VIDEO_EXTS, TEXT_EXTS, ARCHIVE_EXTS,
  BRUSH_EXTS, ASEPRITE_EXTS, FONT_EXTS, AUDIO_EXTS, EBOOK_EXTS, TEXTURE_EXTS, GAME_ASSET_EXTS,
  SUBCULTURE_EXTS, MODEL3D_EXTS, SUPPORTED, isTextFile };
