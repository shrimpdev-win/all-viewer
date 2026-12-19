const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { zipSync, strToU8 } = require('fflate');
const { launch } = require('./desktop.cjs');
const { selectFilters } = require('./filter-helper.cjs');
const { swfFixture } = require('../scripts/media-fixtures.cjs');

function makeJapaneseXlsx() {
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets><x:sheet name="海外送金" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><x:si><x:t>受取銀行情報 / Beneficiary Information</x:t><x:rPh sb="0" eb="6"><x:t>ウケトリギンコウ</x:t></x:rPh><x:phoneticPr fontId="1"/></x:si><x:si><x:t>Beneficiary Name</x:t></x:si></x:sst>'),
    'xl/styles.xml': strToU8('<broken-styles'),
    'xl/worksheets/sheet1.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c></x:row><x:row r="2"><x:c r="A2" t="s"><x:v>1</x:v></x:c></x:row></x:sheetData></x:worksheet>'),
  }));
}

const test = base.extend({
  viewer: async ({}, use) => {
    const testData = path.resolve('.test-data');
    await fs.mkdir(testData, { recursive: true });
    const directory = await fs.mkdtemp(path.join(testData, 'user-fixes-'));
    try {
      const root = path.join(directory, 'Library');
      const sub = path.join(root, '하위폴더');
      await fs.mkdir(sub, { recursive: true });
      const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#6052d9' } }).png().toBuffer();
      const largePng = await sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#2d7a64' } }).png().toBuffer();
      await Promise.all([
        fs.writeFile(path.join(root, 'sample.png'), png),
        fs.writeFile(path.join(root, '가나다2.png'), largePng),
        fs.writeFile(path.join(root, '가나다10.png'), png),
        fs.writeFile(path.join(root, '.hidden.png'), png),
        fs.writeFile(path.join(root, 'Thumbs.db'), 'ignored'),
        fs.writeFile(path.join(root, 'desktop.ini'), 'ignored'),
        fs.writeFile(path.join(root, 'flash.swf'), swfFixture()),
        fs.writeFile(path.join(root, 'page.html'), '<!doctype html><html><body><h1>HTML Viewer Test</h1></body></html>'),
        fs.writeFile(path.join(root, '【提出用】海外送金【登録】.xlsx'), makeJapaneseXlsx()),
        fs.writeFile(path.join(root, 'raw-root.bin'), 'bin1'),
        fs.writeFile(path.join(sub, 'nested.png'), png),
        fs.writeFile(path.join(sub, 'nested-unknown.xyz'), 'bin2'),
      ]);
      const app = await launch({
        args: [`--root=${root}`],
        executablePath: process.env.VIEWER_EXE,
        env: { ...process.env, VIEWER_TEST_DATA: path.join(directory, 'profile') },
      });
      try {
        const page = await app.firstWindow();
        await expect(page.locator('#folder-name')).toHaveText('Library');
        await use(page);
      } finally {
        await app.close();
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
});

test('no permanent recursive banner, filter-only context strip, Japanese XLSX fallback, HTML context menu, exclusive unsupported filter, and crisp icons', async ({ viewer: page }) => {
  // 1. Japanese XLSX with rPh + broken styles renders sheet content in real Tauri app
  const xlsxCard = page.locator('#file-grid .file-card').filter({ hasText: '【提出用】海外送金【登録】.xlsx' });
  await expect(xlsxCard.locator('.sheet-preview')).toBeVisible({ timeout: 15000 });
  await expect(xlsxCard).toContainText('受取銀行情報');
  await expect(xlsxCard).not.toContainText('ウケトリギンコウ');

  // 2. HTML right-click context menu in inspector & large modal + quick open-default button
  const htmlCard = page.locator('#file-grid .file-card').filter({ hasText: 'page.html' });
  await htmlCard.click();
  await expect(page.locator('#detail-preview .html-preview-frame')).toBeVisible();
  await page.frameLocator('#detail-preview .html-preview-frame').locator('h1').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '기본 프로그램으로 열기', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#expand-preview').click();
  await expect(page.locator('#modal-open-default')).toBeVisible();
  await expect(page.locator('#modal-open-default')).toHaveAttribute('aria-label', '기본 프로그램으로 열기');
  await page.frameLocator('#modal-preview .html-preview-frame').locator('h1').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '기본 프로그램으로 열기', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview-dialog')).toBeHidden();

  // 3. No permanent recursive banner; context strip ONLY appears when format filters are active
  await page.locator('#recursive-toggle').click();
  await expect(page.locator('#recursive-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#recursive-banner')).toBeHidden();
  await expect(page.locator('#browser-context-strip')).toBeHidden();
  await selectFilters(page, ['xlsx']);
  const stripBox = await page.locator('#browser-context-strip').boundingBox();
  expect(stripBox).not.toBeNull();
  expect(stripBox.height).toBeLessThanOrEqual(38);
  await expect(page.locator('#active-filter-bar')).toBeVisible();
  await expect(page.locator('#recursive-banner')).toBeHidden();

  // 3. Exclusive unsupported filter in recursive mode (switches cleanly, never mixes)
  await page.locator('#type-filter').click();
  await page.locator('#type-filter-popover input[data-filter-key="unsupported"]').check();
  await page.locator('#type-filter-popover .type-filter-close').click();
  await expect(page.locator('.active-filter-chip')).toHaveCount(1);
  await expect(page.locator('.active-filter-chip')).toHaveAttribute('data-filter-key', 'unsupported');
  await expect.poll(async () => (await page.locator('#file-grid .card-name').allTextContents()).sort()).toEqual(['nested-unknown.xyz', 'raw-root.bin']);

  // 4. Right-click menu on unsupported file has EXACTLY 4 items (no PNG conversion)
  await page.locator('#file-grid .file-card').filter({ hasText: 'raw-root.bin' }).click({ button: 'right' });
  const menuItems = page.getByRole('menuitem');
  await expect(menuItems).toHaveCount(4);
  await expect(menuItems).toHaveText(['기본 프로그램으로 열기', '탐색기에서 보기', '파일명 복사', '경로 복사']);
  await page.keyboard.press('Escape');

  // 5. Crisp settings gear icon is centered at (12, 12)
  await expect(page.locator('#settings-button svg circle')).toHaveAttribute('cx', '12');
  await expect(page.locator('#settings-button svg circle')).toHaveAttribute('cy', '12');
});

test('avthumb binary thumbnails, native fs_scan sorting and exclusions, recursive streaming, and SWF/XLSX sanity', async ({ viewer: page }) => {
  const avthumbUrl = /^http:\/\/avthumb\.localhost\/t\/[0-9a-f]+$/i;
  const expectLoadedAvthumb = async img => {
    await expect(img).toBeVisible({ timeout: 20000 });
    await expect(img).toHaveAttribute('src', avthumbUrl);
    await expect.poll(() => img.evaluate(node => node.complete && node.naturalWidth > 0 && node.naturalHeight > 0)).toBe(true);
  };

  // 1. Flat listing via native Rust fs_scan: exclusions & Korean natural numeric sorting
  const flatNames = await page.locator('#file-grid .card-name').allTextContents();
  expect(flatNames[0]).toBe('하위폴더');
  expect(flatNames).not.toContain('.hidden.png');
  expect(flatNames).not.toContain('Thumbs.db');
  expect(flatNames).not.toContain('desktop.ini');
  expect(flatNames.indexOf('가나다2.png')).toBeGreaterThan(0);
  expect(flatNames.indexOf('가나다10.png')).toBeGreaterThan(flatNames.indexOf('가나다2.png'));

  // 2. Static image card renders via binary avthumb.localhost protocol (not Base64)
  const sampleCard = page.locator('#file-grid .file-card').filter({ hasText: 'sample.png' });
  await expectLoadedAvthumb(sampleCard.locator('.thumb img'));

  // 3. Detail view & full-res modal zoom consume avthumb.localhost cleanly
  const largeCard = page.locator('#file-grid .file-card').filter({ hasText: '가나다2.png' });
  await expectLoadedAvthumb(largeCard.locator('.thumb img'));
  await largeCard.click();
  await expectLoadedAvthumb(page.locator('#detail-preview > img'));
  await page.locator('#expand-preview').click();
  const modalImg = page.locator('#modal-preview > img');
  await expectLoadedAvthumb(modalImg);
  await page.locator('#modal-zoom-controls [data-zoom="actual"]').click();
  await expect.poll(() => modalImg.evaluate(node => node.complete && node.naturalWidth)).toBe(1800);
  await expect(modalImg).toHaveAttribute('src', avthumbUrl);
  await page.keyboard.press('Escape');
  await expect(page.locator('#preview-dialog')).toBeHidden();

  // 4. SWF & XLSX sanity in real Tauri app
  const swfCard = page.locator('#file-grid .file-card').filter({ hasText: 'flash.swf' });
  await expectLoadedAvthumb(swfCard.locator('.thumb img'));
  const xlsxCard = page.locator('#file-grid .file-card').filter({ hasText: '【提出用】海外送金【登録】.xlsx' });
  await expect(xlsxCard.locator('.sheet-preview')).toBeVisible({ timeout: 15000 });
  await expect(xlsxCard).toContainText('受取銀行情報');

  // 5. Recursive streaming via native Rust fs_scan preserves sorting, exclusions, and avthumb loading
  await page.locator('#recursive-toggle').click();
  await expect(page.locator('#recursive-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#recursive-toggle')).not.toHaveAttribute('aria-busy', 'true', { timeout: 15000 });
  const recursiveNames = await page.locator('#file-grid .card-name').allTextContents();
  expect(recursiveNames).toContain('sample.png');
  expect(recursiveNames).toContain('nested.png');
  expect(recursiveNames).toContain('flash.swf');
  expect(recursiveNames).not.toContain('.hidden.png');
  expect(recursiveNames).not.toContain('Thumbs.db');
  expect(recursiveNames).not.toContain('desktop.ini');
  expect(recursiveNames).not.toContain('raw-root.bin');
  expect(recursiveNames).not.toContain('nested-unknown.xyz');
  expect(recursiveNames.indexOf('가나다2.png')).toBeGreaterThanOrEqual(0);
  expect(recursiveNames.indexOf('가나다10.png')).toBeGreaterThan(recursiveNames.indexOf('가나다2.png'));
  const nestedCard = page.locator('#file-grid .file-card').filter({ hasText: 'nested.png' });
  await expectLoadedAvthumb(nestedCard.locator('.thumb img'));
});
