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
const icons = {
  layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  folder: '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M3 8h18"/>',
  'folder-plus': '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M9 13h6m-3-3v6"/>',
  back: '<path d="m14 6-6 6 6 6"/>', up: '<path d="m6 11 6-6 6 6M12 5v15"/>', arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>', refresh: '<path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 3h.01"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8m-8 4h5"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  external: '<path d="M14 3h7v7m0-7L10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  moon: '<path d="M20 15A8.5 8.5 0 0 1 9 4a8.5 8.5 0 1 0 11 11Z"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" stroke-width="3"/>',
  pin: '<path d="M12 16v6"/><path d="M8.5 3h7l-1 6.5 3.5 3V16H6v-3.5l3.5-3Z"/>',
  star: '<path d="m12 3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L2.9 9.6l6.3-.9Z"/>',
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
let toastTimer;
function toast(message, { type = 'info', action, persistent = false } = {}) {
  const node = $('#toast');
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  message = recoveryMessage(message);
  ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(node);
  $('#toast-message').textContent = message; node.dataset.type = type;
  const button = $('#toast-action'); button.hidden = !action; button.textContent = action?.label || '';
  const hide = () => { clearTimeout(toastTimer); node.hidden = true; };
  button.onclick = action ? () => { hide(); Promise.resolve().then(action.run).catch(reportError); } : null;
  $('#toast-close').onclick = hide;
  node.hidden = false; clearTimeout(toastTimer);
  if (!persistent) toastTimer = setTimeout(hide, type === 'error' ? 10000 : 6000);
}
function reportError(error) { toast(error.message || String(error), { type: 'error' }); }
const state = { root: null, current: null, items: [], recursiveMode: false, truncated: false, skippedEntriesCount: 0, selected: null, history: [], future: [], loadId: 0, treeId: 0, detailId: 0, preview: null };
const treeNodes = new Map();
let displayedRecursiveMode = false, isLoading = false, recursiveStale = false, directoryRevision = 0;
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
  dropPdf(); disposeCreatorPreview($('#detail-preview'));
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
    const current = state.current, loadId = state.loadId, mode = displayedRecursiveMode;
    if (!current) return;
    const prefix = pathKey(current) + '/', savedPath = pathKey(saved.path);
    if (!savedPath.startsWith(prefix) || (!mode && savedPath.slice(prefix.length).includes('/'))) return;
    const listing = await listFiles(current, mode, loadId);
    if (state.current === current && state.loadId === loadId && displayedRecursiveMode === mode) {
      state.items = listing.items; typeFilter.setItems(state.items);
      state.truncated = Boolean(listing.truncated); state.limitReason = listing.limitReason; state.skippedDirsCount = listing.skippedDirsCount || 0;
      state.skippedEntriesCount = listing.skippedEntriesCount || 0;
      renderGrid();
    }
  },
});
const bookmarks = createBookmarks({ api, icon, toast, contextMenu, getCurrent: () => state.current, onOpen: (root, target) => openLocation(root, { target, forceRoot: true }) });
const typeFilter = createTypeFilter({
  trigger: $('#type-filter'), popover: $('#type-filter-popover'), chipsBar: $('#active-filter-bar'), icon, t,
  onChange: renderGrid,
  onOpen: () => { contextMenu.close(); bookmarks.close(); },
});
$('#bookmark-bar').addEventListener('click', () => typeFilter.close(), true);
function updateFavoriteButtons() { bookmarks.updateCurrent(); }
function toggleCurrentFavorite() { return bookmarks.toggleCurrent(); }

