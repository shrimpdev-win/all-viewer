const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { parentPort } = require('node:worker_threads');
const sharp = require('sharp');
const { inflateRawSync, crc32 } = require('node:zlib');
const CFB = require('cfb');
const { IMAGE_EXTS, VIDEO_EXTS, ARCHIVE_EXTS, BRUSH_EXTS, ASEPRITE_EXTS, FONT_EXTS, AUDIO_EXTS,
  EBOOK_EXTS, TEXTURE_EXTS, GAME_ASSET_EXTS, SUBCULTURE_EXTS, MODEL3D_EXTS, isTextFile, within } = require('./library.cjs');
const { textPreview, legacyText } = require('./text-preview.cjs');
const { tdtsPreview } = require('./tdts-preview.cjs');
const { archivePreview } = require('./archive-preview.cjs');
const { videoPreview, runPreviewCommand, trackWorkerChild } = require('./video-preview.cjs');
const { purPreview } = require('./pur-preview.cjs');
const { psdPreview, clipPreview, heicPreview, checkPixels, rawResult, encodeStill } = require('./design-preview.cjs');
const { dibPixels, iconPreview, tgaPixels } = require('./raster-preview.cjs');
const { sutPreview, procreatePreview, brushsetPreview, abrPreview, mdpPreview, saiPreview, affinityPreview } = require('./brush-preview.cjs');
const { asepritePreview } = require('./aseprite-preview.cjs');
const { xdtsPreview } = require('./xdts-preview.cjs');
const { fontPreview } = require('./font-preview.cjs');
const { audioPreview } = require('./audio-preview.cjs');
const { epubPreview } = require('./epub-preview.cjs');
const { unityPackagePreview } = require('./unity-preview.cjs');
const { unrealAssetPreview } = require('./unreal-preview.cjs');
const { texturePreview } = require('./texture-preview.cjs');
const { live2dPreview, spinePreview, readPreviewFile } = require('./subculture-preview.cjs');
const { blendPreview, model3dPreview } = require('./model3d-preview.cjs');
const MAX_FILE = 64 * 1024 * 1024;
const MAX_STREAM_PDF = 128 * 1024 * 1024;
const PDF_MAGIC = Buffer.from('%PDF-');
const MAX_PIXELS = 32 * 1024 * 1024;
sharp.cache({ memory: 16, files: 0, items: 32 });

function invalidZip() { return new Error(t("압축 파일이 손상되었거나 지원하지 않는 압축 방식입니다.")); }
function zipLimit() { return new Error(t("압축을 푼 크기가 미리보기 제한을 넘습니다.")); }

function zipDirectory(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > bytes.length || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) throw invalidZip();
  const locator = end - 20;
  if (locator >= 0 && bytes.readUInt32LE(locator) === 0x07064b50) {
    const record = Number(bytes.readBigUInt64LE(locator + 8));
    if (record + 56 > locator || bytes.readUInt32LE(record) !== 0x06064b50 ||
        bytes.readBigUInt64LE(record + 4) !== BigInt(locator - record - 12) ||
        bytes.readUInt32LE(locator + 4) !== 0 || bytes.readUInt32LE(locator + 16) !== 1 ||
        bytes.readBigUInt64LE(record + 16) !== 0n) throw invalidZip();
    const count = Number(bytes.readBigUInt64LE(record + 32));
    const start = Number(bytes.readBigUInt64LE(record + 48));
    if (start > record || bytes.readBigUInt64LE(record + 40) !== BigInt(record - start) ||
        count > (record - start) / 46 || BigInt(count) !== bytes.readBigUInt64LE(record + 24)) throw invalidZip();
    return { start, end: record, count };
  }
  const count = bytes.readUInt16LE(end + 10);
  const start = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt32LE(end + 4) || count !== bytes.readUInt16LE(end + 8) ||
      start + bytes.readUInt32LE(end + 12) !== end) throw invalidZip();
  return { start, end, count };
}

function memberSizes(bytes, cursor, extraStart, extraEnd) {
  const values = [bytes.readUInt32LE(cursor + 24), bytes.readUInt32LE(cursor + 20), bytes.readUInt32LE(cursor + 42)];
  if (!values.includes(0xffffffff)) return values;
  for (let pos = extraStart; pos + 4 <= extraEnd;) {
    const id = bytes.readUInt16LE(pos);
    const next = pos + 4 + bytes.readUInt16LE(pos + 2);
    if (next > extraEnd) throw invalidZip();
    if (id === 1) {
      let field = pos + 4;
      return values.map(value => {
        if (value !== 0xffffffff) return value;
        if (field + 8 > next) throw invalidZip();
        const size = Number(bytes.readBigUInt64LE(field));
        field += 8;
        return size;
      });
    }
    pos = next;
  }
  throw invalidZip();
}

