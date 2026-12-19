const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { t } = require('./i18n.cjs');
const { within } = require('./library.cjs');

const MiB = 1024 * 1024;
const MAX_JSON = 2 * MiB;
const MAX_IMAGE = 16 * MiB;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const IMAGE_NAME = /\.(?:png|webp|jpe?g)$/i;
const VERSION = /^(?:[1-9]\d?)\.\d{1,3}(?:\.(?:\d{1,4}|x))?(?:[-+][a-z\d.-]{1,24})?$/i;

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function readChecked(filePath, limit, prefix, verify, reserve) {
  const invalid = () => new Error(t('파일을 읽는 중 오류가 발생했습니다.'));
  if (!Number.isSafeInteger(limit) || limit < 0) throw invalid();
  const before = await fs.lstat(filePath, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink()) throw invalid();
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
  const handle = await fs.open(filePath, flags);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || !sameFile(before, opened)) throw invalid();
    if (verify && !sameFile(opened, await verify())) throw invalid();
    if (!prefix && opened.size > BigInt(limit)) throw new Error(t('파일이 미리보기 크기 제한을 넘습니다.'));
    const length = Number(opened.size < BigInt(limit) ? opened.size : BigInt(limit));
    if (reserve && !reserve(length)) throw invalid();
    const buffer = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length;) {
      const { bytesRead } = await handle.read(buffer, offset, length - offset, offset);
      if (!bytesRead) throw invalid();
      offset += bytesRead;
    }
    if (verify && !sameFile(opened, await verify())) throw invalid();
    return buffer;
  } finally {
    await handle.close();
  }
}

function readPreviewFile(filePath, maxBytes) {
  return readChecked(filePath, maxBytes, false);
}

