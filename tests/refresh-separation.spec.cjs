const { test: base, expect } = require('@playwright/test');
const path = require('node:path');

const test = base.extend({
  viewer: async ({ playwright }, use) => {
    const browser = await playwright.chromium.launch({ channel: 'msedge' });
    try {
      const page = await browser.newPage({ viewport: { width: 1500, height: 960 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('http://viewer.test/**', route => {
        const resource = new URL(route.request().url()).pathname.slice(1);
        if (!/^(src|assets)\//.test(resource)) return route.abort();
        return route.fulfill({ path: path.resolve(resource) });
      });
      await page.addInitScript(() => {
        const root = { path: '/lib', name: 'lib' };
        const ok = value => ({ ok: true, value });
        window.dirs = { '/lib': ['a', 'b'], '/lib/a': ['child'], '/lib/a/child': ['leaf'] };
        window.files = { '/lib': ['alpha.txt', 'fixed.png', 'guide.md', 'missing.txt', 'poster.fla', 'ref.jpg'], '/lib/a': ['other.txt'] };
        window.version = {};
        window.calls = { lists: [], clears: [], previews: [], revoked: [] };
        window.notifyChange = () => window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: '/lib' }));
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.revokeObjectURL = url => { calls.revoked.push(url); revoke(url); };
        window.viewer = {
          initial: async () => ok({ root, language: 'ko' }),
          clearCache: async options => { calls.clears.push(options); return ok({ cleared: 1, remaining: 1 }); },
          list: async (folder, options) => {
            const tree = options === true;
            calls.lists.push({ folder, tree });
            const items = (dirs[folder] || []).map(name => ({ name, path: folder + '/' + name, isDirectory: true }));
            if (!tree) for (const name of files[folder] || []) items.push({
              name, path: folder + '/' + name, size: name.length, modified: version[name] || 1,
              supported: true, isDirectory: false, ext: name.split('.').pop(),
            });
            return ok({ items, path: folder, truncated: false });
          },
          preview: async file => {
            calls.previews.push(file);
            const text = file + '-' + calls.previews.filter(value => value === file).length;
            if (file.endsWith('missing.txt')) return ok({ kind: 'unavailable', reason: 'missing' });
            if (file.endsWith('fixed.png')) return ok({ kind: 'image', imageBlob: new Blob([
              '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>',
            ], { type: 'image/svg+xml' }) });
            if (file.endsWith('guide.md')) return ok({ kind: 'text', text,
              dependencies: [{ path: '/lib/ref.jpg', modified: version['ref.jpg'] || 1, size: 7 }] });
            return ok({ kind: 'text', text });
          },
        };
      });
      await page.goto('http://viewer.test/src/ui/index.html');
      await expect(page.locator('#file-grid .loading-thumb')).toHaveCount(0);
      await expect(page.locator('[data-path="/lib/fixed.png"] img')).toBeVisible();
      await use(page);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  },
});

const card = (page, file) => page.locator('[data-path="/lib/' + file + '"]');
const treeItem = (page, name) => page.locator('.tree-open[title="/lib' + name + '"]');
async function expand(page, name) {
  await treeItem(page, name).focus();
  await page.keyboard.press('ArrowRight');
}

test('body refresh keeps expanded branches, stable cards and other folder caches', async ({ viewer: page }) => {
  await expand(page, '/a');
  await treeItem(page, '/a').click();
  await expect(card(page, 'a/other.txt').locator('.thumb')).toContainText('other.txt-1');
  await treeItem(page, '').click();
  await card(page, 'alpha.txt').click();
  await expect(page.locator('#detail-preview')).toContainText('alpha.txt-1');
  await page.evaluate(() => {
    window.branch = document.querySelector('[title="/lib/a/child"]');
    window.stable = document.querySelector('[data-path="/lib/fixed.png"] img');
    dirs['/lib'] = ['a', 'c'];
    version['ref.jpg'] = 2;
    files['/lib'].push('poster.png');
    calls.lists = [];
    calls.previews = [];
    window.viewer.preview = new Proxy(window.viewer.preview, {
      apply: async (fn, self, args) => {
        const result = await fn(...args);
        if (args[0].endsWith('alpha.txt')) result.value.text = 'refreshed';
        return result;
      },
    });
  });
  await page.keyboard.press('F5');
  await expect(page.locator('#detail-preview')).toContainText('refreshed');
  await expect(treeItem(page, '/c')).toBeVisible();
  await expect(treeItem(page, '/b')).toHaveCount(0);
  await expect(page.locator('#file-grid .loading-thumb')).toHaveCount(0);
  expect(await page.evaluate(() => [stable.isConnected, branch.isConnected])).toEqual([true, true]);
  const { lists, clears, previews } = await page.evaluate(() => calls);
  expect(lists).toEqual([{ folder: '/lib', tree: false }]);
  expect(clears).toEqual([{ folder: '/lib', recursive: false, selectedPath: '/lib/alpha.txt', preserveUnchanged: true }]);
  expect(previews).not.toContain('/lib/fixed.png');
  expect(previews).toEqual(expect.arrayContaining(['/lib/guide.md', '/lib/ref.jpg', '/lib/missing.txt', '/lib/poster.fla', '/lib/poster.png']));
  await page.keyboard.press('Shift+F5');
  await expect.poll(() => page.evaluate(() => calls.revoked.includes(stable.src))).toBe(true);
  await expect.poll(() => page.evaluate(() => calls.previews.includes('/lib/fixed.png'))).toBe(true);
  expect(await page.evaluate(() => calls.clears.at(-1))).toEqual({ ...clears[0], preserveUnchanged: false });
  expect(await page.evaluate(() => branch.isConnected)).toBe(true);
  await treeItem(page, '/a').click();
  await expect(card(page, 'a/other.txt').locator('.thumb')).toContainText('other.txt-1');
  expect(await page.evaluate(() => calls.previews.includes('/lib/a/other.txt'))).toBe(false);
});

test('tree button, subtree menu and shortcut preserve detail, grid and cache', async ({ viewer: page }) => {
  await expand(page, '/a');
  await expand(page, '/a/child');
  await expect(treeItem(page, '/a/child/leaf')).toBeVisible();
  await card(page, 'alpha.txt').click();
  await expect(page.locator('#detail-preview')).toContainText('alpha.txt-1');
  await page.evaluate(() => {
    window.keep = [document.querySelector('#detail-preview > *'), ...document.querySelectorAll('.file-card, .tree-open[title="/lib/a"]')];
    calls.previews = []; calls.lists = [];
    dirs['/lib'] = ['a', 'c'];
    dirs['/lib/a'] = ['added', 'child'];
  });
  await page.locator('#tree-refresh-button').click();
  await expect(treeItem(page, '/c')).toBeVisible();
  await expect(treeItem(page, '/a/added')).toBeVisible();
  expect(await page.evaluate(() => calls.lists.map(call => call.folder).sort())).toEqual(['/lib', '/lib/a', '/lib/a/child']);
  await page.evaluate(() => { calls.lists = []; dirs['/lib/a'] = ['added']; });
  await treeItem(page, '/a').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /폴더 목록 새로고침/ }).click();
  await expect(treeItem(page, '/a/child/leaf')).toHaveCount(0);
  expect(await page.evaluate(() => calls.lists.every(call => call.folder.startsWith('/lib/a') && call.tree))).toBe(true);
  await page.evaluate(() => { calls.lists = []; dirs['/lib'] = ['a']; });
  await page.keyboard.press('Control+Shift+r');
  await expect(treeItem(page, '/c')).toHaveCount(0);
  expect(await page.evaluate(() => calls.lists.map(call => call.folder).sort())).toEqual(['/lib', '/lib/a']);
  expect(await page.evaluate(() => keep.every(node => node.isConnected))).toBe(true);
  expect(await page.evaluate(() => calls)).toMatchObject({ clears: [], previews: [], revoked: [] });
  await expect(card(page, 'alpha.txt')).toHaveAttribute('aria-pressed', 'true');
});

