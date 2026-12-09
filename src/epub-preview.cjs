const path = require('node:path').posix;
const { inflateRawSync, crc32 } = require('node:zlib');
const { unzipSync } = require('fflate');
const { SaxesParser } = require('saxes');
const sharp = require('sharp');
const { t } = require('./i18n.cjs');

const MiB = 1024 * 1024;
const MAX_XML = 2 * MiB;
const MAX_TOC_ENTRIES = 200;
const MAX_COVER = 16 * MiB;
const imageName = /\.(?:png|jpe?g|webp|gif)$/i;

function unsafePath(name) {
  return !name || name.startsWith('/') || /[\\:\x00-\x1f]/.test(name);
}

function resolveReference(base, href, currentDocument) {
  if (typeof href !== 'string' || !href || href.length > 2048) return null;
  if (href.startsWith('#')) return currentDocument || null;
  let name;
  try { name = decodeURIComponent(href.split(/[?#]/, 1)[0]); } catch { return null; }
  if (unsafePath(name)) return null;
  const resolved = path.join(base, name);
  return resolved === '..' || resolved.startsWith('../') ? null : resolved;
}

function openPreviewZip(input) {
  const invalid = () => new Error(t("압축 파일이 손상되었거나 지원하지 않는 압축 방식입니다."));
  if (!(input instanceof Uint8Array) || input.length < 22 || input.length > 64 * MiB) throw invalid();
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]), bytes.length - 22);
  if (end < 0 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length ||
      bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) throw invalid();
  const directory = bytes.readUInt32LE(end + 16);
  const directoryEnd = directory + bytes.readUInt32LE(end + 12);
  if (directoryEnd > end || bytes.readUInt16LE(end + 10) > 8192) throw invalid();
  const entries = new Map();
  let cursor = directory;
  let expanded = 0;
  let compressed = 0;
  unzipSync(bytes, { filter(entry) {
    const { name, originalSize, size, compression } = entry;
    if (cursor + 46 > directoryEnd || bytes.readUInt32LE(cursor) !== 0x02014b50 ||
        entries.size >= 8192 || name.length > 2048 || unsafePath(name) ||
        name.split('/').includes('..') || entries.has(name)) throw invalid();
    expanded += originalSize;
    compressed += size;
    if (!Number.isSafeInteger(originalSize) || originalSize < 0 || originalSize > 32 * MiB ||
        expanded > 128 * MiB || !Number.isSafeInteger(size) || size < 0 || compressed > bytes.length ||
        (compression === 0 && size !== originalSize)) {
      throw new Error(t("압축을 푼 크기가 미리보기 제한을 넘습니다."));
    }
    const nameSize = bytes.readUInt16LE(cursor + 28);
    const next = cursor + 46 + nameSize + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
    const local = bytes.readUInt32LE(cursor + 42);
    if (next > directoryEnd || local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50 ||
        bytes.readUInt16LE(local + 26) !== nameSize || bytes.readUInt16LE(local + 8) !== compression ||
        bytes.readUInt16LE(local + 6) !== bytes.readUInt16LE(cursor + 8)) throw invalid();
    const start = local + 30 + nameSize + bytes.readUInt16LE(local + 28);
    if (start + size > directory ||
        !bytes.subarray(local + 30, local + 30 + nameSize).equals(bytes.subarray(cursor + 46, cursor + 46 + nameSize))) throw invalid();
    entries.set(name, { start, size, originalSize, compression, flags: bytes.readUInt16LE(cursor + 8), crc: bytes.readUInt32LE(cursor + 16) });
    cursor = next;
    return false;
  } });
  if (cursor !== directoryEnd || entries.size !== bytes.readUInt16LE(end + 10)) throw invalid();
  function read(name, limit) {
    const entry = entries.get(name);
    if (!entry?.originalSize || entry.originalSize > limit || (entry.flags & 1)) return null;
    const compressed = bytes.subarray(entry.start, entry.start + entry.size);
    // fflate supplies directory metadata. Bound actual DEFLATE output even
    // when the directory understates the length of the compressed stream.
    let result;
    if (entry.compression === 0) result = compressed;
    if (entry.compression === 8) {
      try { result = inflateRawSync(compressed, { maxOutputLength: entry.originalSize }); } catch { return null; }
    }
    if (result?.length !== entry.originalSize || crc32(result) !== entry.crc) return null;
    return result;
  }
  return { entries, read };
}

// Saxes is already shipped with ExcelJS. Its XML parser never fetches a DTD
// or resolves user-defined entities. Only bounded plain text leaves this module.
function parseXml(bytes, visit) {
  if (!bytes?.length || bytes.length > MAX_XML) return false;
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  const parser = new SaxesParser();
  const stack = [];
  let count = 0;
  function append(value) {
    const node = stack.at(-1);
    if (node && node.text.length < 512) node.text += value.slice(0, 512 - node.text.length);
  }
  parser.on('opentag', tag => {
    if (++count > 40000 || stack.length >= 64) throw new Error('EPUB XML limit');
    const name = tag.name.slice(tag.name.indexOf(':') + 1);
    stack.push({ name, attrs: tag.attributes, text: '' });
  });
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const node = stack.pop();
    visit(node, stack);
    append(node.text);
  });
  try {
    parser.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close();
  } catch {
    throw new Error(t('{0} 파일의 데이터를 읽을 수 없습니다.', 'EPUB'));
  }
  return true;
}

