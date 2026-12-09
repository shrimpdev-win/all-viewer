const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { IMAGE_EXTS } = require('./library.cjs');
const MAX_PIXELS = 32 * 1024 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;

async function fullImage(bytes, source) {
  const { data, info } = await sharp(bytes, { limitInputPixels: MAX_PIXELS, page: 0, pages: 1 }).rotate().png().toBuffer({ resolveWithObject: true });
  if (data.length > MAX_BYTES) throw new Error(t("변환할 이미지가 64MB를 넘습니다."));
  return { kind: 'image', dataUrl: `data:image/png;base64,${data.toString('base64')}`, width: info.width, height: info.height, source };
}

async function prepareImageExport(filePath, createPreview) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    if ((await fs.stat(filePath)).size > MAX_BYTES) throw new Error(t("이미지 변환은 원본 파일 64MB까지 지원합니다."));
    try {
      const result = await fullImage(await fs.readFile(filePath), t("원본 이미지 · 첫 프레임/첫 페이지"));
      return { ...result, exportScope: 'original', note: t("원본 해상도로 저장합니다. 움직이는 이미지는 첫 프레임, 여러 페이지 이미지는 첫 페이지를 저장합니다.") };
    } catch (error) {
      // These formats use custom decoders; other failures must not silently shrink the original.
      if (!['heic', 'heif', 'ico', 'cur', 'tga', 'dib', 'bmp'].includes(ext)) throw error;
    }
  }
  if (ext === 'pur') {
    try { return { ...await require('./pur-preview.cjs').purPreview(filePath, fullImage), exportScope: 'preview' }; }
    catch { /* Preserve the same Windows/companion fallback as the viewer. */ }
  }
  return { ...await createPreview(filePath), exportScope: 'preview' };
}

async function encodeImage(dataUrl, format) {
  if (!['png', 'jpg'].includes(format)) throw new Error(t("PNG 또는 JPG 형식을 선택해 주세요."));
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_BYTES * 4 / 3) + 64 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) throw new Error(t("저장할 PNG 이미지 데이터가 올바르지 않습니다."));
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  if (bytes.length > MAX_BYTES || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error(t("저장할 이미지가 올바르지 않습니다."));
  const input = sharp(bytes, { limitInputPixels: MAX_PIXELS });
  const output = format === 'jpg' ? input.flatten({ background: '#ffffff' }).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }) : input.png();
  const { data, info } = await output.toBuffer({ resolveWithObject: true });
  return { bytes: data, width: info.width, height: info.height };
}

async function readTarget(destination) {
  try {
    return await fs.lstat(destination, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function targetIdentity(stat) {
  return stat && { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: Number(stat.mtimeNs) / 1e6 };
}

async function statTarget(destination) {
  return targetIdentity(await readTarget(destination));
}

async function writeExport(source, destination, bytes, expectedTarget) {
  if (expectedTarget === undefined) expectedTarget = await statTarget(destination);
  const original = await fs.realpath(source), sourceStat = await fs.stat(original, { bigint: true });
  const destinationDir = path.dirname(destination);
  const parent = await fs.realpath(destinationDir);
  const parentStat = await fs.stat(parent, { bigint: true });
  const output = path.join(parent, path.basename(destination));
  const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
  async function checkOutput() {
    if (key(original) === key(output)) throw new Error(t("원본 파일은 덮어쓸 수 없습니다. 다른 이름으로 저장해 주세요."));
    const target = await readTarget(output);
    if (target) {
      if (target.isSymbolicLink()) throw new Error(t("연결 파일 대신 새 파일 이름을 선택해 주세요."));
      if (!target.isFile() || sameFile(target, sourceStat)) throw new Error(t("원본 파일 또는 폴더를 덮어쓸 수 없습니다. 다른 이름을 선택해 주세요."));
    }
    const current = targetIdentity(target);
    if (current?.dev !== expectedTarget?.dev || current?.ino !== expectedTarget?.ino ||
        current?.size !== expectedTarget?.size || current?.mtimeMs !== expectedTarget?.mtimeMs) {
      throw new Error(t("저장 대상 파일이 다른 프로그램에 의해 변경되었습니다. 다시 저장해 주세요."));
    }
  }
  await checkOutput();
  const temporary = path.join(parent, `.all-viewer-${randomUUID()}.tmp`);
  const file = await fs.open(temporary, 'wx');
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    }
    finally { await file.close(); }
    if (key(await fs.realpath(source)) !== key(original) || !sameFile(await fs.stat(source, { bigint: true }), sourceStat) ||
        key(await fs.realpath(destinationDir)) !== key(parent) || !sameFile(await fs.stat(parent, { bigint: true }), parentStat)) {
      throw new Error(t("저장하는 동안 원본 파일 또는 대상 폴더가 변경되었습니다."));
    }
    await checkOutput();
    await fs.rename(temporary, output);
  } catch (error) {
    await fs.unlink(temporary).catch(cleanupError => { if (cleanupError.code !== 'ENOENT') throw cleanupError; });
    throw error;
  }
  return output;
}

module.exports = { prepareImageExport, encodeImage, statTarget, writeExport };
