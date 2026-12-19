export const IMAGE_EXTS = new Set('png apng jpg jpeg jpe jfif webp gif bmp dib tiff tif avif svg svgz heic heif ico cur tga'.split(' '));
export const VIDEO_EXTS = new Set('mp4 m4v mov mkv webm avi wmv asf flv f4v mpg mpeg mpe ts mts m2ts 3gp 3g2 ogv vob'.split(' '));

const BRUSH_EXTS = new Set('procreate brushset sut abr afphoto afdesign afpub mdp sai sai2'.split(' '));
const AUDIO_EXTS = new Set('wav mp3 ogg flac m4a aac opus'.split(' '));
const FONT_EXTS = new Set('ttf otf woff woff2'.split(' '));
const MODEL3D_EXTS = new Set('blend vrm glb gltf obj stl fbx pmx pmd'.split(' '));
const GAME_ASSET_EXTS = new Set(['unitypackage', 'uasset', 'umap']);
const TEXTURE_EXTS = new Set(['dds', 'hdr', 'exr', 'ktx', 'ktx2']);
const SUBCULTURE_EXTS = new Set(['atlas', 'skel', 'spine', 'moc3', 'can3', 'cmo3']);

export const FILTER_GROUPS = [
  { id: 'quick', labelKey: '빠른 필터', options: [
    { key: 'supported', labelKey: '미리보기 지원 형식' },
    { key: 'unsupported', labelKey: '미리보기 미지원 형식' },
  ] },
  { id: 'docs', labelKey: '문서 · 웹', options: [
    { key: 'markdown', labelKey: '마크다운 (MD)' },
    { key: 'html', labelKey: 'HTML' },
    { key: 'text', labelKey: '텍스트 / 코드' },
    { key: 'pdf', labelKey: 'PDF' },
    { key: 'hwp', labelKey: 'HWP / HWPX' },
    { key: 'xlsx', labelKey: 'XLSX' },
  ] },
  { id: 'media', labelKey: '이미지 · 영상', options: [
    { key: 'images', labelKey: '이미지 / GIF' },
    { key: 'videos', labelKey: '영상' },
  ] },
  { id: 'design', labelKey: '디자인 · 애니메이션', options: [
    { key: 'psd', labelKey: 'PSD / PSB' },
    { key: 'ai', labelKey: 'AI' },
    { key: 'eps', labelKey: 'EPS' },
    { key: 'clip', labelKey: 'CLIP / LIP' },
    { key: 'painting', labelKey: 'Krita / OpenRaster' },
    { key: 'pur', labelKey: 'PureRef / PUR' },
    { key: 'fla', labelKey: 'FLA' },
    { key: 'swf', labelKey: 'SWF' },
    { key: 'tdts', labelKey: 'TDTS' },
  ] },
  { id: 'archives', labelKey: '압축', options: [
    { key: 'archives', labelKey: '압축 파일' },
  ] },
  { id: 'creator', labelKey: '크리에이터', options: [
    { key: 'ebooks', labelKey: '전자책 (EPUB)' },
    { key: 'audio', labelKey: '오디오' },
    { key: 'brushes', labelKey: '일러스트 · 브러시' },
    { key: 'aseprite', labelKey: 'Aseprite' },
    { key: 'xdts', labelKey: 'XDTS' },
    { key: 'fonts', labelKey: '폰트' },
  ] },
  { id: 'game', labelKey: '게임 · 3D', options: [
    { key: 'models3d', labelKey: '3D · 버튜버' },
    { key: 'gameAssets', labelKey: 'Unity · Unreal' },
    { key: 'textures', labelKey: '게임 텍스처' },
    { key: 'subculture', labelKey: 'Spine · Live2D' },
  ] },
];

export const FILTER_PRESETS = new Map(FILTER_GROUPS.flatMap(group =>
  group.options.map(option => [option.key, { ...option, groupId: group.id }])
));

const presetKeys = new Map([...FILTER_PRESETS.keys()].map(key => [key.toLowerCase(), key]));
function canonicalKey(value) {
  const lower = value.trim().toLowerCase();
  return presetKeys.get(lower) || lower;
}

const extensionKey = /^ext:[a-z0-9_-]+$/;