// Normalize both separator conventions before checking containment on the host.
function localName(name) {
  if (typeof name !== 'string' || !name || name.length > 1024 || /[\x00-\x1f\x7f:<>"|?*]/.test(name)) return null;
  const normalized = name.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return null;
  const parts = normalized.split('/');
  if (parts.length > 64 || parts.some(part => part !== '.' && part !== '..' &&
    (/[ .]$/.test(part) || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) return null;
  return normalized;
}

function companionReader(filePath, { root, archiveDepth = 0, cacheDependencies } = {}, { totalBytes = 32 * MiB, maxFiles = 64 } = {}) {
  const base = path.dirname(path.resolve(filePath));
  const boundary = root && path.resolve(root);
  const enabled = archiveDepth === 0 && boundary && within(boundary, base);
  let remaining = Number.isSafeInteger(totalBytes) ? Math.max(0, totalBytes) : 0;
  let attempts = Number.isSafeInteger(maxFiles) ? Math.max(0, maxFiles) : 0;
  let listings = 12;

  function targetOf(name) {
    const relative = enabled && localName(name);
    if (!relative) return null;
    const target = path.resolve(base, relative);
    return within(boundary, target) ? target : null;
  }

  async function inspect(target, directory) {
    const parts = path.relative(boundary, target).split(path.sep).filter(Boolean);
    let current = boundary;
    if (path.relative(boundary, await fs.realpath(boundary)) !== '') throw new Error();
    let stat = await fs.lstat(current, { bigint: true });
    if (parts.length > 128 || !stat.isDirectory() || stat.isSymbolicLink()) throw new Error();
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      stat = await fs.lstat(current, { bigint: true });
      const expectDir = i < parts.length - 1 || directory;
      if (stat.isSymbolicLink() || !(expectDir ? stat.isDirectory() : stat.isFile())) throw new Error();
    }
    // Match Stats.mtimeMs without rounding the nanosecond timestamp to a double first.
    cacheDependencies?.set(target, { path: target, directory, size: Number(stat.size),
      modified: Number(stat.mtimeNs / 1000000000n) * 1000 + Number(stat.mtimeNs % 1000000000n) / 1e6 });
    return stat;
  }

  async function read(name, maxBytes = MAX_IMAGE) {
    const target = targetOf(name);
    if (!target || attempts <= 0 || remaining <= 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 0) return null;
    attempts--;
    try {
      const verify = () => inspect(target, false);
      await verify();
      return await readChecked(target, Math.min(maxBytes, MAX_IMAGE, remaining), false, verify, bytes => {
        if (bytes > remaining) return false;
        remaining -= bytes;
        return true;
      });
    } catch (error) {
      if (error.code === 'ENOENT') cacheDependencies?.set(target, { path: target, missing: true });
      return null;
    }
  }

  async function list(name = '.') {
    const target = targetOf(name);
    if (!target || listings-- <= 0) return [];
    try {
      const before = await inspect(target, true);
      const handle = await fs.opendir(target);
      try {
        if (!sameFile(before, await inspect(target, true))) return [];
        const entries = [];
        for (let i = 0; i < 256; i++) {
          const entry = await handle.read();
          if (!entry) break;
          if (!entry.isSymbolicLink() && localName(entry.name)) entries.push(entry);
        }
        return sameFile(before, await inspect(target, true)) ? entries : [];
      } finally { await handle.close(); }
    } catch (error) {
      if (error.code === 'ENOENT') cacheDependencies?.set(target, { path: target, missing: true });
      return [];
    }
  }
  return { read, list };
}

function parseJson(bytes) {
  if (!bytes || bytes.length > MAX_JSON) return null;
  try {
    const doc = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null;
  } catch { return null; }
}

function textValue(value) {
  return typeof value === 'string' ? value.trim().slice(0, 1024) : '';
}

function section(sections, heading, values) {
  const items = values.slice(0, 200).map(textValue).filter(Boolean);
  if (items.length) sections.push({ heading, items });
}

function card(subtype, title, subtitle, gallery, sections, meta) {
  return { kind: 'asset', subtype, title, subtitle, gallery, thumbnailDataUrl: gallery[0]?.dataUrl ?? null,
    sections, meta, source: subtitle };
}

async function imageGallery(reader, names, limit) {
  const gallery = [];
  const seen = new Set();
  for (const name of names) {
    if (gallery.length >= limit || seen.size >= 32) break;
    if (!localName(name) || !IMAGE_NAME.test(name) || seen.has(name)) continue;
    seen.add(name);
    const bytes = await reader.read(name);
    if (!bytes) continue;
    const raster = bytes.subarray(0, 8).equals(PNG) || bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ||
      bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!raster) continue;
    try {
      const png = await sharp(bytes, { limitInputPixels: 32 * MiB, failOn: 'error' })
        .rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      gallery.push({ label: path.posix.basename(name.replace(/\\/g, '/')), dataUrl: 'data:image/png;base64,' + png.toString('base64') });
    } catch { /* Continue with other texture pages. */ }
  }
  return gallery;
}

function parseAtlas(bytes) {
  const pages = [], regions = [];
  if (!bytes || bytes.length > MAX_JSON || bytes.includes(0)) return { pages, regions };
  const input = bytes.toString('utf8').replace(/^\uFEFF/, '');
  let page = null, inRegion = false;
  for (let start = 0; start < input.length;) {
    const end = input.indexOf('\n', start);
    const line = input.slice(start, end < 0 ? input.length : end).trim();
    start = end < 0 ? input.length : end + 1;
    if (!line) { page = null; inRegion = false; continue; }
    if (line.length > 1024) continue;
    if (!page) {
      if (!IMAGE_NAME.test(line) || !localName(line)) continue;
      page = { name: line, size: '' };
      if (pages.length >= 200) break;
      pages.push(page);
    } else if (!line.includes(':')) {
      inRegion = true;
      if (regions.length < 200) regions.push(line);
    } else if (!inRegion) {
      const size = /^size:\s*(\d{1,6})\s*,\s*(\d{1,6})\s*$/i.exec(line);
      if (size) page.size = size[1] + ' × ' + size[2];
    }
  }
  return { pages, regions };
}

function skelVersion(bytes) {
  if (!bytes) return '';
  function stringAt(offset) {
    let length = 0;
    for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
      const byte = bytes[offset++];
      length += (byte & 127) * 2 ** shift;
      if (byte & 128) continue;
      const end = offset + Math.max(length - 1, 0);
      if (length > 256 || end > bytes.length) return null;
      return { value: bytes.toString('utf8', offset, end), end };
    }
    return null;
  }
  // Older exports store a length-prefixed hash. Newer exports store two int32s.
  const hash = stringAt(0);
  for (const offset of [hash?.end, 8]) {
    if (offset === undefined) continue;
    const value = stringAt(offset)?.value;
    if (value && VERSION.test(value)) return value;
  }
  return '';
}

// Spine 3.8 stores names inside a stream of variable-length records. Walk the
// records through the last timeline so offsets are verified before exposing names.
function spine38Names(bytes) {
  if (!bytes || bytes.length > MAX_IMAGE || !/^3\.8\./.test(skelVersion(bytes))) return null;
  let pos = 0, operations = 0;
  const strings = [], skins = [], animations = [], audioEvents = [];
  const fail = () => { throw new RangeError(); };
  function skip(n) {
    if (n < 0 || n > bytes.length - pos || ++operations > 2_000_000) fail();
    pos += n;
  }
  function byte() { skip(1); return bytes[pos - 1]; }
  function flag() { const b = byte(); if (b > 1) fail(); return b === 1; }
  function uint() {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = byte();
      if (shift === 28 && b > 15) fail();
      value += (b & 127) * 2 ** shift;
      if (!(b & 128)) return value;
    }
    fail();
  }
  function str() {
    const length = uint();
    if (!length) return null;
    if (length > 65536) fail();
    const start = pos;
    skip(length - 1);
    return bytes.toString('utf8', start, pos);
  }
  function ref() {
    const index = uint();
    if (index > strings.length) fail();
    return index ? strings[index - 1] : null;
  }
  function count() { const n = uint(); if (n > 250000) fail(); return n; }
  function records(fn) { const n = count(); for (let i = 0; i < n; i++) fn(i); }
  function refs() { records(uint); }
  function recordName(list, name) {
    if (typeof name !== 'string' || !name || /[\u0000-\u001f\uFFFD]/.test(name)) fail();
    if (list.length < 200) list.push(name.slice(0, 1024));
  }
  function vertices(n) {
    if (!flag()) { skip(n * 8); return; }
    for (let i = 0; i < n; i++) records(() => { uint(); skip(12); });
  }
  let nonessential;
  function attachment() {
    ref(); // Attachment key in its slot.
    ref(); // Optional attachment name override.
    switch (byte()) {
      case 0: ref(); skip(7 * 4 + 4); break; // Region.
      case 1: vertices(count()); if (nonessential) skip(4); break; // Bounding box.
      case 2: { // Mesh.
        ref(); skip(4);
        const n = count();
        skip(n * 8); skip(count() * 2); vertices(n); uint();
        if (nonessential) { skip(count() * 2); skip(8); }
        break;
      }
      case 3: // Linked mesh.
        ref(); skip(4); ref(); ref(); flag(); if (nonessential) skip(8); break;
      case 4: { // Path.
        flag(); flag();
        const n = count();
        if (n % 3) fail();
        vertices(n); skip(n / 3 * 4); if (nonessential) skip(4);
        break;
      }
      case 5: skip(12); if (nonessential) skip(4); break; // Point.
      case 6: uint(); vertices(count()); if (nonessential) skip(4); break; // Clipping.
      default: fail();
    }
  }
  function slots(n) {
    for (let i = 0; i < n; i++) { uint(); records(attachment); }
  }
  function frames(readFrame, curved = true) {
    const n = count();
    for (let i = 0; i < n; i++) {
      readFrame();
      if (curved && i + 1 < n) {
        const curve = byte();
        if (curve === 2) skip(16);
        else if (curve > 2) fail();
      }
    }
  }
  function animation() {
    records(() => { // Slot timelines.
      uint();
      records(() => {
        const kind = byte();
        if (kind === 0) frames(() => { skip(4); ref(); }, false);
        else if (kind === 1 || kind === 2) frames(() => skip(kind === 1 ? 8 : 12));
        else fail();
      });
    });
    records(() => { // Bone timelines.
      uint();
      records(() => {
        const kind = byte();
        if (kind > 3) fail();
        frames(() => skip(kind === 0 ? 8 : 12));
      });
    });
    records(() => { uint(); frames(() => { skip(13); flag(); flag(); }); }); // IK.
    records(() => { uint(); frames(() => skip(20)); }); // Transform.
    records(() => { // Path timelines.
      uint();
      records(() => {
        const kind = byte();
        if (kind > 2) fail();
        frames(() => skip(kind === 2 ? 12 : 8));
      });
    });
    records(() => { // Deform timelines, grouped by skin and slot.
      uint();
      records(() => {
        uint();
        records(() => {
          ref();
          frames(() => { skip(4); const n = count(); if (n) { uint(); skip(n * 4); } });
        });
      });
    });
    records(() => { skip(4); records(() => { uint(); uint(); }); }); // Draw order.
    records(() => { // Events.
      skip(4);
      const index = uint();
      if (index >= audioEvents.length) fail();
      uint(); skip(4); if (flag()) str(); if (audioEvents[index]) skip(8);
    });
  }
  try {
    str();
    if (!/^3\.8\./.test(str() || '')) return null;
    skip(16);
    nonessential = flag();
    if (nonessential) { skip(4); str(); str(); }
    records(() => strings.push(str()));
    records(i => { // Bones.
      str(); if (i) uint();
      skip(32); uint(); flag(); if (nonessential) skip(4);
    });
    records(() => { str(); uint(); skip(8); ref(); uint(); }); // Slots.
    records(() => { // IK constraints.
      str(); uint(); flag(); refs(); uint(); skip(9); flag(); flag(); flag();
    });
    records(() => { // Transform constraints.
      str(); uint(); flag(); refs(); uint(); flag(); flag(); skip(40);
    });
    records(() => { // Path constraints.
      str(); uint(); flag(); refs(); uint(); uint(); uint(); uint(); skip(20);
    });
    const defaultSlots = count();
    if (defaultSlots) { skins.push('default'); slots(defaultSlots); }
    records(() => { recordName(skins, ref()); refs(); refs(); refs(); refs(); slots(count()); });
    records(() => { // Event definitions.
      ref(); uint(); skip(4); str();
      const hasAudio = str() !== null;
      if (hasAudio) skip(8);
      audioEvents.push(hasAudio);
    });
    records(() => { recordName(animations, str()); animation(); });
    return pos === bytes.length ? { skins, animations } : null;
  } catch { return null; }
}