function zipName(bytes, flags) {
  if ((flags & 0x0800) || !bytes.some(byte => byte >= 0x80)) return bytes.toString('utf8');
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return legacyText(bytes, false).text; }
}

function zipEntries(buffer, wanted = () => true, { onlyWanted = false } = {}) {
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  // A binary ZIP comment can contain another EOCD signature. Prefer a
  // complete comment, allowing a few trailing bytes from the writer.
  const tail = bytes.subarray(-(22 + 0xffff));
  const tailStart = bytes.length - tail.length;
  let footer = -1, archiveEnd = -1;
  for (let pos = tail.length - 22; pos >= 0; pos--) {
    pos = tail.lastIndexOf('PK\x05\x06', pos);
    if (pos < 0) break;
    const end = tailStart + pos + 22 + tail.readUInt16LE(pos + 20);
    const nonempty = tail.readUInt16LE(pos + 10) !== 0;
    if (end > bytes.length || end < archiveEnd || (end === archiveEnd && !nonempty)) continue;
    footer = tailStart + pos;
    archiveEnd = end;
    if (nonempty && end === bytes.length) break;
  }
  if (footer < 0) throw invalidZip();
  const locator = footer - 20;
  const zip64 = locator >= 0 && bytes.readUInt32LE(locator) === 0x07064b50;
  let record = footer;
  let directoryEnd = bytes.readUInt32LE(footer + 16) + bytes.readUInt32LE(footer + 12);
  if (zip64) {
    record = Number(bytes.readBigUInt64LE(locator + 8));
    if (record + 56 > locator || bytes.readUInt32LE(record) !== 0x06064b50) throw invalidZip();
    directoryEnd = Number(bytes.readBigUInt64LE(record + 48) + bytes.readBigUInt64LE(record + 40));
  }
  if (directoryEnd > record) throw invalidZip();
  const padding = bytes.subarray(directoryEnd, record);
  if (padding.includes('PK\x06\x06') || padding.includes('PK\x06\x07')) throw invalidZip();

  // Keep the strict directory checks, including all ZIP64 cross-checks.
  // Compact only the trailer on a private copy. Member offsets never change.
  let archive = bytes.subarray(0, archiveEnd);
  if (padding.length || archive.subarray(footer + 22).includes('PK\x05\x06')) {
    archive = Buffer.concat([bytes.subarray(0, directoryEnd), bytes.subarray(record, footer + 22)]);
    archive.writeUInt16LE(0, archive.length - 2);
    if (zip64) archive.writeBigUInt64LE(BigInt(directoryEnd), locator - padding.length + 8);
  }
  const { start: directory, end, count } = zipDirectory(archive);
  const entries = Object.create(null);
  let cursor = directory;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw invalidZip();
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraStart = cursor + 46 + nameLength;
    const extraEnd = extraStart + bytes.readUInt16LE(cursor + 30);
    const next = extraEnd + bytes.readUInt16LE(cursor + 32);
    if (next > end) throw invalidZip();
    const [expected, size, local] = memberSizes(bytes, cursor, extraStart, extraEnd);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    if (local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 26) !== nameLength ||
        bytes.readUInt16LE(local + 8) !== method || (method !== 0 && method !== 8)) throw invalidZip();
    // Compression hints, descriptor and UTF-8 flags may differ between headers.
    const localFlags = bytes.readUInt16LE(local + 6);
    if ((localFlags | flags) & 1) throw invalidZip();
    const name = bytes.subarray(cursor + 46, extraStart);
    const start = local + 30 + nameLength + bytes.readUInt16LE(local + 28);
    if (start + size > directory || !name.equals(bytes.subarray(local + 30, local + 30 + nameLength))) throw invalidZip();
    let key;
    try { key = zipName(name, flags); }
    catch { key = name.toString('utf8'); }
    const keep = wanted(key);
    if (keep || !onlyWanted) {
      const limit = Math.min(32 * 1024 * 1024, 128 * 1024 * 1024 - total);
      if (expected > limit || (!method && size > limit)) throw zipLimit();
      const checksum = bytes.readUInt32LE(cursor + 16);
      if (!((localFlags | flags) & 8)) {
        const packed = bytes.readUInt32LE(local + 18), unpacked = bytes.readUInt32LE(local + 22);
        if (bytes.readUInt32LE(local + 14) !== checksum || (packed !== 0xffffffff && packed !== size) ||
            (unpacked !== 0xffffffff && unpacked !== expected)) throw invalidZip();
      }
      let data = bytes.subarray(start, start + size);
      if (method === 8) {
        let inflated;
        try { inflated = inflateRawSync(data, { maxOutputLength: Math.max(1, expected), info: true }); }
        catch (error) { throw error.code === 'ERR_BUFFER_TOO_LARGE' ? zipLimit() : invalidZip(); }
        if (inflated.engine.bytesWritten !== size) throw invalidZip();
        data = inflated.buffer;
      }
      if (data.length !== expected || crc32(data) !== checksum) throw invalidZip();
      total += data.length;
      if (keep) entries[key] = data;
    }
    cursor = next;
  }
  if (cursor !== end) throw invalidZip();
  return entries;
}

