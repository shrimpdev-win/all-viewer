const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { parentPort } = require('node:worker_threads');
const { path7z } = require('7zip-bin-full');
const { SUPPORTED, ARCHIVE_EXTS, isTextFile, within, listCollator } = require('./library.cjs');
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_LIST_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 20000;
const MAX_DISPLAY_ENTRIES = 500;
const listingCache = new Map();
const MAX_CACHED_LISTINGS = 24;
const MAX_CACHE_BYTES = 12 * 1024 * 1024;
let listingBytes = 0;

function runArchive(args, maxBytes, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const child = spawn(path7z, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let length = 0, errorText = '', failure, settled = false;
    if (child.pid) parentPort?.postMessage({ type: 'archive-process', pid: child.pid, running: true });
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid) parentPort?.postMessage({ type: 'archive-process', pid: child.pid, running: false });
      if (err) reject(err); else resolve(value);
    };
    const fail = message => { failure ||= new Error(message); try { child.kill(); } catch { /* Already exited. */ } };
    const timer = setTimeout(() => fail(t("압축 파일을 읽는 시간이 초과되었습니다.")), Math.max(100, timeout));
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > maxBytes) fail(t("압축 내부 파일이 미리보기 크기 제한을 넘습니다."));
      else if (!failure) chunks.push(chunk);
    });
    child.stderr.on('data', chunk => { if (errorText.length < 65536) errorText += chunk.toString('utf8'); });
    child.on('error', error => {
      failure ||= new Error(error.code === 'ENOENT' ? t("압축 미리보기 엔진을 찾을 수 없습니다.") : t("압축 파일을 읽지 못했습니다."));
      finish(failure);
    });
    child.on('close', code => {
      if (failure) finish(failure);
      else if (code !== 0) finish(new Error(/password|encrypted/i.test(errorText) ? t("암호로 보호된 압축 파일은 미리볼 수 없습니다.") : t("압축 파일이 손상되었거나 지원하지 않는 압축 방식입니다.")));
      else finish(null, Buffer.concat(chunks, length));
    });
  });
}

function parseEntries(listing) {
  const records = listing.trim().split(/\r?\n\r?\n/).filter(Boolean);
  if (records.length > MAX_ENTRIES) throw new Error(t("압축 내부 항목이 너무 많습니다. 최대 20,000개까지 확인합니다."));
  return records.map(record => {
    const values = Object.create(null);
    for (const line of record.split(/\r?\n/)) {
      const split = line.indexOf(' = ');
      if (split >= 0) values[line.slice(0, split)] = line.slice(split + 3);
    }
    const name = values.Path || '', normalized = name.replace(/\\/g, '/'), parts = normalized.split('/');
    const safe = normalized && !/^[\/]|[\u0000-\u001f\u007f:]/.test(normalized) && !parts.some(part => part === '..' || part.startsWith('.') || part === '__MACOSX');
    const linked = Boolean(values['Symbolic Link'] || values['Hard Link']) || /^l/i.test(values.Mode || '') || /(?:^|\s)l[rwxst-]{9}/i.test(values.Attributes || '');
    const directory = values.Folder === '+' || /^d/i.test(values.Mode || '') || /^[RHS.]{0,4}D|(?:^|\s)d[rwxst-]{9}/i.test(values.Attributes || '') || normalized.endsWith('/');
    const size = /^\d+$/.test(values.Size || '') ? Number(values.Size) : -1;
    return { name, displayName: normalized, ext: path.posix.extname(normalized).slice(1).toLowerCase(), size, encrypted: values.Encrypted === '+', safe: Boolean(safe && !linked && !directory && Number.isSafeInteger(size) && size >= 0) };
  }).filter(entry => entry.safe && !['thumbs.db', 'desktop.ini'].includes(path.posix.basename(entry.displayName).toLowerCase()));
}

