const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { resolveLanguage, setLanguage, t } = require('../src/i18n.cjs');
const { SettingsStore } = require('../src/settings.cjs');
const { createService } = require('../src/service.cjs');

test('system locale selection, explicit overrides and unsupported language fallback', () => {
  for (const [system, expected] of [['ko-KR','ko'], ['en-GB','en'], ['zh-TW','zh'], ['zh-Hans-CN','zh'], ['ja_JP','ja'], ['fr-FR','en']]) assert.equal(resolveLanguage('system', system), expected);
  assert.equal(resolveLanguage('ja', 'ko-KR'), 'ja'); assert.equal(resolveLanguage('invalid', 'zh-CN'), 'zh');
});
test('translations cover every locale and preserve substitutions', async () => {
  const catalog = require('../src/translations.json');
  for (const [key, translations] of Object.entries(catalog)) {
    assert.equal(translations.length, 3, key);
    for (const translation of translations) {
      assert.ok(translation.trim(), key);
      assert.deepEqual([...translation.matchAll(/\{\d+\}/g)].map(m => m[0]).sort(), [...key.matchAll(/\{\d+\}/g)].map(m => m[0]).sort(), key);
    }
  }
  setLanguage('en'); assert.equal(t('{0} 미리보기', '폴더 & <script>'), 'Preview of 폴더 & <script>');
  setLanguage('ko');
});
test('all application translation calls have a catalog entry', async () => {
  const catalog = require('../src/translations.json'), acorn = require('acorn');
  for (const directory of ['src', 'src/ui']) {
    for (const name of (await fs.readdir(path.resolve(directory))).filter(name => /\.(cjs|js)$/.test(name))) {
      const source = await fs.readFile(path.resolve(directory, name), 'utf8');
      const tree = acorn.parse(source, { ecmaVersion: 'latest', sourceType: name.endsWith('.cjs') ? 'script' : 'module' });
      function inspect(node) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'CallExpression' && node.callee.name === 't' && typeof node.arguments[0]?.value === 'string') assert.ok(catalog[node.arguments[0].value], `${name}: ${node.arguments[0].value}`);
        for (const child of Object.values(node)) if (Array.isArray(child)) child.forEach(inspect); else if (child && typeof child === 'object') inspect(child);
      }
      inspect(tree);
    }
  }
});
test('language persists with bookmark settings, invalid values fall back, and native errors are localized', async context => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'all-viewer-language-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new SettingsStore(path.join(directory, 'settings.json'));
  await store.update(() => ({ root: directory, favorites: [directory], language: 'ja' }));
  const nativeCalls = [];
  const service = await createService({ profile: directory, documents: directory, version: 'test', systemLocale: 'ko-KR' }, async (method, args) => { nativeCalls.push({ method, args }); return { canceled: true }; });
  context.after(() => service.shutdown());
  assert.equal((await service.dispatch('initial')).value.language, 'ja');
  assert.match((await service.dispatch('list', ['relative'])).error, /ルートフォルダー/);
  await service.dispatch('choose-root'); assert.match(nativeCalls[0].args.title, /ルートフォルダー/);
  assert.equal((await service.dispatch('set-language', ['fr'])).ok, false);
  assert.equal((await service.dispatch('set-language', ['en'])).ok, true);
  const restored = new SettingsStore(store.file); await restored.load();
  assert.equal(restored.data.language, 'en'); assert.deepEqual(restored.data.favorites, [directory]);
  await fs.writeFile(store.file, JSON.stringify({ language: '<invalid>', root: directory })); await restored.load(); assert.equal(restored.data.language, 'system');
  setLanguage('ko');
});
