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
    unsupported: [file('unknown', null, false), file('', null, false)],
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
      // An unknown file matches the unsupported preset and nothing else.
      assert.equal(filters.matchesFilterKey(file('unknown', null, false), option.key), option.key === 'unsupported');
    }
  }
  assert.deepEqual(filters.FILTER_GROUPS[0].options.map(option => option.key), ['supported', 'unsupported']);
  assert.equal(filters.UNSUPPORTED_KEY, 'unsupported');
  for (const item of Object.entries(cases).flatMap(([key, items]) => key === 'unsupported' ? [] : items)) {
    assert.equal(filters.matchesFilterKey(item, 'unsupported'), false, 'supported/' + item.ext);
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
  // Folders stay browsable under the unsupported filter, like under every other filter.
  assert.ok(filters.matchesFilterKey(directory, 'unsupported'));
  assert.ok(filters.matchesSelectedFilters(directory, ['unsupported']));
});

test('the unsupported filter shows unsupported files only and never mixes with supported ones', () => {
  const files = [file('png'), file('bin', null, false), file('md', 'text'), file('xyz', null, false), file('', null, false), file('zip', 'archives')];
  const shown = keys => files.filter(item => filters.matchesSelectedFilters(item, filters.normalizeFilterSelection(keys))).map(item => item.ext);
  assert.deepEqual(shown(['unsupported']), ['bin', 'xyz', '']);
  assert.deepEqual(shown('UNSUPPORTED'), ['bin', 'xyz', '']);
  assert.deepEqual(shown(['supported']), ['png', 'md', 'zip']);
  // Asking for both keeps the exclusive mode alone, whatever the order.
  for (const keys of [['unsupported', 'supported'], ['images', 'unsupported'], ['ext:png', 'unsupported', 'markdown'], new Set(['pdf', 'unsupported'])]) {
    assert.deepEqual([...filters.normalizeFilterSelection(keys)], ['unsupported']);
    assert.deepEqual(shown(keys), ['bin', 'xyz', '']);
    assert.ok(filters.isUnsupportedOnly(keys));
  }
  assert.deepEqual([...filters.normalizeFilterSelection(['unsupported', 'all', 'pdf'])], []);
  assert.deepEqual([...filters.normalizeFilterSelection(['images', 'pdf'])], ['images', 'pdf']);
  assert.equal(filters.isUnsupportedOnly(['images', 'pdf']), false);
  assert.equal(filters.isUnsupportedOnly([]), false);
  assert.equal(filters.isUnsupportedOnly(), false);
});

test('toggling keeps the unsupported filter exclusive in both directions', () => {
  const toggle = (keys, key) => [...filters.toggleFilterSelection(keys, key)];
  // Selecting unsupported clears every other filter.
  assert.deepEqual(toggle(['images', 'pdf', 'ext:png'], 'unsupported'), ['unsupported']);
  assert.deepEqual(toggle([], 'Unsupported'), ['unsupported']);
  // Selecting it again turns it off.
  assert.deepEqual(toggle(['unsupported'], 'unsupported'), []);
  // Any other filter replaces it.
  for (const key of ['supported', 'xlsx', 'ext:bin', 'images']) assert.deepEqual(toggle(['unsupported'], key), [key]);
  // Ordinary filters still add up and toggle off one at a time.
  assert.deepEqual(toggle(['images'], 'pdf'), ['images', 'pdf']);
  assert.deepEqual(toggle(['images', 'pdf'], 'images'), ['pdf']);
  assert.deepEqual(toggle(['images', 'pdf'], 'all'), []);
  // Unknown keys and non-strings leave the selection alone.
  assert.deepEqual(toggle(['images'], 'ext:bad key'), ['images']);
  assert.deepEqual(toggle(['unsupported'], null), ['unsupported']);
  // The input selection is never mutated.
  const selection = new Set(['images']);
  filters.toggleFilterSelection(selection, 'unsupported');
  assert.deepEqual([...selection], ['images']);
});

