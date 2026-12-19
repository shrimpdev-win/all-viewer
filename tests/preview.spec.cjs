const { selectFilters, resetFilters } = require('./filter-helper.cjs');
const { test, expect } = require('@playwright/test');
const desktop = require('./desktop.cjs');
const path = require('node:path');
const sharp = require('sharp');
const { animationFixtures } = require('../scripts/animation-fixtures.cjs');
const root = path.resolve('.test-data/animation-library');
const names = ['01 애니메이션.gif', '02 애니메이션.webp', '03 애니메이션.apng', '04 애니메이션.png', '05 정지 이미지.png', '06 미리보기 없는 파일.bin'];
test.describe('desktop previews', () => {
  let app, page, errors = [];
  const card = name => page.getByRole('button', { name: `파일 ${name}`, exact: true });

  test.beforeAll(async () => {
    await animationFixtures(root);
    const env = { ...process.env, VIEWER_TEST_DATA: path.resolve(`.test-data/preview-state-${Date.now()}`) }; delete env.ELECTRON_RUN_AS_NODE;
    const executablePath = process.env.VIEWER_EXE;
    app = await desktop.launch({ executablePath, args: executablePath ? [`--root=${root}`] : [path.resolve('.'), `--root=${root}`], env });
    page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
    await expect(page.locator('#folder-name')).toHaveText('animation-library');
  });
  test.beforeEach(async () => {
    await page.keyboard.press('Escape');
    if (await page.locator('#restore-inspector').isVisible()) await page.locator('#restore-inspector').click();
    await page.locator('#search-input').fill('');
    await resetFilters(page);
    await page.locator('#sort-select').selectOption('name');
  });
  test.afterEach(() => expect(errors).toEqual([]));
  test.afterAll(async () => { if (app) await app.close(); });

  async function expectMoving(image) {
    const colors = new Set();
    await expect(image).toBeVisible();
    // Sample the composited screen: canvas.drawImage can return the default frame
    // of an animated image even when Chromium is actually displaying later frames.
    await expect(async () => {
      const screenshot = await image.screenshot({ animations: 'allow' });
      const { width, height } = await sharp(screenshot).metadata();
      const pixel = await sharp(screenshot).extract({ left: Math.floor(width / 2), top: Math.floor(height / 2), width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      if (pixel[0] > 200 && pixel[2] < 100) colors.add('red');
      if (pixel[2] > 200 && pixel[0] < 100) colors.add('blue');
      expect([...colors].sort()).toEqual(['blue', 'red']);
    }).toPass({ timeout: 10000, intervals: [70, 110, 160, 140, 230] });
  }

  test('panel drag grows the image, collapses, restores and remembers its width', async () => {
    await card(names[0]).click();
    const panel = page.locator('#inspector'), grip = page.locator('#inspector-resizer');
    const initialWidth = (await panel.boundingBox()).width;
    const initialHeight = (await page.locator('#detail-preview').boundingBox()).height;
    const bounds = await grip.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 130);
    await page.mouse.down(); await page.mouse.move(bounds.x - 240, bounds.y + 130, { steps: 8 }); await page.mouse.up();
    const expanded = (await panel.boundingBox()).width;
    expect(expanded).toBeGreaterThan(initialWidth + 200);
    // Short displays cap the preview to the available height; growth need not be 100px.
    expect((await page.locator('#detail-preview').boundingBox()).height).toBeGreaterThan(initialHeight);
    await page.locator('#collapse-inspector').click();
    await expect(panel).toBeHidden(); await expect(page.locator('#toggle-inspector')).toHaveAttribute('aria-expanded', 'false');
    await page.reload(); await expect(page.locator('#folder-name')).toHaveText('animation-library');
    await expect(panel).toBeHidden(); await page.locator('#restore-inspector').click();
    expect((await panel.boundingBox()).width).toBe(expanded);
    const nextBounds = await grip.boundingBox(), viewport = await page.evaluate(() => innerWidth);
    await page.mouse.move(nextBounds.x + 5, nextBounds.y + 130);
    await page.mouse.down(); await page.mouse.move(viewport - 15, nextBounds.y + 130, { steps: 8 }); await page.mouse.up();
    await expect(panel).toBeHidden(); await page.locator('#toggle-inspector').click();
    expect((await panel.boundingBox()).width).toBe(expanded);
    await grip.focus(); await page.keyboard.press('Home');
    expect((await panel.boundingBox()).width).toBe(280);
    await page.keyboard.press('ArrowLeft'); expect((await panel.boundingBox()).width).toBe(320);
    await grip.dblclick(); expect((await panel.boundingBox()).width).toBe(360);
  });

  test('GIF, WebP and APNG animate in thumbnails, the inspector and the large modal', async () => {
    for (const name of names.slice(0, 4)) {
      await card(name).scrollIntoViewIfNeeded();
      await expectMoving(card(name).locator('.thumb img'));
      await card(name).click();
      await expect(page.locator('#detail-preview')).toHaveAttribute('data-animated', 'true');
      await expectMoving(page.locator('#detail-preview img'));
      await page.locator('#detail-preview img').click();
      await expect(page.locator('#modal-title')).toHaveText(name);
      await expectMoving(page.locator('#modal-preview img'));
      const dialog = await page.locator('#preview-dialog').boundingBox();
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      expect(dialog.width).toBeGreaterThan(viewport.width * .95);
      expect(dialog.height).toBeGreaterThan(viewport.height * .94);
      await page.keyboard.press('Escape');
      await expect(page.locator('#modal-preview img')).toHaveCount(0);
    }
  });

  test('image clicks and wheels zoom, Shift+wheel and arrows navigate, and the background closes', async () => {
    await selectFilters(page, ['images']);
    await card(names[0]).click(); await page.locator('#detail-preview img').click();
    await expect(page.locator('#modal-counter')).toHaveText('1 / 5');
    await expect(page.locator('#modal-previous')).toBeDisabled();
    // Small images open at their real size (100%) instead of being enlarged; a click fits them.
    const scale = page.locator('#modal-zoom-controls [data-zoom=reset]');
    await expect(scale).toHaveText('100%');
    await page.locator('#modal-preview img').click();
    await expect(page.locator('#modal-zoom-controls [data-zoom=fit]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('0'); await expect(scale).toHaveText('100%');
    await expect(page.locator('#modal-title')).toHaveText(names[0]);
    await page.locator('#modal-preview img').hover(); await page.mouse.wheel(0, -120);
    await expect(scale).toHaveText('125%');
    await page.locator('#modal-next').click();
    await page.locator('#modal-preview img').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
    await expect(page.locator('#modal-title')).toHaveText(names[1]);
    await page.keyboard.press('Escape'); await expect(page.locator('#preview-dialog')).toBeVisible();
    await page.locator('#modal-previous').click(); await expect(page.locator('#modal-title')).toHaveText(names[0]);
    await page.locator('#modal-next').click(); await expect(page.locator('#modal-title')).toHaveText(names[1]);
    await page.locator('#modal-preview img').hover(); await page.keyboard.down('Shift'); await page.mouse.wheel(0, 120);
    await expect(page.locator('#modal-title')).toHaveText(names[2]);
    await page.waitForTimeout(320); await page.mouse.wheel(0, -120); await page.keyboard.up('Shift');
    await expect(page.locator('#modal-title')).toHaveText(names[1]);
    await page.keyboard.press('ArrowRight'); await expect(page.locator('#modal-title')).toHaveText(names[2]);
    await page.keyboard.press('ArrowLeft'); await expect(page.locator('#modal-title')).toHaveText(names[1]);
    await page.evaluate(() => { for (let i = 0; i < 8; i++) document.querySelector('#modal-next').click(); });
    await expect(page.locator('#modal-title')).toHaveText(names[4]);
    await expect(page.locator('#modal-preview img')).toHaveAttribute('alt', `${names[4]} 미리보기`);
    await expect(page.locator('#modal-next')).toBeDisabled();
    await page.locator('#modal-preview').click({ position: { x: 4, y: 4 } });
    await expect(page.locator('#preview-dialog')).toBeHidden();
    await expect(page.locator('#detail-name')).toHaveText(names[4]);
    await expect(card(names[4])).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#detail-preview img').hover();
    const normalWheel = await page.locator('#detail-preview img').evaluate(img => img.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true })));
    expect(normalWheel).toBe(true);
    await expect(page.locator('#detail-name')).toHaveText(names[4]);
    await page.keyboard.down('Shift'); await page.mouse.wheel(0, -120); await page.keyboard.up('Shift');
    await expect(page.locator('#detail-name')).toHaveText(names[3]);
    await page.screenshot({ path: '.test-data/preview-panel.png' });
  });

  test('sorted and single-result navigation stays consistent; unsupported files can be passed', async () => {
    await page.locator('#sort-select').selectOption('size');
    const sorted = await page.locator('.file-card:not(.folder-card) .card-name').allTextContents();
    await card(sorted[0]).dblclick();
    await page.locator('#modal-next').click(); await expect(page.locator('#modal-title')).toHaveText(sorted[1]);
    await page.keyboard.press('Escape');
    await page.locator('#sort-select').selectOption('name');
    await card(names[4]).dblclick();
    await page.locator('#modal-next').click();
    await expect(page.locator('#modal-title')).toHaveText(names[5]);
    await expect(page.locator('#modal-preview')).toContainText('이 형식은 내용 미리보기를 지원하지 않습니다');
    await page.locator('#modal-previous').click(); await expect(page.locator('#modal-preview img')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('#search-input').fill('05 정지'); await card(names[4]).dblclick();
    await expect(page.locator('#modal-counter')).toHaveText('1 / 1');
    await expect(page.locator('#modal-next')).toBeDisabled(); await expect(page.locator('#modal-previous')).toBeDisabled();
    await page.locator('#modal-preview img').click(); await page.keyboard.press('ArrowRight');
    await expect(page.locator('#modal-title')).toHaveText(names[4]);
    await page.screenshot({ path: '.test-data/preview-modal.png' });
  });

  test('panel and modal fit the minimum window size', async () => {
    await card(names[0]).click();
    await page.locator('#inspector-resizer').focus(); await page.keyboard.press('End');
    await page.setViewportSize({ width: 980, height: 650 });
    // WebView2 can report a transient zero viewport while CDP applies emulation.
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(980);
    await expect.poll(() => page.locator('.main-pane').evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(359);
    const toolbarFits = await page.locator('.toolbar').evaluate(el => [...el.children].every(child => child.getBoundingClientRect().right <= el.getBoundingClientRect().right));
    expect(toolbarFits).toBe(true);
    await page.locator('#expand-preview').click();
    await expect(page.locator('#close-preview')).toBeInViewport(); await expect(page.locator('#modal-zoom-controls')).toBeInViewport();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.locator('#inspector-resizer').dblclick();
  });
});

async function routeSourceFiles(page) {
  await page.route('http://viewer.test/**', route => {
    const resource = new URL(route.request().url()).pathname.slice(1);
    if (!resource.startsWith('src/') && !resource.startsWith('assets/')) return route.abort();
    return route.fulfill({ path: path.resolve(resource) });
  });
}

test('source renderer virtualizes 20,000 files and preserves selection on directory changes', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await routeSourceFiles(page);
    await page.addInitScript(() => {
      const root = { path: '/library', name: 'library' };
      const items = Array.from({ length: 20000 }, (_, i) => ({
        name: i + '.bin', path: root.path + '/' + i + '.bin', ext: 'bin', modified: 1, size: 1, supported: false,
      }));
      window.viewer = {
        clearCache: async () => ({ ok: true }),
        initial: async () => ({ ok: true, value: { root, language: 'ko', version: 'test' } }),
        list: async (path, options) => ({ ok: true, value: { path, items: options === true ? [] : items } }),
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    const cards = page.locator('#file-grid > .file-card');
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeLessThan(100);
    const scroller = page.locator('#grid-scroll');
    await scroller.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const last = page.getByRole('button', { name: '파일 19999.bin', exact: true });
    await last.click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: '/library' })));
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#detail-counter')).toHaveText('20000 / 20000');
    expect(await cards.count()).toBeLessThan(100);
    const offset = await scroller.evaluate(node => node.scrollTop);
    await page.evaluate(() => {
      const list = window.viewer.list;
      window.refreshListings = 0;
      window.viewer.list = async (...args) => { if (args[1] !== true) window.refreshListings++; return list(...args); };
    });
    await page.keyboard.press('F5');
    await expect.poll(() => page.evaluate(() => window.refreshListings)).toBe(1);
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBe(offset);
    const grip = page.locator('#sidebar-resizer');
    await expect(grip).toHaveAttribute('aria-valuemin', '160');
    await expect(grip).toHaveAttribute('aria-valuemax', '420');
    const base = Number(await grip.getAttribute('aria-valuenow'));
    const handle = await grip.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 80);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 40, handle.y + 80, { steps: 4 });
    await page.mouse.up();
    await expect(grip).toHaveAttribute('aria-valuenow', String(base + 40));
    await page.reload();
    await expect(grip).toHaveAttribute('aria-valuenow', String(base + 40));
    await grip.dblclick();
    await expect(grip).toHaveAttribute('aria-valuenow', String(base));
    for (const [width, height] of [[980, 650], [960, 640], [1600, 920]]) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(await cards.count()).toBeLessThan(100);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('source renderer supports safe opening, archive pages, cursor zoom and theme at 760×520', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 760, height: 520 }, colorScheme: 'light' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await routeSourceFiles(page);
    await page.addInitScript(() => {
      const root = { path: '/library', name: 'library' };
      const items = ['book.cbz', 'install.EXE', 'notes.txt', 'broken.png'].map(name => ({
        path: root.path + '/' + name, name, ext: name.split('.').pop().toLowerCase(),
        size: 1024 ** 3, modified: 1, supported: !name.endsWith('.EXE'),
      }));
      const calls = window.calls = { open: [], pages: [], previews: [], exports: [], themes: [], events: [], restarts: 0 };
      window.addEventListener('viewer-theme-change', event => calls.events.push(event.detail));
      const ok = value => ({ ok: true, value });
      function comic(index) {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="100%" height="100%" fill="' + ['red', 'blue', 'green'][index] + '"/></svg>';
        return { kind: 'image', dataUrl: 'data:image/svg+xml,' + encodeURIComponent(svg), width: 1600, height: 1200, fullResolution: true,
          source: 'page-' + index, archiveEntry: index + '.png', archiveFormat: 'CBZ', archiveEntryIndex: index,
          archiveEntryCount: 3, archiveEntries: ['0.png', '1.png', '2.png'] };
      }
      window.viewer = {
        initial: async () => ok({ root, language: 'ko', theme: 'system' }),
        list: async (path, options) => ok({ path, items: options === true ? [] : items }),
        preview: async path => {
          calls.previews.push(path);
          if (path.endsWith('.cbz')) return ok(comic(0));
          if (path.endsWith('.png')) return ok({ kind: 'unavailable', reason: 'broken' });
          return ok({ kind: 'text', text: 'version ' + calls.previews.filter(p => p === path).length, dependencies: [{ path: '/refs/photo.jpg' }] });
        },
        archiveEntry: async (path, index) => {
          calls.pages.push(index);
          const result = comic(index);
          if (index === 1 && window.brokenPage) return ok({ ...result, kind: 'unavailable', reason: '손상된 페이지' });
          return ok(result);
        },
        prepareImageExport: async (path, index) => { calls.exports.push([path, index]); return ok(comic(index)); },
        restartService: async () => { calls.restarts++; return { ok: true }; },
        openDefault: async (...args) => { calls.open.push(args); return ok(true); },
        setTheme: async theme => { calls.themes.push(theme); return ok({ theme }); },
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    const card = name => page.getByRole('button', { name: '파일 ' + name, exact: true });
    await expect(card('book.cbz')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('#sidebar-toggle').click();
    await expect(page.locator('body')).toHaveClass(/sidebar-open/);
    await page.locator('.tree-open').first().click();
    await expect(page.locator('body')).not.toHaveClass(/sidebar-open/);
    await page.keyboard.press('?');
    await expect(page.locator('#help-dialog')).toBeVisible(); await page.keyboard.press('Escape');

    for (const name of ['broken.png', 'install.EXE']) {
      await card(name).dblclick();
      await expect(page.locator('#open-default-button')).toBeFocused();
      await expect(page.locator('#toast-message')).toContainText('미리보기를 지원하지 않는');
      expect(await page.evaluate(() => calls.open)).toEqual([]);
    }
    await page.locator('#open-default-button').click();
    await expect(page.locator('#exec-confirm-filename')).toHaveText('install.EXE');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => calls.open)).toEqual([]);
    await card('install.EXE').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '기본 프로그램으로 열기' }).click();
    await page.locator('#exec-confirm-proceed').click();
    expect(await page.evaluate(() => calls.open)).toEqual([['/library/install.EXE', { confirmedExecutable: true }]]);

    await card('notes.txt').click();
    await expect(page.locator('#detail-preview')).toContainText('version 1');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: '/refs' })));
    await expect(page.locator('#detail-preview')).toContainText('version 2');
    await card('book.cbz').click();
    await expect(page.locator('#detail-size')).toHaveText('1.0 GB');
    await page.locator('#archive-page-controls .archive-next').click();
    await expect(page.locator('#preview-source')).toHaveText('page-1');
    await card('book.cbz').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'PNG / JPG로 변환' }).click();
    await page.getByRole('menuitem', { name: 'PNG로 저장…' }).click();
    await expect(page.locator('#image-export-dialog [type=submit]')).toBeEnabled();
    expect(await page.evaluate(() => calls.exports)).toEqual([['/library/book.cbz', 1]]);
    await page.keyboard.press('Escape');
    await page.locator('#expand-preview').click();
    const counter = page.locator('#modal-archive-controls .archive-page-counter');
    await expect(counter).toHaveText('2 / 3');
    await page.locator('#modal-archive-controls .archive-prev').click();
    await expect(counter).toHaveText('1 / 3');
    await page.evaluate(() => { window.brokenPage = true; });
    await page.locator('#modal-archive-controls .archive-next').click();
    await expect(counter).toHaveText('2 / 3');
    await expect(page.locator('#modal-preview')).toContainText('손상된 페이지');
    await expect(page.locator('#modal-archive-controls .archive-next')).toBeEnabled();
    await page.locator('#modal-archive-controls .archive-next').click();
    await expect(page.locator('#modal-source')).toHaveText('page-2');
    await expect(counter).toHaveText('3 / 3');
    await expect(page.locator('#modal-archive-controls .archive-next')).toBeDisabled();
    const zoom = page.locator('[data-zoom=reset]');
    await page.keyboard.press('0'); await expect(zoom).toHaveText('100%');
    await page.locator('#modal-stage').dispatchEvent('wheel', { ctrlKey: true, deltaY: -120, bubbles: true, cancelable: true });
    await expect(zoom).toHaveText('125%');
    await page.keyboard.press('-'); await expect(zoom).toHaveText('100%');
    const image = page.locator('#modal-preview > img'), bounds = await image.boundingBox();
    const stage = await page.locator('#modal-stage').boundingBox();
    const x = stage.x + stage.width * .65, y = stage.y + stage.height * .60;
    await page.mouse.move(x, y); await page.mouse.wheel(0, -120);
    await expect(zoom).toHaveText('125%');
    const after = await image.boundingBox();
    expect((x - after.x) / after.width).toBeCloseTo((x - bounds.x) / bounds.width, 3);
    expect((y - after.y) / after.height).toBeCloseTo((y - bounds.y) / bounds.height, 3);
    await page.keyboard.press('r');
    await expect(image).toHaveCSS('transform', /matrix\(0, 1, -1, 0,/);
    const fit = page.locator('#modal-zoom-controls [data-zoom=fit]');
    await page.keyboard.press('f'); await expect(fit).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#modal-stage').dispatchEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true });
    await expect(fit).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');
    await card('notes.txt').click(); await card('book.cbz').click();
    await expect(page.locator('#preview-source')).toHaveText('page-2');
    expect(await page.evaluate(() => calls.previews.filter(path => path.endsWith('cbz')).length)).toBe(1);

    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.locator('#settings-button').click();
    await page.locator('#theme-select').selectOption('system');
    await page.locator('#settings-dialog [type=submit]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => calls.themes)).toEqual(['dark', 'system']);
    expect(await page.evaluate(() => calls.events.at(-1))).toBe('dark');
    await page.evaluate(() => window.dispatchEvent(new Event('viewer-service-restarting')));
    await expect(page.locator('#service-banner')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('viewer-service-failed')));
    await expect(page.locator('#service-banner-retry')).toBeVisible();
    await expect(page.locator('#service-banner')).toHaveAttribute('data-state', 'failed');
    await page.locator('#service-banner-retry').click();
    await expect(page.locator('#service-banner-retry')).toBeDisabled();
    await expect(page.locator('#service-banner')).toHaveAttribute('data-state', 'restarting');
    await page.evaluate(() => window.dispatchEvent(new Event('viewer-service-recovered')));
    await expect(page.locator('#service-banner')).toBeHidden();
    expect(await page.evaluate(() => calls.restarts)).toBe(1);
    await page.evaluate(() => { window.viewer.clearCache = async () => ({ ok: false, error: 'SERVICE_UNAVAILABLE: sidecar stopped' }); });
    await page.keyboard.press('F5');
    await expect(page.locator('#toast-message')).toHaveText('미리보기 서비스 연결이 끊겼습니다. 다시 시도해 주세요.');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('viewer-service-recovered', { detail: { root: null } })));
    await expect(page.locator('#welcome')).toBeVisible();
    await expect(page.locator('#path-input')).toHaveValue('');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('source renderer reads avmedia ranges and forwards service events through the Tauri bridge', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    const length = 4 * 1024 ** 2 + 9, ranges = [];
    let heads = 0, alwaysChanged = false;
    await page.route('http://viewer.test/**', route => {
      if (new URL(route.request().url()).pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html></html>' });
      const resource = new URL(route.request().url()).pathname.slice(1);
      if (!['src/ui/tauri-bridge.js', 'src/ui/i18n.js'].includes(resource)) return route.abort();
      return route.fulfill({ path: path.resolve(resource) });
    });
    await page.route('http://avmedia.localhost/**', route => {
      const req = route.request();
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag, Content-Range', 'Content-Type': 'application/octet-stream' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...headers, 'Access-Control-Allow-Headers': 'Range, If-Match', 'Access-Control-Allow-Methods': 'GET, HEAD' } });
      if (req.method() === 'HEAD') return route.fulfill({ headers: { ...headers, ETag: '"' + ++heads + '"', 'Content-Length': String(length) }, body: '' });
      const range = req.headers().range;
      const match = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!match) return route.fulfill({ status: 416, headers });
      ranges.push([range, req.headers()['if-match']]);
      const start = Number(match[1]), end = Number(match[2]);
      if (alwaysChanged || (heads === 1 && start)) return route.fulfill({ status: 412, headers, body: '' });
      return route.fulfill({ status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${length}` },
        body: Buffer.alloc(end - start + 1, heads === 1 ? 99 : start ? 2 : 1) });
    });
    await page.goto('http://viewer.test/');
    const result = await page.evaluate(async () => {
      const listeners = {};
      window.__TAURI__ = {
        core: { invoke: async () => ({ ok: true, value: { kind: 'pdf', streamMedia: true } }) },
        event: { listen: async (name, fn) => { listeners[name] = fn; } },
      };
      await import('/src/ui/tauri-bridge.js');
      let recovered;
      window.addEventListener('viewer-service-recovered', event => { recovered = event.detail.root; });
      listeners['viewer-service-recovered']({ payload: { root: '/library' } });
      const response = await window.viewer.preview('/library/book.pdf');
      if (!response.ok) throw new Error(response.error);
      const bytes = response.value.bytes;
      return { recovered, size: bytes.length, first: bytes[0], last: bytes.at(-1) };
    });
    expect(ranges).toEqual([['bytes=0-4194303', '"1"'], ['bytes=4194304-4194312', '"1"'], ['bytes=0-4194303', '"2"'], ['bytes=4194304-4194312', '"2"']]);
    expect(result).toEqual({ recovered: '/library', size: length, first: 1, last: 2 });
    alwaysChanged = true;
    const failure = await page.evaluate(() => window.viewer.preview('/library/book.pdf'));
    expect(failure.ok).toBe(false);
    expect(failure.error).toContain('미리보기를 읽는 중 파일이 변경되었습니다. 다시 시도해 주세요.');
    expect(heads).toBe(4);
  } finally { await browser.close(); }
});

test('source renderer translates startup failures before initial settings are available', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    for (const [locale, title, retry] of [
      ['en-US', 'The viewer could not start.', 'Retry'], ['ko-KR', '뷰어를 시작할 수 없습니다.', '다시 시도'],
      ['zh-CN', '无法启动查看器。', '重试'], ['ja-JP', 'ビューアーを起動できません。', '再試行'],
    ]) {
      const page = await browser.newPage({ locale });
      await routeSourceFiles(page);
      await page.addInitScript(() => {
        window.startupCalls = [];
        window.viewer = {
          initial: async () => {
            window.startupCalls.push('initial');
            return window.startupCalls.includes('restart') ? { ok: true, value: { language: 'ko' } } : { ok: false, error: 'SERVICE_UNAVAILABLE: sidecar stopped' };
          },
          restartService: async () => { window.startupCalls.push('restart'); return { ok: true }; },
        };
      });
      await page.goto('http://viewer.test/src/ui/index.html');
      const alert = page.locator('#welcome [role=alert]');
      await expect(alert.locator('h2')).toHaveText(title);
      await expect(alert.getByRole('button')).toHaveText(retry);
      if (locale === 'ko-KR') await expect(alert.locator('p')).toHaveText('미리보기 서비스 연결이 끊겼습니다. 다시 시도해 주세요.');
      await alert.getByRole('button').click();
      await expect(alert).toHaveCount(0);
      expect(await page.evaluate(() => window.startupCalls)).toEqual(['initial', 'restart', 'initial']);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('source renderer tree has one tab stop and supports folder navigation with the keyboard', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await routeSourceFiles(page);
    await page.addInitScript(() => {
      const root = { name: 'library', path: '/library' };
      window.viewer = {
        initial: async () => ({ ok: true, value: { root, language: 'ko' } }),
        list: async (path, options) => {
          const names = { '/library': ['a', 'b'], '/library/a': ['child'] };
          if (path === '/library/b') names[path] = Array.from({ length: 402 }, (_, index) => 'folder-' + index);
          const items = (names[path] || []).map(name => ({ name, path: path + '/' + name, isDirectory: true }));
          return { ok: true, value: { path, items: options === true ? items : [] } };
        },
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    const tree = page.getByRole('tree');
    const root = tree.locator('[title="/library"]'), a = tree.locator('[title="/library/a"]');
    const child = tree.locator('[title="/library/a/child"]'), b = tree.locator('[title="/library/b"]');
    await expect(b).toBeVisible();
    await expect(tree.locator('button:not([tabindex="-1"])')).toHaveCount(1);
    await root.focus();
    await page.keyboard.press('ArrowDown'); await expect(a).toBeFocused();
    await page.keyboard.press('ArrowRight'); await expect(child).toBeVisible(); await expect(a).toBeFocused();
    await page.keyboard.press('ArrowRight'); await expect(child).toBeFocused();
    await page.keyboard.press('ArrowLeft'); await expect(a).toBeFocused();
    await page.keyboard.press('ArrowLeft'); await expect(child).toBeHidden();
    await page.keyboard.press('End'); await expect(b).toBeFocused();
    await page.keyboard.press('ArrowUp'); await expect(a).toBeFocused();
    await page.keyboard.press('Space'); await expect(page.locator('#path-input')).toHaveValue('/library/a');
    await page.keyboard.press('Home'); await expect(root).toBeFocused();
    await page.keyboard.press('Enter'); await expect(page.locator('#path-input')).toHaveValue('/library');
    await page.keyboard.press('Tab');
    expect(await tree.evaluate(node => node.contains(document.activeElement))).toBe(false);
    await page.keyboard.press('Shift+Tab'); await expect(root).toBeFocused();
    await b.focus();
    await page.keyboard.press('ArrowRight');
    const batch = tree.locator('.tree-open[title^="/library/b/"]');
    await expect(batch).toHaveCount(200);
    await tree.getByRole('button', { name: '하위 폴더 더 보기 (202개 남음)' }).click();
    await expect(batch).toHaveCount(400);
    await tree.getByRole('button', { name: '하위 폴더 더 보기 (2개 남음)' }).click();
    await expect(batch).toHaveCount(402);
    await b.focus(); await page.keyboard.press('ArrowLeft');
    await expect(batch).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(batch).toHaveCount(200);
    await page.locator('#recursive-toggle').click();
    await expect(page.locator('#recursive-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#recursive-banner')).toBeHidden();
    await expect(page.locator('#browser-context-strip')).toBeHidden();
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: '/library/a' }));
      window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: '/library/a' }));
      window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: '/library/b' }));
    });
    const toastNode = page.locator('#toast');
    await expect(toastNode).toBeVisible();
    await expect(toastNode).toHaveAttribute('data-type', 'warning');
    await expect(page.locator('#toast-message')).toContainText('폴더가 변경되었습니다');
    await expect(page.locator('#toast-action')).toHaveText('새로고침');
    await page.locator('#toast-action').click();
    await expect(toastNode).toBeHidden();
    await expect(page.locator('#recursive-banner')).toBeHidden();
  } finally { await browser.close(); }
});

test('source renderer supports HTML iframe and audio right-click context menus, modal open-default button, and Escape focus handling', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await routeSourceFiles(page);
    await page.addInitScript(() => {
      const root = { path: '/docs', name: 'docs' };
      const htmlFile = { path: '/docs/page.html', name: 'page.html', ext: 'html', supported: true, size: 30, modified: 1 };
      const audioFile = { path: '/docs/clip.mp3', name: 'clip.mp3', ext: 'mp3', supported: true, size: 64, modified: 1 };
      window.openCalls = [];
      window.viewer = {
        initial: async () => ({ ok: true, value: { root, language: 'ko' } }),
        list: async (path, options) => ({ ok: true, value: { path, items: options === true ? [] : [htmlFile, audioFile] } }),
        openDefault: async path => { window.openCalls.push(path); return { ok: true, value: true }; },
        preview: async path => path.endsWith('.mp3')
          ? { ok: true, value: { kind: 'audio', codec: 'MP3', durationText: '00:05',
              waveformDataUrl: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="16"/>'),
              audioDataUrl: 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=' } }
          : { ok: true, value: { kind: 'html', html: '<h1>Page</h1><div style="height:3000px"></div>' } },
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    await page.getByRole('button', { name: '파일 page.html', exact: true }).click();
    await page.frameLocator('#detail-preview .html-preview-frame').getByRole('heading').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: '기본 프로그램으로 열기', exact: true }).click();
    expect(await page.evaluate(() => window.openCalls)).toEqual(['/docs/page.html']);

    await page.locator('#expand-preview').click();
    const frame = page.locator('#modal-preview .html-preview-frame');
    await page.frameLocator('#modal-preview .html-preview-frame').getByRole('heading').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: '기본 프로그램으로 열기', exact: true }).click();
    expect(await page.evaluate(() => window.openCalls)).toEqual(['/docs/page.html', '/docs/page.html']);

    await page.locator('#modal-open-default').click();
    expect(await page.evaluate(() => window.openCalls)).toEqual(['/docs/page.html', '/docs/page.html', '/docs/page.html']);

    await page.frameLocator('#modal-preview .html-preview-frame').getByRole('heading').click();
    await expect.poll(() => frame.evaluate(node => document.activeElement === node)).toBe(true);
    await page.mouse.wheel(0, 200);
    await expect.poll(() => page.frameLocator('#modal-preview .html-preview-frame').locator('html').evaluate(node => node.ownerDocument.scrollingElement.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#preview-dialog')).toBeHidden();

    await page.getByRole('button', { name: '파일 clip.mp3', exact: true }).click();
    await page.locator('#detail-preview audio').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: '기본 프로그램으로 열기', exact: true }).click();
    await page.locator('#expand-preview').click();
    await page.locator('#modal-preview audio').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '파일 관리', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: '기본 프로그램으로 열기', exact: true }).click();
    expect(await page.evaluate(() => window.openCalls.slice(-2))).toEqual(['/docs/clip.mp3', '/docs/clip.mp3']);
  } finally { await browser.close(); }
});

test('source renderer paints streamed flat and recursive chunks immediately and shows limit warnings as temporary bottom toasts', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await routeSourceFiles(page);
    await page.addInitScript(() => {
      const root = { path: '/huge', name: 'huge' };
      const makeItems = (prefix, start, count, extra = {}) => Array.from({ length: count }, (_, i) => {
        const index = start + i;
        return { name: `${prefix}-${index}.png`, path: `${root.path}/${prefix}-${index}.png`, ext: 'png', size: 128, modified: 1, supported: true, ...extra };
      });
      window.listCalls = [];
      window.pendingResolvers = new Map();
      window.viewer = {
        initial: async () => ({ ok: true, value: { root, language: 'ko' } }),
        cancelList: async () => ({ ok: true }),
        preview: async () => ({ ok: true, value: { kind: 'image', width: 2, height: 2,
          dataUrl: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>') } }),
        list: (path, options) => {
          if (options === true) return Promise.resolve({ ok: true, value: { path, items: [] } });
          window.listCalls.push(options);
          return new Promise(resolve => { window.pendingResolvers.set(options.listId, resolve); });
        },
      };
      window.makeItems = makeItems;
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    await page.waitForFunction(() => window.listCalls.length === 1);
    const flatCall = await page.evaluate(() => window.listCalls[0]);
    expect(flatCall).toMatchObject({ recursive: false, stream: true });

    // Flat streaming: first 16 items paint immediately before list resolves.
    await page.evaluate(listId => {
      window.dispatchEvent(new CustomEvent('viewer-list-progress', { detail: {
        listId, path: '/huge', recursive: false, items: window.makeItems('flat', 0, 16), totalCount: 16, scannedDirs: 1, done: false,
      } }));
    }, flatCall.listId);
    await expect(page.locator('#grid-loading')).toBeHidden();
    await expect(page.locator('#file-grid .file-card')).toHaveCount(16);
    await expect(page.locator('#list-status')).toContainText('16');

    // Duplicate paths in a subsequent chunk are deduplicated cleanly.
    await page.evaluate(listId => {
      const items = [...window.makeItems('flat', 14, 6)];
      window.dispatchEvent(new CustomEvent('viewer-list-progress', { detail: {
        listId, path: '/huge', recursive: false, items, totalCount: 20, scannedDirs: 1, done: false,
      } }));
    }, flatCall.listId);
    await expect(page.locator('#file-grid .file-card')).toHaveCount(20);

    await page.evaluate(listId => {
      window.pendingResolvers.get(listId)({ ok: true, value: { path: '/huge', items: window.makeItems('flat', 0, 20), truncated: false, skippedEntriesCount: 0 } });
    }, flatCall.listId);
    await expect(page.locator('#list-status')).toHaveText('20개 항목');

    // Recursive streaming: loading screen shows until first non-empty chunk, then hides immediately while busy indicator stays active.
    await page.locator('#recursive-toggle').click();
    await page.waitForFunction(() => window.listCalls.length === 2);
    const recCall = await page.evaluate(() => window.listCalls[1]);
    expect(recCall).toMatchObject({ recursive: true, stream: true });
    await expect(page.locator('#recursive-toggle')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#grid-loading')).toBeVisible();
    await expect(page.locator('#recursive-banner')).toBeHidden();

    // First non-empty recursive chunk paints immediately before scan finishes.
    await page.evaluate(listId => {
      window.dispatchEvent(new CustomEvent('viewer-list-progress', { detail: {
        listId, path: '/huge', recursive: true, unsupportedOnly: false, maxFiles: 2000,
        items: window.makeItems('rec', 0, 16, { relativeDir: 'sub' }), totalCount: 16, scannedDirs: 2, done: false,
      } }));
    }, recCall.listId);
    await expect(page.locator('#grid-loading')).toBeHidden();
    await expect(page.locator('#file-grid .file-card')).toHaveCount(16);
    await expect(page.locator('#recursive-toggle')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#list-status')).toContainText('16');

    // Final resolution with limit + skipped dir shows a temporary bottom warning toast, never a persistent banner.
    await page.evaluate(listId => {
      window.pendingResolvers.get(listId)({ ok: true, value: {
        path: '/huge', items: window.makeItems('rec', 0, 24, { relativeDir: 'sub' }),
        truncated: true, limitReason: 'fileLimit', maxFiles: 2000, skippedDirsCount: 1, unsupportedOnly: false,
      } });
    }, recCall.listId);
    await expect(page.locator('#recursive-toggle')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#file-grid .file-card')).toHaveCount(24);
    await expect(page.locator('#recursive-banner')).toBeHidden();
    await expect(page.locator('#browser-context-strip')).toBeHidden();
    await expect(page.locator('#toast')).toBeVisible();
    await expect(page.locator('#toast')).toHaveAttribute('data-type', 'warning');
    await expect(page.locator('#toast-message')).toContainText('파일 2,000개 한도');
    await expect(page.locator('#toast-message')).toContainText('접근 불가 폴더 1개');
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
});

test('source renderer reads PDF bytes on first page turn and reuses them until selection changes', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await page.setContent('<p style="break-after:page">One</p><p>Two</p>');
    const pdf = await page.pdf();
    await routeSourceFiles(page);
    await page.route('http://viewer.test/engines/pdfjs/**', route => {
      const file = new URL(route.request().url()).pathname.slice('/engines/pdfjs/'.length);
      return route.fulfill({ path: path.resolve('node_modules/pdfjs-dist', file.startsWith('build/') ? 'legacy' : '.', file) });
    });
    await page.addInitScript(bytes => {
      const root = { path: '/library', name: 'library' };
      const items = ['book.pdf', 'notes.txt'].map(name => ({ name, path: root.path + '/' + name, ext: name.split('.').pop(), modified: 1, size: 1, supported: true }));
      window.pdfReads = [];
      window.viewer = {
        initial: async () => ({ ok: true, value: { root, language: 'ko' } }),
        list: async (path, options) => ({ ok: true, value: { path, items: options === true ? [] : items } }),
        preview: async (path, options) => {
          if (path.endsWith('.txt')) return { ok: true, value: { kind: 'text', text: 'Notes' } };
          window.pdfReads.push(Boolean(options?.interactive));
          return { ok: true, value: { kind: 'pdf', bytes: new Uint8Array(bytes) } };
        },
      };
    }, [...pdf]);
    await page.goto('http://viewer.test/src/ui/index.html');
    const book = page.getByRole('button', { name: '파일 book.pdf', exact: true });
    const counter = page.locator('#pdf-page-controls .pdf-page-counter'), next = page.locator('#pdf-page-controls .pdf-next');
    await book.click();
    await expect(counter).toHaveText('1 / 2', { timeout: 15000 });
    expect(await page.evaluate(() => window.pdfReads)).toEqual([false]);
    await next.click(); await expect(counter).toHaveText('2 / 2');
    const originalWidth = await page.locator('#detail-preview img').evaluate(image => image.naturalWidth);
    await page.locator('#expand-preview').click();
    await page.locator('#modal-zoom-controls [data-zoom=reset]').click();
    await expect.poll(() => page.locator('#modal-preview img').evaluate(image => image.naturalWidth)).toBeGreaterThan(originalWidth);
    await expect(page.locator('#modal-pdf-controls .pdf-page-counter')).toHaveText('2 / 2');
    await page.keyboard.press('Escape');
    await page.locator('#pdf-page-controls .pdf-prev').click(); await expect(counter).toHaveText('1 / 2');
    expect(await page.evaluate(() => window.pdfReads)).toEqual([false, true]);
    await page.getByRole('button', { name: '파일 notes.txt', exact: true }).click();
    await book.click(); await expect(counter).toHaveText('1 / 2');
    await next.click(); await expect(counter).toHaveText('2 / 2');
    expect(await page.evaluate(() => window.pdfReads)).toEqual([false, true, true]);
  } finally { await browser.close(); }
});

test('source renderer recovers from a missing root and an unsupported video codec', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await routeSourceFiles(page);
    await page.route('http://avmedia.localhost/**', route => route.fulfill({ status: 415, body: '' }));
    await page.addInitScript(() => {
      const root = { name: 'library', path: '/library' }, file = { name: 'clip.mp4', path: '/library/clip.mp4', ext: 'mp4', supported: true, size: 42, modified: 1 };
      const ok = value => ({ ok: true, value });
      window.openCalls = [];
      window.__TAURI__ = {
        event: { listen: async () => {} },
        core: { invoke: async (_, { method, args }) => {
          if (method === 'initial') return ok({ pendingRoot: '/gone', language: 'ko' });
          if (method === 'set-root') return args[0] === '/gone' ? { ok: false, error: 'Folder unavailable' } : ok(root);
          if (method === 'list') return ok({ path: root.path, items: args[1] === true ? [] : [file] });
          if (method === 'preview') return ok({ kind: 'image', width: 2, height: 2,
            dataUrl: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>') });
          if (method === 'open-default') { window.openCalls.push(args); return ok(true); }
          return ok(null);
        } },
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    await expect(page.locator('#toast-message')).toHaveText('이전 폴더를 찾지 못해 시작 화면으로 열었습니다.');
    await page.locator('#path-input').fill('/library');
    await page.locator('#path-input').press('Enter');
    await page.getByRole('button', { name: '파일 clip.mp4', exact: true }).click();
    const preview = page.locator('#detail-preview');
    await preview.getByRole('button', { name: '영상 재생' }).click();
    await expect(preview.locator('img')).toBeVisible();
    await expect(preview).toContainText('이 영상 코덱은 내장 플레이어에서 재생할 수 없습니다.');
    expect(await page.evaluate(() => window.openCalls)).toEqual([]);
    await preview.getByRole('button', { name: '기본 프로그램으로 열기' }).click();
    expect(await page.evaluate(() => window.openCalls)).toEqual([['/library/clip.mp4']]);
    await page.evaluate(() => {
      const ok = value => ({ ok: true, value });
      window.viewer.preview = async () => ok({ kind: 'unavailable', reason: 'REQUEST_TIMEOUT' });
      window.viewer.regeneratePreview = async path => {
        window.retryPath = path;
        return ok({ kind: 'text', text: 'retry result' });
      };
    });
    await page.keyboard.press('F5');
    await expect(preview).toHaveAttribute('data-preview-kind', 'unavailable');
    await expect(preview.locator('.video-play-overlay')).toHaveCount(0);
    await preview.getByRole('button', { name: '다시 시도' }).click();
    await expect(preview).toContainText('retry result');
    expect(await page.evaluate(() => window.retryPath)).toBe('/library/clip.mp4');
    await expect(preview.locator('.video-play-overlay')).toHaveCount(0);
  } finally { await browser.close(); }
});

test('source renderer upgrades grid thumbnails and preserves archive entries in sheet view and original zoom', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await routeSourceFiles(page);
    await page.addInitScript(() => {
      const root = { path: '/library', name: 'library' }, name = 'books.zip';
      const item = { name, path: root.path + '/' + name, ext: 'zip', supported: true, size: 1024, modified: 1 };
      const ok = value => ({ ok: true, value });
      const archiveEntries = ['first.xlsx', 'second.xlsx'];
      function cover(index, width) {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + width + '"/>';
        return { kind: 'image', dataUrl: 'data:image/svg+xml,' + encodeURIComponent(svg), width, height: width,
          originalWidth: 2400, originalHeight: 2400, hasSheets: true, archiveFormat: 'ZIP',
          archiveEntries, archiveEntryCount: 2, archiveEntryIndex: index, archiveEntry: archiveEntries[index] };
      }
      window.requests = [];
      window.viewer = {
        initial: async () => ok({ root, language: 'ko' }),
        list: async (path, options) => ok({ path, items: options === true ? [] : [item], truncated: true, skippedEntriesCount: 2 }),
        archiveEntry: async (_, index) => ok(cover(index, 1400)),
        preview: async (_, options) => {
          window.requests.push(options);
          const index = options.archiveEntryIndex ?? 0;
          if (options.preferSheet) return ok({ ...cover(index, 0), kind: 'sheet', sheets: [{ name: archiveEntries[index], rows: [] }] });
          return ok(cover(index, options.thumbnail ? 360 : options.fullResolution ? 2400 : 1400));
        },
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    const status = page.locator('#list-status');
    await expect(status).toHaveAttribute('data-state', 'warning');
    await expect(status).toContainText('최대 50,000개까지만 표시');
    await expect(status).toContainText('읽지 못한 항목 2개 제외');
    await expect(page.locator('#toast')).toBeVisible();
    await expect(page.locator('#toast')).toHaveAttribute('data-type', 'warning');
    await expect(page.locator('#toast-message')).toContainText('최대 50,000개까지만 표시');
    await expect(page.locator('#toast-message')).toContainText('읽지 못한 항목 2개 제외');
    const card = page.getByRole('button', { name: '파일 books.zip', exact: true });
    const naturalWidth = locator => locator.evaluate(image => image.naturalWidth);
    await expect.poll(() => naturalWidth(card.locator('img'))).toBe(360);
    await card.click();
    await expect.poll(() => naturalWidth(page.locator('#detail-preview img'))).toBe(1400);
    expect(await page.evaluate(() => requests)).toEqual([{ thumbnail: true }, { interactive: true }]);
    await page.locator('#archive-page-controls .archive-next').click();
    await expect(page.locator('#archive-page-controls .archive-page-counter')).toHaveText('2 / 2');
    await page.locator('#detail-sheet-toggle').click();
    await expect(page.locator('#detail-preview .sheet-tabs')).toHaveText('second.xlsx');
    expect(await page.evaluate(() => requests.at(-1))).toMatchObject({ preferSheet: true, archiveEntryIndex: 1 });
    await page.locator('#detail-sheet-toggle').click();
    await page.locator('#expand-preview').click();
    await page.locator('#modal-zoom-controls [data-zoom=reset]').click();
    await expect.poll(() => naturalWidth(page.locator('#modal-preview img'))).toBe(2400);
    expect(await page.evaluate(() => requests.at(-1))).toMatchObject({ fullResolution: true, archiveEntryIndex: 1 });
  } finally { await browser.close(); }
});

test('source renderer recovers from evicted avthumb URLs without canceling sibling or in-flight previews', async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await routeSourceFiles(page);
    let releaseAlphaThumb404, releaseBetaFull404;
    const alphaThumb404Gate = new Promise(resolve => { releaseAlphaThumb404 = resolve; });
    const betaFull404Gate = new Promise(resolve => { releaseBetaFull404 = resolve; });
    await page.route('http://avthumb.localhost/**', async route => {
      const token = route.request().url().split('/').at(-1);
      if (token === 'alpha-thumb-1') {
        await alphaThumb404Gate;
        return route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
      }
      if (token === 'beta-full-1') {
        await betaFull404Gate;
        return route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
      }
      const width = token.includes('full') ? 1200 : 320;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}"><rect width="${width}" height="${width}" fill="#5b4fe9"/></svg>`;
      return route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
        body: svg,
      });
    });
    await page.addInitScript(() => {
      const root = { path: '/library', name: 'library' };
      const items = [
        { name: 'alpha.png', path: '/library/alpha.png', ext: 'png', supported: true, size: 1000, modified: 1 },
        { name: 'beta.png', path: '/library/beta.png', ext: 'png', supported: true, size: 1000, modified: 1 },
      ];
      const ok = value => ({ ok: true, value });
      const counts = {};
      window.previewCalls = [];
      let releaseAlphaFull;
      window.alphaFullPending = new Promise(resolve => { window.resolveAlphaFullGate = resolve; });
      window.releaseAlphaFull = () => releaseAlphaFull?.();
      window.viewer = {
        initial: async () => ok({ root, language: 'ko' }),
        list: async (path, options) => ok({ path, items: options === true ? [] : items }),
        preview: async (filePath, options) => {
          const name = filePath.split('/').at(-1).replace('.png', '');
          const kind = options.thumbnail ? 'thumb' : 'full';
          const key = `${name}-${kind}`;
          counts[key] = (counts[key] || 0) + 1;
          window.previewCalls.push({ name, kind, seq: counts[key] });
          if (name === 'alpha' && kind === 'full' && counts[key] === 1) {
            window.resolveAlphaFullGate();
            await new Promise(resolve => { releaseAlphaFull = resolve; });
          }
          const width = kind === 'full' ? 1200 : 320;
          return ok({ kind: 'image', thumbUrl: `http://avthumb.localhost/t/${key}-${counts[key]}`, width, height: width, originalWidth: 1200, originalHeight: 1200 });
        },
      };
    });
    await page.goto('http://viewer.test/src/ui/index.html');
    const naturalWidth = locator => locator.evaluate(image => image.naturalWidth);
    const alphaCard = page.getByRole('button', { name: '파일 alpha.png', exact: true });
    const betaCard = page.getByRole('button', { name: '파일 beta.png', exact: true });

    // Case A: card thumbnail 404 while selected file's full preview is in flight.
    // Recovery drops only the dead thumb cache entry, so the in-flight full preview is NOT canceled
    // and both the card and detail panel recover together from that single IPC.
    await expect(alphaCard.locator('img')).toHaveAttribute('src', 'http://avthumb.localhost/t/alpha-thumb-1');
    await alphaCard.click();
    await page.evaluate(() => window.alphaFullPending);
    releaseAlphaThumb404();
    await page.waitForTimeout(100);
    await page.evaluate(() => window.releaseAlphaFull());
    await expect(page.locator('#detail-preview img')).toHaveAttribute('src', 'http://avthumb.localhost/t/alpha-full-1');
    await expect.poll(() => naturalWidth(page.locator('#detail-preview img'))).toBe(1200);
    await expect(alphaCard.locator('img')).toHaveAttribute('src', 'http://avthumb.localhost/t/alpha-full-1');
    await expect.poll(() => naturalWidth(alphaCard.locator('img'))).toBe(1200);

    // Case C: detail and modal both render an evicted cached URL and share one recovery IPC.
    await betaCard.click();
    await expect(page.locator('#detail-preview img')).toHaveAttribute('src', 'http://avthumb.localhost/t/beta-full-1');
    await page.locator('#expand-preview').click();
    await expect(page.locator('#preview-dialog')).toBeVisible();
    await expect(page.locator('#modal-preview img')).toHaveAttribute('src', 'http://avthumb.localhost/t/beta-full-1');
    releaseBetaFull404();
    await expect(page.locator('#modal-preview img')).toHaveAttribute('src', 'http://avthumb.localhost/t/beta-full-2');
    await expect.poll(() => naturalWidth(page.locator('#modal-preview img'))).toBe(1200);
    await expect(page.locator('#detail-preview img')).toHaveAttribute('src', 'http://avthumb.localhost/t/beta-full-2');
    await expect.poll(() => naturalWidth(page.locator('#detail-preview img'))).toBe(1200);
    const betaFullCalls = await page.evaluate(() => window.previewCalls.filter(c => c.name === 'beta' && c.kind === 'full'));
    expect(betaFullCalls).toHaveLength(2);
  } finally { await browser.close(); }
});