test('directory notifications during a list coalesce and sorting keeps card identity and indices', async ({ viewer: page }) => {
  await page.evaluate(() => {
    window.fixed = document.querySelector('[data-path="/lib/fixed.png"]');
    window.guide = document.querySelector('[data-path="/lib/guide.md"]');
    const list = window.viewer.list;
    calls.lists = [];
    window.viewer.list = async (...args) => {
      const result = await list(...args);
      if (calls.lists.length === 1) await new Promise(resolve => { window.resume = resolve; });
      return result;
    };
  });
  await page.locator('#refresh-button').click();
  await page.waitForFunction(() => Boolean(window.resume));
  await page.evaluate(() => {
    files['/lib'].push('new.txt');
    notifyChange(); notifyChange(); notifyChange(); resume();
  });
  await expect(card(page, 'new.txt')).toBeVisible();
  expect(await page.evaluate(() => calls.lists)).toEqual(Array(2).fill({ folder: '/lib', tree: false }));
  await page.locator('#sort-select').selectOption('size');
  expect(await page.evaluate(() => fixed.isConnected && guide.isConnected && [...document.querySelectorAll('.file-card')].every((node, i) => +node.dataset.index === i))).toBe(true);
  await card(page, 'fixed.png').click();
  await expect(page.locator('#detail-name')).toHaveText('fixed.png');
  await page.locator('#search-input').fill('no-match');
  await expect(page.locator('.file-card')).toHaveCount(0);
  expect(await page.evaluate(() => calls.revoked.length)).toBe(2);
});