async function spinePreview(filePath, options = {}) {
  const ext = path.extname(filePath).toLowerCase();
  if (!['.atlas', '.skel', '.spine'].includes(ext)) return null;
  const stem = path.basename(filePath, path.extname(filePath));
  const reader = companionReader(filePath, options);
  const atlas = parseAtlas(ext === '.atlas' ? await readPreviewFile(filePath, MAX_JSON) : await reader.read(stem + '.atlas', MAX_JSON));
  if (ext === '.atlas' && !atlas.pages.length) return null;
  let version = '', binary = null;
  if (ext === '.skel') {
    const size = (await fs.lstat(filePath)).size;
    binary = size > MAX_IMAGE ? await readChecked(filePath, 512, true) : await readPreviewFile(filePath, MAX_IMAGE);
    version = skelVersion(binary);
    if (!version) return null;
  } else if (ext === '.spine') {
    const prefix = await readChecked(filePath, 64 * 1024, true);
    version = /(?:^|[^\w.])([1-9]\d?\.\d{1,3}\.(?:\d{1,4}|x)(?:-beta)?)(?![\w.])/i.exec(prefix.toString('latin1'))?.[1] || '';
  }
  const doc = parseJson(await reader.read(stem + '.json', MAX_JSON));
  const skeleton = doc?.skeleton;
  if (!version && typeof skeleton?.spine === 'string' && VERSION.test(skeleton.spine)) version = skeleton.spine;
  const jsonSkins = doc?.skins && typeof doc.skins === 'object';
  const jsonAnimations = doc?.animations && typeof doc.animations === 'object' && !Array.isArray(doc.animations);
  if (ext === '.atlas' && (!version || !jsonSkins || !jsonAnimations)) binary = await reader.read(stem + '.skel');
  if (!version) version = skelVersion(binary);
  const binaryNames = (!jsonSkins || !jsonAnimations) && spine38Names(binary);
  const names = atlas.pages.map(page => page.name);
  if (ext !== '.atlas') names.push(stem + '.png');
  const gallery = await imageGallery(reader, names, 12);
  const meta = version || ext === '.spine' ? [{ label: t('버전'), value: version || t('알 수 없음') }] : [];
  const sections = [];
  section(sections, t('아틀라스 페이지'), atlas.pages.map(page => page.name + (page.size ? ' · ' + page.size : '')));
  section(sections, t('리전'), atlas.regions);
  const skins = Array.isArray(doc?.skins) ? doc.skins.slice(0, 200).map(skin => skin?.name) : objectNames(doc?.skins);
  section(sections, t('스킨'), jsonSkins ? skins : binaryNames?.skins || []);
  section(sections, t('애니메이션'), jsonAnimations ? objectNames(doc.animations) : binaryNames?.animations || []);
  const result = card('spine', stem, 'Spine ' + ext.slice(1).toUpperCase(), gallery, sections, meta);
  if (ext === '.spine' || (binary && version && !version.startsWith('3.8.'))) {
    result.note = t('정적 미리보기입니다. 같은 이름으로 내보낸 JSON과 아틀라스가 있으면 스킨·애니메이션 이름과 텍스처를 표시합니다. 애니메이션 재생은 지원하지 않습니다.');
  } else if (binary && !binaryNames && (!jsonSkins || !jsonAnimations)) {
    result.note = t('이 Spine 바이너리의 스킨·애니메이션 목록을 읽을 수 없습니다. 같은 이름의 내보낸 JSON이 있으면 함께 표시합니다.');
  }
  return result;
}

