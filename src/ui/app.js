import { createModalZoom } from './modal-zoom.js';
import { createLargeView } from './large-view.js';
import { createVirtualGrid } from './virtual-grid.js';
import { saveTheme } from './settings.js';
import { t, locale } from './i18n.js';
import { assetLabel, disposeCreatorPreview, setCreatorPreviewPaused, renderAssetPreview, renderAudioPreview, renderFontPreview, renderModel3dPreview } from './creator-preview.js';
import { createTypeFilter, VIDEO_EXTS } from './type-filter.js';
import { renderHtmlPreview, renderMarkdownPreview } from './rich-preview.js';
import { createBookmarks } from './bookmarks.js';
import { createContextMenu } from './context-menu.js';
import { createImageExporter } from './image-export.js';
const $ = selector => document.querySelector(selector);
// Lucide geometry on one 24 x 24 grid, so every glyph shares the same weight, joins and optical size.
const icons = {
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  // The folder comes first so the plus stays on top where the artwork is filled.
  'folder-plus': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6"/><path d="M9 13h6"/>',
  back: '<path d="m15 18-6-6 6-6"/>', up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>', refresh: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  expand: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = icons[name] || icons.file;
  return svg;
}
document.querySelectorAll('[data-icon]').forEach(element => element.append(icon(element.dataset.icon)));
function el(tag, className, text) { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; }
async function api(method, ...args) {
  try {
    const response = await window.viewer[method](...args);
    if (!response.ok) throw new Error(response.error);
    return response.value;
  } catch (cause) {
    const message = String(cause?.message ?? cause).replace(/^Error:\s*/, '');
    const error = new Error(recoveryMessage(message));
    if (message.startsWith('EXECUTABLE_CONFIRM_REQUIRED:')) error.code = 'EXECUTABLE_CONFIRM_REQUIRED';
    throw error;
  }
}
function recoveryMessage(message) {
  if (/^SERVICE_UNAVAILABLE\b|preview service (?:disconnected|stopped|unavailable)/i.test(message)) return t('미리보기 서비스 연결이 끊겼습니다. 다시 시도해 주세요.');
  if (/^(?:REQUEST_DENIED\b|Request denied)/i.test(message)) return t('요청이 거부되었습니다.');
  if (/^(?:REQUEST_TIMEOUT\b|Request timed out)/i.test(message)) return t('요청 시간이 초과되었습니다. 다시 시도해 주세요.');
  return String(message).replace(/^EXECUTABLE_CONFIRM_REQUIRED:\s*/, '');
}
let toastTimer, toastTag = null;
function dismissToast(tag) {
  if (tag && toastTag !== tag) return;
  clearTimeout(toastTimer);
  toastTag = null;
  $('#toast').hidden = true;
}
function toast(message, { type = 'info', action, persistent = false, tag = null } = {}) {
  const node = $('#toast');
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  message = recoveryMessage(message);
  ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(node);
  $('#toast-message').textContent = message; node.dataset.type = type;
  toastTag = tag;
  const button = $('#toast-action'); button.hidden = !action; button.textContent = action?.label || '';
  const hide = () => dismissToast();
  button.onclick = action ? () => { hide(); Promise.resolve().then(action.run).catch(reportError); } : null;
  $('#toast-close').onclick = hide;
  node.hidden = false; clearTimeout(toastTimer);
  if (!persistent) toastTimer = setTimeout(hide, type === 'error' ? 10000 : type === 'warning' ? 7000 : 6000);
}
function reportError(error) { toast(error.message || String(error), { type: 'error' }); }
const state = { root: null, current: null, items: [], recursiveMode: false, truncated: false, skippedEntriesCount: 0, maxFiles: 0, selected: null, history: [], future: [], loadId: 0, treeId: 0, detailId: 0, preview: null };
const treeNodes = new Map();
let treeRefresh = null, activeTreeQueries = 0, pendingDirRefresh = null;
function pushHistory(stack, entry) {
  stack.push(entry);
  if (stack.length > 100) stack.shift();
}
let displayedRecursiveMode = false, displayedUnsupportedMode = false, isLoading = false, recursiveStale = false, directoryRevision = 0;
// The directory scan in flight (recursive or flat):
// { id, recursive, unsupported, progressive, showingLoading, started, count, dirs, seenPaths, renderFrame, renderTimer, loadingTimer, lastRenderAt, begin }.
let activeScan = null, listInFlight = false;
// The listing that a loading panel replaced. It comes back if the scan ends before showing a file.
let replacedListing = null;
const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
const previewCache = new Map(), previewPending = new Map();
let pdfModule, cacheSize = 0, selectedCard = null;
function sizeText(bytes) {
  for (const [power, unit] of [[4, 'TB'], [3, 'GB'], [2, 'MB'], [1, 'KB']]) {
    if (bytes >= 1024 ** power) return (bytes / 1024 ** power).toFixed(1) + ' ' + unit;
  }
  return bytes + ' B';
}
function baseName(value) { return value.split(/[\\/]/).filter(Boolean).at(-1) || value; }
function resetSelection() {
  dropPdf(); disposePreview($('#detail-preview'));
  selectedCard?.classList.remove('selected');
  selectedCard?.setAttribute('aria-pressed', 'false');
  selectedCard = state.selected = state.preview = null; state.detailId++;
  sheetCover = sheetResult = sheetRequest = selectionReady = null;
  $('#file-detail').hidden = true; $('#detail-preview').replaceChildren();
  $('#inspector-empty').hidden = false; $('#expand-preview').disabled = true;
  if ($('#preview-dialog').open) $('#preview-dialog').close();
  updateFormatControls(); updatePreviewNavigation();
}

