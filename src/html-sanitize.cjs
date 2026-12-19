const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { within } = require('./library.cjs');

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(value) {
  return /[&<>"']/.test(value) ? value.replace(/[&<>"']/g, character => entities[character]) : value;
}

const imageTypes = new Map(Object.entries({
  png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', avif: 'avif', bmp: 'bmp', ico: 'x-icon',
}));
const rasterData = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp);base64,[a-z0-9+/]+=*$/i;

function createResourceReader({ filePath, root, archiveDepth = 0, dependencies = new Map(), cacheDependencies }, imageLimit = Infinity) {
  let images = 0, imageBytes = 0, styles = 0, attempts = 0;
  const totalLimit = Number.isFinite(imageLimit) ? imageLimit * 512 * 1024 : 2 * 1024 * 1024;
  async function read(src, style) {
    if (!filePath || !root || archiveDepth !== 0 || attempts >= 128) return null;
    if (style ? styles >= 10 : images >= imageLimit || imageBytes >= totalLimit) return null;
    let target;
    try {
      const relative = decodeURIComponent(src.split(/[?#]/, 1)[0]);
      if (!relative || /^[\\/]/.test(relative) || /[\\:<>"|?*\x00-\x1f]/.test(relative)) return null;
      const parts = relative.split('/');
      if (parts.some(p => p !== '..' && p !== '.' && (/[ .]$/.test(p) || /^(?:con|nul|prn|aux|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(p)))) return null;
      const ext = path.extname(relative).slice(1).toLowerCase();
      if (style ? ext !== 'css' : !imageTypes.has(ext)) return null;
      target = path.resolve(path.dirname(filePath), relative);
      if (!within(root, target)) return null;
      attempts++;
      if ((await fs.lstat(root)).isSymbolicLink()) return null;
      const base = await fs.realpath(root);
      let current = path.resolve(root);
      for (const part of path.relative(current, target).split(path.sep)) {
        current = path.join(current, part);
        if ((await fs.lstat(current)).isSymbolicLink()) return null;
      }
      const real = await fs.realpath(target);
      if (!within(base, real)) return null;
      const stat = await fs.lstat(real);
      const limit = style ? 256 * 1024 : Math.min(512 * 1024, totalLimit - imageBytes);
      if (!stat.isFile()) return null;
      const exceedsLimit = metadata => {
        if (metadata.size <= limit) return false;
        (cacheDependencies ?? dependencies).set(real, { path: real, size: metadata.size, modified: metadata.mtimeMs });
        return true;
      };
      if (exceedsLimit(stat)) return null;
      const file = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      try {
        const opened = await file.stat();
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || !opened.isFile() ||
            !within(base, await fs.realpath(target)) || exceedsLimit(opened)) return null;
        const bytes = Buffer.alloc(opened.size);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        const after = await file.stat();
        if (offset !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) return null;
        dependencies.set(real, { path: real, size: opened.size, modified: opened.mtimeMs });
        const data = bytes;
        if (style) { styles++; return data.toString('utf8'); }
        images++;
        imageBytes += offset;
        return 'data:image/' + imageTypes.get(ext) + ';base64,' + data.toString('base64');
      } finally { await file.close(); }
    } catch (error) {
      if (target && error.code === 'ENOENT') cacheDependencies?.set(target, { path: target, missing: true });
      return null;
    }
  }
  return { image: src => read(src, false), stylesheet: src => read(src, true) };
}

// Rebuild CSS declarations from literal values and known layout/color functions.
// Functions that can interpret strings as resource URLs are never serialized.
const functions = new Set('rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient calc min max clamp var repeat minmax fit-content translate translatex translatey translatez translate3d scale scalex scaley rotate skew matrix cubic-bezier steps blur brightness contrast grayscale opacity drop-shadow'.split(' '));
// Yield structural punctuation only outside strings and comments. Keep raw
// string contents for serialization and reject CSS escapes before output.
function* cssTokens(css) {
  let start = 0, prefix = '', quote = '';
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '\\') { i++; continue; }
    if (quote) {
      if (ch === quote) quote = '';
      else if (/[\n\r\f]/.test(ch)) return;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '/' && css[i + 1] === '*') {
      prefix += css.slice(start, i);
      const end = css.indexOf('*/', i + 2);
      if (end === -1) { yield [prefix.trim(), '']; return; }
      i = end + 1;
      start = i + 1;
    } else if (ch === ';' || ch === '{' || ch === '}') {
      yield [(prefix + css.slice(start, i)).trim(), ch];
      start = i + 1;
      prefix = '';
    }
  }
  if (!quote) yield [(prefix + css.slice(start)).trim(), ''];
}

function declaration(item) {
  const sep = item.indexOf(':');
  if (sep < 1) return '';
  const name = item.slice(0, sep).trim(), value = item.slice(sep + 1).trim();
  if (!/^(?:--)?[a-z][\w-]*$/i.test(name) || /^(?:behavior|-moz-binding)$/i.test(name)) return '';
  if (/[\\@<>\x00-\x08\x0e-\x1f]/.test(value) || /\/\*|(?:https?|file|javascript|data):|\/\//i.test(value)) return '';
  if (value.includes('(') && [...value.matchAll(/([-\w]+)\s*(\()?/g)].some(m => m[2] && !functions.has(m[1].toLowerCase()))) return '';
  return name + ':' + value;
}

function declarations(css) {
  const safe = [];
  for (const [part, boundary] of cssTokens(css)) {
    if (boundary === '{' || boundary === '}') return '';
    const value = declaration(part);
    if (value) safe.push(value);
  }
  return safe.join(';');
}

function safeMedia(query) {
  if (/[^\w\s():.,/%-]|\/\*|\*\/|expression|url\s*\(/i.test(query)) return false;
  let depth = 0;
  for (const ch of query) {
    if (ch === '(') depth++;
    if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

function stylesheet(css, media = '') {
  media = media.trim();
  if (media && !safeMedia(media)) return '';
  const output = [], stack = [];
  for (const [part, boundary] of cssTokens(css)) {
    const parent = stack.at(-1);
    if (boundary === '{') {
      let kind = 'skip';
      if ((!parent || parent === 'group') && part && !/[\\<\x00-\x08\x0e-\x1f]/.test(part)) {
        if (/^@media\s/i.test(part)) {
          if (safeMedia(part.slice(6).trim())) kind = 'group';
        } else if (!/[@]|\/\*|url\s*\(/i.test(part)) kind = 'rule';
      }
      stack.push(kind);
      if (kind !== 'skip') output.push(part, '{');
      continue;
    }
    if (parent === 'rule') {
      const value = declaration(part);
      if (value) output.push(value, ';');
    }
    if (boundary === '}' && stack.length && stack.pop() !== 'skip') {
      if (output.at(-1) === ';') output.pop();
      output.push('}');
    }
  }
  while (stack.length) if (stack.pop() !== 'skip') output.push('}');
  const rules = output.join('');
  return media && rules ? '@media ' + media + '{' + rules + '}' : rules;
}

const allowed = new Set('a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label li main mark nav ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr'.split(' '));
const rawElements = new Set('script iframe object applet frameset noscript template svg math title textarea xmp noembed noframes plaintext'.split(' '));
const headElements = new Set('html title style link meta base noscript script template'.split(' '));
const simpleAttrs = new Set('id class lang dir title alt width height colspan rowspan scope start reversed open align'.split(' '));
const voidElements = new Set('br col hr img input wbr'.split(' '));
function decodeAttribute(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0' };
  return value.replace(/&(?:#(x[\da-f]+|\d+);?|([a-z]+);)/gi, (original, number, name) => {
    if (!number) return Object.hasOwn(named, name.toLowerCase()) ? named[name.toLowerCase()] : original;
    const code = number[0].toLowerCase() === 'x' ? parseInt(number.slice(1), 16) : Number(number);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

function attributes(raw) {
  const attrs = new Map();
  const pattern = /([^\s="'<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gy;
  let index = 0;
  while (index < raw.length) {
    if (/[\s/]/.test(raw[index])) { index++; continue; }
    pattern.lastIndex = index;
    const match = pattern.exec(raw);
    if (!match) break;
    index = pattern.lastIndex;
    const key = match[1].toLowerCase();
    if (!attrs.has(key)) attrs.set(key, decodeAttribute(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return attrs;
}

async function safeAttrs(tag, attrs, reader) {
  const output = [];
  for (const [key, value] of attrs) {
    let safeValue = value;
    if (tag === 'a' && key === 'href') {
      if (/^https?:\/\//i.test(value) && URL.canParse(value)) output.push(' data-href="', escapeHtml(value), '"');
      continue;
    }
    if (key === 'style') safeValue = declarations(value);
    else if (tag === 'img' && key === 'src') {
      safeValue = rasterData.test(value) ? value : await reader.image(value);
      if (!safeValue) continue;
    } else if (!simpleAttrs.has(key)) continue;
    output.push(' ', key, '="', escapeHtml(safeValue), '"');
  }
  if (tag === 'input') {
    const type = attrs.get('type')?.toLowerCase();
    output.push(' disabled type="', ['checkbox', 'radio'].includes(type) ? type : 'text', '"');
    if (attrs.has('checked')) output.push(' checked');
  }
  return output.join('');
}

const headStart = '<meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:;">' +
  '<style data-all-viewer-base>html{background:#ffffff;color:#1f2430;}</style>';

async function sanitizeHtmlDocument(rawHtml, options = {}) {
  const reader = createResourceReader(options);
  const head = [], body = [];
  let htmlAttrs = '', bodyAttrs = '', inHead = false, index = 0;
  const namePattern = /<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])/iy;
  while (index < rawHtml.length) {
    const open = rawHtml.indexOf('<', index);
    const text = rawHtml.slice(index, open < 0 ? rawHtml.length : open);
    if (inHead && /\S/.test(text)) inHead = false;
    if (!inHead) body.push(text);
    if (open < 0) break;
    if (rawHtml.startsWith('<!--', open)) {
      const end = rawHtml.indexOf('-->', open + 4);
      index = end < 0 ? rawHtml.length : end + 3;
      continue;
    }
    namePattern.lastIndex = open;
    const tag = namePattern.exec(rawHtml);
    if (!tag && !/^<!doctype\b/i.test(rawHtml.slice(open, open + 12))) {
      inHead = false;
      body.push('&lt;');
      index = open + 1;
      continue;
    }
    const attrStart = tag ? namePattern.lastIndex : open + 2;
    let quote = '', end = attrStart;
    for (; end < rawHtml.length; end++) {
      const c = rawHtml[end];
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    index = end + 1;
    if (!tag || end === rawHtml.length) continue;
    const name = tag[2].toLowerCase(), closing = !!tag[1];
    if (name === 'head') { inHead = !closing; continue; }
    if (!closing && !headElements.has(name)) inHead = false;
    if (closing) {
      if (!inHead && allowed.has(name) && !voidElements.has(name)) body.push('</', name, '>');
      continue;
    }
    if ((name === 'svg' || name === 'math') && rawHtml[end - 1] === '/') continue;
    const attrs = attributes(rawHtml.slice(attrStart, end));
    if (rawElements.has(name) || name === 'style') {
      const close = new RegExp('</' + name + '(?=[\\s/>])', 'ig');
      close.lastIndex = index;
      const match = close.exec(rawHtml);
      if (name === 'style') {
        const css = stylesheet(rawHtml.slice(index, match?.index ?? rawHtml.length), attrs.get('media'));
        if (css) head.push('<style>', css, '</style>');
      }
      if (name === 'title' && inHead) head.push('<title>', escapeHtml(decodeAttribute(rawHtml.slice(index, match?.index ?? rawHtml.length))), '</title>');
      const closeEnd = match ? rawHtml.indexOf('>', close.lastIndex) : -1;
      index = closeEnd === -1 ? rawHtml.length : closeEnd + 1;
      continue;
    }
    if (name === 'link' && attrs.get('rel')?.trim().toLowerCase() === 'stylesheet') {
      const media = (attrs.get('media') || '').trim();
      if (!safeMedia(media)) continue;
      const css = await reader.stylesheet(attrs.get('href') || '');
      if (css) head.push('<style>', stylesheet(css, media), '</style>');
    } else if (name === 'html') htmlAttrs = await safeAttrs(name, attrs, reader);
    else if (name === 'body') bodyAttrs = await safeAttrs(name, attrs, reader);
    else if (!inHead && allowed.has(name)) body.push('<', name, await safeAttrs(name, attrs, reader), '>');
  }
  return '<!doctype html><html' + htmlAttrs + '><head>' + headStart + head.join('') + '</head><body' + bodyAttrs + '>' + body.join('') + '</body></html>';
}

module.exports = { sanitizeHtmlDocument, createResourceReader, escapeHtml, rasterData, decodeAttribute };