test('new tree response wins over delayed refresh and busy animation respects motion preference', async ({ viewer: page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  await page.setViewportSize({ width: 760, height: 520 });
  await page.locator('#sidebar-toggle').click();
  const button = page.locator('#tree-refresh-button');
  await page.evaluate(() => {
    const list = window.viewer.list;
    window.viewer.list = async (...args) => {
      const result = await list(...args);
      if (!window.resume) await new Promise(resolve => { window.resume = resolve; });
      return result;
    };
  });
  await button.click();
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect(button.locator('svg')).toHaveCSS('animation-name', 'none');
  await page.evaluate(() => { dirs['/lib'] = ['latest']; });
  await button.click();
  await expect(treeItem(page, '/latest')).toBeVisible();
  await page.evaluate(() => resume());
  await expect(treeItem(page, '/a')).toHaveCount(0);
  await expect(treeItem(page, '/latest')).toBeVisible();
});

test('tree fan-out is bounded and collapsed branches are dropped', async ({ viewer: page }) => {
  await page.evaluate(() => { dirs['/lib'] = ['a', 'b', 'c', 'd', 'e', 'f']; });
  await page.locator('#tree-refresh-button').click();
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) await expand(page, '/' + name);
  await treeItem(page, '/f').focus();
  await page.keyboard.press('ArrowLeft');
  await page.evaluate(() => {
    const list = window.viewer.list;
    let active = 0;
    calls.lists = []; window.peak = 0;
    window.viewer.list = async (...args) => {
      window.peak = Math.max(++active, window.peak);
      await new Promise(resolve => setTimeout(resolve, 30));
      active--;
      return list(...args);
    };
  });
  const button = page.locator('#tree-refresh-button');
  await button.click();
  await expect(button).not.toHaveAttribute('aria-busy', 'true');
  expect(await page.evaluate(() => peak)).toBe(4);
  expect(await page.evaluate(() => calls.lists.map(call => call.folder).sort())).toEqual(['/lib', '/lib/a', '/lib/b', '/lib/c', '/lib/d', '/lib/e']);
});

test('a late regeneration cannot overwrite a newer body refresh', async ({ viewer: page }) => {
  await page.evaluate(() => {
    window.viewer.regeneratePreview = async () => {
      await new Promise(resolve => { window.resume = resolve; });
      return { ok: true, value: { kind: 'text', text: 'obsolete' } };
    };
  });
  await card(page, 'alpha.txt').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /해당 썸네일 다시 생성/ }).click();
  await page.waitForFunction(() => Boolean(window.resume));
  await page.keyboard.press('F5');
  await expect(page.locator('#detail-preview')).toContainText('alpha.txt-2');
  await page.evaluate(() => resume());
  await expect(card(page, 'alpha.txt').locator('.thumb')).toContainText('alpha.txt-2');
  await card(page, 'alpha.txt').click();
  await expect(page.locator('#detail-preview')).toContainText('alpha.txt-2');
});

