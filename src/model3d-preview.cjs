const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { parentPort } = require('node:worker_threads');
const { promisify } = require('node:util');
const { constants: zstd, gunzip, zstdDecompressSync } = require('node:zlib');
const sharp = require('sharp');
const { t } = require('./i18n.cjs');
const { companionReader, readPreviewFile } = require('./subculture-preview.cjs');

const MiB = 1024 * 1024;
const unzipBlend = promisify(gunzip);
const utf8 = new TextDecoder('utf-8', { fatal: true });
const shiftJis = new TextDecoder('shift_jis');
const unsupported = reason => ({ kind: 'unavailable', reason });

function check(condition) {
  if (!condition) throw new Error(t('3D 모델 데이터가 손상되었거나 지원 범위를 넘습니다.'));
}

// RFC 8878: validate frame boundaries before decoding. Node may return partial
// output for a truncated final block or a missing checksum.
function checkFrame(valid) {
  if (!valid) throw new Error(t('잘못된 파일 구조입니다.'));
}

function zstdFrameEnd(bytes, offset) {
  checkFrame(offset + 4 <= bytes.length);
  const magic = bytes.readUInt32LE(offset);
  if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
    checkFrame(offset + 8 <= bytes.length);
    const end = offset + 8 + bytes.readUInt32LE(offset + 4);
    checkFrame(end <= bytes.length);
    return end;
  }
  checkFrame(magic === 0xfd2fb528 && offset + 5 <= bytes.length);
  const flags = bytes.readUInt8(offset + 4);
  checkFrame(!(flags & 8));
  const singleSegment = Boolean(flags & 32);
  const dictionaryLength = [0, 1, 2, 4][flags & 3];
  const sizeLength = [singleSegment ? 1 : 0, 2, 4, 8][flags >>> 6];
  let cursor = offset + 5 + (singleSegment ? 0 : 1) + dictionaryLength + sizeLength;
  let block;
  do {
    checkFrame(cursor + 3 <= bytes.length);
    block = bytes.readUIntLE(cursor, 3);
    const type = (block >>> 1) & 3;
    const size = block >>> 3;
    checkFrame(type !== 3 && size <= 128 * 1024);
    cursor += 3 + (type === 1 ? 1 : size);
  } while (!(block & 1));
  if (flags & 4) cursor += 4;
  checkFrame(cursor <= bytes.length);
  return cursor;
}

function decompressZstdFrames(bytes, maxOutputLength) {
  // Blender may append independent frames and a skippable seek table.
  checkFrame(bytes.length > 0 && Number.isSafeInteger(maxOutputLength) && maxOutputLength > 0);
  const frames = [];
  let consumed = 0, total = 0;
  while (consumed < bytes.length) {
    checkFrame(frames.length < 4096);
    const end = zstdFrameEnd(bytes, consumed);
    const buffer = zstdDecompressSync(bytes.subarray(consumed, end), {
      maxOutputLength: Math.max(1, maxOutputLength - total),
      params: { [zstd.ZSTD_d_windowLogMax]: 26 },
    });
    total += buffer.length;
    checkFrame(total <= maxOutputLength);
    frames.push(buffer);
    consumed = end;
  }
  return frames.length === 1 ? frames[0] : Buffer.concat(frames, total);
}

async function blendPreview(filePath, imageResult, rawResult) {
  let bytes = await readPreviewFile(filePath, 64 * MiB);
  try {
    if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x28b52ffd) {
      bytes = decompressZstdFrames(bytes, 64 * MiB);
    } else if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      bytes = await unzipBlend(bytes, { maxOutputLength: 64 * MiB });
    }
  } catch {
    return unsupported(t('Blender 압축 데이터가 손상되었거나 압축 해제 크기가 64MB를 넘습니다.'));
  }
  const header = /^BLENDER(?:[_-][vV]\d{3}|17-01v\d{4})/.exec(bytes.toString('latin1', 0, 17))?.[0];
  if (!header) return null;
  const extended = header.length === 17;
  const blockHeader = extended ? 32 : (header[7] === '_' ? 20 : 24);
  const readInt = header[8] === 'V' ? bytes.readInt32BE.bind(bytes) : bytes.readInt32LE.bind(bytes);
  const fileVersion = Number(header.slice(extended ? 13 : 9));
  let blocks = 0;
  for (let cursor = header.length; cursor + blockHeader <= bytes.length;) {
    check(++blocks <= 500000);
    const code = bytes.toString('latin1', cursor, cursor + 4);
    const length = extended ? Number(bytes.readBigInt64LE(cursor + 16)) : readInt(cursor + 4);
    cursor += blockHeader;
    check(length >= 0 && length <= bytes.length - cursor);
    if (code === 'ENDB') break;
    if (code === 'TEST') {
      check(length >= 8);
      const width = readInt(cursor), height = readInt(cursor + 4);
      check(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height * 4 === length - 8);
      const stride = width * 4, data = Buffer.allocUnsafe(length - 8);
      for (let y = 0; y < height; y++) {
        const start = cursor + 8 + y * stride;
        bytes.copy(data, (height - y - 1) * stride, start, start + stride);
      }
      const version = Math.floor(fileVersion / 100) + '.' + (fileVersion % 100);
      return rawResult({ width, height, channels: 4, data }, t('Blender 내장 썸네일 · v{0}', version));
    }
    cursor += length;
  }
  return null;
}