function liveReferences(doc) {
  const refs = doc?.FileReferences;
  return refs && typeof refs === 'object' && !Array.isArray(refs) ? refs : null;
}

function objectNames(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.keys(value).slice(0, 200);
}

function liveSections(refs) {
  const sections = [];
  if (!refs) return sections;
  section(sections, 'MOC', [refs.Moc]);
  section(sections, t('텍스처'), Array.isArray(refs.Textures) ? refs.Textures : []);
  section(sections, t('물리'), [refs.Physics]);
  section(sections, t('포즈'), [refs.Pose]);
  if (Array.isArray(refs.Expressions)) section(sections, t('표정'), refs.Expressions.slice(0, 200).map(expr => expr?.Name || expr?.File));
  const motions = refs.Motions;
  if (motions && typeof motions === 'object' && !Array.isArray(motions)) {
    for (const group of Object.keys(motions).slice(0, 64)) {
      const clips = motions[group];
      if (Array.isArray(clips)) {
        const items = clips.slice(0, 200).map(clip => textValue(clip?.File)).filter(Boolean);
        sections.push({ heading: t('모션 · {0} ({1})', textValue(group), clips.length), items });
      }
    }
  }
  return sections;
}

async function companionModel(reader, filePath, stem, siblings) {
  const names = new Set([stem + '.model3.json', ...siblings.filter(entry => entry.isFile() && /\.model3\.json$/i.test(entry.name)).map(entry => entry.name)]);
  const directory = path.dirname(path.resolve(filePath));
  for (const name of [...names].slice(0, 16)) {
    const doc = parseJson(await reader.read(name, MAX_JSON));
    const mocName = localName(liveReferences(doc)?.Moc);
    if (mocName && path.relative(path.resolve(filePath), path.resolve(directory, mocName)) === '') return doc;
  }
  return null;
}