const contextMenu = createContextMenu({ icon, onError: reportError, onShow: () => { bookmarks.close(); typeFilter.close(); } });
const exportImage = createImageExporter({ api, renderPdf, toast, icon,
  revealAction: path => state.root && pathKey(path).startsWith(pathKey(state.root.path) + '/')
    ? { label: t('폴더에서 보기'), run: () => api('reveal', path) } : undefined,
  onSaved: async saved => {
    const current = state.current, loadId = state.loadId, mode = displayedRecursiveMode, unsupported = displayedUnsupportedMode;
    // A listing in flight brings the saved file itself.
    if (!current || isLoading) return;
    const prefix = pathKey(current) + '/', savedPath = pathKey(saved.path);
    if (!savedPath.startsWith(prefix) || (!mode && savedPath.slice(prefix.length).includes('/'))) return;
    const listing = await listFiles(current, mode, loadId, unsupported, false);
    if (state.current === current && state.loadId === loadId && !isLoading && displayedRecursiveMode === mode && displayedUnsupportedMode === unsupported) {
      const invalidated = new Set([saved.path]);
      invalidatePreviewCache({ folder: current, recursive: mode, preserveUnchanged: true }, listing, invalidated, false);
      state.items = listing.items; typeFilter.setItems(state.items);
      state.truncated = Boolean(listing.truncated); state.limitReason = listing.limitReason; state.skippedDirsCount = listing.skippedDirsCount || 0;
      state.skippedEntriesCount = listing.skippedEntriesCount || 0;
      if (listing.maxFiles) state.maxFiles = listing.maxFiles;
      renderGrid({ invalidated });
      if (state.selected && invalidated.has(state.selected.path)) {
        const selected = state.items.find(item => item.path === state.selected.path);
        if (selected && !selected.isDirectory) selectFile(selected);
      }
    }
  },
});
const bookmarks = createBookmarks({ api, icon, toast, contextMenu, getCurrent: () => state.current, onOpen: (root, target) => openLocation(root, { target, forceRoot: true }) });
const typeFilter = createTypeFilter({
  trigger: $('#type-filter'), popover: $('#type-filter-popover'), chipsBar: $('#active-filter-bar'), icon, t,
  onChange: onFilterChange, onChipsChange: syncContextStrip,
  onOpen: () => { contextMenu.close(); bookmarks.close(); },
});
const isUnsupportedFilter = () => typeFilter.getSelected().includes('unsupported');
// A recursive listing holds one side only (supported or unsupported files), so switching
// the exclusive unsupported filter needs a new scan. Every other change filters in place.
function onFilterChange() {
  const scanning = isLoading && activeScan?.recursive;
  const shown = scanning ? activeScan.unsupported : displayedUnsupportedMode;
  if (state.recursiveMode && state.current && !rootPending && isUnsupportedFilter() !== shown) {
    navigate(state.current, false, null, { keepFilterOpen: true });
  } else renderGrid();
}
// The context strip hosts active format filter chips only and stays hidden otherwise.
function syncContextStrip() {
  const strip = $('#browser-context-strip');
  if (!strip) return;
  strip.hidden = $('#active-filter-bar').hidden;
}
$('#bookmark-bar').addEventListener('click', () => typeFilter.close(), true);
// The chips stay on one line, so a plain mouse wheel scrolls them sideways.
$('#active-filter-bar').addEventListener('wheel', event => {
  const bar = event.currentTarget;
  if (event.ctrlKey || bar.scrollWidth <= bar.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  event.preventDefault();
  bar.scrollLeft += event.deltaY;
}, { passive: false });
function updateFavoriteButtons() { bookmarks.updateCurrent(); }
function toggleCurrentFavorite() { return bookmarks.toggleCurrent(); }

let rootRequestId = 0, rootPending = false, lastFolderClick = { time: -Infinity, x: -999, y: -999 };
function locationEntry() { return state.current && { root: state.root.path, path: state.current }; }
function pathKey(path) {
  if (!path) return '';
  return (/^[a-z]:|^[\\/]{2}/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path).replace(/\/+$/, '');
}
function parentDir(path) {
  const clean = path.replace(/[\\/]+$/, '');
  if (!clean || /^[a-z]:$/i.test(clean) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+$/.test(clean)) return path;
  const index = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return index === 0 || (index === 2 && clean[1] === ':') ? clean.slice(0, index + 1) : clean.slice(0, index);
}
async function openLocation(input, { target, choose, forceRoot, quiet, historyCommit } = {}) {
  const id = ++rootRequestId, previous = locationEntry();
  const path = input?.trim().replace(/^["']|["']$/g, '');
  const wasPending = rootPending;
  if (isLoading) {
    state.loadId++; isLoading = false;
    cancelInFlightList();
    settleActiveScan(); restoreReplacedListing();
    state.recursiveMode = displayedRecursiveMode; updateRecursiveToggle(); renderGrid();
  }
  try {
    if (!forceRoot && !choose && !wasPending && state.root && pathKey(path).startsWith(pathKey(state.root.path) + '/')) {
      const known = state.items.find(item => pathKey(item.path) === pathKey(path));
      if (known && !known.isDirectory && !state.recursiveMode) { await revealSelection(known.path); return; }
      if ((!known || known.isDirectory) && await navigate(path, true, null, { silent: true })) return;
      if (id !== rootRequestId) return;
    }
    rootPending = true;
    const root = choose ? await api('chooseRoot') : await api('setRoot', path);
    if (id !== rootRequestId || !root || root.superseded) return;
    const commit = historyCommit || (() => {
      if (previous && (pathKey(previous.root) !== pathKey(root.path) || pathKey(previous.path) !== pathKey(target || root.path))) {
        pushHistory(state.history, previous); state.future = [];
      }
    });
    await acceptRoot(root, target, id, commit, quiet);
  } catch (error) { if (!quiet && id === rootRequestId) reportError(error); }
  finally {
    if (id === rootRequestId) { rootPending = false; flushDirectoryRefresh(); }
  }
}
async function revealSelection(path) {
  const item = state.items.find(entry => !entry.isDirectory && pathKey(entry.path) === pathKey(path));
  if (!item) return;
  if (!typeFilter.matches(item)) typeFilter.clear({ silent: true });
  if (!visibleItems.includes(item)) { $('#search-input').value = ''; renderGrid(); }
  $('#path-input').value = state.current;
  const card = ensureCard(item); card?.focus({ preventScroll: true }); card?.scrollIntoView({ block: 'nearest' });
  await selectFile(item, card);
}
async function acceptRoot(root, target = root.path, id = rootRequestId, commit, quiet = false) {
  typeFilter.close(); bookmarks.close();
  state.root = root; state.recursiveMode = false; state.current = null; treeNodes.clear(); state.treeId++;
  recursiveStale = false; clearScanTimers(activeScan); activeScan = replacedListing = null;
  dismissToast('stale'); dismissToast('listing-warning');
  state.items = []; typeFilter.setItems(state.items); state.truncated = false; displayedRecursiveMode = displayedUnsupportedMode = false;
  $('#path-input').value = root.path;
  $('#search-input').value = '';
  $('#breadcrumbs').replaceChildren();
  $('#folder-name').textContent = '';
  $('#folder-summary').textContent = '';
  $('#back-button').disabled = true; $('#forward-button').disabled = true; $('#up-button').disabled = true;
  updateRecursiveToggle();
  updateFavoriteButtons();
  clearPreviewCache(); resetSelection(); renderGrid();
  $('#tree').replaceChildren();
  const node = addTreeNode(root, $('#tree'));
  $('#welcome').hidden = true; $('#browser').hidden = false;
  $('#refresh-button').disabled = $('#tree-refresh-button').disabled = false;
  $('#tree-refresh-button').removeAttribute('aria-busy');
  pendingDirRefresh = null;
  // Reuse the initial listing when opening the root itself.
  if (!target || target === root.path) setTreeExpanded(node, true);
  else toggleTree(node, true);
  const listing = navigate(target || root.path, false, commit, { silent: quiet });
  const load = state.loadId;
  const opened = await listing;
  if (id !== rootRequestId || load !== state.loadId) return;
  if (!opened && quiet) { showWelcome(); return; }
  if (!node.loaded && !node.children.hidden) toggleTree(node, true);
  if (opened && root.selectPath) await revealSelection(root.selectPath);
  if (!opened && target && pathKey(target) !== pathKey(root.path)) await navigate(root.path, false, commit);
  if (id === rootRequestId && root.persistError) toast(root.persistError, { type: 'error' });
}
function showWelcome() {
  state.loadId++; state.treeId++; treeNodes.clear();
  state.root = state.current = null; state.items = []; typeFilter.setItems([]);
  state.history = []; state.future = [];
  displayedRecursiveMode = displayedUnsupportedMode = state.recursiveMode = recursiveStale = state.truncated = isLoading = listInFlight = false;
  clearScanTimers(activeScan); activeScan = replacedListing = null;
  dismissToast('stale'); dismissToast('listing-warning');
  resetSelection(); updateFavoriteButtons(); updateRecursiveToggle(); renderGrid();
  $('#tree').replaceChildren(); $('#path-input').value = '';
  $('#browser').hidden = true; $('#welcome').hidden = false;
  pendingDirRefresh = null;
  $('#tree-refresh-button').removeAttribute('aria-busy');
  for (const id of ['#tree-refresh-button', '#refresh-button', '#back-button', '#forward-button', '#up-button']) $(id).disabled = true;
}
function chooseRoot() { return openLocation(null, { choose: true }); }
$('#browse-button').addEventListener('click', chooseRoot);
$('#welcome-browse').addEventListener('click', chooseRoot);
$('#path-form').addEventListener('submit', event => {
  event.preventDefault(); openLocation($('#path-input').value);
});

function addTreeNode(item, container) {
  const wrapper = el('div', 'tree-node'); wrapper.setAttribute('role', 'treeitem');
  const row = el('div', 'tree-row');
  row.addEventListener('contextmenu', event => showFolderContext(event, item));
  const toggle = el('button', 'tree-toggle'); toggle.title = t("{0} 하위 폴더 펼치기", item.name); toggle.setAttribute('aria-label', toggle.title); toggle.append(icon('chevron'));
  const open = el('button', 'tree-open'); open.title = item.path; open.append(icon('folder'), el('span', '', item.name));
  const children = el('div', 'tree-children'); children.hidden = true; children.setAttribute('role', 'group');
  row.append(toggle, open); wrapper.append(row, children); container.append(wrapper);
  toggle.tabIndex = -1;
  open.tabIndex = container === $('#tree') ? 0 : -1;
  const node = { item, wrapper, row, toggle, open, children, loaded: false, loading: null, revision: 0, treeId: state.treeId };
  treeNodes.set(item.path, node);
  toggle.addEventListener('click', () => { open.focus(); toggleTree(node); });
  open.addEventListener('focus', () => setTreeTabStop(open));
  open.addEventListener('click', () => {
    if (narrowLayout.matches) showSidebar(false);
    navigate(item.path);
  });
  wrapper.setAttribute('aria-expanded', 'false');
  return node;
}
function removeBranch(node) {
  if (node.wrapper.contains(document.activeElement) || node.wrapper.querySelector('[tabindex="0"]')) {
    const parent = node.wrapper.parentElement.closest('.tree-node')?.querySelector('.tree-open');
    if (parent) {
      setTreeTabStop(parent);
      if (node.wrapper.contains(document.activeElement)) parent.focus({ preventScroll: true });
    }
  }
  for (const open of node.wrapper.querySelectorAll('.tree-open')) treeNodes.delete(open.title);
  node.wrapper.remove();
}

function applyTreeListing(node, { items, truncated, skippedEntriesCount }) {
  if ((truncated || skippedEntriesCount) && node.directories) {
    // A partial scan can add children but cannot prove a deletion.
    const merged = new Map(node.directories.map(item => [item.path, item]));
    for (const item of items) merged.set(item.path, item);
    items = [...merged.values()].sort((a, b) => collator.compare(a.name, b.name));
  }
  reconcileTree(node, items);
}

function reconcileTree(node, directories, reveal = null) {
  const { children } = node;
  const paths = new Set(directories.map(item => item.path));
  for (const child of children.querySelectorAll(':scope > .tree-node > .tree-row > .tree-open')) {
    if (!paths.has(child.title)) removeBranch(treeNodes.get(child.title));
  }
  node.directories = directories;
  node.loaded = true;
  children.querySelector(':scope > .tree-note')?.remove();
  const batch = [], limit = node.limit || 200;
  for (const item of directories) {
    if (batch.length < limit || treeNodes.has(item.path) || item.path === reveal) batch.push(item);
  }
  let more = children.querySelector(':scope > .tree-more-button');
  if (batch.length < directories.length) {
    if (!more) {
      more = el('button', 'tree-more-button');
      more.tabIndex = -1;
      more.addEventListener('focus', () => setTreeTabStop(more));
      more.onclick = () => {
        const first = node.directories.find(item => !treeNodes.has(item.path));
        node.limit = children.childElementCount - 1 + 200;
        reconcileTree(node, node.directories);
        treeNodes.get(first?.path)?.open.focus();
      };
      children.append(more);
    }
    more.textContent = t('하위 폴더 더 보기 ({0}개 남음)', directories.length - batch.length);
  } else if (more) {
    if (document.activeElement === more) node.open.focus({ preventScroll: true });
    else if (more.tabIndex === 0) setTreeTabStop(node.open);
    more.remove();
    more = null;
  }
  let anchor = more;
  for (let index = batch.length - 1; index >= 0; index--) {
    const item = batch[index];
    const child = treeNodes.get(item.path) || addTreeNode(item, children);
    if (child.wrapper.nextElementSibling !== anchor) children.insertBefore(child.wrapper, anchor);
    anchor = child.wrapper;
  }
  if (!directories.length) children.append(el('div', 'tree-note', t("하위 폴더 없음")));
}

function setTreeExpanded(node, expanded) {
  node.children.hidden = !expanded;
  node.row.classList.toggle('expanded', expanded);
  node.wrapper.setAttribute('aria-expanded', String(expanded));
}
async function toggleTree(node, force) {
  const expanded = force ?? node.children.hidden;
  setTreeExpanded(node, expanded);
  if (!expanded) {
    node.revision++;
    node.loading = null;
    for (const open of node.children.querySelectorAll('.tree-open')) treeNodes.delete(open.title);
    node.children.replaceChildren();
    node.loaded = false; node.directories = null; node.limit = 0;
    return;
  }
  if (node.loaded) return;
  if (node.loading) return node.loading;
  const revision = ++node.revision;
  const current = () => node.treeId === state.treeId && node.wrapper.isConnected && node.revision === revision;
  node.loading = (async () => {
    node.children.replaceChildren(el('div', 'tree-note', t("불러오는 중…")));
    try {
      const result = await api('list', node.item.path, true);
      if (!current()) return;
      applyTreeListing(node, result);
      markTree();
    } catch (error) {
      if (current()) node.children.replaceChildren(el('div', 'tree-note', error.message));
    } finally { if (current()) node.loading = null; }
  })();
  return node.loading;
}

function refreshTree(targetPath = null) {
  if (!state.root) return;
  const target = targetPath && treeNodes.get(targetPath);
  if (targetPath && !target) return;
  const queue = [];
  for (const node of treeNodes.values()) {
    if (node.loaded && !node.children.hidden && (!target || target.wrapper.contains(node.wrapper))) {
      queue.push({ node, revision: ++node.revision });
    }
  }
  // Replace queued work immediately. In-flight calls still occupy their slots.
  treeRefresh = { treeId: state.treeId, queue, index: 0 };
  $('#tree-refresh-button').setAttribute('aria-busy', 'true');
  pumpTreeRefresh();
}
function pumpTreeRefresh() {
  const batch = treeRefresh;
  if (!batch || batch.treeId !== state.treeId) {
    treeRefresh = null;
    return;
  }
  while (activeTreeQueries < 4 && batch.index < batch.queue.length) {
    const { node, revision } = batch.queue[batch.index++];
    if (!node.wrapper.isConnected || node.revision !== revision) continue;
    activeTreeQueries++;
    const current = () => treeRefresh === batch && batch.treeId === state.treeId &&
      node.wrapper.isConnected && node.revision === revision;
    api('list', node.item.path, true).then(result => {
      if (current()) applyTreeListing(node, result);
    }).catch(error => {
      if (current()) batch.failure ||= error;
    }).finally(() => {
      activeTreeQueries--;
      pumpTreeRefresh();
    });
  }
  if (activeTreeQueries) return;
  treeRefresh = null;
  $('#tree-refresh-button').removeAttribute('aria-busy');
  markTree();
  if (batch.failure) reportError(batch.failure);
}
$('#tree-refresh-button').addEventListener('click', () => refreshTree());

function setTreeTabStop(open) {
  const previous = $('#tree [tabindex="0"]');
  if (previous) previous.tabIndex = -1;
  open.tabIndex = 0;
}
function markTree() {
  for (const node of treeNodes.values()) {
    const selected = node.item.path === state.current;
    node.row.classList.toggle('active', selected);
    node.wrapper.setAttribute('aria-selected', String(selected));
    if (selected && !node.open.closest('[hidden]') && !$('#tree').contains(document.activeElement)) setTreeTabStop(node.open);
  }
}
$('#tree').addEventListener('keydown', async event => {
  const open = event.target.closest('.tree-open, .tree-more-button');
  if (!open || event.altKey || event.ctrlKey || event.metaKey) return;
  const node = treeNodes.get(open.title);
  if (node && event.key === 'ArrowRight') {
    event.preventDefault();
    if (node.children.hidden) await toggleTree(node, true);
    else {
      await node.loading;
      if (document.activeElement === open) node.children.querySelector('.tree-open')?.focus();
    }
  } else if (node && event.key === 'ArrowLeft') {
    event.preventDefault();
    if (!node.children.hidden) await toggleTree(node, false);
    else node.wrapper.parentElement.closest('.tree-node')?.querySelector('.tree-open')?.focus();
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const visible = [...$('#tree').querySelectorAll('.tree-open, .tree-more-button')].filter(button => !button.closest('[hidden]'));
    const index = visible.indexOf(open);
    const next = { ArrowDown: Math.min(index + 1, visible.length - 1), ArrowUp: Math.max(index - 1, 0), Home: 0, End: visible.length - 1 };
    visible[next[event.key]]?.focus();
  }
});
function crumbsFor(current) {
  const root = state.root.path;
  const relative = current.slice(root.length).replace(/^[\\/]+/, '');
  const crumbs = [{ path: root, name: state.root.name }];
  const separator = root.includes('\\') ? '\\' : '/';
  for (const part of relative.split(/[\\/]/).filter(Boolean)) {
    const previous = crumbs.at(-1).path;
    crumbs.push({ name: part, path: previous + (/[\\/]$/.test(previous) ? '' : separator) + part });
  }
  return crumbs;
}
async function syncTree(current) {
  const id = state.treeId;
  const crumbs = crumbsFor(current);
  for (const [index, crumb] of crumbs.slice(0, -1).entries()) {
    if (id !== state.treeId) return;
    const node = treeNodes.get(crumb.path);
    if (node) {
      await toggleTree(node, true);
      if (id !== state.treeId || current !== state.current || !node.wrapper.isConnected) return;
      const child = crumbs[index + 1].path;
      if (node.loaded && !treeNodes.has(child)) reconcileTree(node, node.directories, child);
    }
  }
  markTree();
}
function updateRecursiveToggle() {
  const toggle = $('#recursive-toggle');
  const busy = Boolean(isLoading && activeScan?.recursive);
  toggle.setAttribute('aria-pressed', String(state.recursiveMode));
  toggle.classList.toggle('is-loading', busy);
  if (busy) toggle.setAttribute('aria-busy', 'true'); else toggle.removeAttribute('aria-busy');
  toggle.title = state.recursiveMode ? t("현재 폴더 보기로 돌아가기") : t("하위 폴더에 있는 지원 파일을 한꺼번에 보기");
  toggle.disabled = !state.current;
}
async function setRecursiveMode(enabled) {
  state.recursiveMode = Boolean(enabled);
  updateRecursiveToggle();
  if (state.current) await navigate(state.current, false);
}
async function openRecursive(targetPath) {
  state.recursiveMode = true;
  updateRecursiveToggle();
  await navigate(targetPath, true);
}
function listFiles(path, recursive, listId, unsupportedOnly = false, stream = true) {
  return api('list', path, {
    recursive,
    supportedOnly: recursive && !unsupportedOnly,
    unsupportedOnly: recursive && unsupportedOnly,
    stream: Boolean(stream),
    listId,
  });
}
function captureListing() {
  return { items: state.items, truncated: state.truncated, limitReason: state.limitReason, skippedDirsCount: state.skippedDirsCount,
    skippedEntriesCount: state.skippedEntriesCount, maxFiles: state.maxFiles, recursive: displayedRecursiveMode,
    unsupported: displayedUnsupportedMode, stale: recursiveStale };
}
function restoreReplacedListing() {
  const listing = replacedListing;
  if (!listing) return false;
  replacedListing = null;
  state.items = listing.items; typeFilter.setItems(state.items);
  state.truncated = listing.truncated; state.limitReason = listing.limitReason; state.skippedDirsCount = listing.skippedDirsCount;
  state.skippedEntriesCount = listing.skippedEntriesCount; state.maxFiles = listing.maxFiles;
  displayedRecursiveMode = listing.recursive; displayedUnsupportedMode = listing.unsupported; recursiveStale = listing.stale;
  return true;
}
function clearScanTimers(scan) {
  if (!scan) return;
  if (scan.renderFrame) { cancelAnimationFrame(scan.renderFrame); scan.renderFrame = 0; }
  if (scan.renderTimer) { clearTimeout(scan.renderTimer); scan.renderTimer = 0; }
  if (scan.loadingTimer) { clearTimeout(scan.loadingTimer); scan.loadingTimer = 0; }
}
function cancelInFlightList() {
  if (!listInFlight) return;
  listInFlight = false;
  if (window.viewer?.cancelList) api('cancelList').catch(() => {});
}
// Ends the scan in flight. Files it already painted stay, flagged as an incomplete listing.
function settleActiveScan() {
  const scan = activeScan;
  activeScan = null;
  clearScanTimers(scan);
  if (scan?.progressive && scan.started) { state.truncated = true; state.limitReason = 'interrupted'; }
  return scan;
}
function listingWarningMessage({ recursive, truncated, limitReason, maxFiles, skippedDirsCount, skippedEntriesCount }) {
  const parts = [];
  if (recursive) {
    const limits = {
      depthLimit: t('하위 폴더 깊이 한도 도달'),
      dirLimit: t('하위 폴더 수 한도 도달'),
      fileLimit: t('파일 {0}개 한도', (maxFiles || 2000).toLocaleString(locale)),
      interrupted: t('탐색이 중단되어 일부만 표시합니다'),
    };
    if (limitReason && limits[limitReason]) parts.push(limits[limitReason]);
    else if (truncated) parts.push(t('파일 {0}개 한도', (maxFiles || 2000).toLocaleString(locale)));
    if (skippedDirsCount) parts.push(t('접근 불가 폴더 {0}개', skippedDirsCount));
  } else {
    if (truncated) parts.push(t('최대 50,000개까지만 표시'));
    if (skippedEntriesCount) parts.push(t('읽지 못한 항목 {0}개 제외', skippedEntriesCount));
  }
  return parts.join(' · ');
}
function refreshStaleRecursive() {
  if (state.current) return navigate(state.current, false, null, { preserve: true, reloadSelected: true });
}
function notifyRecursiveStale(extraWarning = '') {
  const message = [extraWarning, t('폴더가 변경되었습니다. 새로고침해 주세요.')].filter(Boolean).join(' · ');
  toast(message, {
    type: 'warning',
    tag: 'stale',
    action: { label: t('새로고침'), run: refreshStaleRecursive },
  });
}
function scanProgressText(scan) {
  if (!scan.recursive) {
    if (!scan.count) return t('폴더를 불러오는 중…');
    return t('불러오는 중… {0}개', scan.count.toLocaleString(locale));
  }
  if (!scan.count && !scan.dirs) return scan.unsupported ? t("하위 폴더의 미지원 파일을 불러오는 중…") : t("하위 폴더의 지원 파일을 불러오는 중…");
  const count = scan.count.toLocaleString(locale), dirs = scan.dirs.toLocaleString(locale);
  return scan.unsupported ? t("하위 미지원 파일을 찾는 중… {0}개 · 폴더 {1}개 확인", count, dirs) : t("하위 지원 파일을 찾는 중… {0}개 · 폴더 {1}개 확인", count, dirs);
}
async function navigate(path, remember = true, commitHistory, { silent = false, preserve = false, reloadSelected = false, background = false, refreshScope = null, invalidated = new Set(), keepFilterOpen = false } = {}) {
  if (!background) {
    if (!keepFilterOpen) typeFilter.close();
    contextMenu.close(); bookmarks.close();
    dismissToast('stale'); dismissToast('listing-warning');
  }
  const id = ++state.loadId, rootId = rootRequestId, mode = state.recursiveMode;
  const unsupported = mode && isUnsupportedFilter();
  const scanRevision = directoryRevision;
  const node = treeNodes.get(path), treeRevision = node?.revision;
  cancelInFlightList();
  const abandoned = settleActiveScan();
  listInFlight = true;
  isLoading = true;
  let located = false;
  // The location changes once: with the first non-empty chunk of a progressive scan, or with the result.
  function locate(location) {
    if (located) return;
    located = true;
    const changedFolder = state.current !== location;
    if (changedFolder) {
      $('#search-input').value = '';
      if (remember && state.current) { pushHistory(state.history, locationEntry()); state.future = []; }
    }
    commitHistory?.();
    state.current = location;
    updateRecursiveToggle();
    updateFavoriteButtons();
    if (!background && (changedFolder || document.activeElement !== $('#path-input'))) $('#path-input').value = location;
    $('#folder-name').textContent = baseName(location);
    $('#breadcrumbs').replaceChildren();
    for (const [index, crumb] of crumbsFor(location).entries()) {
      if (index) $('#breadcrumbs').append(icon('chevron'));
      const button = el('button', '', crumb.name); button.title = crumb.path; button.addEventListener('click', () => navigate(crumb.path)); $('#breadcrumbs').append(button);
    }
    $('#back-button').disabled = !state.history.length;
    $('#forward-button').disabled = !state.future.length;
    $('#up-button').disabled = parentDir(state.current) === state.current;
  }
  // A refresh keeps the cards in place, unless it interrupts a scan that was still on its loading panel.
  const progressive = !preserve || Boolean(abandoned?.progressive && abandoned.showingLoading && !abandoned.started);
  const scan = activeScan = {
    id, recursive: mode, unsupported, progressive,
    showingLoading: false, started: false, count: 0, dirs: 0,
    seenPaths: new Set(), renderFrame: 0, renderTimer: 0, loadingTimer: 0, lastRenderAt: 0,
    begin(report) {
      clearTimeout(scan.loadingTimer); scan.loadingTimer = 0;
      if (!scan.showingLoading) {
        state.items = [];
        state.truncated = false; state.limitReason = null; state.skippedDirsCount = state.skippedEntriesCount = 0;
        $('#grid-scroll').scrollTop = 0;
      }
      scan.showingLoading = false;
      replacedListing = null;
      locate(report.path || path);
      displayedRecursiveMode = mode;
      displayedUnsupportedMode = mode && Boolean(report.unsupportedOnly ?? unsupported);
      state.maxFiles = mode ? Number(report.maxFiles) || (displayedUnsupportedMode ? 500 : 2000) : 0;
      syncTree(state.current).catch(reportError);
    },
  };
  function enterLoadingView() {
    if (activeScan !== scan || !isLoading || scan.started || scan.showingLoading) return;
    scan.showingLoading = true;
    replacedListing ||= captureListing();
    state.items = []; typeFilter.setItems(state.items);
    state.truncated = false; state.limitReason = null; state.skippedDirsCount = state.skippedEntriesCount = 0;
    $('#grid-scroll').scrollTop = 0;
    renderGrid();
  }
  if (scan.progressive) {
    if (mode) enterLoadingView();
    else {
      if (restoreReplacedListing()) renderGrid();
      // Avoid a loading flash on fast folders, while still showing feedback on slow drives.
      scan.loadingTimer = setTimeout(enterLoadingView, 180);
    }
  } else if (restoreReplacedListing()) {
    renderGrid();
  }
  updateRecursiveToggle();
  delete $('#list-status').dataset.state;
  $('#list-status').textContent = scanProgressText(scan);
  try {
    if (refreshScope) {
      await api('clearCache', refreshScope);
      if (id !== state.loadId || rootId !== rootRequestId) return false;
    }
    const result = await listFiles(path, mode, id, unsupported, !background);
    if (id !== state.loadId || rootId !== rootRequestId) return false;
    clearScanTimers(scan);
    isLoading = false; listInFlight = false; activeScan = replacedListing = null;
    // Files painted while the scan ran keep their scroll position and selection.
    const streamed = Boolean(scan.progressive && scan.started);
    locate(result.path);
    if (preserve) {
      const scope = refreshScope || { folder: result.path, recursive: mode, preserveUnchanged: true };
      invalidatePreviewCache(scope, result, invalidated, Boolean(refreshScope));
    }
    state.items = result.items; typeFilter.setItems(state.items);
    state.truncated = Boolean(result.truncated); state.limitReason = result.limitReason; state.skippedDirsCount = result.skippedDirsCount || 0;
    state.skippedEntriesCount = result.skippedEntriesCount || 0;
    displayedRecursiveMode = mode;
    displayedUnsupportedMode = mode && Boolean(result.unsupportedOnly ?? unsupported);
    state.maxFiles = mode ? Number(result.maxFiles) || (displayedUnsupportedMode ? 500 : 2000) : 0;
    recursiveStale = mode && scanRevision !== directoryRevision;
    updateRecursiveToggle();
    const previous = (preserve || streamed) && state.selected;
    const selected = previous && state.items.find(item => item.path === previous.path);
    if (!selected || selected.isDirectory) resetSelection();
    else state.selected = selected;
    const directories = mode ? [] : state.items.filter(item => item.isDirectory);
    const folders = directories.length;
    $('#folder-summary').textContent = t("폴더 {0}개 · 파일 {1}개", folders, state.items.length - folders);
    if (!preserve) {
      if (!streamed) $('#grid-scroll').scrollTop = 0;
      // Drop obsolete continuations before starting more preview work.
      if (previewPending.size) {
        const outstanding = new Set([...previewPending.values()].map(entry => entry.item.path));
        for (const item of result.items) outstanding.delete(item.path);
        for (const [key, { item }] of previewPending) if (outstanding.has(item.path)) previewPending.delete(key);
      }
    }
    renderGrid({ invalidated });
    const warning = listingWarningMessage({
      recursive: mode, truncated: state.truncated, limitReason: state.limitReason,
      maxFiles: state.maxFiles, skippedDirsCount: state.skippedDirsCount, skippedEntriesCount: state.skippedEntriesCount,
    });
    if (recursiveStale) {
      notifyRecursiveStale(!background && !silent ? warning : '');
    } else if (warning && !background && !silent) {
      toast(warning, { type: 'warning', tag: 'listing-warning' });
    }
    if (selected && state.selected === selected && (reloadSelected || invalidated.has(selected.path) ||
        selected.modified !== previous.modified || selected.size !== previous.size)) selectFile(selected);
    // Keep the body response even if a newer tree operation owns these children.
    if (!mode && node && node === treeNodes.get(result.path) && node.revision === treeRevision &&
        !node.children.hidden && !result.truncated && !result.skippedEntriesCount &&
        (preserve || result.truncated === false || directories.length)) {
      node.revision++; node.loading = null;
      reconcileTree(node, directories);
    }
    if (!preserve && !streamed) syncTree(result.path).catch(reportError);
    return true;
  } catch (error) {
    if (id !== state.loadId || rootId !== rootRequestId) return false;
    isLoading = false; listInFlight = false;
    settleActiveScan(); restoreReplacedListing();
    state.recursiveMode = displayedRecursiveMode;
    updateRecursiveToggle();
    // Leave the loading view: back to the previous listing, or to whatever the scan had shown.
    renderGrid();
    if (!silent) { reportError(error); $('#list-status').textContent = t("폴더를 열 수 없습니다."); }
    return false;
  } finally {
    if (id === state.loadId) flushDirectoryRefresh();
  }
}
function flushScanRender(scan) {
  if (activeScan !== scan || !isLoading || scan.id !== state.loadId) return;
  scan.renderFrame = 0; scan.renderTimer = 0;
  scan.lastRenderAt = performance.now();
  typeFilter.setItems(state.items);
  renderGrid();
}
function scheduleScanRender(scan) {
  if (scan.renderFrame || scan.renderTimer) return;
  const wait = 50 - (performance.now() - scan.lastRenderAt);
  if (wait > 0) {
    scan.renderTimer = setTimeout(() => {
      scan.renderTimer = 0;
      if (activeScan === scan && isLoading && scan.id === state.loadId) {
        scan.renderFrame = requestAnimationFrame(() => flushScanRender(scan));
      }
    }, Math.ceil(wait));
  } else {
    scan.renderFrame = requestAnimationFrame(() => flushScanRender(scan));
  }
}
window.addEventListener('viewer-list-progress', event => {
  const report = event.detail, scan = activeScan;
  if (!isLoading || !listInFlight || !scan || !report || report.listId !== scan.id || scan.id !== state.loadId) return;
  if (typeof report.recursive === 'boolean' && report.recursive !== scan.recursive) return;
  const fresh = Array.isArray(report.items) ? report.items : [];
  scan.dirs = Number(report.scannedDirs) || scan.dirs;
  scan.count = Number(report.totalCount) || scan.count + fresh.length;
  if (scan.progressive) {
    const incoming = fresh.filter(item => item?.path && !scan.seenPaths.has(item.path));
    if (incoming.length) {
      const firstPaint = !scan.started;
      if (firstPaint) {
        scan.started = true;
        scan.begin(report);
      }
      for (const item of incoming) {
        scan.seenPaths.add(item.path);
        state.items.push(item);
      }
      scan.count = Math.max(scan.count, state.items.length);
      // Paint the first non-empty chunk immediately; throttle subsequent bursts cleanly.
      if (firstPaint) flushScanRender(scan);
      else scheduleScanRender(scan);
    } else if (scan.showingLoading) {
      updateLoadingOverlay(scan);
    }
  }
  $('#list-status').textContent = scanProgressText(scan);
});
updateRecursiveToggle();
$('#recursive-toggle').addEventListener('click', () => setRecursiveMode(!state.recursiveMode));
function navigateHistory(from, to) {
  if (!from.length) return;
  const entry = from.at(-1), previous = locationEntry();
  const commit = () => { from.pop(); pushHistory(to, previous); };
  if (pathKey(entry.root) !== pathKey(state.root.path) || rootPending) {
    return openLocation(entry.root, { target: entry.path, forceRoot: true, historyCommit: commit });
  }
  return navigate(entry.path, false, commit);
}
function goBack() { return navigateHistory(state.history, state.future); }
function goForward() { return navigateHistory(state.future, state.history); }
$('#forward-button').addEventListener('click', goForward);
function goUp() {
  if (!state.current) return;
  const parent = parentDir(state.current);
  if (parent === state.current) return;
  if (pathKey(state.root.path) === pathKey(state.current)) openLocation(parent, { forceRoot: true });
  else navigate(parent);
}
window.addEventListener('mouseup', event => {
  if (event.button === 3 || event.button === 4) { event.preventDefault(); (event.button === 3 ? goBack : goForward)(); }
});
$('#back-button').addEventListener('click', goBack); $('#up-button').addEventListener('click', goUp);
$('#refresh-button').addEventListener('click', () => refresh());
function refresh(hard = false) {
  if (!state.current) return;
  const refreshScope = { folder: state.current, recursive: state.recursiveMode,
    selectedPath: state.selected?.path || null, preserveUnchanged: hard !== true };
  return navigate(state.current, false, null, { preserve: true, refreshScope });
}

function filteredItems() {
  const search = $('#search-input').value.trim(), sort = $('#sort-select').value;
  const query = search && search.toLocaleLowerCase(locale);
  const filtering = typeFilter.getSelected().length > 0;
  // Both list modes already use the locale-aware numeric name order.
  if (!query && !filtering && sort === 'name') return state.items;
  const items = state.items.filter(item => {
    if (query && !item.name.toLocaleLowerCase(locale).includes(query) && !item.relativeDir?.toLocaleLowerCase(locale).includes(query)) return false;
    return !filtering || typeFilter.matches(item);
  });
  if (sort === 'name') return items;
  return items.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || (sort === 'modified' ? b.modified - a.modified : b.size - a.size) || collator.compare(a.name, b.name) || collator.compare(a.relativeDir || '', b.relativeDir || ''));
}
const grid = $('#file-grid'), scroller = $('#grid-scroll');
let visibleItems = [], visibleFiles = [];
const virtualGrid = createVirtualGrid({ grid, scroller, makeCard,
  getPreview, renderThumbnail: (card, item, result) => renderPreview(card.querySelector('.thumb'), result, 'thumb', item),
  onRemove: card => {
    disposePreview(card.querySelector('.thumb'));
    if (selectedCard === card) selectedCard = null;
  },
});
const { cardsByPath, ensureCard, renderWindow } = virtualGrid;
const dateFormat = new Intl.DateTimeFormat(locale);
function updateLoadingOverlay(scan) {
  if (!scan) return;
  $('#grid-loading-title').textContent = !scan.recursive
    ? t('폴더를 불러오는 중…')
    : scan.unsupported ? t('하위 폴더에서 미지원 파일을 찾는 중…') : t('하위 폴더를 살펴보는 중…');
  $('#grid-loading-detail').textContent = scan.count || scan.dirs
    ? scanProgressText(scan)
    : t('파일이 많으면 시간이 걸릴 수 있습니다. 찾는 대로 바로 표시합니다.');
}
function renderGrid({ invalidated } = {}) {
  const scrollTop = scroller.scrollTop;
  const items = visibleItems = state.current ? filteredItems() : [];
  const scan = isLoading ? activeScan : null;
  const scanning = Boolean(scan?.progressive);
  typeFilter.setMode(scanning && scan.recursive ? { recursive: true, unsupportedMode: scan.unsupported }
    : { recursive: displayedRecursiveMode, unsupportedMode: displayedUnsupportedMode });
  virtualGrid.reset(items, (scanning && scan.recursive) || displayedRecursiveMode, invalidated);
  visibleFiles = items.filter(item => !item.isDirectory);
  const showLoading = Boolean((state.current || state.root) && scan?.showingLoading && !scan.started && items.length === 0);
  $('#grid-loading').hidden = !showLoading;
  if (showLoading) updateLoadingOverlay(scan);
  syncContextStrip();
  if (!state.current) {
    $('#empty-state').hidden = true; grid.style.paddingBlock = '0px'; return;
  }
  if (state.selected && !items.some(item => item.path === state.selected.path)) resetSelection();
  updatePreviewNavigation();
  if (!isLoading) {
    const status = $('#list-status');
    delete status.dataset.state;
    const total = items.length !== state.items.length ? t(" / 전체 {0}개", state.items.length) : '';
    if (displayedRecursiveMode) {
      const suffix = total + (!state.truncated ? '' : state.limitReason === 'interrupted' ? t(" · 일부만 표시") : t(" · 표시 한도 도달"));
      if (state.truncated || state.skippedDirsCount) status.dataset.state = 'warning';
      status.textContent = displayedUnsupportedMode ? t("하위 미지원 파일 {0}개{1}", items.length, suffix) : t("하위 지원 파일 {0}개{1}", items.length, suffix);
    } else {
      const parts = [t("{0}개 항목{1}", items.length, total)];
      if (state.truncated) parts.push(t('최대 50,000개까지만 표시'));
      if (state.skippedEntriesCount) parts.push(t('읽지 못한 항목 {0}개 제외', state.skippedEntriesCount));
      if (parts.length > 1) status.dataset.state = 'warning';
      status.textContent = parts.join(' · ');
    }
  }
  $('#empty-state').hidden = items.length !== 0 || scanning;
  if (!items.length && !scanning) renderEmpty();
  scroller.scrollTop = scrollTop;
}
function renderEmpty() {
  const actions = $('#empty-actions'), title = $('#empty-state h2'), note = $('#empty-state p');
  actions.replaceChildren(); note.textContent = '';
  function action(label, run) { const button = el('button', 'secondary-button', label); button.onclick = run; actions.append(button); }
  const search = $('#search-input');
  if (displayedRecursiveMode && !state.items.length && (state.truncated || state.skippedDirsCount)) {
    title.textContent = t('탐색 한도 또는 접근 불가 폴더로 일부를 확인하지 못했습니다 (확인된 범위 0개)');
    action(t('새로고침'), () => refresh());
  } else if (search.value.trim()) {
    title.textContent = t('검색 결과가 없습니다');
    action(t('검색어 지우기'), () => { search.value = ''; renderGrid(); search.focus(); });
    if (!displayedRecursiveMode) action(t('하위 폴더까지 찾기'), () => setRecursiveMode(true));
  } else if (state.items.length && typeFilter.getSelected().length) {
    title.textContent = t('선택한 형식 필터 때문에 파일 {0}개가 숨겨져 있습니다', state.items.length);
    action(t('필터 해제'), () => typeFilter.clear());
  } else if (displayedRecursiveMode && displayedUnsupportedMode) {
    title.textContent = t('하위 폴더에 미지원 파일이 없습니다');
    note.textContent = t('이 폴더 아래의 파일은 모두 미리 볼 수 있습니다.');
    action(t('필터 해제'), () => typeFilter.clear());
    action(t('새로고침'), () => refresh());
  } else {
    title.textContent = displayedRecursiveMode ? t('하위 폴더에 미리보기 지원 파일이 없습니다') : t('폴더가 비어 있습니다');
    note.textContent = displayedRecursiveMode ? t('다른 폴더를 선택하거나 하위 파일 모두 보기를 꺼 보세요.') : t('파일을 추가한 뒤 새로고침을 눌러 주세요.');
    action(t('새로고침'), () => refresh());
  }
}
function makeCard(item, index) {
  const isSelected = state.selected?.path === item.path;
  const card = el('button', `file-card${item.isDirectory ? ' folder-card' : ''}${isSelected ? ' selected' : ''}`);
  card.dataset.path = item.path; card.dataset.index = String(index);
  card.title = item.relativeDir ? `${item.relativeDir}/${item.name}` : item.name;
  card.setAttribute('aria-label', `${item.isDirectory ? t("폴더") : t("파일")} ${item.name}`); card.setAttribute('aria-pressed', String(isSelected));
  if (isSelected) selectedCard = card;
  const thumb = el('div', 'thumb');
  if (item.isDirectory) { const art = el('span', 'folder-art'); art.append(icon('folder')); thumb.append(art); }
  else if (item.supported) thumb.append(el('span', 'loading-thumb'));
  else thumb.append(missingThumb(item.ext, t("지원하지 않는 형식")));
  const info = el('div', 'card-info'); info.append(el('span', 'card-name', item.name));
  if (item.relativeDir) {
    const subpath = el('span', 'card-subpath', item.relativeDir);
    subpath.title = item.relativeDir;
    info.append(subpath);
  }
  const meta = el('div', 'card-meta'); meta.append(el('span', badgeClass(item), item.isDirectory ? t("폴더") : badgeLabel(item)), el('span', '', item.isDirectory ? dateFormat.format(new Date(item.modified || 0)) : sizeText(item.size))); info.append(meta);
  card.append(thumb, info); return card;
}
for (const type of ['click', 'dblclick', 'contextmenu']) grid.addEventListener(type, event => {
  const card = event.target.closest('.file-card'), item = card && visibleItems[Number(card.dataset.index)];
  if (!item) return;
  if (type === 'contextmenu') {
    if (item.isDirectory) showFolderContext(event, item);
    else { if (state.selected?.path !== item.path) selectFile(item, card); showFileContext(event, item); }
  } else if (item.isDirectory) {
    const sameSpot = event.detail > 0 && performance.now() - lastFolderClick.time < 350
      && Math.hypot(event.clientX - lastFolderClick.x, event.clientY - lastFolderClick.y) < 16;
    if (type === 'click' && event.detail <= 1 && !sameSpot) {
      if (event.detail > 0) lastFolderClick = { time: performance.now(), x: event.clientX, y: event.clientY };
      navigate(item.path);
    }
  } else if (type === 'dblclick') expandItem(item, true);
  else if (event.detail < 2) {
    selectFile(item, card);
    if (panelCollapsed && !collapseHintShown) {
      collapseHintShown = true;
      toast(t('미리보기 패널이 접혀 있습니다'), { action: { label: t('펼치기'), run: () => setPanelCollapsed(false) } });
    }
  }
});
function isLive2d(item) { return !item.isDirectory && item.name.toLowerCase().endsWith('.model3.json'); }
function badgeClass(item) { return 'type-badge ' + item.ext + (isLive2d(item) ? ' model3' : ''); }
function badgeLabel(item) { return isLive2d(item) ? 'LIVE2D' : item.ext.toUpperCase() || t("파일"); }
function missingThumb(ext, label = t("미리보기 없음")) { const box = el('div', 'missing-thumb'); box.append(icon('file'), el('strong', '', ext.toUpperCase() || 'FILE'), el('small', '', label)); return box; }
// Object URLs belong to mounted surfaces. Cache entries hold only the Blob.
const activeBlobUrls = new Map();
const thumbnailInfo = new WeakMap();
function disposePreview(container) {
  disposeCreatorPreview(container);
  const url = activeBlobUrls.get(container);
  if (url) { URL.revokeObjectURL(url); activeBlobUrls.delete(container); }
}
function clearPreviewCache() {
  for (const url of activeBlobUrls.values()) URL.revokeObjectURL(url);
  activeBlobUrls.clear();
  previewCache.clear(); previewPending.clear(); cacheSize = 0;
}

function evictPreviews(paths) {
  for (const [key, entry] of previewCache) {
    if (!paths.has(entry.item.path)) continue;
    cacheSize -= entry.size;
    previewCache.delete(key);
  }
  for (const [key, entry] of previewPending) {
    if (paths.has(entry.item.path)) previewPending.delete(key);
  }
}

function invalidatePreviewCache({ folder, recursive, selectedPath, preserveUnchanged }, result, invalidated, manual) {
  const { items, truncated, skippedEntriesCount, skippedDirsCount } = result;
  const partial = truncated || skippedEntriesCount || skippedDirsCount;
  const folderKey = pathKey(folder), prefix = folderKey + '/';
  const inScope = key => key.startsWith(prefix) && (recursive || !key.includes('/', prefix.length));
  const listing = new Map();
  const companions = new Set();
  const stem = key => key.slice(0, key.lastIndexOf('.'));
  const changed = (a, b) => !b || a.size !== b.size || a.modified !== b.modified;
  if (preserveUnchanged) {
    const previousImages = new Map();
    for (const old of state.items) {
      if (!old.isDirectory && /\.(png|jpe?g|webp)$/i.test(old.name)) previousImages.set(pathKey(old.path), old);
    }
    for (const item of items) {
      const key = pathKey(item.path);
      listing.set(key, item);
      if (item.isDirectory || !/\.(png|jpe?g|webp)$/i.test(item.name)) continue;
      if (changed(item, previousImages.get(key))) companions.add(stem(key));
      previousImages.delete(key);
    }
    for (const key of previousImages.keys()) companions.add(stem(key));
  }
  function dependencyChanged(dep, local) {
    const key = pathKey(typeof dep === 'string' ? dep : dep.path);
    if (key === folderKey) return true;
    if (!inScope(key)) return local && manual;
    if (!preserveUnchanged) return true;
    const item = listing.get(key);
    // Recursive scans omit unsupported files. Hidden entries never appear in a listing.
    if (!item && (partial || recursive || /^(?:\.|thumbs\.db$|desktop\.ini$)/i.test(key.slice(prefix.length)))) return true;
    return dep.missing ? Boolean(item) : changed(dep, item);
  }
  const needsRetry = value => value?.canceled || value?.kind === 'unavailable' || value?.thumbFailed ||
    value?.dependencies?.some(dep => dependencyChanged(dep, true));
  function check(item, value) {
    const key = pathKey(item.path);
    if (!inScope(key)) {
      if (value?.dependencies?.some(dep => dependencyChanged(dep, false))) invalidated.add(item.path);
      return;
    }
    if (!preserveUnchanged || item.path === selectedPath || changed(item, listing.get(key)) || needsRetry(value) ||
        (companions.size && companions.has(item.ext ? stem(key) : key))) invalidated.add(item.path);
  }
  if (selectedPath) invalidated.add(selectedPath);
  for (const { item, value } of previewCache.values()) check(item, value);
  for (const entry of previewPending.values()) {
    if (!inScope(pathKey(entry.item.path))) continue;
    check(entry.item);
    entry.needsRetry = needsRetry;
  }
  // A mounted thumbnail can outlive the LRU entry, including an oversized or failed result.
  for (const card of cardsByPath.values()) {
    const item = visibleItems[Number(card.dataset.index)];
    if (item && !item.isDirectory) check(item, thumbnailInfo.get(card));
  }
  if (state.selected) check(state.selected, state.preview);
  evictPreviews(invalidated);
}
function estimatePreviewSize(value) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength;
  if (value instanceof Blob) return value.size;
  if (typeof value === 'string') return 16 + value.length * 2;
  if (!value || typeof value !== 'object') return 8;
  return Object.values(value).reduce((size, entry) => size + 8 + estimatePreviewSize(entry), 32);
}
function setPreviewCache(key, value, item) {
  const previous = previewCache.get(key);
  if (previous) {
    cacheSize -= previous.size; previewCache.delete(key);
  }
  const size = estimatePreviewSize(value);
  if (size > 64 * 1024 * 1024) return;
  previewCache.set(key, { item, value, size }); cacheSize += size;
  while ((previewCache.size > 100 || cacheSize > 64 * 1024 * 1024) && previewCache.size > 0) {
    const oldest = previewCache.keys().next().value;
    const evicted = previewCache.get(oldest);
    cacheSize -= evicted.size; previewCache.delete(oldest);
  }
}
async function prepareThumbnail(result) {
  if (result.kind === 'pdf') {
    const first = await renderPdf(result);
    return { ...first, isPdf: true, dependencies: result.dependencies };
  }
  if (result.kind !== 'model3d') return result;
  const { bytes, resources, meshData, ...thumbnail } = result;
  if (!thumbnail.thumbnailDataUrl) {
    try {
      const { renderModelThumbnail } = await import('./model3d-bundle.js');
      thumbnail.thumbDataUrl = await renderModelThumbnail(result);
    } catch { thumbnail.thumbDataUrl = null; }
    thumbnail.thumbFailed = !thumbnail.thumbDataUrl;
  }
  return thumbnail;
}
function loadPreview(key, item, method, options) {
  const entry = { item, method };
  const current = () => previewPending.get(key) === entry;
  async function request() {
    // Keep the original waiters together and retry only after the old IPC has settled.
    do {
      entry.needsRetry = null;
      const raw = await api(method, item.path, ...(options ? [options] : []));
      if (!current()) break;
      if (entry.needsRetry?.(raw)) continue;
      const thumbnail = await prepareThumbnail(raw);
      if (!current()) break;
      if (entry.needsRetry?.(thumbnail)) continue;
      if (!thumbnail.canceled) setPreviewCache(key, thumbnail, item);
      return thumbnail;
    } while (current());
    return { canceled: true, stale: true };
  }
  entry.promise = request().catch(error => {
    if (!current()) return { canceled: true, stale: true };
    throw error;
  }).finally(() => { if (current()) previewPending.delete(key); });
  previewPending.set(key, entry);
  return entry.promise;
}
function cachedPreview(key) {
  const cached = previewCache.get(key);
  if (cached) { previewCache.delete(key); previewCache.set(key, cached); }
  return cached?.value || previewPending.get(key)?.promise;
}
async function getPreview(item, { interactive = false, fullResolution = false, preferSheet = false, thumbnail = false, archiveEntryIndex } = {}) {
  if (fullResolution || preferSheet || archiveEntryIndex != null) {
    return api('preview', item.path, { interactive, fullResolution, preferSheet, ...(archiveEntryIndex != null ? { archiveEntryIndex } : {}) });
  }
  const key = `${item.path}:${item.modified}:${item.size}`, fullKey = 'full:' + key, thumbKey = 'thumb:' + key;
  const full = cachedPreview(fullKey);
  let result;
  if (full) result = await full;
  else {
    const thumb = cachedPreview(thumbKey);
    if (thumbnail) return thumb || loadPreview(thumbKey, item, 'preview', { thumbnail: true });
    if (thumb) result = await thumb;
    if (!result || (result.kind === 'image' && !result.animated && !result.fullResolution && !result.isPdf && !result.imageBlob)) {
      result = await (cachedPreview(fullKey) || loadPreview(fullKey, item, 'preview', { interactive }));
    }
  }
  if (interactive && (result.kind === 'model3d' || (result.kind === 'audio' && !window.__TAURI__ && !result.audioDataUrl))) {
    return api('preview', item.path, { interactive: true });
  }
  return result;
}
let selectedPdf = null;
async function loadPdfJs() {
  pdfModule ||= import('../../engines/pdfjs/build/pdf.mjs');
  const pdf = await pdfModule;
  pdf.GlobalWorkerOptions.workerSrc = new URL('../../engines/pdfjs/build/pdf.worker.mjs', import.meta.url).href;
  return pdf;
}
function openPdfTask(pdf, raw) {
  const base = new URL('../../engines/pdfjs/', import.meta.url).href;
  // The IPC buffer belongs to this read. PDF.js can transfer it directly to its worker.
  const data = raw.bytes instanceof Uint8Array ? raw.bytes : new Uint8Array(raw.bytes);
  return pdf.getDocument({ data, isEvalSupported: false, useSystemFonts: true, cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', stopAtErrors: true });
}
// The open document of the selected PDF (shared with page rendering) for thumbnails and outline.
async function selectedPdfDocument(session = selectedPdf) {
  if (!session || session.closed) throw new Error(t('미리보기 없음'));
  if (!session.task) {
    const raw = await selectedPdfSource(session), pdf = await loadPdfJs();
    if (session.closed) throw new Error(t('미리보기 없음'));
    session.task ||= openPdfTask(pdf, raw);
  }
  try { return await session.task.promise; }
  catch (error) {
    if (!session.closed) {
      session.closed = true;
      if (session === selectedPdf) selectedPdf = {};
      await session.task.destroy().catch(() => {});
    }
    throw error;
  }
}
async function pdfThumbnail(pageNumber, width = 168) {
  const doc = await selectedPdfDocument();
  const page = await doc.getPage(pageNumber), canvas = document.createElement('canvas');
  try {
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2, width * Math.min(2, devicePixelRatio || 1) / base.width) });
    canvas.width = Math.max(1, Math.ceil(viewport.width)); canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .82));
    if (!blob) throw new Error(t('미리보기 없음'));
    return { url: URL.createObjectURL(blob), ratio: base.width / base.height };
  } finally { page.cleanup?.(); canvas.width = canvas.height = 0; }
}
async function pdfOutline() {
  const doc = await selectedPdfDocument(), outline = await doc.getOutline(), items = [];
  async function walk(nodes, level) {
    for (const node of nodes || []) {
      if (items.length >= 500) return;
      let page = null;
      try {
        const dest = typeof node.dest === 'string' ? await doc.getDestination(node.dest) : node.dest;
        if (Array.isArray(dest) && dest[0] !== undefined && dest[0] !== null) page = (typeof dest[0] === 'object' ? await doc.getPageIndex(dest[0]) : Number(dest[0])) + 1;
      } catch {}
      items.push({ title: String(node.title || '').trim(), level, page: Number.isInteger(page) && page > 0 ? page : null });
      if (level < 3) await walk(node.items, level + 1);
    }
  }
  await walk(outline, 0);
  return items;
}
function dropPdf() {
  const session = selectedPdf; selectedPdf = null;
  if (session) { session.closed = true; session.task?.destroy().catch(() => {}); }
}
async function renderPdf(result, pageNumber = 1, session = null, maxDim = 1400) {
  let page, canvas, timeout;
  const archive = { archiveEntry: result.archiveEntry, archiveFormat: result.archiveFormat, archiveEntries: result.archiveEntries,
    archiveEntryIndex: result.archiveEntryIndex, archiveEntryCount: result.archiveEntryCount };
  const owner = session || {};
  try {
    const work = async () => {
      const pdf = await loadPdfJs();
      if (owner.closed) throw new Error(t('시간 초과'));
      owner.task ||= openPdfTask(pdf, result);
      const doc = await owner.task.promise;
      page = await doc.getPage(pageNumber);
      const original = page.getViewport({ scale: 1 });
      if (!original.width || !original.height || !Number.isFinite(original.width * original.height)) throw new Error(t("페이지 크기 오류"));
      const viewport = page.getViewport({ scale: Math.min(4, maxDim / Math.max(original.width, original.height)) });
      canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.ceil(viewport.width)); canvas.height = Math.max(1, Math.ceil(viewport.height));
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
      const pdfLabel = t('PDF · {0} / {1}페이지', pageNumber, doc.numPages);
      const source = result.archiveEntry
        ? t("{0} 압축 내부 · {1}{2}", result.archiveFormat || 'ZIP', result.archiveEntry, ` · ${pdfLabel}`)
        : pdfLabel;
      return { kind: 'image', dataUrl: canvas.toDataURL('image/png'), source, width: canvas.width, height: canvas.height,
        originalWidth: Math.max(canvas.width, Math.round(original.width * 2)), originalHeight: Math.max(canvas.height, Math.round(original.height * 2)),
        pageWidthPx: Math.round(original.width * 96 / 72), pageHeightPx: Math.round(original.height * 96 / 72),
        fullResolution: maxDim >= 2800, isPdf: true, pageNumber, pageCount: doc.numPages, ...archive, note: result.note };
    };
    return await Promise.race([work(), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(t("시간 초과"))), 20000); })]);
  } catch (error) {
    owner.closed = true;
    if (session && session === selectedPdf) selectedPdf = {};
    await owner.task?.destroy().catch(() => {});
    return { kind: 'unavailable', ...archive, reason: error.name === 'PasswordException' ? t("암호로 보호된 PDF입니다. 원본 프로그램에서 확인해 주세요.") : t("PDF 미리보기를 생성하지 못했습니다. {0}", error.message === t("시간 초과") ? t("처리 시간이 초과되었습니다.") : t("파일의 호환성이나 손상 여부를 확인해 주세요.")) };
  } finally {
    clearTimeout(timeout); page?.cleanup?.();
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    if (!session) { owner.closed = true; await owner.task?.destroy().catch(() => {}); }
  }
}
function recentValues() {
  const values = new Map();
  function set(key, value) {
    values.delete(key);
    values.set(key, value);
    if (values.size > 200) values.delete(values.keys().next().value);
  }
  return { set, get(key) {
    const value = values.get(key);
    if (values.has(key)) set(key, value);
    return value;
  } };
}
const sheetIndices = recentValues(), viewModes = recentValues();
let sheetCover = null, sheetResult = null, sheetRequest = null, selectionReady = null;
function makeSheet(result, thumbnail, path) {
  const box = el('div', 'sheet-preview'), tabs = el('div', 'sheet-tabs'), scroll = el('div', 'sheet-scroll'); box.append(tabs, scroll);
  if (!result.sheets.length) { box.append(el('p', 'muted', t("표시할 시트가 없습니다."))); return box; }
  function display(sheet, index) {
    if (!thumbnail) sheetIndices.set(path, index);
    tabs.querySelectorAll('button').forEach((button, i) => button.classList.toggle('active', i === index));
    const table = el('table'), head = el('thead'), header = el('tr'); header.append(el('th', '', result.rowHeading || ''));
    const count = sheet.columns?.length ?? Math.max(1, ...sheet.rows.map(row => row.length));
    for (let i = 0; i < count; i++) header.append(el('th', '', sheet.columns?.[i] ?? String.fromCharCode(65 + i)));
    box.classList.toggle('timesheet', Boolean(sheet.columns));
    head.append(header); table.append(head); const body = el('tbody');
    const visibleRows = thumbnail ? sheet.rows.slice(0, 16) : sheet.rows;
    visibleRows.forEach((row, index) => {
      const tr = el('tr'); tr.append(el('th', '', String(index + 1)));
      for (const cell of row) { const td = el('td', '', cell.text); if (cell.bold) td.style.fontWeight = '700'; if (cell.fill) td.style.backgroundColor = cell.fill; if (cell.color) td.style.color = cell.color; td.title = cell.text; tr.append(td); }
      body.append(tr);
    });
    table.append(body); scroll.replaceChildren(table);
  }
  result.sheets.forEach((sheet, index) => { const tab = el(thumbnail ? 'span' : 'button', '', sheet.name); if (!thumbnail) tab.addEventListener('click', () => display(sheet, index)); tabs.append(tab); });
  const index = thumbnail ? 0 : Math.min(sheetIndices.get(path) || 0, result.sheets.length - 1);
  display(result.sheets[index], index); return box;
}
function thumbnailBadge(result) {
  if (result.archiveEntry) {
    const extension = baseName(result.archiveEntry).split('.').at(-1).toUpperCase();
    return el('span', 'thumb-label archive-label' + (result.animated ? ' animated-label' : ''),
      `${result.archiveFormat} · ${extension}${result.animated ? ' ▶' : ''}`);
  }
  if (result.kind === 'font') return el('span', 'thumb-label font-label', t('폰트'));
  if (result.kind === 'audio') return el('span', 'thumb-label audio-label', t('오디오'));
  if (result.kind === 'asset') return el('span', 'thumb-label asset-label', assetLabel(result.subtype, t));
  if (result.kind === 'model3d') return el('span', 'thumb-label model3d-label', t('3D 모델'));
  if (result.kind === 'markdown') return el('span', 'thumb-label md-label', t('마크다운'));
  if (result.kind === 'html') return el('span', 'thumb-label html-label', t('HTML 화면'));
  if (result.animated) return el('span', 'thumb-label animated-label', t('● 애니메이션'));
  if (result.kind === 'sheet') return el('span', 'thumb-label', t('셀 내용'));
  if (result.kind === 'text') return el('span', 'thumb-label', t('텍스트'));
  if (result.source?.includes(t('같은 이름'))) return el('span', 'thumb-label', t('동일 이름 이미지'));
  if (result.source?.includes('PDF')) return el('span', 'thumb-label', t('첫 페이지'));
  return el('span', 'thumb-label generic-label', t('미리보기'));
}
function renderPreview(container, result, mode, item) {
  disposePreview(container);
  if (mode === 'thumb') {
    const { kind, thumbFailed, dependencies } = result;
    thumbnailInfo.set(container.parentElement, { kind, thumbFailed, dependencies });
  }
  container.replaceChildren(); container.dataset.previewKind = result.kind; container.dataset.animated = String(Boolean(result.animated));
  const streamUrl = window.__TAURI__ && mode !== 'thumb' && !result.archiveEntry ? 'http://avmedia.localhost/file?path=' + encodeURIComponent(item.path) : null;
  const richOptions = { t, initialMode: mode === 'thumb' ? 'rendered' : viewModes.get(item.path),
    onModeChange: value => { if (mode !== 'thumb') viewModes.set(item.path, value); },
    onLinkClick: href => toast(href, { action: { label: t('주소 복사'), run: () => api('copyText', href).catch(() => navigator.clipboard.writeText(href)) } }),
    onContextMenu: mode === 'thumb' ? undefined : event => state.selected && showFileContext(event, state.selected),
  };
  const documentPreview = ['text', 'sheet', 'markdown', 'html'].includes(result.kind);
  const creatorHint = mode === 'thumb' ? '' : ({
    font: t('입력한 문구를 다섯 크기로 비교하세요.'),
    audio: t('재생 컨트롤로 오디오를 듣거나 위치를 이동하세요.'),
    asset: t('갤러리에서 이미지를 선택하고 아래 목록을 확인하세요.'),
    model3d: t('드래그 회전 · 휠 확대 · 우클릭 이동'),
  })[result.kind];
  const hintText = result.kind === 'audio' && !result.audioDataUrl && !streamUrl ? t('파형과 오디오 정보를 확인하세요.') : creatorHint;
  if (mode === 'detail') $('.detail-hint').textContent = hintText || (documentPreview ? t("휠로 내용 스크롤 · 상단 확대 버튼으로 크게 보기") : t("이미지 클릭으로 확대 · Shift+휠로 파일 이동"));
  if (mode === 'modal') {
    const hint = $('#modal-hint');
    if (hintText) hint.textContent = hintText;
    else if (result.kind === 'html') {
      hint.textContent = t("휠로 스크롤 · 소스 보기에서 선택·복사 · 양쪽 화살표로 파일 이동");
    } else if (documentPreview) {
      hint.textContent = t('내용 선택·복사 · 휠로 내용 스크롤 · 우클릭으로 관리 메뉴 열기');
    } else if (result.isPdf) {
      hint.textContent = t('휠·PageDown으로 읽기 · 쪽 끝에서 한 번 더 내리면 다음 쪽 · Ctrl+휠로 확대 · T 쪽·목차');
    } else {
      hint.textContent = t('클릭으로 맞춤 / 100% 전환 · 휠로 확대 · Shift+휠로 파일 이동');
    }
  }
  if (result.kind === 'image') {
    const image = el('img');
    if (result.imageBlob) {
      const url = URL.createObjectURL(result.imageBlob);
      activeBlobUrls.set(container, url);
      image.src = url;
    } else {
      if (result.thumbUrl) image.crossOrigin = 'anonymous';
      image.src = result.thumbUrl || result.dataUrl;
    }
    if (result.thumbUrl && !result.imageBlob && !result._thumbUrlRetried) {
      image.addEventListener('error', () => {
        if (!image.isConnected || image.parentNode !== container) return;
        if (mode !== 'thumb' && state.selected?.path !== item.path) return;
        for (const [key, entry] of previewCache) {
          if (entry.value?.thumbUrl !== result.thumbUrl) continue;
          cacheSize -= entry.size;
          previewCache.delete(key);
        }
        const opts = mode === 'thumb'
          ? { thumbnail: true }
          : {
              interactive: true,
              fullResolution: Boolean(result.fullResolution),
              ...(result.archiveEntryIndex != null ? { archiveEntryIndex: result.archiveEntryIndex } : {}),
            };
        getPreview(item, opts).then(fresh => {
          if (!fresh || fresh.canceled || fresh.kind !== 'image') return;
          if (!image.isConnected || image.parentNode !== container) return;
          if (mode !== 'thumb' && state.selected?.path !== item.path) return;
          if (mode !== 'thumb' && state.preview === result) state.preview = fresh;
          renderPreview(container, { ...fresh, _thumbUrlRetried: true }, mode, item);
          if (mode === 'modal') applyZoom();
        }).catch(() => {});
      }, { once: true });
    }
    image.alt = t("{0} 미리보기", item.name); image.draggable = false; container.append(image);
  }
  else if (result.kind === 'font') renderFontPreview(container, result, mode, { t });
  else if (result.kind === 'audio') renderAudioPreview(container, result, mode, { t, streamUrl });
  else if (result.kind === 'asset') renderAssetPreview(container, result, mode, { t, onOpenChapter: result.archiveEntry ? null : href => api('epubChapter', item.path, href) });
  else if (result.kind === 'model3d') renderModel3dPreview(container, result, mode, { t });
  else if (result.kind === 'markdown') renderMarkdownPreview(container, result, mode, richOptions);
  else if (result.kind === 'html') renderHtmlPreview(container, result, mode, richOptions);
  else if (result.kind === 'sheet') container.append(makeSheet(result, mode === 'thumb', item.path));
  else if (result.kind === 'text') container.append(el('pre', `text-preview${result.encoding ? ' plain-text' : ''}`, result.empty ? t("비어 있는 텍스트 파일입니다.") : mode === 'thumb' ? result.text.slice(0, 2000) : result.text));
  else if (mode === 'thumb') container.append(missingThumb(item.ext));
  else {
    const info = el('div', 'unavailable-detail'), open = el('button', 'secondary-button', t('기본 프로그램으로 열기'));
    open.onclick = () => openDefault(item).catch(reportError);
    info.append(icon('file'), el('h3', '', t('미리보기를 찾을 수 없습니다')), el('p', '', result.reason), open); container.append(info);
    if (mode === 'detail' && (result.canceled || /timed?[_ -]?out|cancel|abort|시간.*초과|취소|超时|取消|タイムアウト|キャンセル/i.test(result.reason))) {
      const retry = el('button', 'secondary-button', t('다시 시도'));
      retry.onclick = () => regeneratePreview(item).catch(reportError);
      info.append(retry);
    }
  }
  if (result.kind === 'image' && streamUrl && VIDEO_EXTS.has(item.ext)) {
    const play = el('button', 'video-play-overlay secondary-button', t('영상 재생'));
    play.onclick = () => {
      const video = el('video'); video.controls = true; video.autoplay = true;
      const poster = container.querySelector(':scope > img');
      video.addEventListener('error', () => {
        if (video.parentNode !== container) return;
        const message = t('이 영상 코덱은 내장 플레이어에서 재생할 수 없습니다. 기본 프로그램으로 열어 보세요.');
        const info = el('div', 'unavailable-detail'), open = el('button', 'secondary-button', t('기본 프로그램으로 열기'));
        open.onclick = () => openDefault(item).catch(reportError);
        info.append(el('p', '', message), open);
        container.replaceChildren(...(poster ? [poster] : []), info); toast(message);
      }, { once: true });
      video.src = streamUrl;
      video.style.maxWidth = video.style.maxHeight = '100%'; container.replaceChildren(video);
      if (mode === 'modal') $('#modal-zoom-controls').hidden = true;
    };
    container.append(play);
  }
  if (mode === 'thumb' && result.kind !== 'unavailable') {
    const badge = thumbnailBadge(result);
    badge.title = result.archiveEntry || badge.textContent;
    container.append(badge);
  }
}
function selectFile(item, card = cardsByPath.get(item.path)) {
  selectionReady = loadSelectedFile(item, card);
  return selectionReady;
}
async function loadSelectedFile(item, card) {
  sheetCover = sheetResult = sheetRequest = archiveRequest = null;
  dropPdf(); resetZoom(); state.selected = item; state.preview = null; updateFormatControls(); const id = ++state.detailId;
  if (selectedCard && selectedCard !== card) { selectedCard.classList.remove('selected'); selectedCard.setAttribute('aria-pressed', 'false'); }
  if (card) { card.classList.add('selected'); card.setAttribute('aria-pressed', 'true'); }
  selectedCard = card || null;
  $('#inspector-empty').hidden = true; $('#file-detail').hidden = false;
  $('#detail-name').textContent = item.name;
  $('#detail-type').className = badgeClass(item); $('#detail-type').textContent = badgeLabel(item);
  $('#detail-size').textContent = sizeText(item.size);
  $('#detail-date').textContent = new Date(item.modified).toLocaleString(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  $('#detail-path').textContent = item.path;
  $('#preview-source').textContent = t("미리보기를 불러오는 중…"); $('#expand-preview').disabled = true;
  disposePreview($('#detail-preview'));
  $('#detail-preview').replaceChildren(el('span', 'loading-thumb')); $('#detail-preview').dataset.previewKind = 'loading';
  updatePreviewNavigation();
  if ($('#preview-dialog').open) renderExpanded();
  try {
    let result = item.supported ? await getPreview(item, { interactive: true }) : { kind: 'unavailable', reason: t("이 형식은 내용 미리보기를 지원하지 않습니다. 탐색기에서 원본 파일을 확인해 주세요.") };
    if (id !== state.detailId || result.stale) return;
    const savedIndex = archiveIndices.get(item.path);
    if (savedIndex > 0 && savedIndex < archivePageLimit(result) && savedIndex !== result.archiveEntryIndex) {
      result = await api('archiveEntry', item.path, savedIndex);
      if (id !== state.detailId) return;
    }
    if (result.isPdf) selectedPdf = {};
    if (result.kind === 'pdf') {
      selectedPdf = {}; result = await renderPdf(result, 1, selectedPdf);
      if (id !== state.detailId) return;
    }
    state.preview = result; renderDetail();
    if ($('#preview-dialog').open) renderExpanded();
  } catch (error) {
    if (id === state.detailId) {
      state.preview = { kind: 'unavailable', reason: error.message };
      renderPreview($('#detail-preview'), state.preview, 'detail', item); $('#preview-source').textContent = t("미리보기 정보 없음");
      if ($('#preview-dialog').open) renderExpanded();
    }
  }
}
function renderDetail() {
  const result = state.preview;
  renderPreview($('#detail-preview'), result, 'detail', state.selected);
  $('#preview-source').textContent = [result.source || t('미리보기 정보 없음'), result.note].filter(Boolean).join(' · ');
  $('#expand-preview').disabled = result.kind === 'unavailable';
  setCreatorPreviewPaused($('#detail-preview'), panelCollapsed || $('#preview-dialog').open);
  updateFormatControls();
}
const archiveIndices = recentValues();
let archiveRequest = null;
function archivePageLimit(result) {
  return Math.min(result?.archiveEntryCount || 0, result?.archiveEntries?.length ?? 500, 500);
}
async function changeArchivePage(delta) {
  const item = state.selected, current = state.preview, id = state.detailId;
  const index = current?.archiveEntryIndex + delta;
  if (!item || archiveRequest || sheetRequest || selectedPdf?.busy || !Number.isInteger(index) || index < 0 || index >= archivePageLimit(current)) return;
  const request = archiveRequest = api('archiveEntry', item.path, index);
  updateFormatControls();
  try {
    let result = await request;
    if (id !== state.detailId) return;
    if (result.kind === 'unavailable' && !(result.archiveEntryCount > 1)) throw new Error(result.reason);
    dropPdf(); resetZoom(); sheetCover = sheetResult = sheetRequest = null;
    if (result.kind === 'pdf') {
      selectedPdf = {}; result = await renderPdf(result, 1, selectedPdf);
      if (id !== state.detailId) return;
    }
    archiveIndices.set(item.path, index); state.preview = result; renderDetail();
    if ($('#preview-dialog').open) renderExpanded();
  } catch (error) { if (id === state.detailId) reportError(error); }
  finally { if (archiveRequest === request) { archiveRequest = null; updateFormatControls(); } }
}
const archiveControls = [...document.querySelectorAll('#archive-page-controls, #modal-archive-controls')];
for (const controls of archiveControls) {
  controls.querySelector('.archive-prev').onclick = () => changeArchivePage(-1);
  controls.querySelector('.archive-next').onclick = () => changeArchivePage(1);
}
function updateFormatControls() {
  const result = state.preview;
  for (const controls of archiveControls) {
    controls.hidden = !(result?.archiveEntryCount > 1);
    if (controls.hidden) continue;
    const index = result.archiveEntryIndex;
    controls.querySelector('.archive-page-counter').textContent = (index + 1) + ' / ' + result.archiveEntryCount;
    const busy = Boolean(archiveRequest || sheetRequest || selectedPdf?.busy);
    controls.querySelector('.archive-prev').disabled = busy || index <= 0;
    controls.querySelector('.archive-next').disabled = busy || index + 1 >= archivePageLimit(result);
  }
  for (const [id, toggle] of [['#pdf-page-controls', '#detail-sheet-toggle'], ['#modal-pdf-controls', '#modal-sheet-toggle']]) {
    const controls = $(id); controls.hidden = !result?.pageCount;
    if (result?.pageCount) {
      controls.querySelector('.pdf-page-counter').textContent = result.pageNumber + ' / ' + result.pageCount;
      controls.querySelector('.pdf-prev').disabled = result.pageNumber <= 1 || selectedPdf?.busy || Boolean(archiveRequest);
      controls.querySelector('.pdf-next').disabled = result.pageNumber >= result.pageCount || selectedPdf?.busy || Boolean(archiveRequest);
    }
    $(toggle).hidden = !result?.hasSheets && !sheetCover;
    $(toggle).disabled = Boolean(sheetRequest || archiveRequest);
    $(toggle).setAttribute('aria-pressed', String(Boolean(sheetResult && result === sheetResult)));
  }
}
async function selectedPdfSource(session) {
  if (session.closed) throw new Error(t('미리보기 없음'));
  // Once opened, page turns and zoom need only the metadata and the live document.
  if (session.task) return state.preview;
  const item = state.selected, index = state.preview.archiveEntryIndex;
  session.read ||= Number.isInteger(index) ? api('archiveEntry', item.path, index) : api('preview', item.path, { interactive: true });
  try {
    const raw = await session.read;
    if (raw.kind !== 'pdf') throw new Error(raw.reason || t('미리보기를 읽는 중 파일이 변경되었습니다. 다시 시도해 주세요.'));
    return raw;
  } finally { session.read = null; }
}
async function changePdfPage(delta, edge = 'top') {
  const session = selectedPdf;
  if (!session || session.busy) return;
  const previous = state.preview, page = previous.pageNumber + delta;
  if (!delta || page < 1 || page > state.preview.pageCount) return;
  session.busy = true; updateFormatControls();
  try {
    const raw = await selectedPdfSource(session);
    if (session !== selectedPdf) return;
    const result = await renderPdf(raw, page, session);
    if (session !== selectedPdf) {
      if (result.kind === 'unavailable' && state.preview === previous) reportError(result.reason);
      return;
    }
    state.preview = result; renderDetail(); resetZoom({ keepScale: true, edge });
    if ($('#preview-dialog').open) renderExpanded();
  } catch (error) { if (session === selectedPdf) reportError(error); }
  finally { session.busy = false; updateFormatControls(); }
}
for (const id of ['#pdf-page-controls', '#modal-pdf-controls']) {
  $(id).querySelector('.pdf-prev').onclick = () => changePdfPage(-1);
  $(id).querySelector('.pdf-next').onclick = () => changePdfPage(1);
}
async function showSheets() {
  const id = state.detailId;
  if (sheetRequest || !state.selected) return;
  try {
    if (!sheetResult) {
      sheetRequest = getPreview(state.selected, { interactive: true, preferSheet: true, archiveEntryIndex: state.preview?.archiveEntryIndex });
      updateFormatControls();
      const result = await sheetRequest;
      if (id !== state.detailId) return;
      if (result.kind !== 'sheet') { reportError(result.reason || t('표시할 시트가 없습니다.')); return; }
      sheetCover = state.preview; sheetResult = result;
    }
    state.preview = state.preview === sheetResult ? sheetCover : sheetResult;
    resetZoom(); renderDetail();
    if ($('#preview-dialog').open) renderExpanded();
  } catch (error) { if (id === state.detailId) reportError(error); }
  finally { if (id === state.detailId) { sheetRequest = null; updateFormatControls(); } }
}
$('#detail-sheet-toggle').onclick = $('#modal-sheet-toggle').onclick = showSheets;
let executableExtensions;
async function openDefault(item) {
  const filename = baseName(item.path);
  if (!executableExtensions.has(filename.replace(/[. ]+$/, '').split('.').at(-1).toLowerCase())) {
    try { return await api('openDefault', item.path); }
    catch (error) { if (error.code !== 'EXECUTABLE_CONFIRM_REQUIRED') throw error; }
  }
  const dialog = $('#exec-confirm-dialog');
  if (!dialog || dialog.open) return;
  $('#exec-confirm-filename').textContent = filename;
  $('#exec-confirm-cancel').onclick = () => dialog.close();
  $('#exec-confirm-proceed').onclick = () => {
    dialog.close();
    api('openDefault', item.path, { confirmedExecutable: true }).catch(reportError);
  };
  dialog.showModal(); $('#exec-confirm-cancel').focus();
}
$('#open-default-button').onclick = $('#modal-open-default').onclick = () => state.selected && openDefault(state.selected).catch(reportError);
function previewFiles() { return visibleFiles; }
function updatePreviewNavigation() {
  const files = previewFiles(), index = files.findIndex(item => item.path === state.selected?.path);
  for (const prefix of ['detail', 'modal']) {
    $(`#${prefix}-previous`).disabled = index <= 0;
    $(`#${prefix}-next`).disabled = index < 0 || index >= files.length - 1;
    $(`#${prefix}-counter`).textContent = index < 0 ? '—' : `${index + 1} / ${files.length}`;
  }
}
function navigatePreview(step) {
  const files = previewFiles(), index = files.findIndex(item => item.path === state.selected?.path);
  if (index < 0 || !files[index + step]) return;
  const item = files[index + step];
  const card = ensureCard(item);
  selectFile(item, card);
  if (!$('#preview-dialog').open) {
    if (document.activeElement?.classList.contains('file-card')) card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'nearest' });
  }
}
const modalZoom = createModalZoom({ getResult: () => state.preview, reportError, loadFull: async () => {
  const result = state.preview, session = selectedPdf;
  if (result.isPdf && session) {
    const raw = await selectedPdfSource(session);
    return renderPdf(raw, result.pageNumber, session, 3200);
  }
  const full = await getPreview(state.selected, { fullResolution: true, archiveEntryIndex: result.archiveEntryIndex });
  return full?.thumbUrl && !full.dataUrl ? { ...full, dataUrl: full.thumbUrl } : full;
}, onEdge: direction => {
  const result = state.preview;
  if (!result?.isPdf || !selectedPdf || selectedPdf.busy) return false;
  const page = result.pageNumber + direction;
  if (page < 1 || page > result.pageCount) return false;
  changePdfPage(direction, direction > 0 ? 'top' : 'bottom'); return true;
} });
const { resetZoom, applyZoom } = modalZoom;
const largeView = createLargeView({ pdf: {
  info: () => state.preview?.isPdf ? { pageNumber: state.preview.pageNumber, pageCount: state.preview.pageCount } : null,
  thumbnail: page => pdfThumbnail(page), outline: () => pdfOutline(),
  go: page => { if (state.preview?.isPdf && page !== state.preview.pageNumber) changePdfPage(page - state.preview.pageNumber); },
} });
let expandedKey = null;
function renderExpanded() {
  const item = state.selected, result = state.preview;
  if ($('#modal-open-default')) $('#modal-open-default').disabled = !item;
  if (!item) return;
  $('#modal-title').textContent = item.name; $('#modal-title').title = item.name;
  $('#modal-type').className = 'modal-type ' + badgeClass(item);
  $('#modal-type').textContent = badgeLabel(item);
  $('#modal-meta').textContent = [sizeText(item.size), result?.width && result?.height && !result.isPdf ? `${(result.originalWidth || result.width).toLocaleString(locale)} × ${(result.originalHeight || result.height).toLocaleString(locale)}` : '', result?.animated ? t("애니메이션") : ''].filter(Boolean).join(' · ');
  $('#modal-zoom-controls').hidden = result?.kind !== 'image';
  const surface = $('#modal-preview');
  surface.style.overflow = result?.kind === 'image' ? 'hidden' : '';
  surface.style.justifyContent = surface.style.alignItems = result?.kind === 'image' ? 'center' : '';
  if (result) { renderPreview($('#modal-preview'), modalZoom.original || result, 'modal', item); applyZoom(); }
  else { disposePreview($('#modal-preview')); $('#modal-preview').replaceChildren(el('span', 'loading-thumb')); $('#modal-preview').dataset.previewKind = 'loading'; }
  $('#modal-preview').scrollTop = 0;
  $('#modal-source').textContent = result ? [result.source, result.note].filter(Boolean).join(' · ') : t("미리보기를 불러오는 중…");
  $('#modal-source').title = $('#modal-source').textContent;
  updatePreviewNavigation();
  const key = item.path + '|' + (result?.archiveEntryIndex ?? '');
  largeView.update(result, { key, fileChanged: key !== expandedKey }); expandedKey = key;
}
async function expandItem(item, explainUnavailable = false) {
  if (!item || item.isDirectory) return;
  const loading = state.selected?.path === item.path ? selectionReady : selectFile(item, ensureCard(item));
  const id = state.detailId; await loading;
  if (id !== state.detailId || state.selected?.path !== item.path) return;
  if (explainUnavailable && (!item.supported || state.preview?.kind === 'unavailable')) {
    if (panelCollapsed) setPanelCollapsed(false);
    $('#open-default-button').focus();
    toast(t("미리보기를 지원하지 않는 파일입니다. '기본 프로그램으로 열기' 버튼으로 열 수 있습니다."));
    return;
  }
  showExpanded();
}
function showExpanded() {
  if (!state.selected || !state.preview || state.preview.kind === 'unavailable') return;
  $('#detail-preview audio, #detail-preview video')?.pause();
  setCreatorPreviewPaused($('#detail-preview'), true); resetZoom();
  if (!$('#preview-dialog').open) { $('#preview-dialog').showModal(); expandedKey = null; largeView.opened(); }
  renderExpanded();
}
$('#expand-preview').addEventListener('click', showExpanded);
$('#close-preview').addEventListener('click', () => $('#preview-dialog').close());
$('#preview-dialog').addEventListener('close', () => {
  if ($('#preview-dialog').open) return;
  resetZoom(); disposePreview($('#modal-preview')); largeView.closed(); expandedKey = null;
  $('#modal-preview').replaceChildren();
  if (['sheet', 'markdown', 'html'].includes(state.preview?.kind)) renderDetail();
  setCreatorPreviewPaused($('#detail-preview'), panelCollapsed);
  const card = state.selected ? cardsByPath.get(state.selected.path) : null;
  card?.focus({ preventScroll: true }); card?.scrollIntoView({ block: 'nearest' });
});
for (const prefix of ['detail', 'modal']) {
  $(`#${prefix}-previous`).addEventListener('click', () => navigatePreview(-1));
  $(`#${prefix}-next`).addEventListener('click', () => navigatePreview(1));
}
function previewControl(target) { return target.closest('button, a, input, select, textarea, audio, video, .model3d-stage, .sheet-preview, .text-preview, .rich-preview-wrap'); }
$('#detail-preview').addEventListener('click', event => { if (!previewControl(event.target)) showExpanded(); });
for (const surface of [$('#detail-preview'), $('#modal-stage')]) {
  let wheelTotal = 0, lastWheel = 0, lastNavigation = -Infinity, rightPress = null;
  surface.addEventListener('pointerdown', event => {
    rightPress = event.button === 2 ? { x: event.clientX, y: event.clientY, dragged: false } : null;
  }, true);
  surface.addEventListener('pointermove', event => {
    if (rightPress && !rightPress.dragged && Math.hypot(event.clientX - rightPress.x, event.clientY - rightPress.y) > 4) {
      rightPress.dragged = true;
    }
  }, true);
  surface.addEventListener('contextmenu', event => {
    const isKeyboardMenu = event.button === -1 || (event.clientX === 0 && event.clientY === 0);
    const draggedModel = Boolean(!isKeyboardMenu && rightPress?.dragged && event.target.closest('.model3d-stage'));
    rightPress = null;
    if (draggedModel) { event.preventDefault(); return; }
    if (event.target.closest('button, input, textarea, select') || !state.selected) return;
    showFileContext(event, state.selected);
  });
  surface.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey) return;
    if (!event.shiftKey) return;
    if (event.target.closest('input, select, textarea, audio, video')) return;
    event.preventDefault();
    const now = performance.now();
    const delta = (Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX) * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientHeight : 1);
    if (now - lastWheel > 180 || Math.sign(delta) !== Math.sign(wheelTotal)) wheelTotal = 0;
    lastWheel = now;
    // Absorb trackpad inertia so one gesture cannot race through the folder.
    if (now - lastNavigation < 280) { wheelTotal = 0; return; }
    wheelTotal += delta;
    if (Math.abs(wheelTotal) >= 50) { navigatePreview(Math.sign(wheelTotal)); wheelTotal = 0; lastNavigation = now; }
  }, { passive: false });
}
$('#reveal-button').addEventListener('click', async () => { if (state.selected) try { await api('reveal', state.selected.path); } catch (error) { reportError(error); } });
async function copyLocation(item, kind) { await api('copyLocation', item.path, kind); toast(kind === 'name' ? t("파일명을 복사했습니다.") : t("경로를 복사했습니다.")); }
function showFolderContext(event, item) {
  contextMenu.show(event, [
    { label: t("폴더 열기"), icon: 'folder', action: () => navigate(item.path) },
    { label: t("하위 지원 파일 모두 보기"), icon: 'layers', action: () => openRecursive(item.path) },
    { label: t("북마크 추가"), icon: 'star', action: () => bookmarks.add(item.path) },
    { label: t("탐색기에서 보기"), icon: 'external', action: () => api('reveal', item.path) },
    { label: t("경로 복사"), action: () => copyLocation(item, 'path') },
    { separator: true },
    { label: t("폴더 목록 새로고침"), icon: 'refresh', shortcut: 'Ctrl+Shift+R',
      disabled: !treeNodes.get(item.path)?.loaded, action: () => refreshTree(item.path) },
  ], t("폴더 관리"));
}
function regenerating(item) {
  return previewPending.get(`full:${item.path}:${item.modified}:${item.size}`)?.method === 'regeneratePreview';
}
async function regeneratePreview(item) {
  if (regenerating(item)) return;
  evictPreviews(new Set([item.path]));
  const key = `full:${item.path}:${item.modified}:${item.size}`;
  const value = await loadPreview(key, item, 'regeneratePreview').catch(error => ({ kind: 'unavailable', reason: error.message }));
  if (value.stale || !state.items.some(next => next.path === item.path && next.size === item.size && next.modified === item.modified)) return;
  const card = cardsByPath.get(item.path);
  if (card?.isConnected) renderPreview(card.querySelector('.thumb'), value, 'thumb', item);
  if (state.selected?.path === item.path) await selectFile(item, card);
  if (value.canceled) return;
  if (value.thumbFailed) { toast(t('3D 썸네일을 다시 생성하지 못했습니다.'), { type: 'error' }); return; }
  toast(value.kind === 'unavailable' ? t("미리보기를 만들 수 없습니다. 파일 정보를 확인해 주세요.") : t("선택한 파일의 썸네일을 다시 생성했습니다."));
}
function showFileContext(event, item) {
  // No preview, no conversion: an unsupported file gets the four actions that still work.
  if (!item.supported) {
    contextMenu.show(event, [
      { label: t("기본 프로그램으로 열기"), icon: 'external', action: () => openDefault(item) },
      { label: t("탐색기에서 보기"), icon: 'folder', action: () => api('reveal', item.path) },
      { separator: true },
      { label: t("파일명 복사"), action: () => copyLocation(item, 'name') },
      { label: t("경로 복사"), action: () => copyLocation(item, 'path') },
    ], t("파일 관리"));
    return;
  }
  const exportPage = format => exportImage(item, format,
    (state.selected?.path === item.path ? state.preview?.archiveEntryIndex : undefined) ?? archiveIndices.get(item.path));
  contextMenu.show(event, [
    { label: t("크게 미리보기"), icon: 'expand', shortcut: 'Space', disabled: !item.supported || $('#preview-dialog').open, action: () => expandItem(item) },
    { label: t("기본 프로그램으로 열기"), icon: 'external', action: () => openDefault(item) },
    { label: t("탐색기에서 보기"), icon: 'folder', action: () => api('reveal', item.path) },
    { label: t("PNG / JPG로 변환"), icon: 'image', disabled: !item.supported, children: [
      { label: t("PNG로 저장…"), action: () => exportPage('png') },
      { label: t("JPG로 저장…"), action: () => exportPage('jpg') },
    ] },
    { separator: true },
    { label: t("파일명 복사"), action: () => copyLocation(item, 'name') },
    { label: t("경로 복사"), action: () => copyLocation(item, 'path') },
    { separator: true },
    { label: t("해당 썸네일 다시 생성"), icon: 'refresh', disabled: !item.supported || regenerating(item), action: () => regeneratePreview(item) },
  ], t("파일 관리"));
}
$('.main-pane').addEventListener('contextmenu', event => {
  if (event.target.closest('.file-card, input, select, button, a')) return;
  contextMenu.show(event, [
    { label: t("현재 폴더 새로고침"), icon: 'refresh', shortcut: 'F5', disabled: !state.current, action: refresh },
    { label: t("하위 파일 모두 보기"), checked: state.recursiveMode, disabled: !state.current, action: () => setRecursiveMode(!state.recursiveMode) },
    { separator: true },
    { label: t("정렬"), disabled: !state.current, children: [['name', t("이름순")], ['modified', t("최근 수정순")], ['size', t("큰 파일순")]].map(([value, label]) => ({ label, checked: $('#sort-select').value === value, action: () => { $('#sort-select').value = value; renderGrid(); } })) },
    { label: t("썸네일 크기"), children: [[150, t("작게")], [190, t("보통")], [240, t("크게")], [280, t("아주 크게")]].map(([value, label]) => ({ label, checked: Number($('#size-slider').value) === value, action: () => { $('#size-slider').value = value; $('#size-slider').dispatchEvent(new Event('input')); } })) },
    { label: t("미리보기 패널 표시"), checked: !panelCollapsed, action: () => setPanelCollapsed(!panelCollapsed) },
  ], t("파일 영역 보기"));
});
$('#help-button').addEventListener('click', () => $('#help-dialog').showModal());
$('#close-help').addEventListener('click', () => $('#help-dialog').close());
let backdropTarget;
document.addEventListener('pointerdown', event => { backdropTarget = event.target.matches('dialog') ? event.target : null; }, true);
document.addEventListener('click', event => {
  const dialog = event.target;
  if (dialog !== backdropTarget || !dialog.matches('dialog') || ['bookmark-editor', 'settings-dialog', 'image-export-dialog'].includes(dialog.id)) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
});
let searchTimer;
$('#search-input').addEventListener('input', () => {
  clearTimeout(searchTimer); searchTimer = setTimeout(() => { scroller.scrollTop = 0; renderGrid(); }, 120);
}); $('#sort-select').addEventListener('change', renderGrid);
$('#size-slider').addEventListener('input', event => { document.documentElement.style.setProperty('--card-size', `${event.target.value}px`); localStorage.setItem('thumbnail-size', event.target.value); renderWindow(); });
const savedSize = Number(localStorage.getItem('thumbnail-size')); if (savedSize >= 150 && savedSize <= 280) { $('#size-slider').value = savedSize; document.documentElement.style.setProperty('--card-size', `${savedSize}px`); }
const narrowLayout = matchMedia('(max-width: 900px)');
const panelDefaults = { get min() { return narrowLayout.matches ? 240 : 280; }, max: 860, width: 360 };
let panelWidth = Number(localStorage.getItem('inspector-width')) || panelDefaults.width;
let panelCollapsed = localStorage.getItem('inspector-collapsed') === 'true', panelDrag = null;
let collapseHintShown = false;
function panelMaxWidth() {
  if (narrowLayout.matches) return Math.max(240, window.innerWidth - 320);
  return Math.max(panelDefaults.min, Math.min(panelDefaults.max, $('.workspace').clientWidth - $('.sidebar').getBoundingClientRect().width - 370));
}
function layoutInspector() {
  const width = Math.max(panelDefaults.min, Math.min(panelMaxWidth(), panelWidth));
  document.documentElement.style.setProperty('--inspector-width', `${width}px`);
  $('#inspector').hidden = panelCollapsed; $('#inspector-resizer').hidden = panelCollapsed; $('#restore-inspector').hidden = !panelCollapsed;
  $('#toggle-inspector').setAttribute('aria-expanded', String(!panelCollapsed));
  $('#toggle-inspector').replaceChildren(icon('panel'), document.createTextNode(panelCollapsed ? t('패널 보이기') : t('패널 숨기기')));
  $('#toggle-inspector').title = panelCollapsed ? t("미리보기 패널 펼치기") : t("미리보기 패널 접기");
  $('#inspector-resizer').setAttribute('aria-valuemax', String(panelMaxWidth()));
  $('#inspector-resizer').setAttribute('aria-valuemin', String(panelDefaults.min));
  $('#inspector-resizer').setAttribute('aria-valuenow', String(Math.round(width)));
  $('#inspector-resizer').setAttribute('aria-valuetext', t("{0}픽셀", Math.round(width)));
}
function setPanelCollapsed(collapsed) {
  if (panelCollapsed !== collapsed) collapseHintShown = false;
  panelCollapsed = collapsed; localStorage.setItem('inspector-collapsed', String(collapsed)); layoutInspector();
  setCreatorPreviewPaused($('#detail-preview'), collapsed || $('#preview-dialog').open);
  if (collapsed) $('#restore-inspector').focus(); else $('#collapse-inspector').focus();
}
$('#toggle-inspector').addEventListener('click', () => setPanelCollapsed(!panelCollapsed));
$('#collapse-inspector').addEventListener('click', () => setPanelCollapsed(true));
$('#restore-inspector').addEventListener('click', () => setPanelCollapsed(false));
const resizer = $('#inspector-resizer');
resizer.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault(); resizer.focus();
  panelDrag = { id: event.pointerId, x: event.clientX, width: $('#inspector').getBoundingClientRect().width, savedWidth: panelWidth, collapse: false };
  resizer.setPointerCapture(event.pointerId); document.body.classList.add('resizing-inspector');
});
resizer.addEventListener('pointermove', event => {
  if (!panelDrag || panelDrag.id !== event.pointerId) return;
  const width = panelDrag.width + panelDrag.x - event.clientX;
  panelDrag.collapse = width < 160;
  panelWidth = Math.max(panelDefaults.min, Math.min(panelMaxWidth(), width));
  document.body.classList.toggle('will-collapse-inspector', panelDrag.collapse); layoutInspector();
});
function finishPanelDrag(event) {
  if (!panelDrag || panelDrag.id !== event.pointerId) return;
  // Pointer moves can be coalesced while previews render. Commit the release
  // position itself so a quick drag still ends at the requested width.
  if (event.type === 'pointerup') {
    const width = panelDrag.width + panelDrag.x - event.clientX;
    panelDrag.collapse = width < 160;
    panelWidth = Math.max(panelDefaults.min, Math.min(panelMaxWidth(), width));
  }
  const drag = panelDrag; panelDrag = null;
  document.body.classList.remove('resizing-inspector', 'will-collapse-inspector');
  if (event.type === 'pointercancel') panelWidth = drag.savedWidth;
  else if (drag.collapse) { panelWidth = drag.savedWidth; setPanelCollapsed(true); }
  localStorage.setItem('inspector-width', String(panelWidth)); layoutInspector();
  if (resizer.hasPointerCapture(event.pointerId)) resizer.releasePointerCapture(event.pointerId);
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) resizer.addEventListener(event, finishPanelDrag);
resizer.addEventListener('dblclick', () => { panelWidth = panelDefaults.width; localStorage.setItem('inspector-width', String(panelWidth)); layoutInspector(); });
resizer.addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); setPanelCollapsed(true); return; }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const current = $('#inspector').getBoundingClientRect().width;
  panelWidth = event.key === 'Home' ? panelDefaults.min : event.key === 'End' ? panelMaxWidth() : Math.max(panelDefaults.min, Math.min(panelMaxWidth(), current + (event.key === 'ArrowLeft' ? 40 : -40)));
  localStorage.setItem('inspector-width', String(panelWidth)); layoutInspector();
});
const sidebar = $('.sidebar'), sideGrip = $('#sidebar-resizer'), sideToggle = $('#sidebar-toggle');
function showSidebar(show) {
  document.body.classList.toggle('sidebar-open', show);
  sideToggle.setAttribute('aria-expanded', String(show));
  layoutInspector();
}
function resizeSidebar(width, persist = true) {
  const next = Math.round(Math.min(420, Math.max(160, width)));
  document.documentElement.style.setProperty('--sidebar-width', next + 'px');
  if (persist) localStorage.setItem('sidebar-width', String(next));
  sideGrip.setAttribute('aria-valuenow', String(next)); layoutInspector();
}
sideGrip.setAttribute('aria-valuemin', '160'); sideGrip.setAttribute('aria-valuemax', '420');
function syncSidebarWidth() {
  const width = Number(localStorage.getItem('sidebar-width'));
  if (width) resizeSidebar(width, false);
  else {
    document.documentElement.style.removeProperty('--sidebar-width');
    sideGrip.setAttribute('aria-valuenow', String(Math.round(parseFloat(getComputedStyle(sidebar).width))));
    layoutInspector();
  }
}
syncSidebarWidth();
sideGrip.ondblclick = () => { localStorage.removeItem('sidebar-width'); syncSidebarWidth(); };
$('.sidebar-scrim').onclick = () => showSidebar(false);
sideToggle.onclick = () => showSidebar(sideToggle.getAttribute('aria-expanded') !== 'true');
narrowLayout.addEventListener('change', () => showSidebar(!narrowLayout.matches)); showSidebar(!narrowLayout.matches);
let sideDrag;
sideGrip.onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault(); sideDrag = { id: event.pointerId, x: event.clientX, width: sidebar.offsetWidth }; sideGrip.setPointerCapture(event.pointerId); document.body.classList.add('resizing-sidebar');
};
sideGrip.onpointermove = event => { if (sideDrag?.id === event.pointerId) resizeSidebar(sideDrag.width + event.clientX - sideDrag.x, false); };
sideGrip.onpointerup = event => { if (sideDrag?.id === event.pointerId) resizeSidebar(sideDrag.width + event.clientX - sideDrag.x); };
sideGrip.onpointercancel = syncSidebarWidth;
sideGrip.onlostpointercapture = () => { sideDrag = null; document.body.classList.remove('resizing-sidebar'); };
sideGrip.onkeydown = event => {
  if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); resizeSidebar(sidebar.offsetWidth + (event.key === 'ArrowLeft' ? -16 : 16)); }
};
window.addEventListener('resize', syncSidebarWidth);
layoutInspector();

