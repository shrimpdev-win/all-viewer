const assert = require('node:assert/strict');
const { before, test } = require('node:test');

let filters;
before(async () => { filters = await import('../src/ui/type-filter.js'); });

const translate = (key, ...values) => key.replace(/\{(\d+)\}/g, (_, index) => values[index]);
const file = (ext, category = null, supported = true) => ({ ext, category, supported, isDirectory: false });
const directory = { ext: 'png', supported: true, isDirectory: true };

test('image and video presets cover the same formats as the library', () => {
  const library = require('../src/library.cjs');
  assert.deepEqual(filters.IMAGE_EXTS, library.IMAGE_EXTS);
  assert.deepEqual(filters.VIDEO_EXTS, library.VIDEO_EXTS);
  for (const [preset, extensions] of Object.entries({
    brushes: library.BRUSH_EXTS, fonts: library.FONT_EXTS, audio: library.AUDIO_EXTS, models3d: library.MODEL3D_EXTS,
    gameAssets: library.GAME_ASSET_EXTS, subculture: library.SUBCULTURE_EXTS, textures: library.TEXTURE_EXTS,
  })) {
    for (const ext of library.SUPPORTED) assert.equal(filters.matchesFilterKey(file(ext), preset), extensions.has(ext), preset + '/' + ext);
  }
});

test('every preset matches its file family and belongs to a group', () => {
  const cases = {
    supported: [file('pdf')],
    markdown: [file('md', 'text'), file('markdown', 'text')],
    html: [file('html', 'text'), file('htm', 'text')],
    text: [file('js', 'text'), file('', 'text')],
    pdf: [file('pdf')], hwp: [file('hwp'), file('hwpx')], xlsx: [file('xlsx')],
    images: [...filters.IMAGE_EXTS].map(ext => file(ext)),
    videos: [...filters.VIDEO_EXTS].map(ext => file(ext)),
    psd: [file('psd'), file('psb')], ai: [file('ai')], eps: [file('eps')],
    clip: [file('clip'), file('lip')], painting: [file('kra'), file('ora')],
    pur: [file('pur')], fla: [file('fla')], swf: [file('swf')], tdts: [file('tdts')],
    archives: [file('zip', 'archives')],
    ebooks: [file('epub')], audio: [file('opus')], brushes: [file('sut')], aseprite: [file('ase'), file('aseprite')],
    xdts: [file('xdts')], fonts: [file('woff2')], models3d: [file('vrm'), file('blend')], gameAssets: [file('umap')],
    textures: [file('ktx2')], subculture: [file('moc3'), { ...file('json', 'subculture'), name: 'Avatar.MODEL3.JSON' }],
  };
  assert.deepEqual(filters.FILTER_GROUPS.map(group => group.id), ['quick', 'docs', 'media', 'design', 'archives', 'creator', 'game']);
  assert.deepEqual([...filters.FILTER_PRESETS.keys()], Object.keys(cases));
  for (const group of filters.FILTER_GROUPS) {
    for (const option of group.options) {
      assert.deepEqual(filters.FILTER_PRESETS.get(option.key), { ...option, groupId: group.id });
      for (const item of cases[option.key]) assert.ok(filters.matchesFilterKey(item, option.key), option.key + '/' + item.ext);
      assert.equal(filters.matchesFilterKey(file('unknown', null, false), option.key), false);
    }
  }
  assert.ok(!filters.matchesFilterKey({ ...file('json', 'text'), name: 'other.json' }, 'subculture'));
  assert.deepEqual([...filters.normalizeFilterSelection(['gameassets', 'gameAssets'])], ['gameAssets']);
  assert.ok(filters.matchesFilterKey(file('png'), 'ext:PNG'));
  assert.equal(filters.matchesFilterKey(file('png'), 'ext:gif'), false);
});

test('presets and individual extensions form a union and include each matching file once', () => {
  const files = [file('png'), file('jpg'), file('md', 'text'), file('html', 'text'), file('pdf'), file('mp4')];
  function selected(keys) {
    return files.filter(item => filters.matchesSelectedFilters(item, keys)).map(item => item.ext);
  }
  assert.deepEqual(selected(['markdown', 'html']), ['md', 'html']);
  assert.deepEqual(selected(new Set(['images', 'pdf', 'markdown'])), ['png', 'jpg', 'md', 'pdf']);
  assert.deepEqual(selected(['ext:png', 'markdown']), ['png', 'md']);
  assert.deepEqual(selected(['ext:png', 'images']), ['png', 'jpg']);
  assert.deepEqual(selected('pdf'), ['pdf']);
});