async function mocTextures(reader, stem, siblings) {
  const names = [stem + '.png'];
  const folders = new Set(['textures']);
  for (const entry of siblings) {
    if (entry.isDirectory() && (entry.name.toLowerCase() === 'textures' || entry.name.startsWith(stem + '.') &&
        /\.(?:\d{2,5}|textures)$/i.test(entry.name))) folders.add(entry.name);
  }
  for (const folder of [...folders].slice(0, 8)) {
    for (const entry of await reader.list(folder)) {
      if (entry.isFile() && IMAGE_NAME.test(entry.name)) names.push(folder + '/' + entry.name);
      if (names.length >= 16) return names;
    }
  }
  return names;
}

function pngEnd(bytes, start) {
  const limit = Math.min(bytes.length, start + MAX_IMAGE);
  if (start + 33 > limit || bytes.readUInt32BE(start + 8) !== 13 || bytes.toString('ascii', start + 12, start + 16) !== 'IHDR') return 0;
  let sawData = false;
  for (let cursor = start + 8, count = 0; cursor + 12 <= limit && count < 8192; count++) {
    const len = bytes.readUInt32BE(cursor);
    if (len > limit - cursor - 12) return 0;
    const type = bytes.toString('ascii', cursor + 4, cursor + 8);
    cursor += len + 12;
    if (type === 'IDAT') sawData = true;
    if (type === 'IEND') return sawData && !len ? cursor : 0;
  }
  return 0;
}