test('scroll discards queued offscreen work and releases every mounted object URL', async ({ viewer: page }) => {
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    window.created = [];
    URL.createObjectURL = blob => {
      const url = create(blob);
      created.push(url);
      return url;
    };
    dirs['/lib'] = [];
    files['/lib'] = Array.from({ length: 500 }, (_, i) => i + '.png');
    const wait = new Promise(resolve => { window.resume = resolve; });
    calls.previews = [];
    window.viewer.preview = async file => {
      calls.previews.push(parseInt(file.slice(5), 10));
      await wait;
      return { ok: true, value: { kind: 'image', imageBlob: new Blob([
        '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>',
      ], { type: 'image/svg+xml' }) } };
    };
    notifyChange();
  });
  await expect.poll(() => page.evaluate(() => calls.previews.length)).toBe(4);
  const scroll = page.locator('#grid-scroll');
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(card(page, '499.png')).toBeInViewport();
  await page.evaluate(() => resume());
  await expect(card(page, '499.png').locator('img')).toBeVisible();
  expect(await page.evaluate(() => calls.previews.slice(4).every(index => index > 400))).toBe(true);
  await scroll.evaluate(node => { node.scrollTop = 0; });
  await expect(card(page, '0.png').locator('img')).toBeVisible();
  await page.locator('#search-input').fill('no-match');
  await expect(page.locator('.file-card')).toHaveCount(0);
  expect(await page.evaluate(() => created.length > 0 && created.every(url => calls.revoked.includes(url)))).toBe(true);
});

test('manual refresh checks other folders referencing this scope without evicting unrelated previews', async ({ viewer: page }) => {
  await page.evaluate(() => {
    files['/lib/b'] = ['page.html', 'unrelated.txt'];
    const preview = viewer.preview;
    viewer.preview = async file => {
      const result = await preview(file);
      if (file.endsWith('page.html')) result.value.dependencies = [{ path: '/lib/a/new.png',
        ...(files['/lib/a'].includes('new.png') ? { size: 7, modified: version['new.png'] || 1 } : { missing: true }) }];
      return result;
    };
  });
  const pageThumb = card(page, 'b/page.html').locator('.thumb');
  const unrelated = card(page, 'b/unrelated.txt').locator('.thumb');
  await treeItem(page, '/b').click();
  await expect(pageThumb).toContainText('page.html-1');
  await expect(unrelated).toContainText('unrelated.txt-1');
  for (const [stage, expected] of [['added', 2], ['same', 2], ['modified', 3], ['hard', 4], ['deleted', 5]]) {
    await page.evaluate(stage => {
      if (stage === 'added') files['/lib/a'].push('new.png');
      if (stage === 'modified') version['new.png'] = 2;
      if (stage === 'deleted') files['/lib/a'] = files['/lib/a'].filter(name => name !== 'new.png');
    }, stage);
    await treeItem(page, '/a').click();
    await expect(card(page, 'a/other.txt')).toBeVisible();
    await page.evaluate(stage => files['/lib/a'].push(stage + '.txt'), stage);
    await page.keyboard.press(stage === 'hard' ? 'Shift+F5' : 'F5');
    await expect(card(page, 'a/' + stage + '.txt')).toBeVisible();
    await treeItem(page, '/b').click();
    await expect(pageThumb).toContainText('page.html-' + expected);
    await expect(unrelated).toContainText('unrelated.txt-1');
  }
});

for (const trigger of ['F5', 'watch']) {
  test('stale pending thumbnail retries after ' + trigger + ' refresh and shares the fresh result', async ({ viewer: page }) => {
    await page.evaluate(() => {
      const preview = viewer.preview;
      viewer.preview = async file => {
        const result = await preview(file);
        if (file.endsWith('page.html') && !files['/lib'].includes('new.png')) {
          result.value.dependencies = [{ path: '/lib/new.png', missing: true }];
          await new Promise(resolve => { window.resume = resolve; });
        }
        return result;
      };
      files['/lib'].push('page.html');
      notifyChange();
    });
    await page.waitForFunction(() => Boolean(window.resume));
    await page.evaluate(() => files['/lib'].push('new.png'));
    if (trigger === 'F5') await page.keyboard.press('F5');
    else await page.evaluate(() => notifyChange());
    await expect(card(page, 'new.png')).toBeVisible();
    await page.evaluate(() => resume());
    const item = card(page, 'page.html');
    await expect(item.locator('.thumb')).toContainText('page.html-2');
    await expect(item.locator('.loading-thumb')).toHaveCount(0);
    await item.click();
    await expect(page.locator('#detail-preview')).toContainText('page.html-2');
    expect(await page.evaluate(() => calls.previews.filter(file => file.endsWith('page.html')).length)).toBe(2);
  });
}

