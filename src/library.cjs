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
function listCollator(locale) {
  if (typeof locale === 'string' && locale !== 'system') {
    try { return new Intl.Collator(locale, sortOptions); } catch { /* Invalid locale. */ }
  }
  return koreanCollator;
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

async function scanFolder(root, folder, supportedOnly, remainingFiles, remainingDirs, checkRoot) {
  const identity = await directoryIdentity(root, folder);
  const verifyFolder = async () => {
    const current = await directoryIdentity(root, folder);
    checkRoot();
    if (identity.dev !== current.dev || identity.ino !== current.ino) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
  };
  const children = [], items = [], batch = [];
  let skippedDirs = false;
  async function readBatch() {
    checkRoot();
    const files = await Promise.all(batch.map(entry => readItem(folder, entry, true).catch(() => null)));
    items.push(...files.filter(Boolean));
    batch.length = 0;
    checkRoot();
  }
  const handle = await fs.opendir(folder);
  try {
    await verifyFolder();
    let entry;
    while (items.length <= remainingFiles && (entry = await handle.read())) {
      checkRoot();
      if (!visibleEntry(entry)) continue;
      if (entry.isDirectory()) {
        if (children.length < remainingDirs) children.push(entry.name);
        else skippedDirs = true;
      } else if (!supportedOnly || SUPPORTED.has(path.extname(entry.name).slice(1).toLowerCase()) || isTextFile(entry.name)) {
        batch.push(entry);
        if (batch.length === 32) await readBatch();
      }
    }
    if (batch.length) await readBatch();
    // Commit this folder's names and metadata only if the path still denotes the directory we scanned.
    await verifyFolder();
    return { children, items, skippedDirs };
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
    if (this.root !== root) this.rootVersion++;
    this.root = root;
    return { path: root, name: path.basename(root) || root, ...(stat.isFile() ? { selectPath: resolved } : {}) };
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
    const items = [], batch = [];
    let skippedEntriesCount = 0;
    const readBatch = async () => {
      const results = await Promise.allSettled(batch.map(entry => readItem(directory, entry)));
      for (const result of results) {
        if (result.status === 'rejected') skippedEntriesCount++;
        else if (result.value && (!directoriesOnly || result.value.isDirectory)) items.push(result.value);
      }
      batch.length = 0;
    };
    for await (const entry of await fs.opendir(directory)) {
      checkRoot();
      if (!visibleEntry(entry) || (directoriesOnly && !entry.isDirectory())) continue;
      batch.push(entry);
      if (batch.length >= Math.min(32, limit + 1 - items.length)) await readBatch();
      if (items.length > limit) break;
    }
    if (batch.length) await readBatch();
    checkRoot();
    const truncated = items.length > limit;
    if (truncated) items.length = limit;
    const collator = listCollator(options?.locale);
    items.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || collator.compare(a.name, b.name));
    return { path: directory, items, skippedEntriesCount, truncated, limitReason: truncated ? 'files' : null };
  }

  async #listRecursive(directory, options, checkRoot) {
    const maxFiles = Number.isInteger(options.maxFiles) && options.maxFiles > 0 ? Math.min(options.maxFiles, 5000) : 5000;
    const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? Math.min(options.maxDepth, 32) : 32;
    const maxDirs = Number.isInteger(options.maxDirs) && options.maxDirs > 0 ? Math.min(options.maxDirs, 2000) : 2000;
    const folders = [{ folder: directory, relativeDir: '', depth: 0 }];
    const items = [];
    let limitReason = null, scannedDirs = 0, skippedDirsCount = 0;
    for (const { folder, relativeDir, depth } of folders) {
      checkRoot();
      const remainingFiles = maxFiles - items.length;
      const remainingDirs = depth === maxDepth ? 0 : maxDirs - folders.length;
      let result;
      try {
        // A queued directory may have been replaced by a link since its parent was read.
        if (await this.authorize(folder) !== folder) throw new Error(t("기준 폴더 밖으로 연결된 경로는 열 수 없습니다."));
        checkRoot();
        result = await scanFolder(this.root, folder, options.supportedOnly === true, remainingFiles, remainingDirs, checkRoot);
      } catch (error) {
        checkRoot();
        if (!relativeDir) throw error;
        skippedDirsCount++;
        continue;
      }
      checkRoot();
      scannedDirs++;
      for (const item of result.items.slice(0, remainingFiles)) {
        items.push({ ...item, relativeDir });
      }
      if (result.items.length > remainingFiles) {
        limitReason = 'fileLimit';
        break;
      }
      if (result.skippedDirs) limitReason ??= depth === maxDepth ? 'depthLimit' : 'dirLimit';
      for (const name of result.children) {
        folders.push({ folder: path.join(folder, name), relativeDir: relativeDir ? `${relativeDir}/${name}` : name, depth: depth + 1 });
      }
    }
    checkRoot();
    const collator = listCollator(options.locale);
    items.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.relativeDir, b.relativeDir));
    return { path: directory, items, recursive: true, truncated: limitReason !== null, limitReason, scannedDirs, skippedDirsCount };
  }
}

module.exports = { Library, within, IMAGE_EXTS, DOCUMENT_EXTS, VIDEO_EXTS, TEXT_EXTS, ARCHIVE_EXTS,
  BRUSH_EXTS, ASEPRITE_EXTS, FONT_EXTS, AUDIO_EXTS, EBOOK_EXTS, TEXTURE_EXTS, GAME_ASSET_EXTS,
  SUBCULTURE_EXTS, MODEL3D_EXTS, SUPPORTED, isTextFile };