function model(format, bytes, fields = {}) {
  return {
    kind: 'model3d', format,
    bytes: bytes && new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length),
    meshData: null, thumbnailDataUrl: null, meta: {}, missingTextures: [], missingTexturesTotal: 0,
    source: format.toUpperCase(), ...fields,
  };
}

function missingSummary(names) {
  return { missingTextures: Array.from(names).slice(0, 16), missingTexturesTotal: names.size };
}

function imageMime(bytes) {
  if (bytes?.length >= 8 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (bytes?.length >= 3 && bytes.readUInt16BE(0) === 0xffd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes?.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes?.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif';
  if (bytes?.length >= 54 && bytes.toString('latin1', 0, 2) === 'BM') return 'image/bmp';
  if (bytes?.length >= 80 && bytes.subarray(0, 12).equals(Buffer.from('ab4b5458203230bb0d0a1a0a', 'hex'))) return 'image/ktx2';
  if (bytes?.length >= 16 && bytes.toString('latin1', 4, 8) === 'ftyp' && /^(avif|avis)$/.test(bytes.toString('latin1', 8, 12))) return 'image/avif';
  return null;
}

function dataUrl(bytes, mime) {
  return 'data:' + mime + ';base64,' + bytes.toString('base64');
}

async function rasterUrl(bytes, thumbnail = false) {
  const mime = imageMime(bytes);
  if (!mime || (thumbnail && mime !== 'image/png' && mime !== 'image/jpeg')) return null;
  try {
    const pixelLimit = 16 * 1024 * 1024;
    let width, height;
    if (mime === 'image/ktx2') {
      width = bytes.readUInt32LE(20);
      height = bytes.readUInt32LE(24);
      check(bytes.readUInt32LE(28) <= 1 && bytes.readUInt32LE(32) <= 1 && bytes.readUInt32LE(36) === 1);
    } else if (mime === 'image/bmp') {
      check(bytes.readUInt32LE(14) >= 40);
      width = bytes.readInt32LE(18);
      height = Math.abs(bytes.readInt32LE(22));
    } else {
      const decoder = sharp(bytes, { limitInputPixels: pixelLimit, failOn: 'error' });
      ({ width, height } = await decoder.metadata());
      if (thumbnail) {
        // Force an actual decode, including the compressed pixel data.
        await decoder.resize(128, 128, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      }
    }
    if (!width || !height || width < 0 || width > 16384 || height > 16384 || width * height > pixelLimit) return null;
    return dataUrl(bytes, mime);
  } catch { return null; }
}

function localName(value, encoded = false) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  try {
    const name = (encoded ? decodeURIComponent(value) : value).replaceAll('\\', '/');
    if (/^\/|[:\x00-\x1f\x7f?#]/.test(name)) return null;
    return name;
  } catch { return null; }
}

function recordUnresolvedName(missing, value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return;
  if (value.startsWith('//')) return;
  if (/^[a-z][\w+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return;
  const filename = path.win32.basename(value.split(/[?#]/, 1)[0]);
  if (filename && !/[\x00-\x1f\x7f]/.test(filename)) missing.add(filename);
}

function parseGltf(bytes) {
  // Count structural tokens before JSON.parse to bound array/object allocation.
  let depth = 0, tokens = 0, quoted = false;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (quoted && c === 92) { i++; continue; }
    if (c === 34) { quoted = !quoted; continue; }
    if (quoted) continue;
    if (c === 123 || c === 91) { depth++; tokens++; }
    else if (c === 125 || c === 93) depth--;
    else if (c === 44) tokens++;
    check(depth >= 0 && depth <= 128 && tokens <= 2000000);
  }
  const doc = JSON.parse(utf8.decode(bytes));
  check(doc?.asset?.version === '2.0');
  validateGltfSizes(doc);
  return doc;
}

function boundedInt(n, limit) { return Number.isSafeInteger(n) && n >= 0 && n <= limit; }

function validateGltfSizes(doc) {
  const budget = 64 * MiB;
  const buffers = doc.buffers ?? [], views = doc.bufferViews ?? [], accessors = doc.accessors ?? [];
  for (const list of [buffers, views, accessors, doc.nodes ?? [], doc.meshes ?? []]) {
    check(Array.isArray(list) && list.length <= 65536);
  }
  let bufferBytes = 0, viewBytes = 0, attributeBytes = 0;
  for (const buffer of buffers) {
    check(boundedInt(buffer?.byteLength, budget));
    bufferBytes += buffer.byteLength;
    check(bufferBytes <= budget);
  }
  for (const view of views) {
    const size = view?.byteLength, offset = view?.byteOffset ?? 0;
    check(boundedInt(size, budget) && boundedInt(offset, budget - size));
    if (buffers.length) check(boundedInt(view.buffer, buffers.length - 1) && size + offset <= buffers[view.buffer].byteLength);
    if (view.byteStride !== undefined) check(boundedInt(view.byteStride, 252) && view.byteStride >= 4);
    viewBytes += size;
    check(viewBytes <= budget * 2);
    const compressed = view.extensions?.EXT_meshopt_compression;
    if (compressed) {
      check(boundedInt(compressed.count, 4000000) && boundedInt(compressed.byteStride, 256) &&
        compressed.count * compressed.byteStride === size);
    }
  }
  const componentSize = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
  for (const accessor of accessors) {
    check(accessor && Object.hasOwn(componentSize, accessor.componentType) && Object.hasOwn(components, accessor.type));
    const element = componentSize[accessor.componentType] * components[accessor.type];
    check(boundedInt(accessor.count, 4000000) && boundedInt(accessor.byteOffset ?? 0, budget));
    const size = accessor.count * element;
    attributeBytes += size;
    check(attributeBytes <= budget * 2);
    if (accessor.bufferView !== undefined) {
      check(boundedInt(accessor.bufferView, views.length - 1));
      const view = views[accessor.bufferView], stride = view.byteStride ?? element;
      const extent = accessor.count ? (accessor.count - 1) * stride + element : 0;
      check(stride >= element && (accessor.byteOffset ?? 0) + extent <= view.byteLength);
    }
    if (accessor.sparse) check(boundedInt(accessor.sparse.count, accessor.count));
  }
  const nodes = doc.nodes ?? [], meshes = doc.meshes ?? [];
  let primitiveCount = 0;
  for (const mesh of meshes) {
    check(Array.isArray(mesh?.primitives));
    primitiveCount += mesh.primitives.length;
    check(primitiveCount <= 65536);
  }
  let instances = 0, draws = 0;
  const parents = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    check(node && typeof node === 'object');
    let primitives = 1;
    if (node.mesh !== undefined) {
      check(boundedInt(node.mesh, meshes.length - 1));
      primitives = meshes[node.mesh].primitives.length;
      draws += primitives;
      check(draws <= 100000);
    }
    const children = node.children ?? [];
    check(Array.isArray(children));
    for (const child of children) {
      check(boundedInt(child, nodes.length - 1) && parents[child] === -1);
      parents[child] = i;
    }
    const attributes = node?.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (attributes) {
      let count = 0;
      for (const index of Object.values(attributes)) {
        check(boundedInt(index, accessors.length - 1));
        count = Math.max(count, accessors[index].count);
      }
      instances += count * primitives;
      check(instances <= 200000);
    }
  }
  // The glTF scene graph is a forest. Keep depth within recursive loader limits.
  const depths = new Uint16Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    if (depths[i]) continue;
    const chain = [];
    let current = i;
    while (current !== -1 && !depths[current]) {
      check(chain.length < 256);
      chain.push(current);
      current = parents[current];
    }
    let depth = current === -1 ? 0 : depths[current];
    check(depth + chain.length <= 256);
    while (chain.length) depths[chain.pop()] = ++depth;
  }
}

function short(value) { return typeof value === 'string' ? value.slice(0, 1024) : ''; }

async function vrmMetadata(doc, bin) {
  const modern = doc.extensions?.VRMC_vrm?.meta, legacy = doc.extensions?.VRM?.meta;
  const data = modern || legacy;
  if (!data) return { meta: {}, thumbnailDataUrl: null };
  const author = modern && Array.isArray(data.authors)
    ? data.authors.slice(0, 32).map(short).filter(Boolean).join(', ') : short(data.author);
  const meta = { title: short(modern ? data.name : data.title), author, version: short(data.version) };
  const index = modern ? data.thumbnailImage : doc.textures?.[data.texture]?.source;
  const image = Number.isSafeInteger(index) ? doc.images?.[index] : null;
  const view = Number.isSafeInteger(image?.bufferView) ? doc.bufferViews?.[image.bufferView] : null;
  const start = view?.byteOffset ?? 0, size = view?.byteLength;
  if (!bin || view?.buffer !== 0 || !Number.isSafeInteger(start) || start < 0 ||
      !Number.isSafeInteger(size) || size <= 0 || size > 8 * MiB || size > bin.length - start) {
    return { meta, thumbnailDataUrl: null };
  }
  const thumbnailDataUrl = await rasterUrl(bin.subarray(start, start + size), true);
  return { meta, thumbnailDataUrl };
}

async function gltfResources(doc, reader) {
  const resources = Object.create(null), missing = new Set();
  let changed = false, attempts = 0;
  for (const [key, image] of [['buffers', false], ['images', true]]) {
    const items = doc[key] ?? [];
    check(Array.isArray(items) && items.length <= 65536);
    for (const item of items) {
      check(item && typeof item === 'object');
      const uri = item.uri;
      if (uri === undefined) continue;
      check(typeof uri === 'string');
      if (/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp|gif|ktx2|avif));base64,/i.test(uri)) continue;
      if (Object.hasOwn(resources, uri)) continue;
      const relative = localName(uri, true);
      if (relative && ++attempts <= 256) {
        const bytes = await reader.read(relative);
        const url = bytes && (image ? await rasterUrl(bytes) : dataUrl(bytes, 'application/octet-stream'));
        if (url) { resources[uri] = url; continue; }
      }
      if (relative) missing.add(relative);
      else recordUnresolvedName(missing, uri);
      delete item.uri;
      changed = true;
    }
  }
  return { resources, changed, ...missingSummary(missing) };
}

function glbChunk(type, data) {
  const size = Math.ceil(data.length / 4) * 4;
  const chunk = Buffer.alloc(size + 8, type === 0x4e4f534a ? 0x20 : 0);
  chunk.writeUInt32LE(size);
  chunk.writeUInt32LE(type, 4);
  data.copy(chunk, 8);
  return chunk;
}

async function gltfModel(format, bytes, reader) {
  let json = bytes, bin = null;
  if (format !== 'gltf') {
    check(bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'glTF' &&
      bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length);
    let count = 0;
    for (let i = 12; i < bytes.length;) {
      check(i + 8 <= bytes.length && ++count <= 4096);
      const size = bytes.readUInt32LE(i), type = bytes.readUInt32LE(i + 4);
      i += 8;
      check(size % 4 === 0 && size <= bytes.length - i);
      if (count === 1) {
        check(type === 0x4e4f534a);
        json = bytes.subarray(i, i + size);
      } else if (type === 0x004e4942) {
        check(bin === null);
        bin = bytes.subarray(i, i + size);
      }
      i += size;
    }
  }
  const doc = parseGltf(json);
  const { changed, ...resourceInfo } = await gltfResources(doc, reader);
  if (changed) {
    json = Buffer.from(JSON.stringify(doc));
    if (format === 'gltf') bytes = json;
    else {
      const chunks = [bytes.subarray(0, 12), glbChunk(0x4e4f534a, json)];
      if (bin) chunks.push(glbChunk(0x004e4942, bin));
      bytes = Buffer.concat(chunks);
      bytes.writeUInt32LE(bytes.length, 8);
    }
  }
  const { meta, thumbnailDataUrl } = await vrmMetadata(doc, bin);
  if (doc.extensionsRequired !== undefined) {
    check(Array.isArray(doc.extensionsRequired) && doc.extensionsRequired.every(name => typeof name === 'string'));
    meta.extensionsRequired = doc.extensionsRequired;
  }
  return model(format, bytes, { ...resourceInfo, meta, thumbnailDataUrl });
}

function* lines(text) {
  for (let start = 0; start < text.length;) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    check(end - start <= MiB);
    yield text.slice(start, end).trim();
    start = end + 1;
  }
}

async function objModel(bytes, reader) {
  check(!bytes.includes(0));
  const text = utf8.decode(bytes);
  const libraries = new Set(), missing = new Set(), resources = Object.create(null);
  const textureUrl = modelTextureDecoder();
  let vertices = 0, faces = 0;
  for (const line of lines(text)) {
    if (/^v\s/.test(line)) {
      const coords = line.slice(1).trim().split(/\s+/, 3);
      check(coords.length === 3 && coords.every(n => Number.isFinite(Number(n))));
      vertices++;
    } else if (/^f\s/.test(line)) faces++;
    else if (/^mtllib\s/i.test(line)) {
      const libraryPath = line.slice(6).trim();
      const name = localName(libraryPath);
      if (!name) recordUnresolvedName(missing, libraryPath);
      if (name && !libraries.has(name)) {
        if (libraries.size < 32) libraries.add(name);
        else missing.add(name);
      }
    }
  }
  check(vertices > 0);
  let refs = 0;
  for (const lib of libraries) {
    const material = await reader.read(lib, 2 * MiB);
    if (!material || material.includes(0)) { missing.add(lib); continue; }
    let materialText;
    try { materialText = utf8.decode(material); } catch { missing.add(lib); continue; }
    const safeLines = [];
    for (const line of lines(materialText)) {
      const map = /^(map_(?:Kd|Bump|Ks|Ns|d|Ke)|bump)\s+/i.exec(line);
      if (map) {
        // Three resolves map paths relative to the material; store a model-relative resource key.
        const value = line.slice(map[0].length);
        const options = /^(?:(?:-(?:s|o)\s+(?:[+-]?[\d.eE]+\s+){3}|-mm\s+(?:[+-]?[\d.eE]+\s+){2}|-bm\s+[+-]?[\d.eE]+\s+))*/.exec(value)[0];
        const filename = value.slice(options.length);
        const ref = localName(filename);
        if (!ref) { recordUnresolvedName(missing, filename); continue; }
        const key = path.posix.join(path.posix.dirname(lib), ref);
        if (!resources[key]) {
          if (missing.has(key)) continue;
          const url = ++refs <= 128 && await textureUrl(key, await reader.read(key));
          if (!url) { missing.add(key); continue; }
          resources[key] = url;
        }
        safeLines.push(map[1] + ' ' + options + ref);
      } else if (/^(?:newmtl|K[adse]|Ns|Ni|d|Tr|illum)(?:\s|$)/i.test(line)) safeLines.push(line);
      check(safeLines.length <= 65536);
    }
    resources[lib] = dataUrl(Buffer.from(safeLines.join('\n')), 'text/plain');
  }
  const safeText = text.replace(/^[ \t]*mtllib[ \t]+([^\r\n]*)/gmi, (_, value) => {
    const name = localName(value.trim());
    return Object.hasOwn(resources, name) ? 'mtllib ' + name : '';
  });
  return model('obj', safeText === text ? bytes : Buffer.from(safeText), { resources, meta: { vertices, faces }, ...missingSummary(missing) });
}

function stlModel(bytes) {
  if (bytes.length >= 84) {
    const faces = bytes.readUInt32LE(80);
    if (84 + faces * 50 === bytes.length) return model('stl', bytes, { meta: { faces } });
  }
  const text = utf8.decode(bytes);
  check(/^\s*solid\b/i.test(text) && !bytes.includes(0));
  let faces = 0, vertices = 0, closed = false;
  for (const line of lines(text)) {
    if (/^facet\s+normal\b/i.test(line)) faces++;
    else if (/^vertex\s/i.test(line)) vertices++;
    else if (/^endsolid\b/i.test(line)) closed = true;
  }
  check(closed && vertices === faces * 3);
  return model('stl', bytes, { meta: { faces } });
}

class ModelCursor {
  constructor(bytes) { this.bytes = bytes; this.offset = 0; }
  advance(size) {
    const start = this.offset;
    check(Number.isSafeInteger(size) && size >= 0 && size <= this.bytes.length - start);
    this.offset += size;
    return start;
  }
  take(size) {
    const start = this.advance(size);
    return this.bytes.subarray(start, this.offset);
  }
  count(limit) {
    const n = this.bytes.readUInt32LE(this.advance(4));
    check(n <= limit);
    return n;
  }
  index(size, signed = false) {
    const i = this.advance(size);
    return signed ? this.bytes.readIntLE(i, size) : this.bytes.readUIntLE(i, size);
  }
  floats(destination, count) {
    for (let i = 0; i < count; i++) {
      const n = this.bytes.readFloatLE(this.advance(4));
      check(Number.isFinite(n));
      destination.push(n);
    }
    return destination;
  }
  string(decoder) { return decoder.decode(this.take(this.count(MiB))); }
  fixedString(length) {
    const bytes = this.take(length), end = bytes.indexOf(0);
    return shiftJis.decode(end < 0 ? bytes : bytes.subarray(0, end));
  }
}

function meshData() {
  return { positions: [], normals: [], uvs: [], indices: [], groups: [], materials: [] };
}

function vertex(cursor, mesh) {
  cursor.floats(mesh.positions, 3);
  cursor.floats(mesh.normals, 3);
  cursor.floats(mesh.uvs, 2);
}

function triangleIndices(cursor, mesh, vertexCount, size) {
  const count = cursor.count(1200000);
  check(count % 3 === 0 && count * size <= cursor.bytes.length - cursor.offset);
  for (let i = 0; i < count; i++) {
    const index = cursor.index(size);
    check(index < vertexCount);
    mesh.indices.push(index);
  }
}

async function decodeDds(bytes) {
  // The file-based decoder must consume exactly the bytes approved by companionReader.
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), `folder-preview-${process.pid}-`));
  try {
    parentPort?.postMessage({ type: 'archive-directory', path: directory, active: true });
    const file = path.join(directory, 'texture.dds');
    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    return await require('./texture-preview.cjs').texturePreview(file, pixels => pixels);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    parentPort?.postMessage({ type: 'archive-directory', path: directory, active: false });
  }
}