// "Unsupported" is an exclusive mode: it never combines with another filter.
export const UNSUPPORTED_KEY = 'unsupported';

export function normalizeFilterSelection(keys) {
  const selected = new Set();
  if (typeof keys === 'string') keys = [keys];
  if (typeof keys?.[Symbol.iterator] !== 'function') return selected;
  for (const value of keys) {
    if (typeof value !== 'string') continue;
    const key = canonicalKey(value);
    if (key === 'all') return new Set();
    if (FILTER_PRESETS.has(key) || extensionKey.test(key)) selected.add(key);
  }
  return selected.has(UNSUPPORTED_KEY) && selected.size > 1 ? new Set([UNSUPPORTED_KEY]) : selected;
}

export function isUnsupportedOnly(keys) {
  return normalizeFilterSelection(keys).has(UNSUPPORTED_KEY);
}

// One click on a filter: "unsupported" replaces everything else, and any other filter replaces "unsupported".
export function toggleFilterSelection(selectedKeys, value) {
  const selection = normalizeFilterSelection(selectedKeys);
  if (typeof value !== 'string') return selection;
  const key = canonicalKey(value);
  if (key === 'all') return new Set();
  if (!FILTER_PRESETS.has(key) && !extensionKey.test(key)) return selection;
  if (selection.has(key)) { selection.delete(key); return selection; }
  if (key === UNSUPPORTED_KEY || selection.has(UNSUPPORTED_KEY)) return new Set([key]);
  selection.add(key);
  return selection;
}

export function matchesFilterKey(item, key) {
  if (!item) return false;
  if (item.isDirectory || key === 'all') return true;
  const ext = item.ext;
  switch (key) {
    case 'supported': return Boolean(item.supported);
    case 'unsupported': return !item.supported;
    case 'markdown': return ext === 'md' || ext === 'markdown';
    case 'html': return ext === 'html' || ext === 'htm';
    case 'text':
    case 'archives': return item.category === key;
    case 'ebooks': return ext === 'epub';
    case 'audio': return AUDIO_EXTS.has(ext);
    case 'brushes': return BRUSH_EXTS.has(ext);
    case 'aseprite': return ext === 'ase' || ext === 'aseprite';
    case 'fonts': return FONT_EXTS.has(ext);
    case 'models3d': return MODEL3D_EXTS.has(ext);
    case 'gameAssets': return GAME_ASSET_EXTS.has(ext);
    case 'textures': return TEXTURE_EXTS.has(ext);
    case 'subculture': return SUBCULTURE_EXTS.has(ext) || Boolean(item.name?.toLowerCase().endsWith('.model3.json'));
    case 'images': return IMAGE_EXTS.has(ext);
    case 'videos': return VIDEO_EXTS.has(ext);
    case 'hwp': return ext === 'hwp' || ext === 'hwpx';
    case 'psd': return ext === 'psd' || ext === 'psb';
    case 'clip': return ext === 'clip' || ext === 'lip';
    case 'painting': return ext === 'kra' || ext === 'ora';
    default: return key.startsWith('ext:') ? ext === key.slice(4).toLowerCase() : ext === key;
  }
}

export function matchesSelectedFilters(item, selectedKeys) {
  if (!item) return false;
  if (item.isDirectory) return true;
  if (typeof selectedKeys === 'string') selectedKeys = [selectedKeys];
  let empty = true;
  for (const key of selectedKeys ?? []) {
    empty = false;
    if (matchesFilterKey(item, key)) return true;
  }
  return empty;
}

export function collectFolderExtensions(items) {
  const counts = new Map();
  for (const item of items) {
    if (item.isDirectory || !item.ext) continue;
    const ext = item.ext.toLowerCase();
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return Array.from(counts, ([ext, count]) => ({ ext, key: 'ext:' + ext, count }))
    .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext, 'en'));
}

