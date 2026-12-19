const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const { launch } = require('./desktop.cjs');
const { pdfFixture } = require('../scripts/fixtures.cjs');
const { selectFilters } = require('./filter-helper.cjs');

const markdown = [
  '# 문서 제목', '**강조**', '- 일반 항목\n- [x] 완료', '| 이름 | 값 |\n| --- | --- |\n| 예시 | 123 |',
  '```js\nconst answer = 42;\n```', '[참조](https://example.invalid/reference)', '![Cover](https://example.invalid/cover.png)',
  '<script>window.__mdXss = 1</script>', ...Array.from({ length: 25 }, (_, i) => '문단 ' + i),
].join('\n\n');
const html = '<html><head><title>미리보기</title>' +
  '<style>body{min-height:100vh;background:rgb(22,120,210);color:white}h1{font-size:48px}ul > li{color:rgb(255,230,110)}</style>' +
  '<style media="print">li{display:none}</style>' +
  '<h1>HTML 카드 렌더</h1><ul><li>화면에 표시되는 항목</li></ul>' +
  '<script>document.body.textContent="HACKED";window.parent.__htmlXss=1</script>';

const test = base.extend({
  viewer: async ({}, use) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rich-preview-'));
    const root = path.join(directory, 'documents');
    await fs.mkdir(root, { recursive: true });
    await Promise.all([
      fs.writeFile(path.join(root, 'notes.md'), markdown),
      fs.writeFile(path.join(root, 'page.html'), html),
      fs.writeFile(path.join(root, 'plain.txt'), 'plain text'),
      fs.writeFile(path.join(root, 'report.pdf'), pdfFixture()),
      sharp({ create: { width: 12, height: 12, channels: 3, background: 'green' } }).png().toFile(path.join(root, 'image.png')),
    ]);
    const app = await launch({ executablePath: process.env.VIEWER_EXE, args: ['--root=' + root],
      env: { ...process.env, VIEWER_TEST_DATA: path.join(directory, 'profile') } });
    try {
      const page = await app.firstWindow();
      await expect(page.locator('.card-name')).toHaveCount(5, { timeout: 15000 });
      await use(page);
    } finally {
      await app.close();
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
});

test('presets and extensions combine, and individual chips and clear-all update the grid', async ({ viewer: page }) => {
  const names = page.locator('.card-name');
  await selectFilters(page, ['markdown', 'html']);
  await expect(names).toHaveText(['notes.md', 'page.html']);
  await expect(page.locator('.active-filter-chip')).toHaveCount(2);
  await expect(page.locator('.type-filter-badge')).toHaveText('2');
  await page.locator('#type-filter').click();
  await expect(page.locator('#type-filter-popover')).toBeVisible();
  await page.locator('#search-input').focus();
  await expect(page.locator('#type-filter-popover')).toBeHidden();
  await expect(page.locator('#type-filter')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#search-input')).toBeFocused();
  await page.locator('#type-filter').click();
  await page.locator('#type-filter-popover input[data-filter-key="ext:png"]').check();
  await page.keyboard.press('Escape');
  await expect(names).toHaveText(['image.png', 'notes.md', 'page.html']);
  await page.locator('.active-filter-chip[data-filter-key="html"]').click();
  await expect(names).toHaveText(['image.png', 'notes.md']);
  await page.setViewportSize({ width: 980, height: 650 });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(980);
  await expect.poll(() => page.locator('.toolbar').evaluate(toolbar => [...toolbar.children].every(child =>
    child.getBoundingClientRect().right <= toolbar.getBoundingClientRect().right))).toBe(true);
  await page.locator('.active-filter-clear').click();
  await expect(page.locator('#active-filter-bar')).toBeHidden();
  await expect(names).toHaveText(['image.png', 'notes.md', 'page.html', 'plain.txt', 'report.pdf']);
});

test('Markdown cards limit the excerpt and the inspector and modal switch between formatting and source', async ({ viewer: page }) => {
  const card = page.locator('.file-card[title="notes.md"]');
  await expect(card.locator('.md-thumb[inert] .md-preview-thumb h1')).toHaveText('문서 제목');
  await expect(card.locator('.md-preview-thumb > *')).toHaveCount(24);
  await card.click();
  for (const mode of ['detail', 'modal']) {
    if (mode === 'modal') await page.locator('#expand-preview').click();
    const wrap = page.locator('#' + mode + '-preview > .rich-preview-wrap');
    const sheet = wrap.locator('.md-preview-' + mode);
    await expect(sheet.locator('h1')).toHaveText('문서 제목');
    await expect(sheet.locator('.md-image-placeholder')).toHaveText('[이미지: Cover]');
    await expect(sheet.locator('strong')).toHaveText('강조');
    await expect(sheet.locator('li')).toHaveCount(2);
    await expect(sheet.locator('input[type="checkbox"]')).toBeChecked();
    await expect(sheet.locator('td').last()).toHaveText('123');
    await expect(sheet.locator('pre code')).toContainText('const answer');
    const link = sheet.locator('a[title="https://example.invalid/reference"]');
    const url = page.url();
    await link.click();
    expect(page.url()).toBe(url);
    await wrap.getByRole('button', { name: '원문' }).click();
    await expect(wrap.locator('.plain-text')).toHaveText(markdown);
    await wrap.getByRole('button', { name: '렌더링' }).click();
    await expect(sheet.locator('h1')).toBeVisible();
  }
  expect(await page.evaluate(() => window.__mdXss)).toBeUndefined();
});

test('HTML is painted in sandboxed cards, inspector and modal, and Escape closes after clicking the page', async ({ viewer: page }) => {
  const card = page.locator('.file-card[title="page.html"]');
  const frame = card.locator('.html-thumb-frame');
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute('sandbox', '');
  const thumbnail = card.frameLocator('.html-thumb-frame');
  await expect(thumbnail.locator('h1')).toHaveText('HTML 카드 렌더');
  const listItem = thumbnail.locator('ul > li');
  await expect(listItem).toBeVisible();
  await expect(listItem).toHaveCSS('color', 'rgb(255, 230, 110)');
  await page.emulateMedia({ media: 'print' });
  await expect(listItem).toHaveCSS('display', 'none');
  await page.emulateMedia({ media: 'screen' });
  await expect(listItem).toBeVisible();
  const stage = card.locator('.html-thumb-stage');
  await stage.scrollIntoViewIfNeeded();
  await expect(card.frameLocator('.html-thumb-frame').locator('body')).toHaveCSS('background-color', 'rgb(22, 120, 210)');
  await expect(async () => {
    const box = await stage.boundingBox();
    const pixels = await sharp(await page.screenshot({ scale: 'css' }))
      .extract({ left: Math.ceil(box.x), top: Math.ceil(box.y), width: Math.floor(box.width) - 1, height: Math.floor(box.height) - 1 })
      .removeAlpha().raw().toBuffer();
    let blue = 0;
    for (let i = 0; i < pixels.length; i += 3) {
      if (pixels[i] === 22 && pixels[i + 1] === 120 && pixels[i + 2] === 210) blue++;
    }
    expect(blue / (pixels.length / 3)).toBeGreaterThan(0.5);
  }).toPass({ timeout: 6000 });
  await card.locator('.thumb').click();
  for (const mode of ['detail', 'modal']) {
    if (mode === 'modal') {
      await page.locator('#expand-preview').click();
      await expect(page.locator('#modal-hint')).toHaveText('휠로 스크롤 · 소스 보기에서 선택·복사 · 양쪽 화살표로 파일 이동');
    }
    const wrap = page.locator('#' + mode + '-preview > .rich-preview-wrap');
    const content = wrap.frameLocator('.html-preview-frame');
    await expect(wrap.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
    await expect(content.locator('h1')).toHaveText('HTML 카드 렌더');
    await expect(content.locator('body')).not.toContainText('HACKED');
    await wrap.getByRole('button', { name: '소스 보기' }).click();
    await expect(wrap.locator('.plain-text')).toHaveText(html);
    await wrap.getByRole('button', { name: '화면 보기' }).click();
    await content.locator('h1').click();
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview-dialog')).toBeHidden();
  expect(await page.evaluate(() => window.__htmlXss)).toBeUndefined();
});

async function switchLanguage(page, language) {
  await page.locator('#settings-button').click();
  await page.locator('#language-select').selectOption(language);
  await page.locator('#settings-dialog [type=submit]').click();
  await expect(page.locator('html')).toHaveAttribute('lang', language === 'zh' ? 'zh-CN' : language, { timeout: 15000 });
}

test('switching to English translates the filters and document controls', async ({ viewer: page }) => {
  await switchLanguage(page, 'en');
  await selectFilters(page, ['markdown', 'html']);
  await expect(page.locator('.active-filter-clear')).toHaveText('Clear all');
  await page.locator('.file-card[title="notes.md"]').click();
  await expect(page.locator('#detail-preview .rich-mode-btn')).toHaveText(['Rendered', 'Source']);
  await page.locator('.file-card[title="page.html"]').click();
  await expect(page.locator('#detail-preview .rich-preview-bar-meta')).toContainText('Scripts blocked');
  await expect(page.locator('#detail-preview .rich-mode-btn')).toHaveText(['Page', 'Source']);
});

for (const [language, imageLabel, hint] of [
  ['en', '[Image: Cover]', 'Scroll with the wheel · Select and copy in Source · Use the side arrows to change files'],
  ['zh', '[图片: Cover]', '滚动滚轮可浏览页面 · 在“源代码”中选择并复制 · 使用两侧箭头切换文件'],
  ['ja', '[画像: Cover]', 'ホイールでスクロール · 「ソース表示」で選択・コピー · 左右の矢印でファイルを切り替え'],
]) {
  test('localizes the Markdown image placeholder and HTML modal hint in ' + language, async ({ viewer: page }) => {
    await switchLanguage(page, language);
    await page.locator('.file-card[title="notes.md"]').click();
    await expect(page.locator('#detail-preview .md-image-placeholder')).toHaveText(imageLabel);
    await page.locator('.file-card[title="page.html"]').click();
    await page.locator('#expand-preview').click();
    await expect(page.locator('#modal-hint')).toHaveText(hint);
  });
}