test('the filter control applies the exclusive rule to clicks, chips and restored selections', () => {
  class FakeNode {
    constructor(doc, fragment = false) {
      Object.assign(this, { ownerDocument: doc, isFragment: fragment, children: [], dataset: {}, style: {}, hidden: false, attributes: {} });
      this.classList = { toggle() {}, add() {}, contains: () => false };
    }
    append(...nodes) { for (const node of nodes) this.children.push(...(node.isFragment ? node.children : [node])); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener() {}
    focus() {}
    contains() { return false; }
    matches() { return false; }
    querySelector() { return new FakeNode(this.ownerDocument); }
    get firstElementChild() { return this.children[0]; }
  }
  const doc = { activeElement: null, addEventListener() {}, defaultView: { addEventListener() {}, innerWidth: 1200, innerHeight: 800 } };
  doc.createElement = () => new FakeNode(doc);
  doc.createDocumentFragment = () => new FakeNode(doc, true);
  const trigger = new FakeNode(doc), popover = new FakeNode(doc), chipsBar = new FakeNode(doc);
  const changes = [], chipStates = [];
  const control = filters.createTypeFilter({ trigger, popover, chipsBar, icon: () => new FakeNode(doc), t: translate,
    onChange: keys => changes.push(keys), onChipsChange: visible => chipStates.push(visible) });
  const chips = () => chipsBar.children.map(chip => chip.dataset.filterKey).filter(Boolean);

  assert.equal(chipsBar.hidden, true);
  control.toggle('images'); control.toggle('pdf');
  assert.deepEqual(control.getSelected(), ['images', 'pdf']);
  assert.equal(control.isUnsupportedOnly(), false);
  control.toggle('unsupported');
  assert.deepEqual(control.getSelected(), ['unsupported']);
  assert.deepEqual(chips(), ['unsupported']);
  assert.equal(chipsBar.hidden, false);
  assert.ok(control.isUnsupportedOnly());
  assert.ok(control.matches(file('bin', null, false)));
  assert.equal(control.matches(file('png')), false);
  assert.ok(control.matches(directory));
  control.toggle('ext:png');
  assert.deepEqual(control.getSelected(), ['ext:png']);
  assert.deepEqual(chips(), ['ext:png']);
  control.toggle('unsupported'); control.toggle('unsupported');
  assert.deepEqual(control.getSelected(), []);
  assert.equal(chipsBar.hidden, true);
  control.setSelected(['pdf', 'unsupported', 'images']);
  assert.deepEqual(control.getSelected(), ['unsupported']);
  control.setSelected(['pdf'], { silent: true });
  assert.deepEqual(control.getSelected(), ['pdf']);
  assert.deepEqual(changes, [['images'], ['images', 'pdf'], ['unsupported'], ['ext:png'], ['unsupported'], [], ['unsupported']]);
  assert.deepEqual(chipStates.slice(-3), [false, true, true]);
  // The mode only changes how counts are shown; it never changes the selection.
  control.setMode({ recursive: true, unsupportedMode: false });
  control.setMode({ recursive: true, unsupportedMode: true });
  control.setMode();
  assert.deepEqual(control.getSelected(), ['pdf']);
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
  const nonzero = { supported: 6, unsupported: 1, images: 1, markdown: 2, html: 1, text: 4, archives: 1 };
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

test('the unsupported preset stays reachable at zero when the listing leaves those files out', () => {
  const keysOf = result => result.groups.flatMap(group => group.options.map(option => option.key));
  // A recursive listing of supported files only: the count is zero, the option must still be offered.
  const supportedOnly = filters.countPresetMatches([file('png'), file('md', 'text')]);
  assert.equal(supportedOnly.get('unsupported'), 0);
  const hidden = filters.visiblePresetGroups(supportedOnly, []);
  assert.ok(!keysOf(hidden).includes('unsupported'));
  const pinned = filters.visiblePresetGroups(supportedOnly, [], { alwaysShowUnsupported: true });
  assert.deepEqual(keysOf(pinned), ['supported', 'unsupported', 'markdown', 'text', 'images']);
  assert.deepEqual(pinned.groups[0], { id: 'quick', labelKey: '빠른 필터', options: [{ key: 'supported', count: 2 }, { key: 'unsupported', count: 0 }] });
  assert.equal(pinned.hiddenCount, hidden.hiddenCount - 1);
  // With matching files it is visible like any other preset, and selecting it keeps it visible.
  const mixed = filters.countPresetMatches([file('png'), file('bin', null, false), file('xyz', null, false)]);
  assert.deepEqual(filters.visiblePresetGroups(mixed, []).groups[0].options, [{ key: 'supported', count: 1 }, { key: 'unsupported', count: 2 }]);
  assert.ok(keysOf(filters.visiblePresetGroups(supportedOnly, ['unsupported'])).includes('unsupported'));
  // A listing of unsupported files only: every other preset is empty and folds away unless asked for.
  const unsupportedOnly = filters.countPresetMatches([file('bin', null, false)]);
  assert.deepEqual(keysOf(filters.visiblePresetGroups(unsupportedOnly, ['unsupported'])), ['unsupported']);
  assert.deepEqual(keysOf(filters.visiblePresetGroups(unsupportedOnly, ['unsupported'], { hasItems: false })), [...filters.FILTER_PRESETS.keys()]);
});

test('trigger summary uses the first selected label, number of additional filters, and total badge count', () => {
  const summary = keys => filters.formatTriggerSummary(keys, translate);
  assert.deepEqual(summary([]), { text: '모든 형식', count: 0 });
  assert.deepEqual(summary('ext:png'), { text: '.PNG', count: 1 });
  assert.deepEqual(summary(['pdf', 'ext:png', 'markdown']), { text: 'PDF 외 2', count: 3 });
  assert.deepEqual(summary(['pdf', 'unsupported', 'markdown']), { text: '미리보기 미지원 형식', count: 1 });
  assert.equal(filters.formatFilterLabel('markdown', key => 'translated ' + key), 'translated 마크다운 (MD)');
});