export function countPresetMatches(items) {
  const counts = new Map(Array.from(FILTER_PRESETS.keys(), key => [key, 0]));
  // Only these presets depend on file metadata beyond the extension.
  const perFile = ['supported', 'unsupported', 'text', 'archives', 'subculture'];
  const perExtension = [...counts.keys()].filter(key => !perFile.includes(key));
  const frequencies = new Map();
  for (const item of items) {
    if (item.isDirectory) continue;
    frequencies.set(item.ext, (frequencies.get(item.ext) ?? 0) + 1);
    for (const key of perFile) {
      if (matchesFilterKey(item, key)) counts.set(key, counts.get(key) + 1);
    }
  }
  for (const [ext, count] of frequencies) {
    const item = { ext };
    for (const key of perExtension) {
      if (matchesFilterKey(item, key)) counts.set(key, counts.get(key) + count);
    }
  }
  return counts;
}

// Presets with no match in the current folder are hidden unless selected or showEmpty is on.
// Without any file counted yet (counts not loaded), nothing is hidden.
// alwaysShowUnsupported keeps the exclusive "unsupported" mode reachable while the listing
// itself leaves those files out (a recursive scan of supported files only).
export function visiblePresetGroups(counts, selectedKeys, { showEmpty = false, hasItems = true, alwaysShowUnsupported = false } = {}) {
  const selection = normalizeFilterSelection(selectedKeys);
  const hideEmpty = hasItems && !showEmpty;
  let hiddenCount = 0;
  const groups = [];
  for (const group of FILTER_GROUPS) {
    const options = [];
    for (const { key } of group.options) {
      const count = counts?.get(key) ?? 0;
      const pinned = selection.has(key) || (alwaysShowUnsupported && key === UNSUPPORTED_KEY);
      if (hideEmpty && count === 0 && !pinned) hiddenCount++;
      else options.push({ key, count });
    }
    if (options.length) groups.push({ id: group.id, labelKey: group.labelKey, options });
  }
  return { groups, hiddenCount };
}

export function formatFilterLabel(key, t) {
  if (key.startsWith('ext:')) return '.' + key.slice(4).toUpperCase();
  return t(FILTER_PRESETS.get(key)?.labelKey ?? '모든 형식');
}

export function formatTriggerSummary(selectedKeys, t) {
  const selection = normalizeFilterSelection(selectedKeys);
  const count = selection.size;
  if (!count) return { text: t('모든 형식'), count };
  const label = formatFilterLabel(selection.values().next().value, t);
  return { text: count === 1 ? label : t('{0} 외 {1}', label, count - 1), count };
}