function modelTextureDecoder() {
  let bytesLeft = 16 * MiB;
  let pixelsLeft = 16 * MiB;
  return async function decode(name, bytes) {
    if (!bytes) return null;
    if (bytes.length <= bytesLeft) {
      const url = await rasterUrl(bytes);
      if (url) {
        bytesLeft -= bytes.length;
        return url;
      }
    }
    const ext = path.posix.extname(name).toLowerCase();
    if (!bytesLeft || (ext !== '.tga' && ext !== '.dds')) return null;
    try {
      const area = ext === '.tga' ? bytes.readUInt16LE(12) * bytes.readUInt16LE(14)
        : bytes.readUInt32LE(12) * bytes.readUInt32LE(16);
      if (!area || area > pixelsLeft) return null;
      pixelsLeft -= area;
      const pixels = ext === '.tga' ? require('./raster-preview.cjs').tgaPixels(bytes)
        : await decodeDds(bytes);
      const { width, height, data } = pixels;
      const png = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
      if (png.length > bytesLeft) return null;
      bytesLeft -= png.length;
      return dataUrl(png, 'image/png');
    } catch { return null; }
  };
}

function textureLoader(reader, missing) {
  const cache = new Map();
  const textureUrl = modelTextureDecoder();
  let urlBytes = 0;
  return async function load(name, referencedByMaterial = true) {
    const relative = localName(name);
    if (!relative) { recordUnresolvedName(missing, name); return null; }
    if (!cache.has(relative) && cache.size < 64) {
      cache.set(relative, await textureUrl(relative, await reader.read(relative)));
    }
    const url = cache.get(relative);
    // JSON serializes shared strings at each reference. Bound the transmitted material table too.
    if (!url || (referencedByMaterial && urlBytes + url.length > 24 * MiB)) { missing.add(relative); return null; }
    if (referencedByMaterial) urlBytes += url.length;
    return url;
  };
}