test('delayed body list updates files without reverting a newer tree refresh', async ({ viewer: page }) => {
  await page.evaluate(() => {
    files['/lib'].push('body.txt');
    const list = viewer.list;
    viewer.list = async (...args) => {
      const result = await list(...args);
      if (args[1] !== true) await new Promise(resolve => { window.resume = resolve; });
      return result;
    };
    notifyChange();
  });
  await page.waitForFunction(() => Boolean(window.resume));
  await page.evaluate(() => { dirs['/lib'] = ['latest']; });
  await page.keyboard.press('Control+Shift+r');
  await expect(treeItem(page, '/latest')).toBeVisible();
  await page.evaluate(() => resume());
  await expect(card(page, 'body.txt')).toBeVisible();
  await expect(treeItem(page, '/latest')).toBeVisible();
  await expect(treeItem(page, '/a')).toHaveCount(0);
});

test('repeated tree refresh shares four slots, replaces the queue and waits for older calls', async ({ viewer: page }) => {
  const button = page.locator('#tree-refresh-button');
  await page.evaluate(() => { dirs['/lib'] = ['a', 'b', 'c', 'd', 'e']; });
  await button.click();
  for (const name of ['a', 'b', 'c', 'd', 'e']) await expand(page, '/' + name);
  await page.evaluate(() => {
    const list = viewer.list;
    window.releases = [];
    calls.lists = [];
    let active = 0;
    window.peak = 0;
    viewer.list = async (...args) => {
      peak = Math.max(peak, ++active);
      const result = await list(...args);
      if (calls.lists.length <= 4) await new Promise(resolve => releases.push(resolve));
      active--;
      return result;
    };
  });
  await button.click();
  await page.waitForFunction(() => releases.length === 4);
  await button.click();
  await page.evaluate(() => { dirs['/lib'].push('latest'); });
  await button.click();
  expect(await page.evaluate(() => calls.lists.length)).toBe(4);
  await page.evaluate(() => releases.shift()());
  await expect(treeItem(page, '/latest')).toBeVisible();
  await expect.poll(() => page.evaluate(() => calls.lists.length)).toBe(10);
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => releases.forEach(release => release()));
  await expect(button).not.toHaveAttribute('aria-busy', 'true');
  expect(await page.evaluate(() => [peak, calls.lists.length])).toEqual([4, 10]);
  await expect(treeItem(page, '/latest')).toBeVisible();
});

test('partial tree refresh merges additions and defers removal until a complete scan', async ({ viewer: page }) => {
  await expand(page, '/a');
  await expand(page, '/a/child');
  const leaf = treeItem(page, '/a/child/leaf');
  await leaf.focus();
  await page.evaluate(() => {
    window.original = document.activeElement;
    const list = viewer.list;
    viewer.list = async (folder, options) => {
      const result = await list(folder, options);
      if (folder === '/lib' && options === true) Object.assign(result.value, window.partial);
      return result;
    };
    window.partial = { truncated: true };
    dirs['/lib'] = ['c'];
  });
  await page.keyboard.press('Control+Shift+r');
  await expect(treeItem(page, '/c')).toBeVisible();
  await expect(leaf).toBeFocused();
  await page.evaluate(() => { window.partial = { skippedEntriesCount: 1 }; dirs['/lib'] = ['d']; });
  await page.keyboard.press('Control+Shift+r');
  await expect(treeItem(page, '/d')).toBeVisible();
  await expect(treeItem(page, '/c')).toBeVisible();
  expect(await page.evaluate(() => original.isConnected && original === document.activeElement)).toBe(true);
  await page.evaluate(() => { window.partial = {}; });
  await page.keyboard.press('Control+Shift+r');
  await expect(leaf).toHaveCount(0);
  await expect(treeItem(page, '/c')).toHaveCount(0);
  await expect(treeItem(page, '')).toBeFocused();
});

