const { escapeHtml, rasterData } = require('./html-sanitize.cjs');
const { t } = require('./i18n.cjs');

const punctuation = /[!-/:-@[-`{-~]/;
const inlineSpecial = /[\\`*_~![\]\n]/g;

// Index matching delimiters once. Repeated unfinished links or code spans must
// never repeatedly search the unconsumed suffix.
function delimiters(text) {
  const ends = new Map(), brackets = [], parens = [], ticks = new Map();
  for (const run of text.matchAll(/`+/g)) {
    const prev = ticks.get(run[0].length);
    if (prev !== undefined) ends.set(prev, run.index);
    ticks.set(run[0].length, run.index);
  }
  const quotes = new Map(), lastQuote = new Map();
  for (const match of text.matchAll(/\\[\s\S]|["']/g)) {
    const ch = match[0];
    if (ch.length !== 1) continue;
    if (lastQuote.has(ch)) quotes.set(lastQuote.get(ch), match.index);
    lastQuote.set(ch, match.index);
  }
  const tokens = /[\\()[\]"']/g;
  let match;
  while ((match = tokens.exec(text))) {
    const token = match[0], pos = match.index;
    if (token === '\\') { if (punctuation.test(text[tokens.lastIndex] || ' ')) tokens.lastIndex++; continue; }
    if ((token === '"' || token === "'") && /\s/.test(text[pos - 1]) && text[parens.at(-1) - 1] === ']') {
      const end = quotes.get(pos);
      if (end !== undefined) {
        let after = end + 1;
        while (after < text.length && /\s/.test(text[after])) after++;
        if (text[after] === ')') tokens.lastIndex = end + 1;
      }
    } else if (token === '[') brackets.push(pos);
    else if (token === '(') parens.push(pos);
    else if (token === ']' && brackets.length) ends.set(brackets.pop(), pos);
    else if (token === ')' && parens.length) ends.set(parens.pop(), pos);
  }
  return ends;
}

function safeHref(url) {
  if (!url || /[\s\\\x00-\x1f\x7f]/.test(url)) return false;
  if (url.startsWith('#')) return true;
  if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return false;
  try { return ['https:', 'http:', 'mailto:'].includes(new URL(url).protocol); }
  catch { return false; }
}

function linkTarget(raw) {
  const dest = raw.trim();
  // Angle brackets allow spaces in local paths. The title is a separate,
  // quoted field and cannot contribute to the scheme used for validation.
  const split = dest[0] === '<' ? dest.indexOf('>') + 1 : dest.search(/\s/);
  const rest = split > 0 ? dest.slice(split).trim() : '';
  let url = dest, title = null;
  if ((rest[0] === '"' || rest[0] === "'") && rest.length >= 2 && rest.at(-1) === rest[0]) {
    url = dest.slice(0, split);
    title = rest.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  }
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
  return { url, title };
}

function imageMarkup(alt, src, title, resolveImage) {
  let data = src;
  if (!rasterData.test(data) && resolveImage && src && !/^(?:[a-z][\w+.-]*:|[\\/])/i.test(src)) data = resolveImage(src);
  if (typeof data === 'string' && rasterData.test(data))
    return '<img src="' + escapeHtml(data) + '" alt="' + escapeHtml(alt) + '"' +
      (title === null ? '' : ' title="' + escapeHtml(title) + '"') + ' loading="lazy">';
  return '<span class="md-image-placeholder" title="' + escapeHtml(title ?? src) + '">' + escapeHtml(t('[이미지: {0}]', alt)) + '</span>';
}

function inline(text, resolveImage, links = true) {
  if (!/[\\`*_~![\]\n]/.test(text)) return escapeHtml(text);
  const ends = text.includes('`') || text.includes('](') ? delimiters(text) : new Map();
  const output = [];
  const stack = [], open = { '*': [], _: [], '~': [] };
  const formats = { 1: ['<em>', '</em>'], 2: ['<strong>', '</strong>'], 3: ['<em><strong>', '</strong></em>'] };
  const special = new RegExp(inlineSpecial);
  let i = 0;
  while (i < text.length) {
    special.lastIndex = i;
    const match = special.exec(text);
    if (!match) { output.push(escapeHtml(text.slice(i))); break; }
    if (i < match.index) output.push(escapeHtml(text.slice(i, match.index)));
    i = match.index;
    const char = text[i++];
    if (char === '\n') { output.push('<br>'); continue; }
    if (char === '\\') {
      if (text[i] === '\n') { i++; output.push('<br>'); }
      else if (punctuation.test(text[i] || ' ')) output.push(escapeHtml(text[i++]));
      else output.push('\\');
      continue;
    }
    if (char === '`') {
      const start = i - 1;
      while (text[i] === char) i++;
      const end = ends.get(start);
      if (end !== undefined) {
        let code = text.slice(i, end).replace(/\n/g, ' ');
        if (code.startsWith(' ') && code.endsWith(' ') && /\S/.test(code)) code = code.slice(1, -1);
        output.push('<code>', escapeHtml(code), '</code>');
        i = end + i - start;
      } else output.push(text.slice(start, i));
      continue;
    }
    if (char === '[' || (char === '!' && text[i] === '[')) {
      const image = char === '!', start = image ? i : i - 1;
      const bracket = ends.get(start), end = ends.get(bracket + 1);
      if ((links || image) && bracket !== undefined && text[bracket + 1] === '(' && end !== undefined) {
        const label = text.slice(start + 1, bracket);
        const { url, title } = linkTarget(text.slice(bracket + 2, end));
        if (image) output.push(imageMarkup(label, url, title, resolveImage));
        else {
          const content = inline(label, resolveImage, false);
          if (safeHref(url)) {
            const escaped = escapeHtml(url);
            output.push('<a href="', escaped, '" data-external-href="', escaped, '" rel="noopener noreferrer"',
              title === null ? '' : ' title="' + escapeHtml(title) + '"', '>', content, '</a>');
          } else output.push(content);
        }
        i = end + 1;
      } else output.push(char);
      continue;
    }
    if (char !== '*' && char !== '_' && char !== '~') { output.push(char); continue; }
    const start = i - 1;
    while (text[i] === char) i++;
    let count = i - start;
    const before = text[start - 1] || ' ', after = text[i] || ' ';
    if (count > 3 || (char === '~' && count !== 2) || (char === '_' && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after))) {
      output.push(text.slice(start, i)); continue;
    }
    if (!/\s/.test(before)) {
      while (count && open[char].length) {
        const opener = open[char].at(-1);
        const width = Math.min(count, opener.count);
        const [begin, end] = char === '~' ? ['<del>', '</del>'] : formats[width];
        while (stack.at(-1) !== opener) {
          const crossed = stack.pop();
          open[crossed.char].pop();
        }
        opener.count -= width;
        output[opener.slot] = char.repeat(opener.count) + begin + output[opener.slot].slice(opener.count + width);
        output.push(end);
        count -= width;
        if (!opener.count) { stack.pop(); open[char].pop(); }
      }
    }
    if (count) {
      if (!/\s/.test(after)) {
        const opener = { char, count, slot: output.length };
        stack.push(opener); open[char].push(opener);
      }
      output.push(char.repeat(count));
    }
  }
  return output.join('');
}