function materialGroup(mesh, name, diffuse, textureDataUrl, count, start) {
  check(count % 3 === 0 && count <= mesh.indices.length - start);
  mesh.groups.push({ start, count, materialIndex: mesh.materials.length });
  mesh.materials.push({ name: short(name), diffuse, textureDataUrl });
  return start + count;
}

async function pmxModel(bytes, reader) {
  const cursor = new ModelCursor(bytes);
  check(cursor.take(4).toString('latin1') === 'PMX ');
  const [version] = cursor.floats([], 1);
  check(Math.abs(version - 2) < 0.00001 || Math.abs(version - 2.1) < 0.00001);
  const flags = cursor.take(cursor.index(1));
  check(flags.length >= 8 && flags[0] <= 1 && flags[1] <= 4 && flags.subarray(2, 8).every(n => [1, 2, 4].includes(n)));
  const decoder = flags[0] ? utf8 : new TextDecoder('utf-16le', { fatal: true });
  const [extraUvs, vertexSize, textureSize, , boneSize] = flags.subarray(1);
  const localTitle = cursor.string(decoder), englishTitle = cursor.string(decoder);
  const title = short(localTitle || englishTitle);
  for (let i = 0; i < 2; i++) cursor.advance(cursor.count(MiB));
  const mesh = meshData(), vertices = cursor.count(200000);
  // BDEF1, BDEF2, BDEF4, SDEF, QDEF. SDEF also stores three correction vectors.
  const weightsSize = [boneSize, 2 * boneSize + 4, 4 * boneSize + 16, 2 * boneSize + 40, 4 * boneSize + 16];
  for (let i = 0; i < vertices; i++) {
    vertex(cursor, mesh);
    cursor.advance(extraUvs * 16);
    const deform = cursor.index(1);
    check(deform < weightsSize.length && (deform !== 4 || version > 2));
    cursor.advance(weightsSize[deform] + 4);
  }
  triangleIndices(cursor, mesh, vertices, vertexSize);
  const textureCount = cursor.count(4096), paths = [];
  for (let i = 0; i < textureCount; i++) paths.push(cursor.string(decoder));
  const missing = new Set(), used = new Set();
  const load = textureLoader(reader, missing), materials = cursor.count(4096);
  let start = 0;
  for (let i = 0; i < materials; i++) {
    const local = cursor.string(decoder), english = cursor.string(decoder);
    const diffuse = cursor.floats([], 4);
    // Specular, specular power, ambient, drawing flags, edge color and edge size.
    cursor.advance(12 + 4 + 12 + 1 + 16 + 4);
    const index = cursor.index(textureSize, true);
    check(index >= -1 && index < textureCount);
    cursor.advance(textureSize + 1); // Environment texture and blend mode.
    const sharedToon = cursor.index(1);
    check(sharedToon <= 1);
    cursor.advance(sharedToon ? 1 : textureSize);
    cursor.advance(cursor.count(MiB)); // Material memo.
    const count = cursor.count(mesh.indices.length);
    used.add(paths[index]);
    start = materialGroup(mesh, local || english, diffuse, await load(paths[index]), count, start);
  }
  check(start === mesh.indices.length);
  for (const name of new Set(paths)) if (name && !used.has(name)) await load(name, false);
  return model('pmx', null, { meshData: mesh, meta: { title, vertices, faces: mesh.indices.length / 3 }, ...missingSummary(missing) });
}

