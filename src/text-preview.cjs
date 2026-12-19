const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { renderMarkdown } = require('./markdown.cjs');
const { sanitizeHtmlDocument, createResourceReader } = require('./html-sanitize.cjs');
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 200000;

// ICU's EUC-KR decoder on Node can omit the Windows-949 Hangul extension.
// Its extra syllables are in Unicode order, excluding the 2,350 KS X 1001 ones.
let extraHangul;
function cp949Text(bytes, partial) {
  const decoder = new TextDecoder('euc-kr');
  let text = '', start = 0;
  let i = 0;
  for (; i + 1 < bytes.length; i++) {
    const lead = bytes[i], trail = bytes[i + 1];
    if (lead >= 0xa1 && lead <= 0xfe && trail >= 0xa1 && trail <= 0xfe) { i++; continue; }
    if (lead < 0x81 || lead > 0xc6) continue;
    let column;
    if (trail >= 0x41 && trail <= 0x5a) column = trail - 0x41;
    else if (trail >= 0x61 && trail <= 0x7a) column = 26 + trail - 0x61;
    else if (trail >= 0x81 && trail <= (lead < 0xa1 ? 0xfe : 0xa0)) column = 52 + trail - 0x81;
    else continue;
    const index = lead < 0xa1 ? (lead - 0x81) * 178 + column : 32 * 178 + (lead - 0xa1) * 84 + column;
    if (index >= 8822) continue;
    if (!extraHangul) {
      const base = new Set();
      for (let row = 0xb0; row <= 0xc8; row++) {
        for (let col = 0xa1; col <= 0xfe; col++) base.add(decoder.decode(Uint8Array.of(row, col)));
      }
      extraHangul = [];
      for (let code = 0xac00; code <= 0xd7a3; code++) {
        const syllable = String.fromCharCode(code);
        if (!base.has(syllable)) extraHangul.push(syllable);
      }
    }
    if (start < i) text += decoder.decode(bytes.subarray(start, i));
    text += extraHangul[index];
    i++;
    start = i + 1;
  }
  const pendingLead = partial && i === bytes.length - 1 && bytes[i] >= 0x81 && bytes[i] <= 0xfe;
  return text + decoder.decode(bytes.subarray(start, pendingLead ? i : bytes.length), { stream: partial });
}

function legacyText(bytes, partial) {
  let best;
  for (const [encoding, label] of [['euc-kr', 'CP949 / EUC-KR'], ['shift_jis', 'Shift-JIS'], ['gb18030', 'GB18030']]) {
    const text = encoding === 'euc-kr' ? cp949Text(bytes, partial) : new TextDecoder(encoding).decode(bytes, { stream: partial });
    let errors = 0, score = 0;
    for (const ch of text) {
      if (ch === '\ufffd') { errors++; continue; }
      if (ch <= '\x7f') continue;
      if (/[\x80-\x9f\ue000-\uf8ff]/.test(ch)) { score -= 10; continue; }
      if (encoding === 'euc-kr' && /[가-힣]/.test(ch)) {
        score += /[가나다라마바사아자차카타파하한글안녕하세요문서테스트입니을를은는이의에로]/.test(ch) ? 5 : 1;
      } else if (encoding === 'shift_jis') {
        if (/[ぁ-ヺ]/.test(ch)) score += 5;
        else if (/[日本語東京人年月時上下大小]/.test(ch)) score += 4;
        else if (/[ｦ-ﾟ]/.test(ch)) score += 0.6;
        else if (/[\u4e00-\u9fff]/.test(ch)) score += 0.8;
      } else if (encoding === 'gb18030' && /\p{Script=Han}/u.test(ch)) {
        score += /[的一是在不了有和人这中大为上个我以要他时来用们生到作地于出就分对成会可主发年你好世界中文简体字编码测试文件国汉阅读]/.test(ch) ? 5 : 0.6;
      }
    }
    if (!best || errors < best.errors || (errors === best.errors && score > best.score)) best = { text, label, errors, score };
  }
  return best;
}