document.addEventListener('keydown', event => {
  if ($('#exec-confirm-dialog')?.open || $('#help-dialog').open || typeFilter.isOpen() || $('#bookmark-editor').open || $('#bookmark-manager').open || $('#image-export-dialog').open || $('#settings-dialog')?.open) return;
  if ($('#preview-dialog').open) {
    const typing = event.target.closest('input, select, textarea, [contenteditable=true]');
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    const zoomKey = { '+': 'in', '=': 'in', '-': 'out', '0': 'reset', r: 'rotate', R: 'rotate', f: 'fit', F: 'fit' }[event.key];
    if (zoomKey && plain && !typing && !$('#modal-zoom-controls').hidden) {
      event.preventDefault(); modalZoom.changeZoom(zoomKey); return;
    }
    if (plain && !typing && ['t', 'T'].includes(event.key)) { event.preventDefault(); largeView.toggleRail(); return; }
    if (plain && !typing && ['p', 'P'].includes(event.key)) { event.preventDefault(); largeView.togglePin(); return; }
    // Reading views (PDF pages, tall images): PageDown/Space read down and turn the page at the end.
    const readKey = { PageDown: 1, PageUp: -1, ' ': event.shiftKey ? -1 : 1 }[event.key];
    const view = !typing && !event.altKey && !event.ctrlKey && !event.metaKey && state.preview?.kind === 'image' ? modalZoom.view() : null;
    if (readKey && view?.reading && !event.target.closest('button, a, audio, video')) {
      event.preventDefault();
      if (!modalZoom.scrollBy(readKey * view.roomY * .9) && state.preview?.isPdf) changePdfPage(readKey, readKey > 0 ? 'top' : 'bottom');
      return;
    }
    if (plain && !typing && state.preview?.isPdf && ['Home', 'End'].includes(event.key) && !event.target.closest('button, a')) {
      event.preventDefault(); largeView.reveal(); changePdfPage((event.key === 'Home' ? 1 : state.preview.pageCount) - state.preview.pageNumber); return;
    }
    if (!event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.target.closest('input, select, textarea, [contenteditable=true]')) { event.preventDefault(); navigatePreview(event.key === 'ArrowLeft' ? -1 : 1); }
    return;
  }
  if (event.target === $('#detail-preview')) {
    if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.altKey) { event.preventDefault(); navigatePreview(event.key === 'ArrowLeft' ? -1 : 1); return; }
    if (event.key === 'Enter') { event.preventDefault(); showExpanded(); return; }
  }
  if (event.key === 'F5') { event.preventDefault(); if (!event.repeat) refresh(event.shiftKey); return; }
  if (event.ctrlKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'r') {
    event.preventDefault(); if (!event.repeat) refreshTree(); return;
  }
  if (event.target.closest('input, select, textarea') && !(event.ctrlKey && ['l', 'f'].includes(event.key.toLowerCase()))) return;
  if (event.key === '?' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.target.isContentEditable) {
    event.preventDefault(); $('#help-dialog').showModal(); return;
  }
  if (event.altKey && event.key === 'ArrowLeft') { event.preventDefault(); goBack(); }
  if (event.altKey && event.key === 'ArrowRight') { event.preventDefault(); goForward(); }
  if (event.altKey && event.key === 'ArrowUp') { event.preventDefault(); goUp(); }
  if (event.ctrlKey && event.key.toLowerCase() === 'l') { event.preventDefault(); $('#path-input').focus(); $('#path-input').select(); }
  if (event.ctrlKey && event.key.toLowerCase() === 'f' && state.current) { event.preventDefault(); $('#search-input').focus(); }
  if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'd' && !document.querySelector('dialog[open]')) { event.preventDefault(); toggleCurrentFavorite(); }
  if (event.code === 'Space' && (event.target === document.body || event.target.classList.contains('file-card') || event.target === $('#detail-preview')) && !document.querySelector('dialog[open]')) { event.preventDefault(); const card = event.target.closest('.file-card'); if (card) expandItem(visibleItems[Number(card.dataset.index)]); else if (state.selected) expandItem(state.selected); }
  if (!event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key) && event.target.classList.contains('file-card')) {
    event.preventDefault(); const index = Number(event.target.dataset.index);
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowDown' ? virtualGrid.columns : -virtualGrid.columns;
    ensureCard(visibleItems[Math.max(0, Math.min(visibleItems.length - 1, index + step))])?.focus();
  }
});
async function handleDrop(paths) {
  if (!paths?.[0]) return;
  const opening = openLocation(paths[0]);
  if (paths.length > 1) toast(t('여러 항목 중 첫 번째 항목만 열었습니다.'));
  await opening;
}
window.addEventListener('viewer-folder-drop', event => handleDrop(typeof event.detail === 'string' ? [event.detail] : event.detail?.paths));
function flushDirectoryRefresh() {
  if (!pendingDirRefresh || isLoading || rootPending) return;
  const { directory, invalidated } = pendingDirRefresh;
  pendingDirRefresh = null;
  if (!state.recursiveMode && state.current && directory === pathKey(state.current)) {
    navigate(state.current, false, null, { preserve: true, background: true, invalidated });
  }
}
window.addEventListener('viewer-dir-changed', event => {
  if (state.recursiveMode) {
    directoryRevision++;
    const wasStale = recursiveStale;
    recursiveStale = true;
    if (!wasStale && !isLoading && displayedRecursiveMode) notifyRecursiveStale();
  }
  const directory = pathKey(event.detail);
  const relist = state.current && directory === pathKey(state.current) && !state.recursiveMode;
  const affected = (result, source) => result?.dependencies?.some(dep => {
    const path = pathKey(typeof dep === 'string' ? dep : dep.path);
    // The upcoming listing can compare local references, including missing companions.
    if (relist && pathKey(parentDir(source)) === directory && pathKey(parentDir(path)) === directory && path !== directory) return false;
    return path === directory || path.startsWith(directory + '/');
  });
  const invalidated = new Set();
  for (const { item, value } of previewCache.values()) if (affected(value, item.path)) invalidated.add(item.path);
  for (const [path, card] of cardsByPath) if (affected(thumbnailInfo.get(card), path)) invalidated.add(path);
  if (state.selected && affected(state.preview, state.selected.path)) invalidated.add(state.selected.path);
  if (relist) {
    pendingDirRefresh ||= { directory, invalidated: new Set() };
    for (const path of invalidated) pendingDirRefresh.invalidated.add(path);
    flushDirectoryRefresh();
  } else if (invalidated.size) {
    evictPreviews(invalidated);
    renderGrid({ invalidated });
    if (state.selected && invalidated.has(state.selected.path)) selectFile(state.selected);
  }
});
const themeToggle = $('#theme-toggle');
function updateThemeToggle() {
  if (!themeToggle) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  themeToggle.dataset.icon = dark ? 'sun' : 'moon';
  themeToggle.replaceChildren(icon(themeToggle.dataset.icon));
  const label = dark ? t('라이트 모드로 전환') : t('다크 모드로 전환');
  themeToggle.title = label; themeToggle.setAttribute('aria-label', label);
}
if (themeToggle) themeToggle.onclick = () => saveTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark').catch(reportError);
window.addEventListener('viewer-theme-change', updateThemeToggle); updateThemeToggle();

