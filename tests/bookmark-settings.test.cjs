const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SettingsStore, pathKey } = require('../src/settings.cjs');
const { editBookmarkState } = require('../src/bookmark-settings.cjs');
const a = path.resolve('첫 폴더'), b = path.resolve('다른 폴더'), c = path.resolve('마지막 폴더');

test('bookmark rename, reorder and retarget preserve aliases without mutating paths', () => {
  const original = { favorites: Object.freeze([a, b, c]) };
  const renamed = editBookmarkState(original, a, { type: 'rename', name: ' 작업 자료 ' });
  assert.deepEqual(renamed.favorites, [a, b, c]); assert.equal(renamed.favoriteLabels[pathKey(a)], '작업 자료');
  const moved = editBookmarkState(renamed, a, { type: 'move', direction: 'last' }); assert.deepEqual(moved.favorites, [b, c, a]);
  const dropped = editBookmarkState(moved, a, { type: 'place', target: b, after: false }); assert.deepEqual(dropped.favorites, [a, b, c]);
  const replacement = path.resolve('옮긴 폴더');
  const changed = editBookmarkState(dropped, a, { type: 'retarget', target: replacement });
  assert.deepEqual(changed.favorites, [replacement, b, c]); assert.equal(changed.favoriteLabels[pathKey(replacement)], '작업 자료'); assert.equal(changed.favoriteLabels[pathKey(a)], undefined);
  assert.deepEqual(editBookmarkState(changed, replacement, { type: 'remove' }), { favorites: [b, c], favoriteLabels: {} });
  assert.deepEqual(original.favorites, [a, b, c]);
});
test('invalid bookmark edits and duplicate targets leave the stored ordering intact', () => {
  const data = { favorites: [a, b] };
  for (const edit of [{ type: 'rename', name: 'bad\nname' }, { type: 'rename', name: 'x'.repeat(81) }, { type: 'move', direction: '__proto__' }, { type: 'retarget', target: b }, { type: 'retarget', target: '../relative' }, { type: 'place', target: c, after: false }, { type: 'unknown' }]) assert.throws(() => editBookmarkState(data, a, edit));
  assert.throws(() => editBookmarkState(data, c, { type: 'remove' }));
  assert.deepEqual(data, { favorites: [a, b] });
});
test('restore validates and copies a complete bookmark snapshot after removal', () => {
  const saved = { favorites: [a, b], labels: { [pathKey(a)]: '작업' } };
  const removed = { favorites: [b], favoriteLabels: {} };
  const restore = patch => editBookmarkState(removed, a, { type: 'restore', ...saved, ...patch });
  const restored = restore({});
  assert.deepEqual(restored, { favorites: [a, b], favoriteLabels: saved.labels });
  assert.notEqual(restored.favorites, saved.favorites);
  assert.notEqual(restored.favoriteLabels, saved.labels);
  for (const patch of [{ favorites: null }, { favorites: [a, a] }, { favorites: ['relative'] },
    { labels: [] }, { labels: { [pathKey(c)]: 'unknown' } }, { labels: { [pathKey(a)]: '\n' } }]) {
    assert.throws(() => restore(patch));
  }
  assert.deepEqual(removed, { favorites: [b], favoriteLabels: {} });
});
test('bookmark labels and order survive restart while stale and malformed labels are discarded', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bookmark-settings-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'settings.json'), store = new SettingsStore(file);
  await fs.writeFile(file, JSON.stringify({ favorites: [a, b], favoriteLabels: { [pathKey(a)]: '디자인', [pathKey(b)]: ['bad'], [pathKey(c)]: 'removed' } }));
  await store.load(); assert.deepEqual(store.data.favoriteLabels, { [pathKey(a)]: '디자인' });
  await Promise.all([store.update(data => editBookmarkState(data, a, { type: 'rename', name: '자료' })), store.update(data => editBookmarkState(data, a, { type: 'move', direction: 'last' }))]);
  const restored = new SettingsStore(file); await restored.load();
  assert.deepEqual(restored.data.favorites, [b, a]); assert.equal(restored.data.favoriteLabels[pathKey(a)], '자료');
});