async function pmdModel(bytes, reader) {
  const cursor = new ModelCursor(bytes);
  check(cursor.take(3).toString('latin1') === 'Pmd' && cursor.floats([], 1)[0] === 1);
  const title = cursor.fixedString(20);
  cursor.advance(256); // Comment.
  const mesh = meshData(), vertices = cursor.count(200000);
  for (let i = 0; i < vertices; i++) {
    vertex(cursor, mesh);
    cursor.advance(6); // Two bone indices, weight and edge flag.
  }
  triangleIndices(cursor, mesh, vertices, 2);
  const missing = new Set(), secondary = new Set();
  const load = textureLoader(reader, missing), materials = cursor.count(4096);
  let start = 0;
  for (let i = 0; i < materials; i++) {
    const diffuse = cursor.floats([], 4);
    cursor.advance(4 + 12 + 12 + 2); // Shininess, specular, ambient, toon and edge flags.
    const count = cursor.count(mesh.indices.length);
    const names = cursor.fixedString(20).split('*');
    const texture = names.find(name => name && !/\.(sph|spa)$/i.test(name));
    for (const name of names) if (name && name !== texture) secondary.add(name);
    start = materialGroup(mesh, 'Material ' + (i + 1), diffuse, await load(texture), count, start);
  }
  check(start === mesh.indices.length);
  for (const name of secondary) await load(name, false);
  return model('pmd', null, { meshData: mesh, meta: { title, vertices, faces: mesh.indices.length / 3 }, ...missingSummary(missing) });
}