function decodeText(bytes, partial = false) {
  let encoding = 'utf-8', label = 'UTF-8', start = 0;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = 'utf-16le'; label = 'UTF-16 LE'; start = 2; }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = 'utf-16be'; label = 'UTF-16 BE'; start = 2; }
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  else {
    // Older Windows editors also write UTF-16 without a BOM.
    const sample = bytes.subarray(0, 4096), pairs = Math.floor(sample.length / 2);
    let even = 0, odd = 0;
    for (let i = 0; i < pairs * 2; i++) if (sample[i] === 0) { if (i % 2) odd++; else even++; }
    if (pairs >= 4 && odd / pairs > .3 && even / pairs < .05) { encoding = 'utf-16le'; label = 'UTF-16 LE'; }
    else if (pairs >= 4 && even / pairs > .3 && odd / pairs < .05) { encoding = 'utf-16be'; label = 'UTF-16 BE'; }
  }
  const body = bytes.subarray(start);
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(body, { stream: partial }); }
  catch {
    ({ text, label } = legacyText(body, partial));
  }
  const controls = text.match(/[\u0000-\u0008\u000e-\u001f\u007f]/g)?.length || 0;
  if (text.includes('\0') || controls > Math.max(2, text.length * .01)) throw new Error(t("텍스트 파일이 아닌 바이너리 데이터입니다."));
  return { text: text.replace(/\r\n?/g, '\n'), encoding: label };
}

async function markdownPreviewHtml(text, options) {
  if (!options.root || options.archiveDepth !== 0) return renderMarkdown(text);
  const images = new Map();
  const html = renderMarkdown(text, { resolveLocalImage(src) {
    if (images.size < 128 && !images.has(src)) images.set(src, null);
  } });
  if (!images.size) return html;
  const reader = createResourceReader(options, 10);
  let resolved = false;
  for (const src of images.keys()) {
    const image = await reader.image(src);
    if (image) { images.set(src, image); resolved = true; }
  }
  if (!resolved) return html;
  return renderMarkdown(text, { resolveLocalImage: src => images.get(src) });
}

async function textPreview(filePath, { root = null, archiveDepth = 0, locale, cacheDependencies } = {}) {
  const file = await fs.open(filePath, 'r');
  try {
    const stat = await file.stat();
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_TEXT_BYTES));
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await file.read(buffer, read, buffer.length - read, read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    const decoded = decodeText(buffer.subarray(0, read), stat.size > read);
    const truncated = stat.size > read || decoded.text.length > MAX_TEXT_CHARS;
    // Do not cut a UTF-16 surrogate pair at the preview boundary.
    let text = decoded.text.slice(0, MAX_TEXT_CHARS);
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    const lines = text ? text.split('\n').length : 0;
    const common = { text, encoding: decoded.encoding, empty: !stat.size, truncated,
      note: truncated ? t("긴 파일은 앞부분 최대 1MB / {0}자까지 표시합니다.", MAX_TEXT_CHARS.toLocaleString(locale)) : undefined };
    const ext = path.extname(filePath).toLowerCase();
    const dependencies = new Map();
    // Direct callers have no worker to merge skipped resources into the result.
    const options = { filePath, root, archiveDepth, dependencies, cacheDependencies: cacheDependencies ?? dependencies };
    if (ext === '.md' || ext === '.markdown') {
      return { ...common, kind: 'markdown', html: await markdownPreviewHtml(text, options), dependencies: [...dependencies.values()],
        source: t("마크다운 · {0} · {1}줄{2}", decoded.encoding, lines.toLocaleString(locale), truncated ? t(" (앞부분)") : '') };
    }
    if (ext === '.html' || ext === '.htm') {
      return { ...common, kind: 'html', html: text ? await sanitizeHtmlDocument(text, options) : '', dependencies: [...dependencies.values()],
        source: t("HTML · {0} · {1}줄{2}", decoded.encoding, lines.toLocaleString(locale), truncated ? t(" (앞부분)") : '') };
    }
    return { ...common, kind: 'text', source: t("텍스트 · {0} · {1}줄{2}", decoded.encoding, lines.toLocaleString(locale), truncated ? t(" (앞부분)") : '') };
  } finally { await file.close(); }
}

module.exports = { textPreview, decodeText, legacyText, MAX_TEXT_BYTES, MAX_TEXT_CHARS };