async function pngResult(input, source, originalWidth, originalHeight, fullResolution, thumbnail = false) {
  checkPixels(originalWidth, originalHeight);
  const { data, info } = await encodeStill(input, fullResolution, thumbnail);
  return { kind: 'image', dataUrl: `data:image/${info.format};base64,${data.toString('base64')}`, source,
    width: info.width, height: info.height, originalWidth, originalHeight, fullResolution };
}

async function imageResult(bytes, source, { fullResolution = false, thumbnail = false, streamOriginal = false } = {}) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Buffer.from(bytes);
  if (buffer.length >= 54 && buffer.toString('ascii', 0, 2) === 'BM') {
    return rawResult(dibPixels(buffer.subarray(14), { pixelOffset: buffer.readUInt32LE(10) - 14 }), source, { fullResolution, thumbnail });
  }
  const input = sharp(buffer, { limitInputPixels: MAX_PIXELS });
  const metadata = await input.metadata();
  // Keep the encoded animation: flattening or re-encoding loses frame timing,
  // disposal, transparency and loop settings. Chromium decodes it in every view.
  let frames = ['gif', 'webp'].includes(metadata.format) ? metadata.pages || 1 : 1;
  if (metadata.format === 'png') {
    for (let offset = 8; offset + 12 <= buffer.length;) {
      const length = buffer.readUInt32BE(offset);
      if (length > buffer.length - offset - 12) break;
      const type = buffer.toString('ascii', offset + 4, offset + 8);
      if (type === 'acTL' && length === 8) { frames = buffer.readUInt32BE(offset + 8); break; }
      if (type === 'IDAT' || type === 'IEND') break;
      offset += length + 12;
    }
  }
  const sourceHeight = metadata.pageHeight || metadata.height;
  const rotated = metadata.orientation >= 5;
  const originalWidth = rotated ? sourceHeight : metadata.width;
  const originalHeight = rotated ? metadata.width : sourceHeight;
  if (frames > 1) {
    const height = metadata.pageHeight || metadata.height;
    if (!metadata.width || !height || metadata.width * height > MAX_PIXELS) throw new Error(t("이미지 크기가 미리보기 제한을 넘습니다."));
    const format = metadata.format === 'png' ? 'APNG' : metadata.format.toUpperCase();
    const payload = streamOriginal ? { streamMedia: true } : { dataUrl: `data:image/${metadata.format};base64,${buffer.toString('base64')}` };
    return { kind: 'image', ...payload, source: t("{0} · {1} 애니메이션 재생", source, format), width: originalWidth, height: originalHeight, originalWidth, originalHeight, fullResolution, animated: true, frames };
  }
  return pngResult(input.rotate(), source, originalWidth, originalHeight, fullResolution, thumbnail);
}

async function embeddedZipPreview(buffer, renderImage = imageResult) {
  const entries = zipEntries(buffer, name => /(?:^|\/)(?:prvimage|thumbnail|preview|mergedimage)[^/]*\.(png|jpe?g|bmp|webp|tiff?)$/i.test(name), { onlyWanted: true });
  const sorted = Object.entries(entries).sort(([a], [b]) => Number(/thumbnail/i.test(a)) - Number(/thumbnail/i.test(b)));
  for (const [name, bytes] of sorted) {
    try { return await renderImage(bytes, t("내장 미리보기 · {0}", name)); } catch { /* Try the next valid preview. */ }
  }
  return null;
}

