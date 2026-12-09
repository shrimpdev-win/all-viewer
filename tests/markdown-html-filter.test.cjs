const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { zipSync } = require('fflate');
const { renderMarkdown } = require('../src/markdown.cjs');
const { sanitizeHtmlDocument } = require('../src/html-sanitize.cjs');
const { textPreview, MAX_TEXT_CHARS } = require('../src/text-preview.cjs');
const { createPreview } = require('../src/preview.cjs');
const { setLanguage } = require('../src/i18n.cjs');

let temp, root, dir;
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/kX8AAAAASUVORK5CYII=', 'base64');
const imageSrc = 'data:image/png;base64,' + image.toString('base64');
before(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'all-viewer-rich-'));
  root = path.join(temp, 'library');
  dir = path.join(root, 'docs');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(root, 'dot 1.png'), image);
  await fs.writeFile(path.join(root, 'local.css'), '.local { color: blue; background: url(https://example.invalid/img); }');
  await fs.writeFile(path.join(temp, 'secret.css'), '.outside {color:red}');
});
after(async () => { if (temp) await fs.rm(temp, { recursive: true, force: true }); });
const options = () => ({ filePath: path.join(dir, 'page.html'), root });
const preview = name => createPreview(path.join(dir, name), { native: false, root });

test('long whitespace in HTML text and CSS media headers is bounded', async context => {
  const text = ' '.repeat(200000) + '1';
  for (const [name, input, check] of [
    ['HTML', '<' + text, html => assert.ok(html.includes('<body>&lt;' + text + '</body>'))],
    ['CSS', '<style>@media' + ' '.repeat(40000) + '&{}</style><p>end</p>', html => {
      assert.match(html, /<p>end<\/p>/); assert.doesNotMatch(html, /@media/);
    }],
  ]) {
    const start = performance.now();
    const html = await sanitizeHtmlDocument(input);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 500, name + ' took ' + elapsed + ' ms');
    context.diagnostic(name + ': ' + elapsed.toFixed(1) + ' ms');
    check(html);
  }
});

test('CSS selectors and quoted punctuation survive structural tokenization', async () => {
  const html = await sanitizeHtmlDocument('<style>ul > li { color: red; } a[href="x"]{color:blue}' +
    "input[type='text']{color:green}" + 'p[title="a;{}"]::before{content:"}x;{";color:gray}' +
    '.hidden\\31 {color:cyan}p[title="<"]{color:orange}</style>');
  for (const rule of ['ul > li{color:red}', 'a[href="x"]{color:blue}', "input[type='text']{color:green}",
    'p[title="a;{}"]::before{content:"}x;{";color:gray}']) assert.ok(html.includes(rule), rule);
  assert.doesNotMatch(html, /cyan|orange/);
});

test('omitted head/body end and start tags preserve text, comparisons and body markup', async () => {
  const head = '<html><head><title>x</title>';
  assert.match(await sanitizeHtmlDocument(head + '<h1>content</h1>'), /<title>x<\/title><\/head><body><h1>content<\/h1>/);
  assert.match(await sanitizeHtmlDocument(head + 'a < b and c > d'), /<body>a &lt; b and c > d<\/body>/);
  assert.match(await sanitizeHtmlDocument(head + '< symbol'), /<body>&lt; symbol<\/body>/);
});

test('style and linked stylesheet keep their media conditions, rejecting invalid attribute values', async () => {
  const html = await sanitizeHtmlDocument('<style media="print">p{display:none}</style>' +
    '<link rel="stylesheet" media="screen and (min-width: 50px)" href="../local.css">' +
    '<style media="screen;all">p{display:grid}</style>' +
    '<link rel="stylesheet" media="url(test)" href="../local.css"><p>hi</p>', options());
  assert.match(html, /<style>@media print\{p\{display:none\}\}<\/style>/);
  assert.match(html, /<style>@media screen and \(min-width: 50px\)\{\.local\{color:blue\}\}<\/style>/);
  assert.equal(html.split('.local').length - 1, 1); assert.doesNotMatch(html, /display:grid/);
});

test('linked stylesheets require a local CSS extension after decoding the path', async () => {
  await fs.writeFile(path.join(dir, 'secret.txt'), '.private{color:red}');
  await fs.writeFile(path.join(dir, 'styles.CSS'), '.allowed{color:blue}');
  const dependencies = new Map();
  const html = await sanitizeHtmlDocument('<link rel="stylesheet" href="secret.txt">' +
    '<link rel="stylesheet" href="secret.txt?style.css">' +
    '<link rel="stylesheet" href="styles%2eCSS?v=2#theme">', { ...options(), dependencies });
  assert.ok(html.includes('.allowed{color:blue}'));
  assert.ok(!html.includes('.private'));
  assert.deepEqual([...dependencies.keys()].map(file => path.basename(file)), ['styles.CSS']);
});

