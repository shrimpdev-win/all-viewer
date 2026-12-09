const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { parentPort } = require('node:worker_threads');
const sharp = require('sharp');
const MAX_PIXELS = 32 * 1024 * 1024;
const MAX_COMPOSITE_FILE = 256 * 1024 * 1024;

function checkPixels(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_PIXELS) throw new Error(t("이미지 해상도가 처리 범위를 넘습니다."));
}

async function readAt(handle, offset, length, fileSize) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > fileSize) throw new Error(t("잘못된 파일 구조입니다."));
  const data = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const result = await handle.read(data, read, length - read, offset + read);
    if (!result.bytesRead) throw new Error(t("파일을 끝까지 읽지 못했습니다."));
    read += result.bytesRead;
  }
  return data;
}

let psdCanvasInitialized = false;

function encodeStill(input, fullResolution, thumbnail) {
  if (!fullResolution) {
    const size = thumbnail ? 360 : 1400;
    input.resize(size, size, { fit: 'inside', withoutEnlargement: true });
  }
  const output = thumbnail && !fullResolution ? input.webp({ quality: 82 }) : input.png();
  return output.toBuffer({ resolveWithObject: true });
}

async function rawResult(pixels, source, { fullResolution = false, thumbnail = false } = {}) {
  checkPixels(pixels.width, pixels.height);
  const data = Buffer.isBuffer(pixels.data) ? pixels.data : Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
  const input = sharp(data, { raw: { width: pixels.width, height: pixels.height, channels: pixels.channels || 4 } });
  const { data: encoded, info } = await encodeStill(input, fullResolution, thumbnail);
  return { kind: 'image', dataUrl: `data:image/${info.format};base64,${encoded.toString('base64')}`, source,
    width: info.width, height: info.height, originalWidth: pixels.width, originalHeight: pixels.height, fullResolution };
}

async function psdPreview(filePath, imageResult, options = {}) {
  const file = await fs.open(filePath, 'r');
  let header, fileSize, thumbnail = null, thumbnailBgr = false;
  try {
    fileSize = (await file.stat()).size;
    header = await readAt(file, 0, 26, fileSize);
    if (header.toString('ascii', 0, 4) !== '8BPS' || ![1, 2].includes(header.readUInt16BE(4))) throw new Error(t("PSD/PSB 파일 헤더를 읽을 수 없습니다."));
    try {
      const colorLength = (await readAt(file, 26, 4, fileSize)).readUInt32BE(0);
      const resourcesStart = 30 + colorLength;
      const resourcesLength = (await readAt(file, resourcesStart, 4, fileSize)).readUInt32BE(0);
      if (resourcesLength <= 32 * 1024 * 1024) {
        const resources = await readAt(file, resourcesStart + 4, resourcesLength, fileSize);
        let offset = 0;
        while (offset + 12 <= resources.length) {
          if (!['8BIM', '8B64'].includes(resources.toString('ascii', offset, offset + 4))) break;
          const id = resources.readUInt16BE(offset + 4), nameSize = resources[offset + 6] + 1;
          const sizeOffset = offset + 6 + nameSize + (nameSize % 2);
          if (sizeOffset + 4 > resources.length) break;
          const size = resources.readUInt32BE(sizeOffset), start = sizeOffset + 4;
          if (start + size > resources.length) break;
          if ([1033, 1036].includes(id) && size >= 28) {
            const thumb = resources.subarray(start, start + size);
            if (thumb.readUInt32BE(0) === 1) {
              // Keep the small resource only as a fallback; prefer 1036 (RGB) over 1033 (BGR).
              if (!thumbnail || id === 1036) { thumbnail = Buffer.from(thumb.subarray(28)); thumbnailBgr = id === 1033; }
            }
          }
          offset = start + size + (size % 2);
        }
      }
    } catch { /* Optional thumbnail resources. */ }
  } finally { await file.close(); }
  try {
    if (fileSize > MAX_COMPOSITE_FILE) throw new Error(t("합성 이미지를 직접 읽을 수 있는 256MB 범위를 넘는 PSD/PSB입니다."));
    const height = header.readUInt32BE(14), width = header.readUInt32BE(18);
    checkPixels(width, height);
    const psd = require('ag-psd');
    if (!psdCanvasInitialized) {
      psd.initializeCanvas(() => { throw new Error('Canvas is not used for PSD previews'); }, (w, h) => { checkPixels(w, h); return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; });
      psdCanvasInitialized = true;
    }
    const document = psd.readPsd(await fs.readFile(filePath), { useImageData: true, skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true, throwForMissingFeatures: false });
    if (document.imageResources?.versionInfo?.hasRealMergedData === false) throw new Error(t("PSD/PSB에 호환용 합성 이미지가 저장되어 있지 않습니다."));
    const pixels = document.imageData;
    if (!pixels) throw new Error(t("PSD/PSB에 저장된 합성 이미지가 없습니다."));
    if (pixels.data instanceof Uint16Array || pixels.data instanceof Float32Array) {
      const scale = pixels.data instanceof Uint16Array ? 255 / 65535 : 255;
      const converted = new Uint8ClampedArray(pixels.data.length);
      for (let i = 0; i < converted.length; i++) converted[i] = pixels.data[i] * scale;
      pixels.data = converted;
    }
    return await rawResult(pixels, t("PSD/PSB 합성 이미지 · 저장된 전체 캔버스"), options);
  } catch (error) {
    if (thumbnail) {
      const label = t("PSD/PSB 내장 썸네일 · 합성 이미지를 읽을 수 없어 작은 저장 이미지를 확대 표시");
      let result;
      if (thumbnailBgr) {
        const { data, info } = await sharp(thumbnail, { limitInputPixels: MAX_PIXELS }).raw().toBuffer({ resolveWithObject: true });
        if (info.channels >= 3) {
          for (let i = 0; i < data.length; i += info.channels) { const r = data[i]; data[i] = data[i + 2]; data[i + 2] = r; }
        }
        result = await rawResult({ width: info.width, height: info.height, channels: info.channels, data }, label, options);
      } else result = await imageResult(thumbnail, label, options);
      const width = header.readUInt32BE(18), height = header.readUInt32BE(14);
      const dimensionLimit = header.readUInt16BE(4) === 1 ? 30000 : 300000;
      const validCanvas = width > 0 && height > 0 && width <= dimensionLimit && height <= dimensionLimit;
      return { ...result, fullResolution: false, originalWidth: validCanvas ? width : undefined, originalHeight: validCanvas ? height : undefined };
    }
    throw error;
  }
}

