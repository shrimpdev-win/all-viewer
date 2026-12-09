const path = require('node:path');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const sharp = require('sharp');
const { t } = require('./i18n.cjs');
const { readPreviewFile } = require('./subculture-preview.cjs');

const MiB = 1024 * 1024;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');

function safeName(name) {
  return name.length > 0 && name.length <= 4096 && !/[\x00-\x1f\x7f:\\]/.test(name)
    && !name.startsWith('/') && !name.split('/').some(part => !part || part === '..' || part === '.');
}

function tarField(bytes) {
  const end = bytes.indexOf(0);
  return bytes.toString('utf8', 0, end < 0 ? bytes.length : end);
}

function octal(field) {
  const value = tarField(field).trim();
  if (!/^[0-7]+$/.test(value)) throw new Error(t("잘못된 파일 구조입니다."));
  return parseInt(value, 8);
}

function readAssets(bytes) {
  const assets = new Map();
  for (let offset = 0, count = 0; offset + 512 <= bytes.length;) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    if (++count > 10000) throw new Error(t("Unity 패키지의 항목 수가 제한을 넘습니다."));
    let sum = 8 * 32;
    for (let i = 0; i < 512; i++) if (i < 148 || i >= 156) sum += header[i];
    const length = octal(header.subarray(124, 136));
    if (octal(header.subarray(148, 156)) !== sum || length > bytes.length - offset - 512)
      throw new Error(t("잘못된 파일 구조입니다."));
    const start = offset + 512;
    offset = start + Math.ceil(length / 512) * 512;
    if (offset > bytes.length) throw new Error(t("잘못된 파일 구조입니다."));
    if (header[156] !== 0 && header[156] !== 48) continue;
    const prefix = tarField(header.subarray(345, 500));
    const name = ((prefix ? prefix + '/' : '') + tarField(header.subarray(0, 100))).replace(/^\.\//, '');
    if (!safeName(name)) continue;
    const [guid, key, extra] = name.split('/');
    if (extra !== undefined || !['pathname', 'asset', 'preview.png'].includes(key)) continue;
    if (!assets.has(guid)) assets.set(guid, Object.create(null));
    const item = assets.get(guid);
    if (key === 'pathname') {
      const pathname = length <= 4096 ? bytes.toString('utf8', start, start + length).replace(/\r?\n$/, '') : '';
      item.pathname = safeName(pathname) ? pathname : null;
    } else if (length > 0 && length <= 16 * MiB) {
      if (!item[key]) {
        item[key] = bytes.subarray(start, start + length);
        if (key === 'preview.png') item.previewOffset = start;
      }
    }
  }
  return [...assets.values()].filter(asset => asset.pathname);
}

function category(name) {
  const ext = path.posix.extname(name).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.tga', '.psd', '.dds', '.exr', '.bmp', '.tif', '.tiff'].includes(ext)) return t("이미지");
  if (['.fbx', '.obj', '.blend', '.dae', '.glb', '.gltf'].includes(ext)) return t("모델");
  if (['.cs', '.js', '.dll'].includes(ext)) return t("스크립트");
  if (ext === '.prefab') return t("프리팹");
  if (ext === '.mat') return t("머티리얼");
  return t("기타");
}

async function unityPackagePreview(filePath) {
  const input = await readPreviewFile(filePath, 64 * MiB);
  let tar;
  try {
    tar = await promisify(zlib.gunzip)(input, { maxOutputLength: 128 * MiB });
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) {
      throw new Error(t('압축을 푼 크기가 미리보기 제한을 넘습니다.'));
    }
    throw error;
  }
  const assets = readAssets(tar);
  if (!assets.length) return null;
  const stats = new Map();
  for (const asset of assets) {
    const label = category(asset.pathname);
    stats.set(label, (stats.get(label) || 0) + 1);
  }
  const gallery = [], included = new Set();
  let attempted = 0;
  for (const key of ['preview.png', 'asset']) {
    const candidates = key === 'preview.png'
      ? assets.filter(asset => asset[key]).sort((a, b) => a.previewOffset - b.previewOffset) : assets;
    for (const asset of candidates) {
      if (gallery.length >= 12 || attempted >= 48) break;
      const bytes = asset[key];
      if (!bytes || included.has(asset) || !(bytes.subarray(0, 8).equals(png) || bytes.subarray(0, 3).equals(jpeg))) continue;
      attempted++;
      try {
        const image = await sharp(bytes, { limitInputPixels: 16 * MiB }).resize(384, 384, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        gallery.push({ label: path.posix.basename(asset.pathname), dataUrl: 'data:image/png;base64,' + image.toString('base64') });
        included.add(asset);
      } catch { /* A corrupt image does not invalidate the package file list. */ }
    }
  }
  return {
    kind: 'asset', subtype: 'unitypackage', title: path.basename(filePath),
    subtitle: t("에셋 {0}개", assets.length), thumbnailDataUrl: gallery[0]?.dataUrl || null, gallery,
    sections: [{ heading: t("파일 목록"), items: assets.slice(0, 200).map(item => item.pathname) }],
    meta: [...stats].map(([label, value]) => ({ label, value: String(value) })), source: t("Unity 에셋 패키지"),
    ...(assets.length > 200 && { note: t("전체 {0}개 중 처음 200개를 표시합니다.", assets.length) }),
  };
}

module.exports = { unityPackagePreview };