test('folders remain visible, empty selection and all include unsupported files', () => {
  const unknown = file('unknown', null, false);
  assert.ok(filters.matchesFilterKey(directory, 'markdown'));
  assert.ok(filters.matchesSelectedFilters(directory, ['pdf', 'markdown']));
  assert.ok(filters.matchesSelectedFilters(unknown, new Set()));
  assert.ok(filters.matchesSelectedFilters(unknown, ['images', 'all']));
  assert.equal(filters.matchesSelectedFilters(null, []), false);
});

test('normalization accepts strings and iterables, deduplicates, and resets on all', () => {
  assert.deepEqual([...filters.normalizeFilterSelection(' PDF ')], ['pdf']);
  const keys = new Set(['ext:PNG', 'EXT:png', ' Ext:A_b-9 ', 'md', 'ext:', 'ext:p.ng', 'ext:bad key', 'images', null]);
  assert.deepEqual([...filters.normalizeFilterSelection(keys)], ['ext:png', 'ext:a_b-9', 'images']);
  assert.deepEqual([...filters.normalizeFilterSelection(['html', 'ALL', 'ext:png'])], []);
  assert.deepEqual([...filters.normalizeFilterSelection()], []);
});

test('folder extensions exclude directories and extensionless files and sort by count then name', () => {
  const items = [directory, file('zip'), file(''), file('png'), file('jpg'), file('zip'), file('md'), file('png')];
  assert.deepEqual(filters.collectFolderExtensions(items), [
    { ext: 'png', key: 'ext:png', count: 2 }, { ext: 'zip', key: 'ext:zip', count: 2 },
    { ext: 'jpg', key: 'ext:jpg', count: 1 }, { ext: 'md', key: 'ext:md', count: 1 },
  ]);
});

test('preset counts include overlapping file families, count zeroes, and omit directories', () => {
  const items = [directory, file('png'), file('md', 'text'), file('markdown', 'text'), file('htm', 'text'),
    file('', 'text'), file('zip', 'archives'), file('unknown', null, false)];
  const counts = filters.countPresetMatches(items);
  assert.equal(counts.size, filters.FILTER_PRESETS.size);
  const nonzero = { supported: 6, images: 1, markdown: 2, html: 1, text: 4, archives: 1 };
  for (const key of filters.FILTER_PRESETS.keys()) assert.equal(counts.get(key), nonzero[key] ?? 0, key);
});

test('empty presets are hidden unless selected, revealed on demand, and never hidden before items load', () => {
  const items = [directory, file('png'), file('md', 'text'), file('zip', 'archives')];
  const counts = filters.countPresetMatches(items);
  const keysOf = result => result.groups.flatMap(group => group.options.map(option => option.key));
  const empty = [...counts].filter(([, count]) => count === 0).map(([key]) => key);

  const hidden = filters.visiblePresetGroups(counts, []);
  assert.deepEqual(keysOf(hidden), ['supported', 'markdown', 'text', 'images', 'archives']);
  assert.equal(hidden.hiddenCount, empty.length);
  assert.ok(hidden.groups.every(group => group.options.length > 0), 'groups without a visible option are dropped');
  assert.deepEqual(hidden.groups.find(group => group.id === 'docs').options, [{ key: 'markdown', count: 1 }, { key: 'text', count: 1 }]);

  const withSelected = filters.visiblePresetGroups(counts, ['pdf', 'ext:png']);
  assert.ok(keysOf(withSelected).includes('pdf'), 'a selected preset stays visible at zero');
  assert.equal(withSelected.hiddenCount, empty.length - 1);

  const shown = filters.visiblePresetGroups(counts, [], { showEmpty: true });
  assert.deepEqual(keysOf(shown), [...filters.FILTER_PRESETS.keys()]);
  assert.equal(shown.hiddenCount, 0);

  const notLoaded = filters.visiblePresetGroups(new Map(), [], { hasItems: false });
  assert.deepEqual(keysOf(notLoaded), [...filters.FILTER_PRESETS.keys()]);
  assert.equal(notLoaded.hiddenCount, 0);
});

test('trigger summary uses the first selected label, number of additional filters, and total badge count', () => {
  const summary = keys => filters.formatTriggerSummary(keys, translate);
  assert.deepEqual(summary([]), { text: '모든 형식', count: 0 });
  assert.deepEqual(summary('ext:png'), { text: '.PNG', count: 1 });
  assert.deepEqual(summary(['pdf', 'ext:png', 'markdown']), { text: 'PDF 외 2', count: 3 });
  assert.equal(filters.formatFilterLabel('markdown', key => 'translated ' + key), 'translated 마크다운 (MD)');
});