async function clipPreview(filePath, imageResult) {
  const file = await fs.open(filePath, 'r');
  let database;
  try {
    const fileSize = (await file.stat()).size;
    const header = await readAt(file, 0, 24, fileSize);
    if (header.toString('ascii', 0, 8) !== 'CSFCHUNK') throw new Error(t("지원하는 CLIP/LIP 컨테이너가 아닙니다."));
    let offset = 24;
    for (let chunks = 0; chunks < 100000 && offset + 16 <= fileSize; chunks++) {
      const chunk = await readAt(file, offset, 16, fileSize);
      const lengthBig = chunk.readBigUInt64BE(8);
      if (lengthBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(t("잘못된 CLIP 청크 길이입니다."));
      const length = Number(lengthBig);
      if (offset + 16 + length > fileSize) throw new Error(t("CLIP 파일 일부가 누락되었습니다."));
      if (chunk.toString('ascii', 0, 8) === 'CHNKSQLi') {
        if (length > 128 * 1024 * 1024) throw new Error(t("CLIP 미리보기 데이터베이스가 128MB를 넘습니다."));
        database = await readAt(file, offset + 16, length, fileSize); break;
      }
      offset += 16 + length;
    }
  } finally { await file.close(); }
  if (!database || database.toString('ascii', 0, 16) !== 'SQLite format 3\0') throw new Error(t("CLIP 캔버스 미리보기 데이터베이스가 없습니다."));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), `folder-preview-clip-${process.pid}-`));
  parentPort?.postMessage({ type: 'archive-directory', path: directory, active: true });
  let connection;
  try {
    const databasePath = path.join(directory, 'preview.sqlite');
    await fs.writeFile(databasePath, database);
    const { DatabaseSync } = require('node:sqlite');
    connection = new DatabaseSync(databasePath, { readOnly: true, allowExtension: false, enableDoubleQuotedStringLiterals: false });
    connection.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    const table = connection.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='CanvasPreview'").get();
    if (!table) throw new Error(t("CLIP 파일에 CanvasPreview가 없습니다."));
    const previews = connection.prepare('SELECT ImageData FROM CanvasPreview WHERE length(ImageData) BETWEEN 8 AND 33554432 ORDER BY length(ImageData) DESC LIMIT 4').all();
    for (const row of previews) {
      try { return await imageResult(row.ImageData, t("CLIP STUDIO 저장된 캔버스 미리보기")); } catch { /* Try another canvas preview. */ }
    }
    throw new Error(t("CLIP 파일에서 읽을 수 있는 캔버스 미리보기를 찾지 못했습니다."));
  } finally {
    try { connection?.close(); }
    finally {
      await fs.rm(directory, { recursive: true, force: true });
      parentPort?.postMessage({ type: 'archive-directory', path: directory, active: false });
    }
  }
}

async function heicPreview(buffer, options = {}) {
  const images = await require('heic-decode').all({ buffer });
  try {
    if (!images.length) throw new Error(t("HEIC/HEIF 이미지가 없습니다."));
    checkPixels(images[0].width, images[0].height);
    return await rawResult(await images[0].decode(), t("HEIC/HEIF 이미지"), options);
  } finally { images.dispose?.(); }
}

module.exports = { psdPreview, clipPreview, heicPreview, rawResult, encodeStill, checkPixels, MAX_COMPOSITE_FILE };