async function embeddedLivePng(filePath, imageResult) {
  const bytes = await readPreviewFile(filePath, 64 * MiB);
  let search = 0;
  for (let count = 0; count < 64; count++) {
    const start = bytes.indexOf(PNG, search);
    if (start < 0) break;
    const end = pngEnd(bytes, start);
    search = start + PNG.length;
    if (!end) continue;
    try {
      return await imageResult(bytes.subarray(start, end), t('Live2D 내장 썸네일'));
    } catch { /* Other embedded PNGs may still decode. */ }
  }
  return null;
}

async function live2dPreview(filePath, options = {}, imageResult) {
  const name = path.basename(filePath);
  if (/\.(?:cmo3|can3)$/i.test(name)) return embeddedLivePng(filePath, imageResult);
  const reader = companionReader(filePath, options);
  const stem = name.replace(/\.(?:model3\.json|moc3)$/i, '');
  let doc, version, format, siblings;
  if (/\.model3\.json$/i.test(name)) {
    doc = parseJson(await readPreviewFile(filePath, MAX_JSON));
    if (!liveReferences(doc)) return null;
    version = Number.isSafeInteger(doc.Version) ? String(doc.Version) : textValue(doc.Version);
    format = 'Live2D model3.json';
  } else if (/\.moc3$/i.test(name)) {
    const header = await readChecked(filePath, 5, true);
    if (header.length !== 5 || header.toString('latin1', 0, 4) !== 'MOC3' || !header[4]) return null;
    version = ['','3.0','3.3','4.0','4.2','5.0'][header[4]] || 'MOC3 #' + header[4];
    format = 'Live2D Cubism MOC3';
    siblings = await reader.list();
    doc = await companionModel(reader, filePath, stem, siblings);
  } else return null;
  const refs = liveReferences(doc);
  const textures = Array.isArray(refs?.Textures) ? refs.Textures.slice(0, 32) : [];
  const names = [...textures, 'icon.png', 'preview.png'];
  let gallery = await imageGallery(reader, names, 8);
  if (!gallery.length && siblings) gallery = await imageGallery(reader, await mocTextures(reader, stem, siblings), 8);
  const meta = version ? [{ label: t('버전'), value: version }] : [];
  return card('live2d', stem, format, gallery, liveSections(refs), meta);
}

module.exports = { spinePreview, live2dPreview, companionReader, readPreviewFile };