const heading = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const fence = /^ {0,3}(`{3,}|~{3,})([\s\S]*)$/;
const quote = /^ {0,3}>[ \t]?/;
const list = /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]+|$)/;
const setext = /^ {0,3}(=+|-+)[ \t]*$/;

function markerWidth(marker) {
  let column = 0;
  for (const ch of marker) column += ch === '\t' ? 4 - column % 4 : 1;
  return column;
}

function stripListIndent(line, indent) {
  let i = 0, column = 0;
  while (column < indent) {
    const ch = line[i++];
    if (ch === ' ') column++;
    else if (ch === '\t') column += 4 - column % 4;
    else return null;
  }
  // Only expand a tab crossing the container boundary. Content, including
  // tabs in a nested fenced code block, keeps its original bytes.
  return ' '.repeat(column - indent) + line.slice(i);
}
function rule(line) {
  if (!/^ {0,3}[-*_]/.test(line)) return false;
  const marks = line.replace(/[ \t]/g, '');
  return marks.length >= 3 && /^(-+|\*+|_+)$/.test(marks);
}

function cells(line) {
  const parts = [];
  let cell = '';
  const row = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && row[i + 1] === '|') { cell += '|'; i++; }
    else if (row[i] === '|') { parts.push(cell.trim()); cell = ''; }
    else cell += row[i];
  }
  parts.push(cell.trim());
  return parts;
}
function tableAlignment(header, delimiter) {
  if (!delimiter || !header.includes('|') || !delimiter.includes('|') || !/^[\s|:-]+$/.test(delimiter)) return null;
  const cols = cells(delimiter);
  if (!cols.every(col => /^:?-{3,}:?$/.test(col)) || cells(header).length !== cols.length) return null;
  return cols.map(col => col.endsWith(':') ? (col.startsWith(':') ? 'center' : 'right') : col.startsWith(':') ? 'left' : '');
}

function renderMarkdown(text, { resolveLocalImage } = {}) {
  let imageCount = 0;
  function resolveImage(src) {
    if (imageCount >= 10) return null;
    const image = resolveLocalImage(src);
    if (typeof image === 'string' && rasterData.test(image)) imageCount++;
    return image;
  }
  const format = text => inline(text, resolveLocalImage ? resolveImage : null);
  function blocks(lines, depth) {
    const html = [];
    if (depth >= 24) return '<p>' + escapeHtml(lines.join('\n')) + '</p>';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i++];
      if (!line.trim()) continue;
      const code = fence.exec(line);
      if (code) {
        const lang = /^[\w+-]{1,64}(?=\s|$)/.exec(code[2].trim())?.[0] || '';
        const body = [];
        while (i < lines.length) {
          const next = lines[i++], stripped = next.trimEnd();
          const closing = /^ {0,3}(`+|~+)$/.exec(stripped);
          if (closing && closing[1][0] === code[1][0] && closing[1].length >= code[1].length) break;
          body.push(next);
        }
        html.push('<pre class="md-code-block" data-lang="', lang, '"><code', lang ? ' class="language-' + lang + '"' : '', '>', escapeHtml(body.join('\n')), '</code></pre>');
        continue;
      }
      const h = heading.exec(line);
      if (h) {
        const tag = 'h' + h[1].length;
        let title = line.slice(h[0].length).trimEnd();
        let end = title.length;
        while (title[end - 1] === '#') end--;
        if (end < title.length && (!end || /\s/.test(title[end - 1]))) title = title.slice(0, end).trimEnd();
        html.push('<', tag, '>', format(title), '</', tag, '>');
        continue;
      }
      if (rule(line)) { html.push('<hr>'); continue; }
      if (quote.test(line)) {
        const body = [line.replace(quote, '')];
        while (i < lines.length && quote.test(lines[i])) body.push(lines[i++].replace(quote, ''));
        html.push('<blockquote>', blocks(body, depth + 1), '</blockquote>');
        continue;
      }
      const first = list.exec(line);
      if (first) {
        const ordered = /\d/.test(first[2][0]), tag = ordered ? 'ol' : 'ul';
        const start = parseInt(first[2], 10);
        html.push('<', tag, ordered && start !== 1 ? ' start="' + start + '"' : '', '>');
        const items = [];
        let loose = false, marker = first;
        const sibling = m => m && m[1].length === first[1].length && ordered === /\d/.test(m[2][0]);
        do {
          const content = [lines[i - 1].slice(marker[0].length)];
          const indent = markerWidth(marker[0]);
          while (i < lines.length) {
            const blankStart = i;
            while (i < lines.length && !lines[i].trim()) i++;
            if (i === lines.length) break;
            const next = lines[i], stripped = stripListIndent(next, indent);
            if (i > blankStart) {
              if (stripped === null) {
                if (sibling(list.exec(next)) && !rule(next)) loose = true;
                break;
              }
              loose = true;
              for (let n = blankStart; n < i; n++) content.push('');
            }
            if (stripped !== null) content.push(stripped);
            else {
              const previous = content.at(-1);
              if (!previous.trim() || fence.test(previous) || heading.test(previous) || heading.test(next) ||
                  quote.test(next) || fence.test(next) || list.test(next) || rule(next) || setext.test(next) ||
                  tableAlignment(next, lines[i + 1])) break;
              content.push(next.trimStart());
            }
            i++;
          }
          items.push(content);
          marker = i < lines.length && list.exec(lines[i]);
          if (!sibling(marker) || rule(lines[i])) break;
          i++;
        } while (marker);
        for (const content of items) {
          const task = /^\[([ xX])\](?:\s+|$)/.exec(content[0]);
          if (task) {
            content[0] = content[0].slice(task[0].length);
            html.push('<li class="md-task-item"><input type="checkbox" disabled', task[1] === ' ' ? '' : ' checked', '> ');
          } else html.push('<li>');
          const rendered = !loose && content.length === 1 && !/^[\s#>~`*+_\d-]/.test(content[0]) ? format(content[0]) : blocks(content, depth + 1);
          if (!loose && rendered.startsWith('<p>')) {
            const end = rendered.indexOf('</p>');
            html.push(rendered.slice(3, end), rendered.slice(end + 4));
          } else html.push(rendered);
          html.push('</li>');
        }
        html.push('</', tag, '>');
        continue;
      }
      const align = tableAlignment(line, lines[i]);
      if (align) {
        const row = (line, tag) => {
          const columns = cells(line);
          html.push('<tr>');
          for (let n = 0; n < Math.min(columns.length, align.length); n++) {
            html.push('<', tag, align[n] ? ' style="text-align:' + align[n] + '"' : '', '>', format(columns[n]), '</', tag, '>');
          }
          if (columns.length < align.length) html.push('<td colspan="', String(align.length - columns.length), '"></td>');
          html.push('</tr>');
        };
        i++;
        html.push('<div class="md-table-wrap"><table><thead>');
        row(line, 'th');
        html.push('</thead><tbody>');
        while (i < lines.length && lines[i].includes('|')) row(lines[i++], 'td');
        html.push('</tbody></table></div>');
        continue;
      }
      const paragraph = [line];
      let paragraphTag = 'p';
      while (i < lines.length) {
        const next = lines[i];
        const underline = setext.exec(next);
        if (underline) {
          paragraphTag = underline[1][0] === '=' ? 'h1' : 'h2';
          i++;
          break;
        }
        if (!next.trim() || heading.test(next) || fence.test(next) || quote.test(next) || list.test(next) || rule(next) || tableAlignment(next, lines[i + 1])) break;
        paragraph.push(lines[i++]);
      }
      html.push('<', paragraphTag, '>', format(paragraph.join('\n')), '</', paragraphTag, '>');
    }
    return html.join('');
  }
  return blocks(text.replace(/\r\n?/g, '\n').split('\n'), 0);
}

module.exports = { renderMarkdown };