function readPackage(xml, directory) {
  const metadata = {};
  const manifest = [];
  let coverId;
  let ncxId;
  let isPackage = false;
  parseXml(xml, ({ name, attrs, text }, stack) => {
    const parent = stack.at(-1)?.name;
    if (!parent && name === 'package') isPackage = true;
    if (parent === 'metadata') {
      if (['title', 'creator', 'language', 'publisher'].includes(name) && !metadata[name]) {
        metadata[name] = text.trim();
      }
      if (name === 'meta' && attrs.name === 'cover') coverId = attrs.content;
    }
    if (parent === 'manifest' && name === 'item') {
      const href = resolveReference(directory, attrs.href);
      if (href) manifest.push({ id: attrs.id, href, type: attrs['media-type'] || '', properties: (attrs.properties || '').split(/\s+/) });
    }
    if (name === 'spine') ncxId = attrs.toc;
  });
  return isPackage ? { metadata, manifest, coverId, ncxId } : null;
}

function tableOfContents(archive, file, ncx) {
  const entries = [];
  let total = 0;
  function chapterHref(value) {
    const target = resolveReference(path.dirname(file), value, file);
    if (!target || !archive.entries.has(target)) return null;
    return target.split('/').map(encodeURIComponent).join('/');
  }
  function add(text, href) {
    const label = text.replace(/\s+/g, ' ').trim();
    if (!label) return null;
    total++;
    if (entries.length >= MAX_TOC_ENTRIES) return null;
    const item = { label, href };
    entries.push(item);
    return item;
  }
  try {
    parseXml(archive.read(file, MAX_XML), ({ name, attrs, text }, stack) => {
      if (ncx) {
        const point = stack.at(-1);
        if (point?.name !== 'navPoint') return;
        if (name === 'navLabel') point.entry = add(text, point.href || null);
        if (name === 'content') {
          point.href = chapterHref(attrs.src);
          if (point.entry) point.entry.href = point.href;
        }
      } else if (name === 'a' && stack.some(node => node.name === 'li')) {
        const nav = stack.find(node => node.name === 'nav');
        if (!nav) return;
        const type = nav.attrs['epub:type'] || nav.attrs.type;
        if (!type || type.split(/\s+/).includes('toc')) add(text, chapterHref(attrs.href));
      }
    });
  } catch { return { entries: [], total: 0 }; }
  return { entries, total };
}

