const { selectFilters, resetFilters } = require('./filter-helper.cjs');
const { test, expect } = require('@playwright/test');
const desktop = require('./desktop.cjs');
const path = require('node:path');
const fs = require('node:fs/promises');
const sharp = require('sharp');
const { zipSync } = require('fflate');
const { textArchiveFixtures } = require('../scripts/text-archive-fixtures.cjs');
const { createFixtures } = require('../scripts/fixtures.cjs');
const { mediaFixtures } = require('../scripts/media-fixtures.cjs');
const root = path.resolve('.test-data/text-archive-library');
let app, page, errors = [];
const card = name => page.getByRole('button', { name: `파일 ${name}`, exact: true });
test.beforeAll(async () => {
  await textArchiveFixtures(root);
  const documents = path.resolve('.test-data/archive-documents'); await createFixtures(documents);
  const media = path.resolve('.test-data/archive-media'); await mediaFixtures(media);
  for (const [name, file] of [
    ['26 시트.zip', path.join(documents, '02 문서', '제작 일정.xlsx')],
    ['27 FLA.zip', path.join(documents, '01 디자인', '확장 형식', '장면 직접 렌더링.fla')],
    ['28 SWF.zip', path.join(media, '플래시.swf')],
    ['29 PSD.zip', path.join(media, '작은 썸네일이 있는 PSD.psd')],
  ]) await fs.writeFile(path.join(root, name), zipSync({ [path.basename(file)]: await fs.readFile(file) }));
  const env = { ...process.env, VIEWER_TEST_DATA: path.resolve(`.test-data/text-archive-state-${Date.now()}`) }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.VIEWER_EXE;
  app = await desktop.launch({ executablePath, args: executablePath ? [`--root=${root}`] : [path.resolve('.'), `--root=${root}`], env });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await expect(page.locator('#folder-name')).toHaveText('text-archive-library');
});
test.beforeEach(async () => { await page.keyboard.press('Escape'); await resetFilters(page); });
test.afterEach(() => expect(errors).toEqual([]));
test.afterAll(async () => { if (app) await app.close(); });

test('plain text is readable in cards, inspector and modal; markup never executes and wheel scrolls the text', async () => {
  await selectFilters(page, ['text']);
  await expect(page.locator('.file-card:not(.folder-card)')).toHaveCount(6);
  await expect(card('01 한글.txt').locator('.text-preview')).toContainText('올 뷰어 텍스트');
  await card('01 한글.txt').click();
  await expect(page.locator('#detail-preview')).toContainText('<script>globalThis.textScriptExecuted');
  await page.locator('#expand-preview').click();
  await expect(page.locator('#modal-preview')).toContainText('한글과 English');
  await expect(page.locator('#modal-hint')).toContainText('내용 스크롤');
  await page.locator('#modal-preview .plain-text').hover(); await page.mouse.wheel(0, 240);
  await expect(page.locator('#modal-title')).toHaveText('01 한글.txt');
  expect(await page.evaluate(() => globalThis.textScriptExecuted)).toBeUndefined();
  await page.screenshot({ path: '.test-data/text-reader.png' });
  await page.keyboard.press('Escape');
  await card('04 CP949.txt').click(); await expect(page.locator('#detail-preview')).toContainText('안녕하세요');
  await card('05 빈 파일.txt').click(); await expect(page.locator('#detail-preview')).toContainText('비어 있는 텍스트');
});

test('archives show the chosen inner name and keep PDF, spreadsheets, FLA, SWF and PSD previews', async () => {
  await selectFilters(page, ['archives']);
  for (const [name, kind] of [['10 이미지.zip', 'image'], ['11 텍스트.zip', 'text'], ['12 PDF.zip', 'image'], ['17 이미지.7z', 'image'], ['21 이미지.tgz', 'image'], ['22 텍스트.rar', 'text'], ['25 이미지.rar', 'image'], ['26 시트.zip', 'sheet'], ['27 FLA.zip', 'image'], ['28 SWF.zip', 'image'], ['29 PSD.zip', 'image']]) {
    await card(name).scrollIntoViewIfNeeded(); await card(name).click();
    await expect(page.locator('#detail-preview')).toHaveAttribute('data-preview-kind', kind, { timeout: 60000 });
    await expect(page.locator('#preview-source')).toContainText('압축 내부');
    await expect(card(name).locator('.archive-label')).toBeVisible();
  }
  await card('10 이미지.zip').click(); await expect(page.locator('#preview-source')).toContainText('그림/2 먼저.png');
  await page.locator('#expand-preview').click(); await expect(page.locator('#modal-source')).toContainText('그림/2 먼저.png');
  await page.screenshot({ path: '.test-data/archive-preview.png' });
});

test('GIF animation survives archive extraction; protected and unsupported archives remain navigable', async () => {
  await card('24 애니메이션.zip').click();
  await expect(page.locator('#detail-preview')).toHaveAttribute('data-animated', 'true');
  await page.locator('#expand-preview').click();
  const colors = new Set();
  await expect(async () => {
    const screenshot = await page.locator('#modal-preview img').screenshot({ animations: 'allow' });
    const { width, height } = await sharp(screenshot).metadata();
    const color = await sharp(screenshot).extract({ left: Math.floor(width / 2), top: Math.floor(height / 2), width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    if (color[0] > 200) colors.add('red'); if (color[2] > 200) colors.add('blue');
    expect(colors.size).toBe(2);
  }).toPass({ timeout: 7000, intervals: [110, 170, 230] });
  await page.keyboard.press('Escape');
  await card('19 암호.zip').click(); await expect(page.locator('#detail-preview')).toContainText('암호');
  await card('13 지원 없음.zip').click(); await expect(page.locator('#detail-preview')).toContainText('미리보기 가능한 파일이 없습니다');
  await card('14 손상 건너뛰기.zip').click(); await expect(page.locator('#detail-preview img')).toBeVisible();
});