let rootRequestId = 0, rootPending = false, recursiveRequest = false, lastFolderClick = { time: -Infinity, x: -999, y: -999 };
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
    if (recursiveRequest) api('cancelList').catch(() => {});
    recursiveRequest = false; state.recursiveMode = displayedRecursiveMode; updateRecursiveToggle(); renderGrid();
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
        state.history.push(previous); state.future = [];
      }
    });
    await acceptRoot(root, target, id, commit, quiet);
  } catch (error) { if (!quiet && id === rootRequestId) reportError(error); }
  finally { if (id === rootRequestId) rootPending = false; }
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
  recursiveStale = false;
  state.items = []; typeFilter.setItems(state.items); state.truncated = false; displayedRecursiveMode = false;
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
  $('#refresh-button').disabled = false;
  const listing = navigate(target || root.path, false, commit, { silent: quiet });
  toggleTree(node, true);
  const load = state.loadId;
  const opened = await listing;
  if (id !== rootRequestId || load !== state.loadId) return;
  if (!opened && quiet) { showWelcome(); return; }
  if (opened && root.selectPath) await revealSelection(root.selectPath);
  if (!opened && target && pathKey(target) !== pathKey(root.path)) await navigate(root.path, false, commit);
  if (id === rootRequestId && root.persistError) toast(root.persistError, { type: 'error' });
}
function showWelcome() {
  state.loadId++; state.treeId++; treeNodes.clear();
  state.root = state.current = null; state.items = []; typeFilter.setItems([]);
  state.history = []; state.future = [];
  displayedRecursiveMode = state.recursiveMode = recursiveStale = state.truncated = isLoading = recursiveRequest = false;
  resetSelection(); updateFavoriteButtons(); updateRecursiveToggle(); renderGrid();
  $('#tree').replaceChildren(); $('#path-input').value = '';
  $('#browser').hidden = true; $('#welcome').hidden = false;
  for (const id of ['#refresh-button', '#back-button', '#forward-button', '#up-button']) $(id).disabled = true;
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
  const node = { item, wrapper, row, toggle, open, children, loaded: false, loading: null, treeId: state.treeId };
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
async function toggleTree(node, force) {
  const expanded = force ?? node.children.hidden;
  node.children.hidden = !expanded; node.row.classList.toggle('expanded', expanded); node.wrapper.setAttribute('aria-expanded', String(expanded));
  if (!expanded) {
    if (node.children.querySelectorAll('.tree-node').length > 50) {
      for (const open of node.children.querySelectorAll('.tree-open')) treeNodes.delete(open.title);
      node.children.replaceChildren();
      node.loaded = false;
      node.revealChild = null;
    }
    return;
  }
  if (node.loaded) return;
  if (node.loading) return node.loading;
  node.loading = (async () => {
    node.children.replaceChildren(el('div', 'tree-note', t("불러오는 중…")));
    try {
      const { items } = await api('list', node.item.path, true);
      if (node.treeId !== state.treeId || !node.wrapper.isConnected || node.children.hidden) return;
      node.children.replaceChildren();
      const remaining = items.slice();
      const more = el('button', 'secondary-button');
      function updateMore() {
        if (remaining.length) {
          more.textContent = t('하위 폴더 더 보기 ({0}개 남음)', remaining.length);
          node.children.append(more);
        } else {
          more.remove();
          node.revealChild = null;
        }
      }
      function appendBatch() {
        const batch = remaining.splice(0, 200);
        const fragment = document.createDocumentFragment();
        for (const item of batch) addTreeNode(item, fragment);
        node.children.append(fragment);
        updateMore();
        return treeNodes.get(batch[0]?.path);
      }
      more.onclick = () => { appendBatch()?.open.focus(); markTree(); };
      node.revealChild = path => {
        if (treeNodes.has(path)) return;
        const index = remaining.findIndex(child => child.path === path);
        if (index >= 0) {
          addTreeNode(remaining.splice(index, 1)[0], node.children);
          updateMore();
        }
      };
      appendBatch();
      if (!items.length) node.children.append(el('div', 'tree-note', t("하위 폴더 없음")));
      node.loaded = true;
      markTree();
    } catch (error) { node.children.replaceChildren(el('div', 'tree-note', error.message)); }
    finally { node.loading = null; }
  })();
  return node.loading;
}
function setTreeTabStop(open) {
  const previous = $('#tree .tree-open[tabindex="0"]');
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
  const open = event.target.closest('.tree-open');
  if (!open || event.altKey || event.ctrlKey || event.metaKey) return;
  const node = treeNodes.get(open.title);
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (node.children.hidden) await toggleTree(node, true);
    else {
      await node.loading;
      if (document.activeElement === open) node.children.querySelector('.tree-open')?.focus();
    }
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (!node.children.hidden) await toggleTree(node, false);
    else node.wrapper.parentElement.closest('.tree-node')?.querySelector('.tree-open')?.focus();
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const visible = [...$('#tree').querySelectorAll('.tree-open')].filter(button => !button.closest('[hidden]'));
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
      node.revealChild?.(crumbs[index + 1].path);
    }
  }
  markTree();
}
function updateRecursiveToggle() {
  const toggle = $('#recursive-toggle');
  toggle.setAttribute('aria-pressed', String(state.recursiveMode));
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
function listFiles(path, recursive, listId) {
  return api('list', path, { recursive, supportedOnly: recursive, listId });
}
async function navigate(path, remember = true, commitHistory, { silent = false, preserve = false, reloadSelected = false, background = false } = {}) {
  if (!background) { typeFilter.close(); contextMenu.close(); bookmarks.close(); }
  const id = ++state.loadId, rootId = rootRequestId, mode = state.recursiveMode;
  const scanRevision = directoryRevision;
  if (recursiveRequest) api('cancelList').catch(() => {});
  recursiveRequest = mode;
  isLoading = true;
  delete $('#list-status').dataset.state;
  $('#list-status').textContent = mode ? t("하위 폴더의 지원 파일을 불러오는 중…") : t("폴더를 불러오는 중…");
  try {
    const result = await listFiles(path, mode, id);
    if (id !== state.loadId || rootId !== rootRequestId) return false;
    isLoading = false; recursiveRequest = false;
    if (state.current !== result.path) {
      $('#search-input').value = '';
      if (remember && state.current) { state.history.push(locationEntry()); state.future = []; }
    }
    commitHistory?.();
    state.current = result.path; state.items = result.items; typeFilter.setItems(state.items);
    state.truncated = Boolean(result.truncated); state.limitReason = result.limitReason; state.skippedDirsCount = result.skippedDirsCount || 0;
    state.skippedEntriesCount = result.skippedEntriesCount || 0;
    displayedRecursiveMode = mode;
    recursiveStale = mode && scanRevision !== directoryRevision;
    updateRecursiveToggle();
    updateFavoriteButtons();
    const previous = preserve && state.selected;
    const selected = previous && state.items.find(item => item.path === previous.path);
    if (!selected || selected.isDirectory) resetSelection();
    else state.selected = selected;
    if (!background) $('#path-input').value = result.path;
    $('#folder-name').textContent = baseName(result.path);
    const folders = state.items.filter(item => item.isDirectory).length;
    $('#folder-summary').textContent = t("폴더 {0}개 · 파일 {1}개", folders, state.items.length - folders);
    $('#breadcrumbs').replaceChildren();
    for (const [index, crumb] of crumbsFor(result.path).entries()) {
      if (index) $('#breadcrumbs').append(icon('chevron'));
      const button = el('button', '', crumb.name); button.title = crumb.path; button.addEventListener('click', () => navigate(crumb.path)); $('#breadcrumbs').append(button);
    }
    $('#back-button').disabled = !state.history.length;
    $('#forward-button').disabled = !state.future.length;
    $('#up-button').disabled = parentDir(state.current) === state.current;
    if (!preserve) $('#grid-scroll').scrollTop = 0;
    renderGrid();
    if (selected && !selected.isDirectory && (reloadSelected || selected.modified !== previous.modified || selected.size !== previous.size)) selectFile(selected);
    syncTree(result.path).catch(reportError);
    return true;
  } catch (error) {
    if (id !== state.loadId || rootId !== rootRequestId) return false;
    isLoading = false; recursiveRequest = false;
    state.recursiveMode = displayedRecursiveMode;
    updateRecursiveToggle();
    if (!silent) { reportError(error); $('#list-status').textContent = t("폴더를 열 수 없습니다."); }
    return false;
  }
}
updateRecursiveToggle();
$('#recursive-toggle').addEventListener('click', () => setRecursiveMode(!state.recursiveMode));
function navigateHistory(from, to) {
  if (!from.length) return;
  const entry = from.at(-1), previous = locationEntry();
  const commit = () => { from.pop(); to.push(previous); };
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
$('#recursive-banner-off').addEventListener('click', () => setRecursiveMode(false));
$('#recursive-banner-refresh')?.addEventListener('click', () => navigate(state.current, false, null, { preserve: true, reloadSelected: true }));
$('#back-button').addEventListener('click', goBack); $('#up-button').addEventListener('click', goUp);
$('#refresh-button').addEventListener('click', refresh);
async function refresh() {
  if (!state.current) return;
  const current = state.current, loadId = state.loadId, selectedPath = state.selected?.path, scrollTop = scroller.scrollTop;
  const expandedPaths = [...treeNodes.values()].filter(node => !node.children.hidden).map(node => node.item.path);
  const treeId = ++state.treeId;
  try {
    await api('clearCache'); clearPreviewCache();
    if (treeId !== state.treeId || loadId !== state.loadId) return;
    treeNodes.clear(); $('#tree').replaceChildren(); addTreeNode(state.root, $('#tree'));
    const opened = await navigate(current, false, null, { preserve: true, reloadSelected: state.selected?.path === selectedPath });
    if (!opened || state.current !== current || state.loadId !== loadId + 1) return;
    scroller.scrollTop = scrollTop; renderWindow();
    for (const path of expandedPaths) {
      if (treeId !== state.treeId) return;
      const node = treeNodes.get(path);
      if (node) await toggleTree(node, true);
    }
  } catch (error) { reportError(error); }
}

function filteredItems() {
  const query = $('#search-input').value.toLocaleLowerCase(locale).trim(), sort = $('#sort-select').value;
  return state.items.filter(item => {
    if (!item.name.toLocaleLowerCase(locale).includes(query) && !item.relativeDir?.toLocaleLowerCase(locale).includes(query)) return false;
    return typeFilter.matches(item);
  }).sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || (sort === 'modified' ? b.modified - a.modified : sort === 'size' ? b.size - a.size : 0) || collator.compare(a.name, b.name) || collator.compare(a.relativeDir || '', b.relativeDir || ''));
}
const grid = $('#file-grid'), scroller = $('#grid-scroll');
let visibleItems = [], visibleFiles = [];
const virtualGrid = createVirtualGrid({ grid, scroller, makeCard,
  getPreview, renderThumbnail: (card, item, result) => renderPreview(card.querySelector('.thumb'), result, 'thumb', item),
  onRemove: card => { if (selectedCard === card) selectedCard = null; },
});
const { cardsByPath, ensureCard, renderWindow } = virtualGrid;
const dateFormat = new Intl.DateTimeFormat(locale);
function renderGrid() {
  const scrollTop = scroller.scrollTop;
  selectedCard = null;
  const items = visibleItems = state.current ? filteredItems() : [];
  virtualGrid.reset(items, displayedRecursiveMode);
  visibleFiles = items.filter(item => !item.isDirectory);
  updateRecursiveBanner();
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
      const suffix = total + (state.truncated ? t(" · 표시 한도 도달") : '');
      $('#list-status').textContent = t("하위 지원 파일 {0}개{1}", items.length, suffix);
    } else {
      const parts = [t("{0}개 항목{1}", items.length, total)];
      if (state.truncated) parts.push(t('최대 50,000개까지만 표시'));
      if (state.skippedEntriesCount) parts.push(t('읽지 못한 항목 {0}개 제외', state.skippedEntriesCount));
      if (parts.length > 1) status.dataset.state = 'warning';
      status.textContent = parts.join(' · ');
    }
  }
  $('#empty-state').hidden = items.length !== 0;
  if (!items.length) renderEmpty();
  renderWindow(scrollTop); scroller.scrollTop = scrollTop;
}
function updateRecursiveBanner() {
  const banner = $('#recursive-banner');
  banner.hidden = !state.current || !displayedRecursiveMode;
  banner.dataset.state = state.truncated ? 'limited' : (recursiveStale ? 'stale' : '');
  banner.classList.toggle('is-limited', Boolean(state.truncated));
  const refresh = $('#recursive-banner-refresh');
  if (refresh) refresh.hidden = !displayedRecursiveMode || !recursiveStale;
  const limits = { depthLimit: t('깊이 32단계 제한'), fileLimit: t('파일 5,000개 한도'), dirLimit: t('폴더 2,000개 한도') };
  $('#recursive-banner-text').textContent = [t('하위 파일 모두 보기 켜짐'), limits[state.limitReason],
    recursiveStale ? t('폴더가 변경되었습니다. 새로고침해 주세요.') : '',
    state.skippedDirsCount ? t('접근 불가 폴더 {0}개', state.skippedDirsCount) : ''].filter(Boolean).join(' · ');
}
function renderEmpty() {
  const actions = $('#empty-actions'), title = $('#empty-state h2'), note = $('#empty-state p');
  actions.replaceChildren(); note.textContent = '';
  function action(label, run) { const button = el('button', 'secondary-button', label); button.onclick = run; actions.append(button); }
  const search = $('#search-input');
  if (displayedRecursiveMode && !state.items.length && (state.truncated || state.skippedDirsCount)) {
    title.textContent = t('탐색 한도 또는 접근 불가 폴더로 일부를 확인하지 못했습니다 (확인된 범위 0개)');
    action(t('새로고침'), refresh);
  } else if (search.value.trim()) {
    title.textContent = t('검색 결과가 없습니다');
    action(t('검색어 지우기'), () => { search.value = ''; renderGrid(); search.focus(); });
    if (!displayedRecursiveMode) action(t('하위 폴더까지 찾기'), () => setRecursiveMode(true));
  } else if (state.items.length && typeFilter.getSelected().length) {
    title.textContent = t('선택한 형식 필터 때문에 파일 {0}개가 숨겨져 있습니다', state.items.length);
    action(t('필터 해제'), () => typeFilter.clear());
  } else {
    title.textContent = displayedRecursiveMode ? t('하위 폴더에 미리보기 지원 파일이 없습니다') : t('폴더가 비어 있습니다');
    note.textContent = displayedRecursiveMode ? t('다른 폴더를 선택하거나 하위 파일 모두 보기를 꺼 보세요.') : t('파일을 추가한 뒤 새로고침을 눌러 주세요.');
    action(t('새로고침'), refresh);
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
let previewEpoch = 0;
const activeBlobUrls = new Set();
const deferredBlobUrls = new Set();
const blobObserver = new MutationObserver(() => {
  const visible = new Set(Array.from(document.images, img => img.src));
  for (const url of deferredBlobUrls) {
    if (visible.has(url)) continue;
    URL.revokeObjectURL(url);
    activeBlobUrls.delete(url);
    deferredBlobUrls.delete(url);
  }
  if (!deferredBlobUrls.size) blobObserver.disconnect();
});
function revokeBlobUrl(value) {
  const url = value?._blobUrl;
  if (!url) return;
  if (Array.from(document.images).some(img => img.src === url)) {
    deferredBlobUrls.add(url);
    blobObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
  } else {
    URL.revokeObjectURL(url);
    activeBlobUrls.delete(url);
  }
  delete value._blobUrl;
}
function blobUrlFor(result) {
  if (!result.imageBlob) return result.dataUrl;
  if (!result._blobUrl) {
    result._blobUrl = URL.createObjectURL(result.imageBlob);
    activeBlobUrls.add(result._blobUrl);
  }
  return result._blobUrl;
}
function clearPreviewCache() {
  blobObserver.disconnect(); deferredBlobUrls.clear();
  for (const url of activeBlobUrls) URL.revokeObjectURL(url);
  activeBlobUrls.clear();
  for (const entry of previewCache.values()) { if (entry.value?._blobUrl) delete entry.value._blobUrl; }
  previewCache.clear(); previewPending.clear(); cacheSize = 0; previewEpoch++;
}
function estimatePreviewSize(value) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength;
  if (value instanceof Blob) return value.size;
  if (typeof value === 'string') return 16 + value.length * 2;
  if (!value || typeof value !== 'object') return 8;
  return Object.values(value).reduce((size, entry) => size + 8 + estimatePreviewSize(entry), 32);
}
function setPreviewCache(key, value) {
  const previous = previewCache.get(key);
  if (previous) {
    if (previous.value !== value) revokeBlobUrl(previous.value);
    cacheSize -= previous.size; previewCache.delete(key);
  }
  const size = estimatePreviewSize(value);
  previewCache.set(key, { value, size }); cacheSize += size;
  while ((previewCache.size > 100 || cacheSize > 64 * 1024 * 1024) && previewCache.size > 0) {
    const oldest = previewCache.keys().next().value;
    const evicted = previewCache.get(oldest);
    revokeBlobUrl(evicted.value);
    cacheSize -= evicted.size; previewCache.delete(oldest);
  }
}
async function prepareThumbnail(result) {
  if (result.kind === 'pdf') {
    const first = await renderPdf(result);
    return { ...first, isPdf: true };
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
  const epoch = previewEpoch;
  const pending = api(method, item.path, ...(options ? [options] : [])).then(async raw => {
    const thumbnail = await prepareThumbnail(raw);
    if (!thumbnail.canceled && epoch === previewEpoch && previewPending.get(key) === pending) setPreviewCache(key, thumbnail);
    return thumbnail;
  }).finally(() => { if (previewPending.get(key) === pending) previewPending.delete(key); });
  previewPending.set(key, pending);
  return pending;
}
function cachedPreview(key) {
  const cached = previewCache.get(key);
  if (cached) { previewCache.delete(key); previewCache.set(key, cached); }
  return cached?.value || previewPending.get(key);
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
  return pdf.getDocument({ data: new Uint8Array(raw.bytes), isEvalSupported: false, useSystemFonts: true, cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', stopAtErrors: true });
}
// The open document of the selected PDF (shared with page rendering) for thumbnails and outline.
async function selectedPdfDocument(session = selectedPdf) {
  if (!session || session.closed) throw new Error(t('미리보기 없음'));
  if (!session.task) {
    const raw = await selectedPdfBytes(session), pdf = await loadPdfJs();
    if (session.closed) throw new Error(t('미리보기 없음'));
    session.task ||= openPdfTask(pdf, raw);
  }
  return session.task.promise;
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
    owner.closed = true; await owner.task?.destroy().catch(() => {});
    return { kind: 'unavailable', ...archive, reason: error.name === 'PasswordException' ? t("암호로 보호된 PDF입니다. 원본 프로그램에서 확인해 주세요.") : t("PDF 미리보기를 생성하지 못했습니다. {0}", error.message === t("시간 초과") ? t("처리 시간이 초과되었습니다.") : t("파일의 호환성이나 손상 여부를 확인해 주세요.")) };
  } finally {
    clearTimeout(timeout); page?.cleanup?.();
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    if (!session) { owner.closed = true; await owner.task?.destroy().catch(() => {}); }
  }
}
const sheetIndices = new Map(), viewModes = new Map();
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
  disposeCreatorPreview(container);
  container.replaceChildren(); container.dataset.previewKind = result.kind; container.dataset.animated = String(Boolean(result.animated));
  const streamUrl = window.__TAURI__ && mode !== 'thumb' && !result.archiveEntry ? 'http://avmedia.localhost/file?path=' + encodeURIComponent(item.path) : null;
  const richOptions = { t, initialMode: mode === 'thumb' ? 'rendered' : viewModes.get(item.path),
    onModeChange: value => { if (mode !== 'thumb') viewModes.set(item.path, value); },
    onLinkClick: href => toast(href, { action: { label: t('주소 복사'), run: () => api('copyText', href).catch(() => navigator.clipboard.writeText(href)) } }),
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
    image.src = blobUrlFor(result);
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
  disposeCreatorPreview($('#detail-preview'));
  $('#detail-preview').replaceChildren(el('span', 'loading-thumb')); $('#detail-preview').dataset.previewKind = 'loading';
  updatePreviewNavigation();
  if ($('#preview-dialog').open) renderExpanded();
  try {
    let result = item.supported ? await getPreview(item, { interactive: true }) : { kind: 'unavailable', reason: t("이 형식은 내용 미리보기를 지원하지 않습니다. 탐색기에서 원본 파일을 확인해 주세요.") };
    if (id !== state.detailId) return;
    const savedIndex = archiveIndices.get(item.path);
    if (savedIndex > 0 && savedIndex < archivePageLimit(result) && savedIndex !== result.archiveEntryIndex) {
      result = await api('archiveEntry', item.path, savedIndex);
      if (id !== state.detailId) return;
    }
    if (result.isPdf) selectedPdf = {};
    if (result.kind === 'pdf') {
      selectedPdf = { raw: result }; result = await renderPdf(result, 1, selectedPdf);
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
const archiveIndices = new Map();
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
      selectedPdf = { raw: result }; result = await renderPdf(result, 1, selectedPdf);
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
async function selectedPdfBytes(session) {
  if (session.raw) return session.raw;
  const item = state.selected, index = state.preview.archiveEntryIndex;
  session.read ||= Number.isInteger(index) ? api('archiveEntry', item.path, index) : api('preview', item.path, { interactive: true });
  try {
    const raw = await session.read;
    if (raw.kind !== 'pdf') throw new Error(raw.reason || t('미리보기를 읽는 중 파일이 변경되었습니다. 다시 시도해 주세요.'));
    session.raw = raw;
    return raw;
  } finally { session.read = null; }
}
async function changePdfPage(delta, edge = 'top') {
  const session = selectedPdf;
  if (!session || session.busy) return;
  const page = state.preview.pageNumber + delta;
  if (!delta || page < 1 || page > state.preview.pageCount) return;
  session.busy = true; updateFormatControls();
  try {
    const raw = await selectedPdfBytes(session);
    if (session !== selectedPdf) return;
    const result = await renderPdf(raw, page, session);
    if (session !== selectedPdf) return;
    if (result.kind === 'unavailable') {
      selectedPdf = { raw: session.raw }; reportError(result.reason); return;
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
$('#open-default-button').onclick = () => state.selected && openDefault(state.selected).catch(reportError);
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
    const raw = await selectedPdfBytes(session);
    return renderPdf(raw, result.pageNumber, session, 3200);
  }
  return getPreview(state.selected, { fullResolution: true, archiveEntryIndex: result.archiveEntryIndex });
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
  else { disposeCreatorPreview($('#modal-preview')); $('#modal-preview').replaceChildren(el('span', 'loading-thumb')); $('#modal-preview').dataset.previewKind = 'loading'; }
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
  resetZoom(); disposeCreatorPreview($('#modal-preview')); largeView.closed(); expandedKey = null;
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
  let wheelTotal = 0, lastWheel = 0, lastNavigation = -Infinity;
  surface.addEventListener('contextmenu', event => {
    if (event.target.closest('button, input, textarea, select, .model3d-stage, audio') || !state.selected) return;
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
    { separator: true }, { label: t("새로고침"), icon: 'refresh', shortcut: 'F5', action: refresh },
  ], t("폴더 관리"));
}
const regenerating = new Set();
async function regeneratePreview(item) {
  if (regenerating.has(item.path)) return;
  regenerating.add(item.path);
  const key = `${item.path}:${item.modified}:${item.size}`, epoch = previewEpoch;
  try {
    const tierKeys = ['thumb:' + key, 'full:' + key];
    await Promise.allSettled(tierKeys.map(tierKey => previewPending.get(tierKey)));
    if (epoch !== previewEpoch) return;
    for (const tierKey of tierKeys) {
      const previous = previewCache.get(tierKey);
      if (previous) { revokeBlobUrl(previous.value); cacheSize -= previous.size; previewCache.delete(tierKey); }
    }
    const value = await loadPreview('full:' + key, item, 'regeneratePreview');
    if (epoch !== previewEpoch) return;
    const card = cardsByPath.get(item.path);
    if (card?.isConnected) renderPreview(card.querySelector('.thumb'), value, 'thumb', item);
    if (state.selected?.path === item.path) await selectFile(item, card);
    if (value.thumbFailed) { toast(t('3D 썸네일을 다시 생성하지 못했습니다.'), { type: 'error' }); return; }
    toast(value.kind === 'unavailable' ? t("미리보기를 만들 수 없습니다. 파일 정보를 확인해 주세요.") : t("선택한 파일의 썸네일을 다시 생성했습니다."));
  } finally { regenerating.delete(item.path); }
}
function showFileContext(event, item) {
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
    { label: t("해당 썸네일 다시 생성"), icon: 'refresh', disabled: !item.supported || regenerating.has(item.path), action: () => regeneratePreview(item) },
  ], t("파일 관리"));
}
$('.main-pane').addEventListener('contextmenu', event => {
  if (event.target.closest('.file-card, input, select, button, a')) return;
  contextMenu.show(event, [
    { label: t("새로고침"), icon: 'refresh', shortcut: 'F5', disabled: !state.current, action: refresh },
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
  if (event.key === 'F5') { event.preventDefault(); refresh(); return; }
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
window.addEventListener('viewer-dir-changed', event => {
  if (state.recursiveMode) {
    directoryRevision++;
    recursiveStale = true;
    updateRecursiveBanner();
  }
  const directory = pathKey(event.detail);
  const affected = result => result?.dependencies?.some(dep => {
    const path = pathKey(typeof dep === 'string' ? dep : dep.path);
    return path === directory || path.startsWith(directory + '/');
  });
  const updateDetail = affected(state.preview);
  let invalidated = false;
  for (const [key, cached] of previewCache) {
    if (!affected(cached.value)) continue;
    revokeBlobUrl(cached.value);
    cacheSize -= cached.size; previewCache.delete(key); invalidated = true;
  }
  if (state.current && directory === pathKey(state.current) && !isLoading && !rootPending && !state.recursiveMode) {
    navigate(state.current, false, null, { preserve: true, reloadSelected: updateDetail, background: true });
  } else if (invalidated || updateDetail) {
    renderGrid();
    if (updateDetail && state.selected) selectFile(state.selected);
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
  else if (state.current) navigate(state.current, false, null, { preserve: true, reloadSelected: true });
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