const fbxImage = /\.(?:png|jpe?g|webp|tga|bmp|dds)$/i;

function fbxTextureNames(bytes, binary) {
  const names = new Set();
  function add(value) {
    if (value.length > 1024 || !fbxImage.test(value)) return;
    const normalized = value.replaceAll('\\', '/');
    // Exporters often include an absolute authoring path alongside the portable one.
    const portable = /^(?:[A-Za-z]:\/|\/)/.test(normalized) ? path.posix.basename(normalized) : normalized;
    const name = localName(portable);
    if (name) names.add(name);
    check(names.size <= 65536);
  }
  if (!binary) {
    const quoted = /"([^"\r\n]*)"|(?:RelativeFilename|FileName)\s*:\s*([^"\r\n,]+)/gi;
    for (const match of bytes.toString('utf8').matchAll(quoted)) {
      add((match[1] ?? match[2]).trim());
    }
    return names;
  }
  const wide = bytes.readUInt32LE(23) >= 7500;
  const header = wide ? 25 : 13;
  const number = offset => wide ? Number(bytes.readBigUInt64LE(offset)) : bytes.readUInt32LE(offset);
  const widths = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8, B: 1 };
  let nodes = 0;
  function visit(start, limit, depth) {
    for (let p = start; p + header <= limit;) {
      const end = number(p);
      if (!end) break;
      check(++nodes <= 500000 && depth <= 64 && end <= limit && end >= p + header);
      const size = number(p + (wide ? 16 : 8));
      p += header + bytes[p + header - 1];
      const propertyEnd = p + size;
      check(propertyEnd <= end);
      while (p < propertyEnd) {
        const type = String.fromCharCode(bytes[p++]);
        if (type === 'S' || type === 'R') {
          check(p + 4 <= propertyEnd);
          const length = bytes.readUInt32LE(p);
          p += 4;
          check(length <= propertyEnd - p);
          if (type === 'S' && length <= 1024) add(bytes.toString('utf8', p, p + length));
          p += length;
        } else if (Object.hasOwn(widths, type)) p += widths[type];
        else if ('fdlibc'.includes(type)) {
          check(p + 12 <= propertyEnd);
          p += 12 + bytes.readUInt32LE(p + 8);
        } else { p = propertyEnd; }
      }
      check(p === propertyEnd);
      if (p < end) visit(p, end, depth + 1);
      p = end;
    }
  }
  visit(27, bytes.length, 0);
  return names;
}