async function coverImage(bytes) {
  if (!bytes) return null;
  // Restrict the native decoder to inline raster formats even if the manifest
  // claims a different type. A cover document could contain resource links.
  const raster = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ||
    ['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6)) ||
    (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP');
  if (!raster) return null;
  try {
    const png = await sharp(bytes, { limitInputPixels: 16_000_000 }).rotate()
      .resize(720, 720, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch { return null; }
}

function packageFromArchive(archive) {
  let packagePath;
  parseXml(archive.read('META-INF/container.xml', MAX_XML), ({ name, attrs }) => {
    if (name === 'rootfile' && !packagePath) packagePath = resolveReference('', attrs['full-path']);
  });
  if (!packagePath) return null;
  return readPackage(archive.read(packagePath, MAX_XML), path.dirname(packagePath));
}

async function epubPreview(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22 || bytes.length > 64 * MiB) return null;
  const archive = openPreviewZip(bytes);
  const book = packageFromArchive(archive);
  if (!book) return null;
  const { manifest, metadata, coverId, ncxId } = book;
  const paths = [...archive.entries.keys()];
  const covers = new Set([
    manifest.find(item => coverId && item.id === coverId)?.href,
    manifest.find(item => item.properties.includes('cover-image'))?.href,
    manifest.find(item => /cover/i.test(path.basename(item.href)) && (imageName.test(item.href) || item.type.startsWith('image/')))?.href,
    paths.find(name => imageName.test(name) && /cover/i.test(path.basename(name))),
  ]);
  let thumbnailDataUrl = null;
  for (const file of covers) {
    if (file) thumbnailDataUrl = await coverImage(archive.read(file, MAX_COVER));
    if (thumbnailDataUrl) break;
  }
  const nav = manifest.find(item => item.properties.includes('nav'));
  const ncx = manifest.find(item => ncxId && item.id === ncxId) ||
    manifest.find(item => item.type === 'application/x-dtbncx+xml' || /\.ncx$/i.test(item.href));
  let contents = tableOfContents(archive, nav?.href, false);
  if (!contents.total) {
    const ncxPath = ncx?.href || paths.find(name => /(?:^|\/)toc\.ncx$/i.test(name));
    contents = tableOfContents(archive, ncxPath, true);
  }
  const meta = [];
  if (metadata.creator) meta.push({ label: t("저자"), value: metadata.creator });
  if (metadata.language) meta.push({ label: t("언어"), value: metadata.language });
  if (metadata.publisher) meta.push({ label: t("출판사"), value: metadata.publisher });
  return {
    kind: 'asset', subtype: 'epub', title: metadata.title || 'EPUB', subtitle: metadata.creator || '',
    thumbnailDataUrl, gallery: [],
    tocEntries: contents.entries, totalTocCount: contents.total, tocTruncated: contents.total > contents.entries.length,
    sections: contents.entries.length ? [{ heading: t("목차"), items: contents.entries.map(entry => entry.label) }] : [],
    meta, source: t("EPUB 전자책"),
  };
}

async function epubChapter(filePath, href) {
  const invalid = () => new Error(t("EPUB 장을 읽을 수 없습니다."));
  if (typeof href !== 'string') throw invalid();
  const target = resolveReference('', href);
  if (!target) throw invalid();
  const { readPreviewFile } = require('./subculture-preview.cjs');
  const archive = openPreviewZip(await readPreviewFile(filePath, 64 * MiB));
  const book = packageFromArchive(archive);
  if (!book) throw invalid();
  const item = book.manifest.find(item => item.href === target);
  if (item ? !['application/xhtml+xml', 'text/html'].includes(item.type) : !/\.(?:x?html?)$/i.test(target)) throw invalid();
  const bytes = archive.read(target, MAX_XML);
  if (!bytes) throw invalid();
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
    bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  const { sanitizeHtmlDocument, decodeAttribute } = require('./html-sanitize.cjs');
  const safe = await sanitizeHtmlDocument(new TextDecoder(encoding).decode(bytes));
  const body = safe.slice(safe.indexOf('</head><body') + '</head>'.length);
  const plain = html => decodeAttribute(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
  const heading = safe.match(/<title>([\s\S]*?)<\/title>/i) || body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const title = heading && plain(heading[1]) || path.basename(target);
  const paragraphs = body.replace(/<\/(?:p|div|section|li|blockquote|tr|h[1-6])>|<br\b[^>]*>/gi, '\x00')
    .split('\x00').map(plain).filter(Boolean).join('\n\n');
  const limit = 200000;
  return { title: title.slice(0, 512), text: paragraphs.slice(0, limit).replace(/[\uD800-\uDBFF]$/, ''), truncated: paragraphs.length > limit };
}

module.exports = { epubPreview, epubChapter, openPreviewZip };