async function hwpPreview(buffer, renderImage = imageResult) {
  const container = CFB.read(buffer, { type: 'buffer' });
  const image = CFB.find(container, 'PrvImage');
  if (image?.content?.length) {
    try { return await renderImage(image.content, t("HWP 내장 미리보기")); } catch { /* Text remains useful for identification. */ }
  }
  const text = CFB.find(container, 'PrvText');
  if (text?.content?.length) {
    const content = Buffer.from(text.content).toString('utf16le').replace(/\0/g, '').trim().slice(0, 10000);
    if (content) return { kind: 'text', text: content, source: t("HWP 미리보기 텍스트 · 원본 배치와 다를 수 있음") };
  }
  return null;
}

async function workbookPreview(buffer) {
  return require('./xlsx-preview.cjs').workbookPreview(buffer, zipEntries);
}

async function epsPreview(buffer, renderImage = imageResult, renderRaw = rawResult) {
  if (buffer.length >= 30 && buffer.readUInt32LE(0) === 0xc6d3d0c5) {
    const start = buffer.readUInt32LE(20), length = buffer.readUInt32LE(24);
    if (length && start >= 30 && start + length <= buffer.length) {
      try { return await renderImage(buffer.subarray(start, start + length), t("EPS 내장 TIFF 미리보기")); } catch { /* Try EPSI or XMP below. */ }
    }
  }
  const text = buffer.toString('latin1');
  const xmp = text.match(/<(?:\w+:)?image>([A-Za-z0-9+/=\r\n\t &#xX;]{100,4000000})<\/(?:\w+:)?image>/);
  if (xmp) {
    try { return await renderImage(Buffer.from(xmp[1].replace(/&#x?[0-9a-f]+;|\s/gi, ''), 'base64'), t("내장 XMP 미리보기")); } catch { /* Not every image node is a thumbnail. */ }
  }
  const match = text.match(/%%BeginPreview:\s*(\d+)\s+(\d+)\s+(\d+)\s+\d+\s*\r?\n([\s\S]{1,8000000}?)%%EndPreview/);
  if (!match) return null;
  const width = +match[1], height = +match[2], depth = +match[3];
  if (!width || !height || width * height > 4e6 || ![1, 8].includes(depth)) return null;
  const bytes = Buffer.from(match[4].replace(/[^0-9a-f]/gi, ''), 'hex');
  const stride = Math.ceil(width * depth / 8);
  if (bytes.length < stride * height) return null;
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels[y * width + x] = depth === 8 ? 255 - bytes[y * stride + x] : ((bytes[y * stride + (x >> 3)] >> (7 - (x % 8))) & 1) ? 0 : 255;
  }
  return renderRaw({ width, height, channels: 1, data: pixels }, t("EPS 내장 EPSI 미리보기"));
}

const shellArgs = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
  '-File', path.join(__dirname, 'shell-thumbnail.ps1')];
const MAX_THUMBNAIL_LINE = 8 * 1024 * 1024;
let shellBatch, shellQueue = Promise.resolve(), legacyShell = false;

function startShellBatch() {
  const child = spawn('powershell.exe', [...shellArgs, '-Batch'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const batch = { child, pending: null, idle: null, ready: false };
  trackWorkerChild(child.pid, true);
  shellBatch = batch;
  let diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-4096); });
  function stop(unexpected = false) {
    if (batch.stopped) return;
    batch.stopped = true;
    if (shellBatch === batch) shellBatch = null;
    clearTimeout(batch.idle);
    child.kill('SIGKILL');
    trackWorkerChild(child.pid, false);
    const error = new Error('Shell thumbnail helper stopped');
    if (unexpected === true) error.code = 'SHELL_HELPER_EXIT';
    batch.pending?.finish(error);
    process.off('exit', stop);
    parentPort?.off('close', stop);
  }
  batch.stop = stop;
  process.once('exit', stop);
  parentPort?.once('close', stop);
  child.on('error', () => stop(true));
  child.stdin.on('error', () => stop(true));
  child.on('close', () => {
    if (/NamedParameterNotFound|MissingMandatoryParameter/.test(diagnostic)) legacyShell = true;
    stop(true);
  });
  child.stdout.on('data', chunk => {
    const request = batch.pending;
    if (!request || (request.length += chunk.length) > MAX_THUMBNAIL_LINE) return stop();
    const end = chunk.indexOf(10);
    if (end >= 0 && end !== chunk.length - 1) return stop();
    request.chunks.push(chunk);
    if (end >= 0) request.finish(null, Buffer.concat(request.chunks, request.length).toString('ascii').trimEnd());
  });
  // An idle helper must not keep an otherwise finished Node process or worker alive.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.unref();
  return batch;
}

async function shellThumbnail(filePath, signal) {
  signal?.throwIfAborted();
  for (let attempt = 0; attempt < 2 && !legacyShell && !/[\r\n]/.test(filePath); attempt++) {
    const batch = shellBatch || startShellBatch();
    clearTimeout(batch.idle);
    try {
      return await new Promise((resolve, reject) => {
        // The first response includes PowerShell startup and Add-Type compilation.
        const timer = setTimeout(batch.stop, batch.ready ? 12000 : 24000);
        signal?.addEventListener('abort', batch.stop, { once: true });
        batch.pending = { chunks: [], length: 0, finish(error, value) {
          batch.pending = null;
          clearTimeout(timer);
          signal?.removeEventListener('abort', batch.stop);
          if (error) reject(error);
          else {
            batch.ready = true;
            batch.idle = setTimeout(batch.stop, 30000).unref();
            resolve(value);
          }
        } };
        batch.child.stdin.write(filePath + '\n', 'utf8');
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (!legacyShell && (attempt === 1 || error.code !== 'SHELL_HELPER_EXIT')) throw error;
    }
  }
  const { stdout } = await runPreviewCommand('powershell.exe', [...shellArgs, '-LiteralFile', filePath],
    { signal, maxBuffer: MAX_THUMBNAIL_LINE });
  return stdout.trim();
}

async function windowsPreview(filePath, renderImage = imageResult, signal, shellThumbnailFn) {
  if (process.platform !== 'win32') return null;
  if (typeof shellThumbnailFn === 'function') {
    try {
      const encoded = await shellThumbnailFn(filePath, signal);
      if (encoded) return await renderImage(Buffer.from(encoded, 'base64'), t("Windows 썸네일"));
    } catch { signal?.throwIfAborted(); }
    return null;
  }
  const request = shellQueue.then(() => shellThumbnail(filePath, signal));
  shellQueue = request.then(() => {}, () => {});
  try {
    const encoded = await request;
    if (encoded) return await renderImage(Buffer.from(encoded, 'base64'), t("Windows 썸네일"));
  } catch { signal?.throwIfAborted(); }
  return null;
}

async function ghostscriptPreview(filePath, executable, renderImage = imageResult, signal) {
  if (!executable) return null;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), `folder-preview-${process.pid}-`));
  parentPort?.postMessage({ type: 'archive-directory', path: directory, active: true });
  const output = path.join(directory, 'preview.png');
  try {
    await runPreviewCommand(executable, ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-dFirstPage=1', '-dLastPage=1', '-sDEVICE=pngalpha', '-dEPSFitPage', '-dFIXEDMEDIA', '-dDEVICEWIDTHPOINTS=720', '-dDEVICEHEIGHTPOINTS=720', '-r96', `-sOutputFile=${output}`, '-f', filePath], { signal, maxBuffer: 1024 * 1024 });
    return await renderImage(await fs.readFile(output), t("Ghostscript 미리보기"));
  } catch { signal?.throwIfAborted(); return null; }
  finally {
    await fs.rm(directory, { recursive: true, force: true });
    parentPort?.postMessage({ type: 'archive-directory', path: directory, active: false });
  }
}

async function sidecarPreview(filePath, root, renderImage, cacheDependencies) {
  const extLength = path.extname(filePath).length;
  const stem = extLength ? filePath.slice(0, -extLength) : filePath;
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const candidate = stem + ext;
    try {
      const resolved = await fs.realpath(candidate);
      if (!within(root, resolved) || path.relative(candidate, resolved) !== '') continue;
      if (cacheDependencies) {
        const stat = await fs.stat(resolved);
        cacheDependencies.set(candidate, { path: resolved, size: stat.size, modified: stat.mtimeMs });
      }
      const bytes = await readPreviewFile(candidate, MAX_FILE);
      if (path.relative(resolved, await fs.realpath(candidate)) !== '') continue;
      return await renderImage(bytes, t("같은 이름의 이미지 파일"));
    } catch (error) {
      // A higher-priority sibling can appear after a lower-priority match was cached.
      if (error.code === 'ENOENT') cacheDependencies?.set(candidate, { path: candidate, missing: true });
    }
  }
  return null;
}

async function readHeader(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(1024);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

async function createPreview(filePath, { ghostscript = null, native = true, root = path.dirname(filePath), skipFlaRender = false, skipSwfRender = false, archiveDepth = 0, fullResolution = false, thumbnail = false, hasMediaProtocol = false, preferSheet = false, includeAudio = true, signal, locale, cacheDependencies, shellThumbnail: shellThumbnailFn } = {}) {
  signal?.throwIfAborted();
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) return { kind: 'unavailable', reason: t("파일을 선택해 주세요.") };
  const ext = path.extname(filePath).slice(1).toLowerCase();
  let result = null, extractionFailed = false, failureReason = '';
  if (ARCHIVE_EXTS.has(ext)) {
    if (archiveDepth > 1) return { kind: 'unavailable', reason: t("중첩 압축 파일은 미리보기를 지원하지 않습니다.") };
    return archivePreview(filePath, { ghostscript, native, root, skipFlaRender, skipSwfRender, archiveDepth, fullResolution, thumbnail, preferSheet, includeAudio, signal, locale }, createPreview);
  }
  const model3 = filePath.toLowerCase().endsWith('.model3.json');
  if (!model3 && isTextFile(filePath) && !VIDEO_EXTS.has(ext)) {
    try { return await textPreview(filePath, { root, archiveDepth, locale, cacheDependencies }); }
    catch (error) { return { kind: 'unavailable', reason: error.message }; }
  }
  const imageOptions = { fullResolution, thumbnail };
  const companionOptions = { root, archiveDepth, cacheDependencies };
  const renderImage = (bytes, source) => imageResult(bytes, source, imageOptions);
  const renderRaw = (pixels, source) => rawResult(pixels, source, imageOptions);
  let oversized = false;
  async function decode() {
    if (model3 || ['moc3', 'cmo3', 'can3'].includes(ext)) return live2dPreview(filePath, companionOptions, renderImage);
    if (SUBCULTURE_EXTS.has(ext)) return spinePreview(filePath, companionOptions);
    if (ext === 'sut') return sutPreview(filePath, renderImage);
    if (AUDIO_EXTS.has(ext)) return audioPreview(filePath, ext, { includeAudio, signal });
    if (ext === 'unitypackage') return unityPackagePreview(filePath);
    if (GAME_ASSET_EXTS.has(ext)) return unrealAssetPreview(filePath, renderImage, renderRaw);
    if (TEXTURE_EXTS.has(ext)) return texturePreview(filePath, renderRaw);
    if (ext === 'blend') return blendPreview(filePath, renderImage, renderRaw);
    if (MODEL3D_EXTS.has(ext)) return model3dPreview(filePath, { ...companionOptions, hasMediaProtocol });
    if (ext === 'ts') {
      const header = await readHeader(filePath);
      const transportStream = (header.length >= 376 && header[0] === 0x47 && header[188] === 0x47) ||
        (header.length >= 388 && header[4] === 0x47 && header[196] === 0x47);
      if (!transportStream && !header.includes(0)) return textPreview(filePath, { locale });
    }
    if (VIDEO_EXTS.has(ext)) return await videoPreview(filePath, renderImage, { signal });
    if (['psd', 'psb'].includes(ext)) return await psdPreview(filePath, renderImage, imageOptions);
    if (['clip', 'lip'].includes(ext)) return await clipPreview(filePath, renderImage);
    if (ext === 'pur') return await purPreview(filePath, renderImage);
    if (hasMediaProtocol === true && !archiveDepth && (ext === 'pdf' || ext === 'ai')) {
      const header = await readHeader(filePath);
      if (header.includes(PDF_MAGIC)) {
        if (stat.size > MAX_STREAM_PDF) return { kind: 'unavailable', reason: t("PDF 미리보기는 128MB까지 지원합니다.") };
        return { kind: 'pdf', streamMedia: true, source: ext === 'ai' ? t("AI PDF 호환 미리보기 · 첫 페이지") : t("PDF 첫 페이지") };
      }
      if (ext === 'pdf') return { kind: 'unavailable', reason: t("PDF 파일 헤더를 찾을 수 없습니다.") };
    }
    if (stat.size > MAX_FILE) { oversized = true; return null; }
    const bytes = await readPreviewFile(filePath, MAX_FILE);
    if (ext === 'procreate') return procreatePreview(bytes, renderImage);
    if (ext === 'brushset') return brushsetPreview(bytes, renderImage);
    if (ext === 'abr') return abrPreview(bytes, renderImage);
    if (ext === 'mdp') return mdpPreview(bytes, renderImage);
    if (ext === 'sai' || ext === 'sai2') return saiPreview(bytes, ext, renderImage);
    if (BRUSH_EXTS.has(ext)) return affinityPreview(bytes, ext, renderImage);
    if (ASEPRITE_EXTS.has(ext)) {
      // Skip the Aseprite viewer's pixel-art enlargement for single-frame grid images.
      if (thumbnail && !fullResolution && bytes.length >= 8 && bytes.readUInt16LE(6) === 1) {
        const result = await asepritePreview(bytes, renderImage, { fullResolution: true });
        if (result?.kind === 'image') result.fullResolution = false;
        return result;
      }
      return asepritePreview(bytes, renderImage, imageOptions);
    }
    if (ext === 'xdts') return xdtsPreview(bytes);
    if (EBOOK_EXTS.has(ext)) return epubPreview(bytes);
    if (FONT_EXTS.has(ext)) return fontPreview(bytes, ext, path.basename(filePath));
    const view = () => new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (ext === 'swf' && !skipSwfRender) {
      if (bytes.length < 12 || !['FWS', 'CWS', 'ZWS'].includes(bytes.toString('ascii', 0, 3)) || bytes.readUInt32LE(4) > 128 * 1024 * 1024) throw new Error(t("SWF 형식 또는 압축 해제 크기를 확인해 주세요."));
      return { kind: 'swf', bytes: view() };
    }
    if (['heic', 'heif'].includes(ext)) return await heicPreview(bytes, imageOptions);
    if (['ico', 'cur'].includes(ext)) return await iconPreview(bytes, renderImage, renderRaw);
    if (ext === 'tga') return await renderRaw(tgaPixels(bytes), t("TGA 이미지"));
    if (ext === 'dib') return await renderRaw(dibPixels(bytes), t("DIB 이미지"));
    if (IMAGE_EXTS.has(ext)) {
      const streamOriginal = hasMediaProtocol && !archiveDepth && ['gif', 'webp', 'png', 'apng'].includes(ext);
      return imageResult(bytes, ext === 'gif' ? t("GIF 미리보기") : t("이미지 미리보기"), { ...imageOptions, streamOriginal });
    }
    if (ext === 'pdf' || (ext === 'ai' && bytes.subarray(0, 1024).includes(PDF_MAGIC))) {
      return { kind: 'pdf', bytes: view(), source: ext === 'ai' ? t("AI PDF 호환 미리보기 · 첫 페이지") : t("PDF 첫 페이지") };
    }
    let result;
    if (ext === 'tdts') result = tdtsPreview(bytes);
    if (ext === 'hwp') result = await hwpPreview(bytes, renderImage);
    if (ext === 'xlsx' && preferSheet) return workbookPreview(bytes);
    if (['xlsx', 'fla', 'hwpx', 'kra', 'ora'].includes(ext) && bytes[0] === 0x50 && bytes[1] === 0x4b) result = await embeddedZipPreview(bytes, renderImage);
    if (ext === 'xlsx' && result?.kind === 'image') result.hasSheets = true;
    if (!result && ext === 'fla' && !skipFlaRender) {
      const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
      const ole = bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
      if (zip) zipEntries(bytes, () => false);
      if (zip || ole) return { kind: 'fla', bytes: view(), legacy: ole };
    }
    if (!result && ext === 'xlsx') result = await workbookPreview(bytes);
    if (!result && ['eps', 'ai'].includes(ext)) result = await epsPreview(bytes, renderImage, renderRaw);
    if (!result && ext === 'hwpx') {
      const entries = zipEntries(bytes, name => /(?:^|\/)PrvText\.txt$/i.test(name), { onlyWanted: true });
      const content = Object.values(entries)[0];
      if (content) result = { kind: 'text', text: Buffer.from(content).toString('utf8').slice(0, 10000), source: t("HWPX 미리보기 텍스트") };
    }
    return result;
  }
  try { result = await decode(); } catch (error) { extractionFailed = true; failureReason = error.message; }
  signal?.throwIfAborted();
  const unavailableResult = result?.kind === 'unavailable' ? result : null;
  if (result && !unavailableResult) return result;
  result = null;
  if (native) result = await windowsPreview(filePath, renderImage, signal, shellThumbnailFn);
  if (!result && ['eps', 'ai'].includes(ext)) result = await ghostscriptPreview(filePath, ghostscript, renderImage, signal);
  if (!result && !archiveDepth) result = await sidecarPreview(filePath, root, renderImage, cacheDependencies);
  if (result || unavailableResult) return result || unavailableResult;
  const reasons = {
    tdts: t("TDTS 타임시트를 읽을 수 없습니다. 파일에 유효한 타임라인이 있는지 확인해 주세요."),
    pur: failureReason || t("PUR 장면 미리보기가 없습니다. PureRef에서 장면 썸네일을 포함해 다시 저장하거나 같은 이름의 PNG를 추가해 주세요."),
    fla: t("FLA 장면을 읽지 못했고 사용할 수 있는 썸네일도 없습니다. 구형 파일이나 일부 효과는 지원되지 않을 수 있습니다."),
    swf: t("SWF 장면을 읽지 못했습니다. 외부 파일이 필요하거나 일부 Flash 기능은 지원되지 않을 수 있습니다."),
    psd: failureReason || t("PSD에 저장된 합성 이미지나 썸네일을 읽지 못했습니다."),
    psb: failureReason || t("PSB에 저장된 합성 이미지나 썸네일을 읽지 못했습니다."),
    clip: failureReason || t("CLIP STUDIO 파일에 저장된 캔버스 미리보기를 읽지 못했습니다."),
    lip: failureReason || t("이 구형 CLIP STUDIO 파일의 캔버스 미리보기를 읽지 못했습니다."),
    ai: t("PDF 호환 정보나 내장 미리보기가 없습니다. Illustrator에서 PDF 호환 옵션으로 저장하거나 같은 이름의 PNG를 추가해 주세요."),
    eps: ghostscript ? t("미리보기를 생성하지 못했습니다. 손상·암호화 여부 또는 사용된 글꼴을 확인해 주세요.") : t("내장 미리보기가 없습니다. Ghostscript를 설치하고 앱을 다시 실행하거나 같은 이름의 PNG를 추가해 주세요."),
    hwp: t("읽을 수 있는 내장 미리보기 이미지·텍스트가 없습니다. 한글에서 미리보기를 포함해 다시 저장하거나 같은 이름의 PNG를 추가해 주세요."),
    hwpx: t("문서 안에 미리보기 이미지·텍스트가 없습니다. 같은 이름의 PNG를 추가하면 표시됩니다."),
    xlsx: t("시트 정보를 읽지 못했습니다. 암호화되었거나 손상된 파일일 수 있습니다."),
  };
  const reason = oversized ? t("이 형식은 64MB까지 직접 읽을 수 있으며 Windows 썸네일도 찾지 못했습니다.")
    : creatorReason(model3 ? 'model3' : ext, failureReason) || (Object.hasOwn(reasons, ext) && reasons[ext])
      || (VIDEO_EXTS.has(ext) && failureReason) || (extractionFailed ? t("이미지를 읽지 못했습니다. 파일 형식이나 손상 여부를 확인해 주세요.") : t("이 형식은 내용 미리보기를 지원하지 않습니다."));
  return { kind: 'unavailable', reason };
}

function creatorReason(ext, failureReason) {
  if (ext === 'uasset' || ext === 'umap') return t("저장된 썸네일이 없습니다. 언리얼 에디터에서 저장된 원본(Uncooked) 에셋만 미리볼 수 있습니다.");
  if (['atlas', 'spine', 'skel'].includes(ext)) return t("Spine 버전이나 텍스처를 찾지 못했습니다. 내보낸 아틀라스와 텍스처를 함께 두세요.");
  if (ext === 'can3' || ext === 'cmo3') return t("Live2D 편집 파일에 읽을 수 있는 내장 PNG가 없습니다.");
  if (ext === 'model3' || ext === 'moc3') return t("Live2D 모델 정보를 읽을 수 없습니다.");
  if (['brushset', 'sut', 'abr'].includes(ext)) return t("{0} 파일에서 지원하는 브러시 썸네일이나 샘플을 찾지 못했습니다.", ext.toUpperCase());
  if (BRUSH_EXTS.has(ext) || ext === 'blend') return t("{0} 파일에 읽을 수 있는 내장 미리보기가 없습니다.", ext.toUpperCase());
  if (ext === 'xdts') return t("{0} 타임시트에서 유효한 타임라인을 찾지 못했습니다.", 'XDTS');
  if (AUDIO_EXTS.has(ext) || FONT_EXTS.has(ext) || ASEPRITE_EXTS.has(ext) || EBOOK_EXTS.has(ext) ||
    TEXTURE_EXTS.has(ext) || MODEL3D_EXTS.has(ext) || GAME_ASSET_EXTS.has(ext)) {
    return failureReason || t("{0} 파일의 데이터를 읽을 수 없습니다.", ext.toUpperCase());
  }
  return '';
}

module.exports = { createPreview, zipEntries, epsPreview, hwpPreview, imageResult, MAX_FILE };