function showServiceBanner(message, failed = false) {
  const banner = $('#service-banner');
  if (!banner) return;
  $('#service-banner-text').textContent = message;
  $('#service-banner-retry').hidden = !failed;
  $('#service-banner-retry').disabled = !failed;
  banner.dataset.state = failed ? 'failed' : (message ? 'restarting' : '');
  banner.hidden = !message;
}
window.addEventListener('viewer-service-restarting', () => showServiceBanner(t('미리보기 서비스를 다시 연결하는 중입니다…')));
window.addEventListener('viewer-service-failed', () => showServiceBanner(t('미리보기 서비스에 연결할 수 없습니다. 다시 시도하거나 앱을 다시 시작해 주세요.'), true));
window.addEventListener('viewer-service-recovered', event => {
  showServiceBanner(''); toast(t('미리보기 서비스가 복구되었습니다.'));
  clearPreviewCache();
  if (event.detail?.root === null && state.root && !rootPending) showWelcome();
  else if (state.current) navigate(state.current, false, null, { preserve: true, reloadSelected: true, invalidated: new Set(cardsByPath.keys()) });
});
if ($('#service-banner-retry')) $('#service-banner-retry').onclick = async () => {
  showServiceBanner(t('미리보기 서비스를 다시 연결하는 중입니다…'));
  try { if ((await window.viewer.restartService?.())?.ok) return; } catch {}
  location.reload();
};

