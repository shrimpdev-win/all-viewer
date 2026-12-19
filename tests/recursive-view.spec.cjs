const { selectFilters, resetFilters } = require('./filter-helper.cjs');
const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { launch } = require('./desktop.cjs');

const directNames = ['01 디자인', '02 문서', 'cover.png', 'root.bin'];
const supportedNames = ['cover.png', 'brief.txt', 'poster.png', 'README'];
const readmeText = '도움말 문서입니다. 인쇄 전에 색상을 확인하세요.';

const test = base.extend({
  viewer: async ({}, use) => {
    const testData = path.resolve('.test-data');
    await fs.mkdir(testData, { recursive: true });
    const directory = await fs.mkdtemp(path.join(testData, 'recursive-view-'));
    try {
      const root = path.join(directory, 'Library');
      const design = path.join(root, '01 디자인');
      const print = path.join(design, '인쇄물');
      const docs = path.join(root, '02 문서');
      await fs.mkdir(print, { recursive: true });
      await fs.mkdir(docs);
      const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#276f86' } }).png().toBuffer();
      await Promise.all([
        fs.writeFile(path.join(root, 'cover.png'), png),
        fs.writeFile(path.join(root, 'root.bin'), 'binary'),
        fs.writeFile(path.join(design, 'brief.txt'), '시안'),
        fs.writeFile(path.join(design, 'draft.xyz'), 'draft'),
        fs.writeFile(path.join(print, 'poster.png'), png),
        fs.writeFile(path.join(print, 'plate.bin'), 'plate'),
        fs.writeFile(path.join(docs, 'README'), readmeText),
        fs.writeFile(path.join(docs, 'notes.xyz'), 'notes'),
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

async function expectNames(page, names) {
  const cards = page.locator('#file-grid .card-name');
  await expect.poll(async () => (await cards.allTextContents()).sort()).toEqual([...names].sort());
}

function file(page, name) {
  return page.locator('#file-grid .file-card').filter({ has: page.getByText(name, { exact: true }) });
}

test('toolbar collects supported descendants and preserves search, filters, sorting and preview', async ({ viewer: page }) => {
  const toggle = page.locator('#recursive-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expectNames(page, directNames);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#recursive-banner')).toBeHidden();
  await expect(page.locator('#browser-context-strip')).toBeHidden();
  await expectNames(page, supportedNames);
  await expect(page.locator('#file-grid .folder-card')).toHaveCount(0);
  await expect(file(page, 'cover.png').locator('.card-subpath')).toHaveCount(0);
  for (const [name, parent] of [['brief.txt', '01 디자인'], ['poster.png', '01 디자인/인쇄물'], ['README', '02 문서']]) {
    await expect(file(page, name).locator('.card-subpath')).toHaveText(parent);
    await expect(file(page, name)).toHaveAttribute('title', `${parent}/${name}`);
  }

  const search = page.locator('#search-input');
  await search.fill('poster');
  await expectNames(page, ['poster.png']);
  await search.fill('01 디자인');
  await expectNames(page, ['brief.txt', 'poster.png']);
  await search.fill('');
  await selectFilters(page, ['images']);
  await expect(page.locator('#browser-context-strip')).toBeVisible();
  await expect(page.locator('#recursive-banner')).toBeHidden();
  await expectNames(page, ['cover.png', 'poster.png']);
  await selectFilters(page, ['text']);
  await expectNames(page, ['brief.txt', 'README']);
  await page.locator('#sort-select').selectOption('size');
  await expect(page.locator('#file-grid .card-name')).toHaveText(['README', 'brief.txt']);
  await file(page, 'README').click();
  await expect(page.locator('#detail-preview .text-preview')).toBeVisible();
  await expect(page.locator('#detail-preview')).toContainText(readmeText);

  await resetFilters(page);
  await expect(page.locator('#browser-context-strip')).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expectNames(page, directNames);
  await expect(page.locator('#file-grid .folder-card')).toHaveCount(2);
});

test('file area menu toggles the view and a folder card scopes it to the selected subtree', async ({ viewer: page }) => {
  const toggle = page.locator('#recursive-toggle');
  const menuToggle = page.getByRole('menuitemcheckbox', { name: '하위 파일 모두 보기', exact: true });
  await expectNames(page, directNames);
  for (const enabled of [true, false]) {
    // The scroll container has padding outside the file cards.
    await page.locator('#grid-scroll').click({ button: 'right', position: { x: 2, y: 2 } });
    await expect(menuToggle).toHaveAttribute('aria-checked', String(!enabled));
    await menuToggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', String(enabled));
    await expectNames(page, enabled ? supportedNames : directNames);
  }

  await page.locator('.folder-card').filter({ hasText: '01 디자인' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '하위 지원 파일 모두 보기', exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveText('01 디자인');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expectNames(page, ['brief.txt', 'poster.png']);
  await expect(file(page, 'brief.txt').locator('.card-subpath')).toHaveCount(0);
  await expect(file(page, 'poster.png').locator('.card-subpath')).toHaveText('인쇄물');
});

test('changing the display language to English translates the toolbar toggle', async ({ viewer: page }) => {
  await expect(page.locator('#recursive-toggle')).toHaveText('하위 파일 모두 보기');
  await page.locator('#settings-button').click();
  await page.locator('#language-select').selectOption('en');
  await page.locator('#settings-dialog [type=submit]').click();
  await expect(page.locator('#recursive-toggle')).toHaveText('View all subfolder files');
});