test('refresh rechecks hidden, omitted and filtered missing references while retaining independent previews', async ({ viewer: page }) => {
  await page.evaluate(() => {
    files['/lib'] = ['hidden.html', 'filtered.html', 'stable.txt'];
    dirs['/lib'] = [];
    const preview = viewer.preview, list = viewer.list;
    viewer.preview = async file => {
      const result = await preview(file);
      if (file.endsWith('.html')) result.value.dependencies = [{
        path: file.endsWith('hidden.html') ? '/lib/.cover.png' : '/lib/data.unknown', missing: true,
      }];
      return result;
    };
    viewer.list = async (...args) => {
      const result = await list(...args);
      Object.assign(result.value, window.partial);
      return result;
    };
    notifyChange();
  });
  const hidden = card(page, 'hidden.html').locator('.thumb');
  const filtered = card(page, 'filtered.html').locator('.thumb');
  await expect(hidden).toContainText('hidden.html-1');
  await expect(filtered).toContainText('filtered.html-1');
  await page.evaluate(() => notifyChange());
  await expect(hidden).toContainText('hidden.html-2');
  await page.keyboard.press('F5');
  await expect(hidden).toContainText('hidden.html-3');
  await expect(filtered).toContainText('filtered.html-1');
  await page.evaluate(() => { window.partial = { truncated: true }; });
  await page.keyboard.press('F5');
  await expect(filtered).toContainText('filtered.html-2');
  await page.evaluate(() => { window.partial = { skippedEntriesCount: 1 }; notifyChange(); });
  await expect(filtered).toContainText('filtered.html-3');
  await page.evaluate(() => { window.partial = {}; });
  await page.locator('#recursive-toggle').click();
  await expect(page.locator('#recursive-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#list-status')).toContainText('하위 지원 파일');
  await expect(page.locator('#recursive-banner')).toBeHidden();
  await expect(page.locator('#browser-context-strip')).toBeHidden();
  await page.keyboard.press('F5');
  await expect(filtered).toContainText('filtered.html-4');
  await expect(card(page, 'stable.txt').locator('.thumb')).toContainText('stable.txt-1');
});

test('empty folder and limited recursive refresh buttons both preserve unchanged previews', async ({ viewer: page }) => {
  await treeItem(page, '/b').click();
  const button = page.locator('#empty-actions button');
  await button.click();
  await expect.poll(() => page.evaluate(() => calls.clears.length)).toBe(1);
  await page.evaluate(() => {
    const list = viewer.list;
    viewer.list = async (...args) => {
      const result = await list(...args);
      result.value.truncated = true;
      return result;
    };
  });
  await page.locator('#recursive-toggle').click();
  await expect(page.locator('#empty-state h2')).toContainText('탐색 한도');
  await expect(page.locator('#recursive-banner')).toBeHidden();
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page.locator('#toast')).toHaveAttribute('data-type', 'warning');
  await button.click();
  await expect.poll(() => page.evaluate(() => calls.clears)).toEqual([false, true].map(recursive =>
    ({ folder: '/lib/b', recursive, selectedPath: null, preserveUnchanged: true })));
});

test('large tree keeps one tab stop through more-button navigation, removal and activation', async ({ viewer: page }) => {
  await page.evaluate(() => { dirs['/lib'] = Array.from({ length: 205 }, (_, i) => 'folder' + i); });
  const root = treeItem(page, '');
  const more = page.locator('#tree .tree-more-button');
  const tabStops = page.locator('#tree button:not([tabindex="-1"])');
  await page.locator('#tree-refresh-button').click();
  await expect(more).toHaveAttribute('tabindex', '-1');
  await expect(tabStops).toHaveCount(1);
  await root.focus();
  await page.keyboard.press('End');
  await expect(more).toBeFocused();
  await expect(tabStops).toHaveCount(1);
  await page.keyboard.press('ArrowUp');
  await expect(treeItem(page, '/folder199')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(more).toBeFocused();
  await page.keyboard.press('Home');
  await expect(root).toBeFocused();
  await page.keyboard.press('End');
  await page.evaluate(() => { dirs['/lib'].length = 200; });
  await page.keyboard.press('Control+Shift+r');
  await expect(more).toHaveCount(0);
  await expect(root).toBeFocused();
  await expect(tabStops).toHaveCount(1);
  await page.evaluate(() => dirs['/lib'].push('folder200'));
  await page.keyboard.press('Control+Shift+r');
  await expect(more).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(treeItem(page, '/folder200')).toBeFocused();
  await expect(tabStops).toHaveCount(1);
});
