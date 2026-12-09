const { test, expect } = require('@playwright/test');
const { launch } = require('./desktop.cjs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { writePur } = require('../scripts/pur-fixtures.cjs');
const { resolveLanguage } = require('../src/i18n.cjs');
const run = promisify(execFile);
async function fixture() {
  const directory = await fs.mkdtemp(path.resolve('.test-data/tauri-native-'));
  const root = path.join(directory, 'Library'), nested = path.join(root, 'Child', 'Leaf'), profile = path.join(directory, 'state');
  await fs.mkdir(nested, { recursive: true }); await fs.mkdir(profile);
  const image = path.join(root, 'sample.png');
  await sharp({ create: { width: 2100, height: 1500, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toFile(image);
  await writePur(path.join(root, 'board.pur'), await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ff0000' } }).jpeg().toBuffer());
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ root, favorites: [root] }));
  return { directory, root, image, nested, profile, env: { ...process.env, VIEWER_TEST_DATA: profile } };
}
async function nativeDialog(app, target) {
  return run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('tests/native-dialog.ps1'), '-AppProcessId', String(app.process().pid), ...(target ? ['-FilePath', target] : ['-Cancel'])], { windowsHide: true, timeout: 40000 });
}
test('system default and four languages apply to menus and persist without altering user names', async () => {
  const f = await fixture(); let app = await launch({ env: f.env, language: null, executablePath: process.env.VIEWER_EXE });
  try {
    let page = await app.firstWindow(); await expect(page.locator('#folder-name')).toHaveText('Library');
    const initial = await page.evaluate(async () => (await window.viewer.initial()).value);
    expect(initial.runtime).toBe('Tauri 2'); expect(initial.language).toBe('system');
    expect(await page.locator('html').getAttribute('lang')).toBe(resolveLanguage('system', initial.systemLocale) === 'zh' ? 'zh-CN' : resolveLanguage('system', initial.systemLocale));
    for (const [language, expected, menu] of [['en', 'Choose folder', 'Convert to PNG / JPG'], ['zh', '选择文件夹', '转换为 PNG / JPG'], ['ja', 'フォルダーを選択', 'PNG / JPG に変換'], ['ko', '폴더 선택', 'PNG / JPG로 변환']]) {
      await page.locator('#settings-button').click(); await page.locator('#language-select').selectOption(language);
      await page.locator('#settings-dialog [type=submit]').click();
      await expect(page.locator('#browse-button')).toHaveText(expected); await expect(page.locator('#folder-name')).toHaveText('Library');
      await expect(page.locator('.card-name').filter({ hasText: 'sample.png' })).toHaveText('sample.png');
      await page.locator('.file-card').filter({ has: page.locator('.card-name', { hasText: 'sample.png' }) }).click({ button: 'right' });
      await expect(page.getByRole('menuitem', { name: menu, exact: true })).toBeVisible(); await page.keyboard.press('Escape');
      await page.screenshot({ path: `.test-data/tauri-language-${language}.png` });
    }
    await page.locator('#settings-button').click(); await page.locator('#language-select').selectOption('ja'); await page.locator('#settings-dialog [type=submit]').click();
    await expect(page.locator('#browse-button')).toHaveText('フォルダーを選択');
    await app.close(); app = await launch({ env: f.env, language: null, executablePath: process.env.VIEWER_EXE }); page = await app.firstWindow();
    await expect(page.locator('#browse-button')).toHaveText('フォルダーを選択');
    expect(JSON.parse(await fs.readFile(path.join(f.profile, 'settings.json'), 'utf8')).language).toBe('ja');
  } finally { await app.close(); }
});
test('bookmarks expand folders, rename and reorder through context menus and survive restart', async () => {
  const f = await fixture(); let app = await launch({ env: f.env, executablePath: process.env.VIEWER_EXE });
  try {
    let page = await app.firstWindow(); await expect(page.locator('#folder-name')).toHaveText('Library');
    await page.locator('#bookmark-bar').getByRole('button', { name: 'Library 하위 폴더 펼치기', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Child', exact: true }).hover();
    await expect(page.getByRole('menuitem', { name: 'Leaf', exact: true })).toBeVisible();
    await expect(page.locator('#folder-name')).toHaveText('Library'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '북마크 Library 열기', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '표시 이름 변경', exact: true }).click();
    await page.getByLabel('북마크 표시 이름', { exact: true }).fill('자료 & <b>'); await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByRole('button', { name: '북마크 자료 & <b> 열기', exact: true })).toBeVisible();
    expect((await page.evaluate(root => window.viewer.addFavorite(root), f.nested)).ok).toBe(true);
    await page.reload(); await expect(page.locator('#bookmarks-list .bookmark')).toHaveCount(2);
    await page.getByRole('button', { name: '북마크 Leaf 열기', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '순서 이동', exact: true }).click(); await page.getByRole('menuitem', { name: '맨 앞으로', exact: true }).click();
    await expect(page.locator('#bookmarks-list .bookmark-open span').first()).toHaveText('Leaf');
    const first = await page.locator('#bookmarks-list .bookmark').first().boundingBox();
    const last = await page.locator('#bookmarks-list .bookmark').last().boundingBox();
    await page.mouse.move(first.x + 15, first.y + first.height / 2); await page.mouse.down();
    await page.mouse.move(last.x + last.width - 3, last.y + last.height / 2, { steps: 12 }); await page.mouse.up();
    await expect(page.locator('#bookmarks-list .bookmark-open span').last()).toHaveText('Leaf');
    await expect(page.locator('#folder-name')).toHaveText('Library');
    await app.close(); app = await launch({ env: f.env, executablePath: process.env.VIEWER_EXE }); page = await app.firstWindow();
    await expect(page.locator('#bookmarks-list .bookmark-open span').last()).toHaveText('Leaf');
    expect((await fs.stat(f.root)).isDirectory()).toBe(true);
  } finally { await app.close(); }
});
test('native save dialogs export PUR, original PNG transparency and JPEG white background; cancellation writes nothing', async () => {
  test.setTimeout(180000); // Windows native dialog automation can be slow on busy desktops.
  const f = await fixture(); const app = await launch({ env: f.env, executablePath: process.env.VIEWER_EXE });
  try {
    const page = await app.firstWindow(); await expect(page.locator('#folder-name')).toHaveText('Library');
    const before = await fs.readFile(f.image);
    for (const [name, format, width] of [['board.pur', 'png', 300], ['sample.png', 'png', 2100], ['sample.png', 'jpg', 2100]]) {
      await page.getByRole('button', { name: `파일 ${name}`, exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'PNG / JPG로 변환', exact: true }).click();
      await page.getByRole('menuitem', { name: `${format.toUpperCase()}로 저장…`, exact: true }).click();
      await expect(page.locator('.export-dimensions')).toContainText(String(width));
      const output = path.join(f.directory, `${name}.${format}`), dialog = nativeDialog(app, output);
      await page.getByRole('button', { name: '저장 위치 선택…', exact: true }).click(); await dialog;
      await expect(page.locator('#image-export-dialog .form-error')).toBeEmpty();
      await expect(page.locator('#image-export-dialog')).toBeHidden({ timeout: 10000 });
      const meta = await sharp(output).metadata(); expect(meta.width).toBe(width); expect(meta.format).toBe(format === 'jpg' ? 'jpeg' : 'png');
      if (name === 'sample.png') {
        const pixel = await sharp(output).raw().toBuffer();
        if (format === 'png') expect(pixel[3]).toBe(0); else expect([...pixel.subarray(0, 3)]).toEqual([255, 255, 255]);
      }
    }
    await page.getByRole('button', { name: '파일 sample.png', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'PNG / JPG로 변환', exact: true }).click(); await page.getByRole('menuitem', { name: 'PNG로 저장…', exact: true }).click();
    await expect(page.getByRole('button', { name: '저장 위치 선택…', exact: true })).toBeEnabled();
    const listing = await fs.readdir(f.root), dialog = nativeDialog(app, null);
    await page.getByRole('button', { name: '저장 위치 선택…', exact: true }).click(); await dialog;
    await expect(page.getByRole('button', { name: '저장 위치 선택…', exact: true })).toBeEnabled();
    expect(await fs.readdir(f.root)).toEqual(listing); expect(await fs.readFile(f.image)).toEqual(before);
  } catch (error) { console.error(app.logs()); throw error; }
  finally { await app.close(); }
});
