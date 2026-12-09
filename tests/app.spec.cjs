const { selectFilters, resetFilters } = require('./filter-helper.cjs');
const { test, expect } = require('@playwright/test');
const desktop = require('./desktop.cjs');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createFixtures } = require('../scripts/fixtures.cjs');
const root = path.resolve('.test-data', '샘플 라이브러리');
let app, page, errors;
test.beforeAll(async () => {
  await createFixtures(root);
  const env = { ...process.env, VIEWER_TEST_DATA: path.resolve('.test-data', 'app-state') }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.VIEWER_EXE;
  app = await desktop.launch({ executablePath, args: executablePath ? [`--root=${root}`] : [path.resolve('.'), `--root=${root}`], env });
  app.process().stderr.on('data', chunk => { if (/Error|error|failed|Failed/.test(String(chunk))) console.log(String(chunk)); });
  page = await app.firstWindow(); errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.waitForLoadState('domcontentloaded');
});
test.afterAll(async () => { if (app) await app.close(); });
test('browse nested folders, render PDF/AI/EPS/FLA, and show large preview', async () => {
  await expect(page.locator('#folder-name')).toHaveText('샘플 라이브러리', { timeout: 15000 });
  await page.getByRole('button', { name: '폴더 01 디자인', exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveText('01 디자인');
  for (const name of ['브랜드 가이드.pdf', '로고.ai', '인쇄 시안.eps', '애니메이션.fla']) {
    const card = page.getByRole('button', { name: `파일 ${name}`, exact: true });
    await expect(card.locator('.thumb')).toHaveAttribute('data-preview-kind', 'image', { timeout: 45000 });
  }
  await page.getByRole('button', { name: '파일 브랜드 가이드.pdf', exact: true }).click();
  await expect(page.locator('#detail-preview img')).toBeVisible();
  await page.getByRole('button', { name: '미리보기 크게 보기' }).click();
  await expect(page.locator('#preview-dialog')).toBeVisible(); await page.keyboard.press('Escape');
  await page.screenshot({ path: '.test-data/preview-screenshot.png' });
  await page.getByRole('button', { name: '폴더 인쇄물', exact: true }).click(); await expect(page.locator('#folder-name')).toHaveText('인쇄물');
  await page.getByRole('button', { name: '상위 폴더', exact: true }).click(); await expect(page.locator('#folder-name')).toHaveText('01 디자인');
});
test('search, type filter, missing-preview explanation, and empty results', async () => {
  await page.getByLabel('기준 폴더 경로').fill(path.join(root, '01 디자인')); await page.getByLabel('경로 열기', { exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveText('01 디자인');
  await selectFilters(page, ['fla']);
  await expect(page.locator('.file-card:not(.folder-card)')).toHaveCount(2);
  await page.getByRole('button', { name: '파일 미리보기 없는 파일.fla', exact: true }).click();
  await expect(page.locator('#detail-preview')).toContainText('FLA 장면을 읽지 못했고', { timeout: 60000 });
  await page.getByLabel('파일 이름 검색').fill('없는 검색어'); await expect(page.locator('#empty-state')).toBeVisible();
  await page.getByLabel('파일 이름 검색').fill(''); await resetFilters(page);
});
test('HWP text and XLSX cells are visible, sheet selection works, no scripts execute', async () => {
  await page.getByLabel('기준 폴더 경로').fill(path.join(root, '02 문서')); await page.getByLabel('경로 열기', { exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveText('02 문서');
  await page.getByRole('button', { name: '파일 회의록.hwp', exact: true }).click(); await expect(page.locator('#detail-preview')).toContainText('회의록');
  await page.getByRole('button', { name: '파일 제작 일정.xlsx', exact: true }).click(); await expect(page.locator('#detail-preview')).toContainText('브랜드 가이드', { timeout: 45000 });
  await page.getByRole('button', { name: '미리보기 크게 보기' }).click();
  await page.locator('#modal-preview').getByRole('button', { name: '연락처', exact: true }).click(); await expect(page.locator('#modal-preview')).toContainText('design@example.test');
  await page.locator('#modal-preview .sheet-scroll').hover(); await page.mouse.wheel(0, 180);
  await expect(page.locator('#modal-title')).toHaveText('제작 일정.xlsx');
  await expect(page.locator('#modal-preview')).toContainText('design@example.test');
  await page.keyboard.press('Escape');
  const denied = await page.evaluate(async () => window.viewer.list('C:\\Windows')); expect(denied.ok).toBe(false);
  expect(errors).toEqual([]);
});
test('invalid paths keep existing content; refresh discovers new files; empty folders work', async () => {
  await page.getByLabel('기준 폴더 경로').fill(path.join(root, '02 문서')); await page.getByLabel('경로 열기', { exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveText('02 문서');
  await page.getByLabel('기준 폴더 경로').fill(path.join(root, 'not-existing')); await page.getByLabel('경로 열기', { exact: true }).click();
  await expect(page.locator('#toast')).toContainText('찾을 수 없습니다'); await expect(page.locator('#folder-name')).toHaveText('02 문서');
  await fs.writeFile(path.join(root, '02 문서', '새로운 파일.txt'), 'new'); await page.keyboard.press('F5'); await expect(page.getByRole('button', { name: '파일 새로운 파일.txt', exact: true })).toBeVisible();
  await page.getByLabel('기준 폴더 경로').fill(path.join(root, '03 빈 폴더')); await page.getByLabel('경로 열기', { exact: true }).click(); await expect(page.locator('#empty-state')).toContainText('폴더가 비어 있습니다');
  expect(errors).toEqual([]);
});

test('FLA stage renders colored library symbol at the first nonempty frame; PSD, PSB and CLIP work in Tauri', async () => {
  await page.getByLabel('기준 폴더 경로').fill(path.join(root, '01 디자인', '확장 형식')); await page.getByLabel('경로 열기', { exact: true }).click();
  await expect(page.locator('#folder-name')).toHaveText('확장 형식');
  for (const name of ['장면 직접 렌더링.fla', '합성 이미지.psd', '대형 문서.psb', '클립스튜디오.clip', '벡터.svg', '아이콘.ico', '압축 이미지.tga']) {
    const card = page.getByRole('button', { name: `파일 ${name}`, exact: true });
    await card.scrollIntoViewIfNeeded(); await card.click();
    await expect(page.locator('#detail-preview img')).toBeVisible({ timeout: 60000 });
    if (name.endsWith('.fla')) {
      await expect(page.locator('#preview-source')).toContainText('프레임 5');
      const color = await page.locator('#detail-preview img').evaluate(img => {
        const canvas = document.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0); return [...ctx.getImageData(120, 80, 1, 1).data];
      });
      expect(color).toEqual([237, 81, 61, 255]);
      expect(await page.evaluate(() => globalThis.flaScriptExecuted)).toBeUndefined();
    }
  }
  await selectFilters(page, ['psd']); await expect(page.locator('.file-card:not(.folder-card)')).toHaveCount(2);
  await selectFilters(page, ['clip']); await expect(page.locator('.file-card:not(.folder-card)')).toHaveCount(1);
  await resetFilters(page);
  await page.screenshot({ path: '.test-data/extended-formats.png' });
  expect(errors).toEqual([]);
});