export function sessionView() {
  return { root: state.root?.path, current: state.current, search: $('#search-input').value, selectedPath: state.selected?.path };
}
export async function initializeApp(initial) {
  executableExtensions = new Set(initial.dangerousExtensions ?? 'exe msi msp msix appx appinstaller application appref-ms bat cmd ps1 psm1 psd1 vbs vbe vb js jse wsf wsh ws scr lnk url chm hta reg com pif cpl msc jar xll scf inf diagcab settingcontent-ms iso img vhd vhdx'.split(' '));
  bookmarks.initialize(initial.favorites || [], initial.favoriteLabels || {});
  $('#engine-status').textContent = t("버전 {0} · ", initial.version) + (initial.ghostscript ? t("Ghostscript 감지됨 · EPS 변환 사용 가능") : t("Ghostscript 미설치 · EPS는 내장 또는 Windows 미리보기 사용"));
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem('viewer-language-view')); } catch {}
  sessionStorage.removeItem('viewer-language-view');
  if (saved?.root) {
    const expectedId = rootRequestId + 1;
    await openLocation(saved.root, { target: saved.current, forceRoot: true });
    if (expectedId === rootRequestId && pathKey(state.current) === pathKey(saved.current)) {
      $('#search-input').value = saved.search || ''; renderGrid();
      if (saved.selectedPath) await revealSelection(saved.selectedPath);
    }
  } else if (initial.root) await acceptRoot(initial.root);
  else if (initial.pendingRoot) {
    const expected = rootRequestId + 1;
    await openLocation(initial.pendingRoot, { quiet: true });
    if (rootRequestId === expected && !state.current) toast(t('이전 폴더를 찾지 못해 시작 화면으로 열었습니다.'));
  }
  if (initial.settingsError) toast(t("저장된 설정을 불러오지 못했습니다. {0}", initial.settingsError), { type: 'error' });
}