test('raw closing tags with attributes and empty foreign elements leave subsequent body intact', async () => {
  const html = await sanitizeHtmlDocument('<script>ignore</scriptish>also ignore</ScRiPt x><p>one</p>' +
    '<svg/><math /><p>two</p><iframe>hidden</iframe/><p>three</p>');
  assert.match(html, /<body><p>one<\/p><p>two<\/p><p>three<\/p><\/body>/);
});

test('image placeholders use the active language and escape alt text after substitution', () => {
  try {
    for (const [language, label] of [['en', 'Image'], ['zh', '图片'], ['ja', '画像'], ['ko', '이미지']]) {
      setLanguage(language);
      assert.ok(renderMarkdown('![<alt>](https://example.org/image.png)').includes('[' + label + ': &lt;alt&gt;]'));
    }
  } finally { setLanguage('ko'); }
});

test('Markdown link and image titles are separate from destinations, including linked badges', () => {
  const href = 'https://example.org';
  const html = renderMarkdown('[a](' + href + ' "title ) & <") ' +
    '[![build](' + imageSrc + ' \'a"b\')](' + href + ') [![remote](' + href + '/badge.png "badge")](' + href + ')');
  assert.match(html, /href="https:\/\/example.org"[^>]*title="title \) &amp; &lt;">a<\/a>/);
  assert.match(html, /<a [^>]+><img src="data:image\/png;base64,[^"]+" alt="build" title="a&quot;b" loading="lazy"><\/a>/);
  assert.match(html, /<a [^>]+><span class="md-image-placeholder" title="badge">[^<]+<\/span><\/a>/);
  assert.doesNotMatch(html, /src="https:/);
});

test('list indentation uses tab stops and preserves code tabs', () => {
  assert.equal(renderMarkdown('- a\n\t- b'), '<ul><li>a<ul><li>b</li></ul></li></ul>');
  assert.equal(renderMarkdown('1.\ta\n\t1. b'), '<ol><li>a<ol><li>b</li></ol></li></ol>');
  const code = renderMarkdown('- sample\n  ~~~\n  \tlet a\n  ~~~');
  assert.match(code, /<code>\tlet a<\/code>/);
});

test('loose lists, continued item paragraphs and Setext headings retain block boundaries', () => {
  assert.equal(renderMarkdown('- one\n\n- two\n  same\nlazy\n\n  next\n\nafter'),
    '<ul><li><p>one</p></li><li><p>two<br>same<br>lazy</p><p>next</p></li></ul><p>after</p>');
  assert.equal(renderMarkdown('제목\n=====\n\n**소제목**\n-----\n\n---'),
    '<h1>제목</h1><h2><strong>소제목</strong></h2><hr>');
});

test('Markdown headings, emphasis, escaping, breaks, code, and thematic breaks', () => {
  for (let n = 1; n <= 6; n++) assert.equal(renderMarkdown('#'.repeat(n) + ' heading'), '<h' + n + '>heading</h' + n + '>');
  const html = renderMarkdown('**b** __B__ *i* _I_ ***bi*** ~~d~~ snake_case_id\nsoft  \nhard\n\n---\n***\n___');
  for (const fragment of ['<strong>b</strong>', '<strong>B</strong>', '<em>i</em>', '<em>I</em>', '<em><strong>bi</strong></em>', '<del>d</del>', 'snake_case_id', '<br>soft', '<br>hard', '<hr><hr><hr>']) assert.ok(html.includes(fragment), html);
  assert.equal(renderMarkdown('\\*literal\\* \\# \\`  `` `x` ``'), '<p>*literal* # `  <code>`x`</code></p>');
  for (const fence of ['```', '~~~']) assert.equal(renderMarkdown(fence + 'js\n<a>&"\'\n' + fence),
    '<pre class="md-code-block" data-lang="js"><code class="language-js">&lt;a&gt;&amp;&quot;&#39;</code></pre>');
});

test('Markdown preserves nested quotes and lists, task states and aligned table cells', () => {
  const html = renderMarkdown('> top\n> > **inside**\n\n1. one\n   - [x] yes\n   - [ ] no\n2. two\n\n|a|b|c|\n|---|:---:|---:|\n|1|2|x\\|y|');
  for (const part of ['<blockquote><p>top</p><blockquote><p><strong>inside</strong>', '<ol><li>one<ul>', '<li class="md-task-item"><input type="checkbox" disabled checked> yes', '<input type="checkbox" disabled> no', '</ul></li><li>two</li></ol>', '<div class="md-table-wrap"><table><thead>', '<th style="text-align:center">b</th>', '<td style="text-align:right">x|y</td>']) assert.ok(html.includes(part), html);
});

test('Markdown outputs escaped raw HTML, permitted anchors and inert unresolved images', () => {
  const html = renderMarkdown('<script>alert(1)</script> <img onerror="test()"> <svg> &\n' +
    '[link](https://example.org/a?b=1&c=2) [mail](mailto:a@example.org) [ref](#section) [bad](javascript:test()) [bad](data:text/html,abc)\n' +
    '![<a>](https://example.invalid/a.png) ![svg](data:image/svg+xml;base64,AAAA) ![dot](' + imageSrc + ')');
  assert.doesNotMatch(html, /<script|<img onerror|<svg|href="(?:javascript|data):|src="https:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /href="https:\/\/example.org\/a\?b=1&amp;c=2" data-external-href="[^"]+" rel="noopener noreferrer"/);
  assert.match(html, /href="mailto:a@example.org"/);
  assert.match(html, /href="#section"/);
  assert.match(html, /\[이미지: &lt;a&gt;\]/);
  assert.match(html, /<img src="data:image\/png;base64,[^"]+" alt="dot" loading="lazy">/);
});

test('HTML retains readable document structure and strips executable tags, attributes and navigations', async () => {
  const html = await sanitizeHtmlDocument('<!doctype html><html lang="ko"><head><base href="https://example.invalid">' +
    '<meta http-equiv="refresh" content="0"><meta http-equiv="content-security-policy" content="bad">' +
    '<link rel=preload href="//example.invalid/x"><style>body { background:#eee }</style></head>' +
    '<body class="doc" OnLoad=bad()><h1 onclick="bad()">한글</h1><ScRiPt\n>secret()</ScRiPt >' +
    '<iframe srcdoc="bad">nested</iframe><object>object content</object><embed src="bad">' +
    '<a href="jav&#x61;script:test">link</a><a href="https://example.org">outside</a><img src="//example.invalid/test">' +
    '<svg onload="bad()"></svg><script>unfinished');
  assert.match(html, /^<!doctype html><html lang="ko"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy"/);
  assert.match(html, /default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;/);
  assert.match(html, /<style data-all-viewer-base>.*?<\/style><style>body\{background:#eee\}<\/style>/);
  assert.match(html, /<body class="doc"><h1>한글<\/h1>/);
  assert.match(html, /<a>link<\/a><a data-href="https:\/\/example.org">outside<\/a><img>/);
  assert.doesNotMatch(html, /secret|unfinished|onclick|onload|<script|<iframe|<object|nested|object content|<embed|<svg|refresh|example.invalid|srcdoc|javascript|<base|content="bad"/i);
  assert.match(await sanitizeHtmlDocument('<section>fragment</section>'), /<\/head><body><section>fragment<\/section><\/body><\/html>$/);
});

test('HTML links preserve labels, nested emphasis and escaped HTTP addresses without navigation attributes', async () => {
  const html = await sanitizeHtmlDocument('<a href="https://example.org/?q=&quot;x&quot;&amp;n=1" target="_blank" ping="/track">' +
    'Read <em>more</em></a><a href="file:///local" data-href="spoof">Local</a>');
  assert.match(html, /<a data-href="https:\/\/example.org\/\?q=&quot;x&quot;&amp;n=1">Read <em>more<\/em><\/a><a>Local<\/a>/);
  assert.doesNotMatch(html, /\s(?:href|ping|target)=|file:\/\/|spoof/i);
});

test('HTML CSS preserves typography, gradients and media rules while discarding resource-loading rules', async () => {
  const html = await sanitizeHtmlDocument('<style>@import "https://example.invalid/style";' +
    '@media screen and (min-width: 200px){.page{font-size:18px;color:rgb(1,2,3);background:linear-gradient(red,blue)}}' +
    '</style><p style="color:green;behavior:url(x);-moz-binding:url(x);width:expression(x);background:image-set(&quot;remote&quot; 1x)">text</p>');
  assert.match(html, /@media screen and \(min-width: 200px\)\{\.page\{font-size:18px;color:rgb\(1,2,3\);background:linear-gradient\(red,blue\)\}\}/);
  assert.match(html, /style="color:green"/);
  assert.doesNotMatch(html, /@import|remote|https:|expression|behavior|-moz-binding|image-set/i);
});

test('relative styles and images must be regular files under the root; archives never inline siblings', async () => {
  const input = '<link rel="stylesheet" href="../local.css"><link rel="stylesheet" href="../../secret.css">' +
    '<link rel="stylesheet" href="https://example.invalid/a.css"><img src="../dot%201.png">';
  const html = await sanitizeHtmlDocument(input, options());
  assert.match(html, /\.local\{color:blue\}/);
  assert.ok(html.includes('<img src="' + imageSrc + '">'));
  assert.doesNotMatch(html, /outside|example.invalid|<link/);
  const archived = await sanitizeHtmlDocument(input, { ...options(), archiveDepth: 1 });
  assert.doesNotMatch(archived, /\.local|<img src=/);
  const mdPath = path.join(dir, 'local.md');
  await fs.writeFile(mdPath, '![dot](../dot%201.png)\n'.repeat(12));
  const md = await textPreview(mdPath, { root });
  const dependency = async name => {
    const file = await fs.realpath(path.join(root, name));
    const stat = await fs.stat(file);
    return { path: file, size: stat.size, modified: stat.mtimeMs };
  };
  assert.deepEqual(md.dependencies, [await dependency('dot 1.png')]);
  await fs.writeFile(options().filePath, input);
  assert.deepEqual((await preview('page.html')).dependencies,
    [await dependency('local.css'), await dependency('dot 1.png')]);
  assert.deepEqual((await textPreview(mdPath, { root, archiveDepth: 1 })).dependencies, []);
  assert.equal(md.html.split('<img ').length - 1, 10);
  assert.equal(md.html.split('md-image-placeholder').length - 1, 2);
  assert.doesNotMatch((await textPreview(mdPath, { root, archiveDepth: 1 })).html, /<img/);
});

test('symlinked resource directories are excluded even when their destination is within the root', async () => {
  const alias = path.join(dir, 'linked');
  await fs.symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const html = await sanitizeHtmlDocument('<link rel="stylesheet" href="linked/local.css"><img src="linked/dot%201.png">', options());
  assert.doesNotMatch(html, /\.local|<img src=/);
});

test('individual and cumulative inline-resource byte budgets', async () => {
  await fs.writeFile(path.join(dir, 'tile.png'), Buffer.alloc(512 * 1024));
  await fs.writeFile(path.join(dir, 'oversized.png'), Buffer.alloc(512 * 1024 + 1));
  await fs.writeFile(path.join(dir, 'oversized.css'), '.oversized{color:red}' + ' '.repeat(256 * 1024));
  const html = await sanitizeHtmlDocument('<link rel="stylesheet" href="oversized.css"><img src="oversized.png">' + '<img src="tile.png">'.repeat(5), options());
  assert.equal(html.split('<img src=').length - 1, 4);
  assert.doesNotMatch(html, /\.oversized/);
});

test('rich files use existing text decoding and truncation, including empty files', async () => {
  for (const [name, kind] of [['empty.md', 'markdown'], ['empty.html', 'html']]) {
    await fs.writeFile(path.join(dir, name), '');
    const result = await preview(name);
    assert.equal(result.kind, kind); assert.equal(result.empty, true); assert.equal(result.html, '');
  }
  await fs.writeFile(path.join(dir, 'utf16.md'), Buffer.from('\ufeff# 한글', 'utf16le'));
  const utf16 = await preview('utf16.md');
  assert.equal(utf16.encoding, 'UTF-16 LE'); assert.equal(utf16.html, '<h1>한글</h1>');
  await fs.writeFile(path.join(dir, 'cp949.md'), Buffer.from([35, 32, 0xc7, 0xd1, 0xb1, 0xdb]));
  const cp949 = await preview('cp949.md');
  assert.equal(cp949.encoding, 'CP949 / EUC-KR'); assert.equal(cp949.html, '<h1>한글</h1>');
  await fs.writeFile(path.join(dir, 'long.md'), 'a'.repeat(MAX_TEXT_CHARS + 10));
  const long = await preview('long.md');
  assert.equal(long.truncated, true); assert.equal(long.text.length, MAX_TEXT_CHARS);
  assert.equal(long.html, '<p>' + long.text + '</p>'); assert.match(long.source, /앞부분/);
});

test('createPreview preserves kind, original source and archive member for all rich file extensions', async () => {
  for (const [ext, kind, content] of [['md', 'markdown', '# yes'], ['markdown', 'markdown', '**yes**'], ['htm', 'html', '<h2>yes</h2>'], ['html', 'html', '<p>yes</p>']]) {
    const name = 'document.' + ext;
    await fs.writeFile(path.join(dir, name), content);
    const result = await preview(name);
    assert.equal(result.kind, kind); assert.equal(result.text, content); assert.match(result.html, /yes/);
    await fs.writeFile(path.join(dir, name + '.zip'), zipSync({ ['folder/' + name]: Buffer.from(content) }));
    const archive = await preview(name + '.zip');
    assert.equal(archive.kind, kind, archive.reason); assert.equal(archive.archiveEntry, 'folder/' + name);
    assert.equal(archive.text, content); assert.equal(archive.html, result.html);
  }
});
