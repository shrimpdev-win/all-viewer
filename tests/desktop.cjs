const { chromium } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function launch({ executablePath, args = [], env = process.env, language = 'ko' } = {}) {
  if (!env.VIEWER_TEST_DATA) throw new Error('GUI tests require a separate profile.');
  await fs.mkdir(env.VIEWER_TEST_DATA, { recursive: true });
  const settingsFile = path.join(env.VIEWER_TEST_DATA, 'settings.json');
  const settings = JSON.parse(await fs.readFile(settingsFile, 'utf8').catch(() => '{}'));
  if (language !== null) await fs.writeFile(settingsFile, JSON.stringify({ ...settings, language }));
  const port = await freePort();
  const child = spawn(executablePath || path.resolve('src-tauri/target/debug/all-viewer.exe'), args.filter(arg => arg.startsWith('--root=')), {
    windowsHide: true,
    env: {
      ...env,
      VIEWER_TEST_MONITOR: env.VIEWER_TEST_MONITOR || 'secondary',
      WEBVIEW2_USER_DATA_FOLDER: path.join(env.VIEWER_TEST_DATA, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`,
    }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; child.stderr.on('data', bytes => { log += bytes; });
  let browser;
  try {
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw new Error(`Application exited: ${log}`);
      try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 250)); }
    }
    if (!browser) throw new Error(`WebView2 debugger unavailable: ${log}`);
    const context = browser.contexts()[0];
    let page;
    for (let i = 0; i < 100; i++) {
      page = context.pages().find(page => page.url().includes('/src/ui/index.html'));
      if (page) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!page) throw new Error(`Main webview unavailable: ${JSON.stringify(context.pages().map(p => p.url()))} ${log}`);
    return {
      firstWindow: async () => page, process: () => child, logs: () => log, browser,
      async close() {
        // Close only the test-owned WebView, then let the native exit hook clean up.
        await page.close().catch(() => {});
        const exited = new Promise(resolve => child.once('exit', resolve));
        if (child.exitCode === null) await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2500))]);
        if (child.exitCode === null) child.kill();
        await browser.close().catch(() => {});
      },
    };
  } catch (error) { child.kill(); await browser?.close().catch(() => {}); throw error; }
}
module.exports = { launch };