export function createTypeFilter({ trigger, popover, chipsBar, icon, t, onChange, onOpen, onChipsChange }) {
  const doc = trigger.ownerDocument;
  const win = doc.defaultView;
  let selected = new Set();
  let presetCounts = new Map();
  let extensions = new Map();
  let hasItems = false;
  let showEmpty = false;
  // Recursive listings hold one side only (supported or unsupported files), so the other side's count is unknown.
  let mode = { recursive: false, unsupportedMode: false };

  function element(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text) {
    const node = element('button', className, text);
    node.type = 'button';
    return node;
  }

  const header = element('div', 'type-filter-header');
  const title = element('span', 'type-filter-title');
  const reset = button('type-filter-reset');
  const dismiss = button('type-filter-close');
  dismiss.append(icon('close'));
  header.append(title, reset, dismiss);
  const body = element('div', 'type-filter-body');
  const footer = element('div', 'type-filter-footer');
  const emptyToggle = button('type-filter-empty-toggle');
  footer.hidden = true;
  footer.append(emptyToggle);
  popover.replaceChildren(header, body, footer);
  const isOpen = () => popover.matches(':popover-open');
  const getSelected = () => [...selected];

  // The count is unknown for the side a recursive listing left out.
  function countUnknown(key) {
    if (!mode.recursive) return false;
    return mode.unsupportedMode ? key !== UNSUPPORTED_KEY : key === UNSUPPORTED_KEY;
  }

  function option(key, count, isExtension) {
    const label = element('label', isExtension ? 'type-filter-ext-chip' : 'type-filter-option');
    const unknown = !isExtension && countUnknown(key);
    label.classList.toggle('is-empty', count === 0 && !unknown);
    label.classList.toggle('is-exclusive', key === UNSUPPORTED_KEY);
    const input = element('input');
    input.type = 'checkbox';
    input.dataset.filterKey = key;
    input.checked = selected.has(key);
    const tally = isExtension ? element('small', '', count) : element('span', 'type-filter-option-count', unknown ? '—' : count);
    if (unknown) {
      tally.classList.add('is-unknown');
      tally.setAttribute('aria-hidden', 'true');
    }
    if (key === UNSUPPORTED_KEY) label.title = t('다른 형식 필터와 함께 쓸 수 없습니다. 선택하면 미지원 파일만 표시합니다.');
    label.append(input, element('span', isExtension ? '' : 'type-filter-option-label', formatFilterLabel(key, t)), tally);
    return label;
  }

  function renderOptions() {
    const focusedKey = body.contains(doc.activeElement) && doc.activeElement.dataset.filterKey;
    const scrollTop = body.scrollTop;
    const content = doc.createDocumentFragment();
    // A recursive listing of unsupported files cannot tell which other presets are empty, so none is hidden.
    const { groups, hiddenCount } = visiblePresetGroups(presetCounts, selected,
      { showEmpty, hasItems: hasItems && !mode.unsupportedMode, alwaysShowUnsupported: true });
    for (const group of groups) {
      const section = element('section', 'type-filter-group');
      const grid = element('div', 'type-filter-grid');
      for (const { key, count } of group.options) grid.append(option(key, count, false));
      section.append(element('h3', 'type-filter-group-title', t(group.labelKey)), grid);
      content.append(section);
    }
    const extra = [...selected].filter(key => key.startsWith('ext:') && !extensions.has(key));
    // Extension chips would leave the exclusive unsupported listing and match nothing in the supported one.
    if (!mode.unsupportedMode && (extensions.size || extra.length)) {
      const section = element('section', 'type-filter-ext-section');
      const list = element('div', 'type-filter-ext-list');
      for (const [key, count] of extensions) list.append(option(key, count, true));
      for (const key of extra) list.append(option(key, 0, true));
      section.append(element('h3', 'type-filter-group-title', t('현재 폴더 확장자')), list);
      content.append(section);
    }
    body.replaceChildren(content);
    body.scrollTop = scrollTop;
    footer.hidden = !hiddenCount && !showEmpty;
    emptyToggle.textContent = showEmpty ? t('빈 형식 숨기기') : t('빈 형식 보기 ({0})', hiddenCount);
    emptyToggle.setAttribute('aria-expanded', String(showEmpty));
    if (focusedKey) {
      const next = body.querySelector('[data-filter-key="' + CSS.escape(focusedKey) + '"]');
      (next ?? dismiss).focus({ preventScroll: true });
    }
  }

  function renderSelection() {
    const summary = formatTriggerSummary(selected, t);
    trigger.querySelector('.type-filter-label').textContent = summary.text;
    const badge = trigger.querySelector('.type-filter-badge');
    badge.textContent = String(summary.count);
    badge.hidden = !summary.count;
    trigger.classList.toggle('is-active', selected.size > 0);
    reset.disabled = !selected.size;

    const chips = doc.createDocumentFragment();
    for (const key of selected) {
      const label = formatFilterLabel(key, t);
      const chip = button('active-filter-chip');
      chip.dataset.filterKey = key;
      chip.setAttribute('aria-label', t('{0} 필터 해제', label));
      const cross = element('span', 'chip-remove', '×');
      cross.setAttribute('aria-hidden', 'true');
      chip.append(element('span', '', label), cross);
      chips.append(chip);
    }
    if (selected.size) chips.append(button('active-filter-clear', t('전체 해제')));
    const chipHadFocus = chipsBar.contains(doc.activeElement);
    chipsBar.replaceChildren(chips);
    chipsBar.hidden = !selected.size;
    onChipsChange?.(selected.size > 0);
    if (chipHadFocus) (chipsBar.firstElementChild ?? trigger).focus();
  }

  function position() {
    const anchor = trigger.getBoundingClientRect();
    const { width, height } = popover.getBoundingClientRect();
    popover.style.left = Math.max(8, Math.min(anchor.left, win.innerWidth - width - 8)) + 'px';
    popover.style.top = Math.max(8, Math.min(anchor.bottom + 4, win.innerHeight - height - 8)) + 'px';
  }

  function refreshOpenOptions() {
    if (!isOpen()) return;
    renderOptions();
    position();
  }

  function setSelected(keys, { silent = false } = {}) {
    const previous = selected;
    selected = normalizeFilterSelection(keys);
    renderSelection();
    if (isOpen()) {
      const keysInEither = new Set([...previous, ...selected]);
      const changed = [...keysInEither].filter(key => previous.has(key) !== selected.has(key));
      const inputs = changed.map(key => body.querySelector('[data-filter-key="' + CSS.escape(key) + '"]'));
      if (inputs.some(input => !input)) {
        renderOptions();
      } else {
        inputs.forEach((input, index) => { input.checked = selected.has(changed[index]); });
      }
      position();
    }
    if (!silent) onChange?.(getSelected());
  }

  function toggle(value) {
    if (typeof value !== 'string') return;
    const key = canonicalKey(value);
    if (key !== 'all' && !FILTER_PRESETS.has(key) && !extensionKey.test(key)) return;
    setSelected(toggleFilterSelection(selected, key));
  }

  function close(restoreFocus = false) {
    if (!isOpen()) return;
    popover.hidePopover();
    body.replaceChildren();
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function open() {
    if (isOpen()) return;
    onOpen?.();
    renderOptions();
    popover.showPopover();
    trigger.setAttribute('aria-expanded', 'true');
    position();
    (body.querySelector('input:checked') ?? body.querySelector('input') ?? (footer.hidden ? dismiss : emptyToggle)).focus({ preventScroll: true });
  }

  function refresh() {
    trigger.setAttribute('aria-label', t('파일 형식 필터'));
    trigger.setAttribute('aria-expanded', String(isOpen()));
    trigger.setAttribute('aria-controls', popover.id);
    popover.setAttribute('aria-label', t('파일 형식 필터 선택'));
    title.textContent = t('형식 필터');
    reset.textContent = t('전체 해제');
    dismiss.setAttribute('aria-label', t('필터 닫기'));
    renderSelection();
    refreshOpenOptions();
  }

  trigger.addEventListener('click', () => isOpen() ? close() : open());
  reset.addEventListener('click', () => setSelected([]));
  emptyToggle.addEventListener('click', () => {
    showEmpty = !showEmpty;
    renderOptions();
    position();
    emptyToggle.focus({ preventScroll: true });
  });
  dismiss.addEventListener('click', () => close(true));
  body.addEventListener('change', event => {
    if (event.target.matches('input[data-filter-key]')) toggle(event.target.dataset.filterKey);
  });
  chipsBar.addEventListener('click', event => {
    const chip = event.target.closest('button');
    if (chip?.dataset.filterKey) toggle(chip.dataset.filterKey);
    else if (chip?.classList.contains('active-filter-clear')) setSelected([]);
  });
  function closeIfOutside(event) {
    if (isOpen() && !popover.contains(event.target) && !trigger.contains(event.target)) close();
  }
  doc.addEventListener('pointerdown', closeIfOutside, true);
  doc.addEventListener('focusin', closeIfOutside, true);
  win.addEventListener('keydown', event => {
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    }
  }, true);
  win.addEventListener('resize', () => close());
  refresh();

  return {
    matches: item => matchesSelectedFilters(item, selected),
    setItems(items) {
      presetCounts = countPresetMatches(items);
      hasItems = false;
      for (const item of items) if (!item.isDirectory) { hasItems = true; break; }
      extensions = new Map();
      for (const { key, count } of collectFolderExtensions(items)) {
        if (extensionKey.test(key)) extensions.set(key, count);
      }
      refreshOpenOptions();
    },
    // Tells the popover which side a recursive listing holds, so the other side shows "—" instead of a false 0.
    setMode({ recursive = false, unsupportedMode = false } = {}) {
      const next = { recursive: Boolean(recursive), unsupportedMode: Boolean(recursive && unsupportedMode) };
      if (next.recursive === mode.recursive && next.unsupportedMode === mode.unsupportedMode) return;
      mode = next;
      refreshOpenOptions();
    },
    isUnsupportedOnly: () => selected.has(UNSUPPORTED_KEY),
    getSelected, setSelected, toggle, clear: options => setSelected([], options),
    open, close, isOpen, refresh,
  };
}