async function fbxModel(bytes, binary, reader) {
  const resources = Object.create(null), missing = [];
  const names = fbxTextureNames(bytes, binary);
  const found = new Set();
  const textureUrl = modelTextureDecoder();
  for (const name of names) {
    const url = await textureUrl(name, await reader.read(name));
    if (url) {
      resources[name] = url;
      found.add(path.posix.basename(name));
    } else missing.push(name);
  }
  const unresolved = missing.filter(name => !found.has(name));
  return model('fbx', bytes, { resources, missingTextures: unresolved.slice(0, 16), missingTexturesTotal: unresolved.length });
}

async function model3dPreview(filePath, options = {}) {
  const format = path.extname(filePath).slice(1).toLowerCase();
  if (!['vrm', 'glb', 'gltf', 'obj', 'stl', 'fbx', 'pmx', 'pmd'].includes(format)) return null;
  try {
    const bytes = await readPreviewFile(filePath, 64 * MiB);
    const reader = companionReader(filePath, options, { totalBytes: (format === 'obj' ? 8 : 16) * MiB, maxFiles: 128 });
    if (['glb', 'vrm', 'gltf'].includes(format)) {
      const result = await gltfModel(format, bytes, reader);
      // Rewriting external URIs allocates a different buffer. Only stream the original view.
      if (options.hasMediaProtocol && !options.archiveDepth && format !== 'gltf' &&
          result.bytes.buffer === bytes.buffer && result.bytes.byteOffset === bytes.byteOffset && result.bytes.byteLength === bytes.length) {
        delete result.bytes;
        result.streamMedia = true;
      }
      return result;
    }
    if (format === 'obj') return await objModel(bytes, reader);
    if (format === 'stl') return stlModel(bytes);
    if (format === 'pmx') return await pmxModel(bytes, reader);
    if (format === 'pmd') return await pmdModel(bytes, reader);
    const header = bytes.toString('latin1', 0, 4096);
    const binary = header.startsWith('Kaydara FBX Binary  \0\x1a\0') && bytes.length >= 27;
    const ascii = !header.includes('\0') && (/^\s*;\s*FBX\s+\d/i.test(header) || /^\s*FBXHeaderExtension\s*:/m.test(header));
    check(binary || ascii);
    return await fbxModel(bytes, binary, reader);
  } catch (error) {
    return unsupported(error.message === t('파일이 미리보기 크기 제한을 넘습니다.')
      ? t('3D 파일이 {0}MB 미리보기 제한을 넘습니다.', 64) : t('3D 모델 데이터가 손상되었거나 지원 범위를 넘습니다.'));
  }
}

module.exports = { blendPreview, decompressZstdFrames, model3dPreview };