async function listedEntries(filePath, tarWrapper, temporary) {
  const stat = await fs.stat(filePath);
  const key = `${filePath}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const cached = listingCache.get(key);
  if (cached) {
    listingCache.delete(key);
    listingCache.set(key, cached);
    return cached.entries;
  }
  const listing = await runArchive(['l', '-slt', '-ba', '-sccUTF-8', '-p-', '--', filePath], MAX_LIST_BYTES);
  const listingText = listing.toString('utf8');
  const entries = parseEntries(listingText);
  // Raw BZip2/XZ streams have no member name (and BZip2 has no size field).
  // Infer the payload name from the outer filename and bound stdout instead.
  if (!entries.length && /\.(?:gz|bz2|xz|tgz|tbz2?|txz)$/i.test(filePath) && !/^Path = /m.test(listingText)) {
    const displayName = tarWrapper ? path.basename(filePath).replace(/\.(?:tar\.)?(?:gz|bz2|xz|tgz|tbz2?|txz)$/i, '.tar') : path.basename(filePath, path.extname(filePath));
    const size = listingText.match(/^Size = (\d+)\r?$/m);
    const parsedSize = size ? Number(size[1]) : null;
    entries.push({ name: null, displayName, ext: path.extname(displayName).slice(1).toLowerCase(), size: Number.isSafeInteger(parsedSize) ? parsedSize : null });
  }
  // Sliced names can pin the entire listing string. Temporary TAR paths are never reused.
  const size = listingText.length * 2 + entries.length * 192 + key.length * 2;
  if (!temporary && size <= MAX_CACHE_BYTES && !listingCache.has(key)) {
    listingCache.set(key, { entries, size });
    listingBytes += size;
    while (listingCache.size > MAX_CACHED_LISTINGS || listingBytes > MAX_CACHE_BYTES) {
      const oldest = listingCache.keys().next().value;
      listingBytes -= listingCache.get(oldest).size;
      listingCache.delete(oldest);
    }
  }
  return entries;
}

function withArchiveContext(result, entry, format, { entries = [entry], index = 0, count = entries.length } = {}) {
  const member = result.archiveEntry ? `${entry} / ${result.archiveEntry}` : entry;
  const source = t("{0} 압축 내부 · {1}{2}", format, entry, result.source ? ` · ${result.source}` : '');
  if (result.archiveEntryCount > 0) return { ...result, archiveEntry: member, source };
  return { ...result, archiveEntry: member, archiveFormat: format,
    archiveEntries: entries.slice(0, MAX_DISPLAY_ENTRIES), archiveEntryIndex: index, archiveEntryCount: count,
    source };
}

function invalidIndex() {
  return { kind: 'unavailable', reason: t("압축 항목 번호가 범위를 벗어났습니다.") };
}

async function readArchive(filePath, options = {}, createPreview, requestedIndex) {
  let directory, context, candidates;
  const tarWrapper = /\.(?:tgz|tbz2?|txz|tar\.(?:gz|bz2|xz))$/i.test(filePath);
  const selectedIndex = tarWrapper && requestedIndex !== undefined ? 0 : requestedIndex;
  const format = path.extname(filePath).slice(1).toUpperCase();
  function withPage(result, index) {
    return withArchiveContext(result, candidates[index].displayName, format, { ...context, index });
  }
  function unavailable(reason) {
    const result = { kind: 'unavailable', reason };
    return context && (selectedIndex !== undefined || candidates.length > 16)
      ? withPage(result, selectedIndex ?? 0) : result;
  }
  try {
    const deadline = Date.now() + 22000;
    const entries = await listedEntries(filePath, tarWrapper, options.archiveDepth > 0);
    const locale = options.locale || options.systemLocale || 'ko';
    const collator = listCollator(locale);
    candidates = entries.filter(entry => (SUPPORTED.has(entry.ext) && !ARCHIVE_EXTS.has(entry.ext)) || isTextFile(entry.displayName) || (tarWrapper && entries.length === 1))
      .sort((a, b) => collator.compare(a.displayName, b.displayName) || a.displayName.localeCompare(b.displayName, locale));
    if (selectedIndex !== undefined && selectedIndex >= candidates.length) return invalidIndex();
    if (!candidates.length) return { kind: 'unavailable', reason: t("압축 내부에 미리보기 가능한 파일이 없습니다.") };
    context = { entries: candidates.slice(0, MAX_DISPLAY_ENTRIES).map(item => item.displayName), count: candidates.length };
    directory = await fs.mkdtemp(path.join(os.tmpdir(), `all-viewer-archive-${process.pid}-`));
    parentPort?.postMessage({ type: 'archive-directory', path: directory, active: true });
    let lastReason = '', processed = 0;
    const end = selectedIndex === undefined ? Math.min(candidates.length, 16) : selectedIndex + 1;
    for (let index = selectedIndex ?? 0; index < end; index++) {
      const entry = candidates[index];
      if (entry.encrypted) { lastReason = t("암호로 보호된 내부 파일은 미리볼 수 없습니다."); continue; }
      if (entry.size > MAX_ENTRY_BYTES || processed + entry.size > 128 * 1024 * 1024) { lastReason = t("압축 내부 파일이 64MB 미리보기 제한을 넘습니다."); continue; }
      if (Date.now() >= deadline) { lastReason = t("압축 파일을 읽는 시간이 초과되었습니다."); break; }
      let temporary;
      try {
        const bytes = await runArchive(['x', '-so', '-y', '-spd', '-ssc', '-r-', '-sccUTF-8', '-p-', ...(entry.name ? [`-i!${entry.name}`] : []), '--', filePath], MAX_ENTRY_BYTES, Math.min(8000, deadline - Date.now()));
        if (entry.size !== null && bytes.length !== entry.size) throw new Error(t("압축 내부 파일의 크기가 올바르지 않습니다."));
        processed += bytes.length;
        // Never extract archive paths to disk: write just this member's bytes to
        // our own flat filename, excluding traversal, links and alternate streams.
        const extension = tarWrapper ? 'tar' : entry.displayName.toLowerCase().endsWith('.model3.json') ? 'model3.json' : entry.ext || 'txt';
        temporary = path.join(directory, `preview.${extension}`);
        if (!within(directory, temporary)) throw new Error(t("내부 파일 경로를 읽을 수 없습니다."));
        await fs.writeFile(temporary, bytes);
        const memberOptions = { ...options, native: false, root: directory, archiveDepth: (options.archiveDepth || 0) + 1 };
        delete memberOptions.archiveEntryIndex;
        const result = tarWrapper && requestedIndex !== undefined && memberOptions.archiveDepth <= 1
          ? await readArchive(temporary, memberOptions, createPreview, requestedIndex)
          : await createPreview(temporary, memberOptions);
        if (tarWrapper && result.kind === 'unavailable' && !result.archiveEntryCount) return result;
        if (result.kind !== 'unavailable' || requestedIndex !== undefined || result.archiveEntryCount) return withPage(result, index);
        lastReason = result.reason;
      } catch (error) { lastReason = error.message; }
      finally { if (temporary) await fs.rm(temporary, { force: true }).catch(() => {}); }
    }
    return unavailable(lastReason || t("압축 내부에서 미리보기를 만들 수 있는 파일을 찾지 못했습니다."));
  } catch (error) { return unavailable(error.message); }
  finally {
    if (directory) {
      const temporaryRoot = path.resolve(os.tmpdir()), target = path.resolve(directory);
      if (within(temporaryRoot, target) && path.basename(target).startsWith('all-viewer-archive-')) {
        await fs.rm(target, { recursive: true, force: true, maxRetries: 3 }).then(() => {
          parentPort?.postMessage({ type: 'archive-directory', path: target, active: false });
        }).catch(() => {});
      }
    }
  }
}

function archivePreview(filePath, options, createPreview) {
  return readArchive(filePath, options, createPreview);
}

async function archiveEntryPreview(filePath, entryIndex, options, createPreview) {
  if (!Number.isSafeInteger(entryIndex) || entryIndex < 0) return invalidIndex();
  return readArchive(filePath, options, createPreview, entryIndex);
}

module.exports = { archivePreview, archiveEntryPreview, withArchiveContext, parseEntries, MAX_ENTRY_BYTES };
