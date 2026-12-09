const { selectFilters, resetFilters } = require('./filter-helper.cjs');
const { test, expect } = require('@playwright/test');
const desktop = require('./desktop.cjs');
const path = require('node:path');
const sharp = require('sharp');
const { mediaFixtures } = require('../scripts/media-fixtures.cjs');
const root = path.resolve('.test-data/media-library');
let app, page;
test.beforeAll(async () => {
  await mediaFixtures(root);
  const env = { ...process.env, VIEWER_TEST_DATA: path.resolve('.test-data/media-state') }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.VIEWER_EXE;
  app = await desktop.launch({ executablePath, args: executablePath ? [`--root=${root}`] : [path.resolve('.'), `--root=${root}`], env });
  page = await app.firstWindow(); await page.waitForLoadState('domcontentloaded');
});
test.afterAll(async () => { if (app) await app.close(); });
test('uncompressed/compressed SWF render an actual red vector shape in the isolated engine', async () => {
  for (const name of ['플래시.swf', '압축 플래시.swf']) {
    const reply = await page.evaluate(async file => window.viewer.preview(file), path.join(root, name));
    expect(reply.ok).toBe(true); const result = reply.value;
    expect(result.kind, result.reason).toBe('image'); expect(result.width).toBe(240); expect(result.height).toBe(160);
    const pixels = await sharp(Buffer.from(result.dataUrl.split(',')[1], 'base64')).extract({ left: 120, top: 80, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect([...pixels]).toEqual([237, 81, 61]);
  }
  const denied = await page.evaluate(async () => {
    let networkBlocked = false;
    try { await fetch('https://example.com/'); } catch { networkBlocked = true; }
    const outside = await window.viewer.list('C:\\Windows');
    let renderBlocked = false;
    try { await window.__TAURI__.core.invoke('render_read'); } catch { renderBlocked = true; }
    return { outside: outside.ok, networkBlocked, renderBlocked };
  });
  expect(denied).toEqual({ outside: false, networkBlocked: true, renderBlocked: true });
});
test('PSD fills large preview, including the low-resolution fallback; GIF and video filters work', async () => {
  for (const name of ['작은 썸네일이 있는 PSD.psd', '썸네일만 있는 PSD.psd']) {
    const card = page.getByRole('button', { name: `파일 ${name}`, exact: true }); await card.scrollIntoViewIfNeeded(); await card.click();
    await expect(page.locator('#detail-preview img')).toBeVisible();
    await page.getByRole('button', { name: '미리보기 크게 보기', exact: true }).click();
    const dimensions = await page.locator('#modal-preview img').evaluate(img => ({ width: img.clientWidth, height: img.clientHeight, naturalWidth: img.naturalWidth }));
    expect(dimensions.width).toBeGreaterThan(600); expect(dimensions.height).toBeGreaterThan(300);
    expect(dimensions.naturalWidth).toBe(name.startsWith('작은') ? 700 : 80);
    await page.keyboard.press('Escape');
  }
  await selectFilters(page, ['videos']); await expect(page.locator('.file-card')).toHaveCount(9);
  const video = page.getByRole('button', { name: '파일 영상.mp4', exact: true }); await video.click();
  await expect(page.locator('#detail-preview img')).toBeVisible(); await expect(page.locator('#preview-source')).toContainText('영상 썸네일');
  await selectFilters(page, ['images']); await expect(page.locator('.file-card')).toHaveCount(1);
  await page.getByRole('button', { name: '파일 움직이는 그림.gif', exact: true }).click(); await expect(page.locator('#detail-preview img')).toBeVisible();
  await expect(page.locator('#preview-source')).toContainText('GIF');
  const colors = new Set();
  await expect(async () => {
    const screenshot = await page.locator('#detail-preview img').screenshot({ animations: 'allow' });
    const dimensions = await sharp(screenshot).metadata();
    const sample = await sharp(screenshot).extract({ left: Math.floor(dimensions.width / 2), top: Math.floor(dimensions.height / 2), width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    colors.add(sample[0] > 200 ? 'red' : sample[2] > 200 ? 'blue' : 'other');
    expect(colors.has('red') && colors.has('blue')).toBe(true);
  }).toPass({ timeout: 5000, intervals: [110, 170, 240] });
  await resetFilters(page);
  await page.screenshot({ path: '.test-data/media-preview.png' });
});
test('video preview offers a play button that streams playable codecs and recovers from unsupported ones', async () => {
  await selectFilters(page, ['videos']); await expect(page.locator('.file-card')).toHaveCount(9);
  const detail = page.locator('#detail-preview');
  async function startPlayback(name) {
    const card = page.getByRole('button', { name: `파일 ${name}`, exact: true }); await card.scrollIntoViewIfNeeded(); await card.click();
    await expect(page.locator('#detail-name')).toHaveText(name);
    await expect(detail.locator('img')).toBeVisible({ timeout: 20000 });
    const play = detail.locator('.video-play-overlay');
    await expect(play).toBeVisible(); await expect(play).toHaveAccessibleName('영상 재생');
    await play.click();
  }
  // VP8 WebM: WebView2 decodes it, so the stream loads metadata with the real frame size.
  await startPlayback('영상.webm');
  const playable = detail.locator('video');
  await expect(playable).toHaveAttribute('src', /^http:\/\/avmedia\.localhost\/file\?path=/);
  await expect(playable).toHaveJSProperty('controls', true);
  await expect(detail.locator('.video-play-overlay')).toHaveCount(0);
  await expect.poll(() => playable.evaluate(node => node.error ? 'error' : node.readyState >= 1 ? `${node.videoWidth}x${node.videoHeight}` : 'loading'), { timeout: 15000 }).toBe('320x180');
  await playable.evaluate(node => node.pause());
  // MPEG-4 Part 2 has no WebView2 decoder: the poster comes back with an honest
  // notice and the explicit default-program button instead of a black box.
  await startPlayback('영상.mp4');
  await expect(detail).toContainText('내장 플레이어에서 재생할 수 없습니다', { timeout: 15000 });
  await expect(detail.locator('img')).toBeVisible();
  await expect(detail.getByRole('button', { name: '기본 프로그램으로 열기' })).toBeVisible();
  await resetFilters(page);
});
