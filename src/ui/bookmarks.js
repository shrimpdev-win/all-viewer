import { t, html, locale } from './i18n.js';
import { createBookmarkManagement } from './bookmark-management.js';
// Bookmark menus read their own folder scope; opening a menu never navigates.
export function createBookmarks({ api, icon, toast, getCurrent, onOpen, contextMenu }) {
  const $ = selector => document.querySelector(selector);
  const list = $('#bookmarks-list'), host = $('#bookmark-menus');
  const add = $('#bookmark-add'), overflow = $('#bookmarks-overflow');
  const same = (a, b) => Boolean(a && b) && a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
  const name = path => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  const element = (tag, className, text) => {
    const node = document.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let favorites = [], labels = {}, ready = false, busy = false, menus = [], hidden = [], rootAnchor, hoverTimer;
  const management = createBookmarkManagement({ api, icon, toast, contextMenu, getState: () => ({ favorites, labels, busy }), change, open, closeFolders: close });

  function closeAfter(depth) {
    clearTimeout(hoverTimer);
    for (const entry of menus.splice(depth + 1)) {
      entry.anchor?.setAttribute('aria-expanded', 'false'); entry.anchor?.removeAttribute('aria-controls'); entry.menu.remove();
    }
  }
  function close(focus = false) {
    closeAfter(-1);
    if (focus && rootAnchor?.isConnected) rootAnchor.focus();
    rootAnchor = null;
  }
  function position(menu, anchor, nested) {
    const rect = (!nested && anchor.closest('.bookmark') || anchor).getBoundingClientRect(), bounds = menu.getBoundingClientRect();
    let x = nested ? rect.right : rect.left;
    if (x + bounds.width > innerWidth - 6) x = nested ? rect.left - bounds.width : innerWidth - bounds.width - 6;
    let y = nested ? rect.top : rect.bottom;
    if (y + bounds.height > innerHeight - 6) y = innerHeight - bounds.height - 6;
    menu.style.left = `${Math.max(6, x)}px`; menu.style.top = `${Math.max(6, y)}px`;
  }
  function makeMenu(anchor, depth, label) {
    contextMenu.close();
    closeAfter(depth - 1);
    if (depth === 0) rootAnchor = anchor;
    const menu = element('div', 'bookmark-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', label);
    menu.id = `bookmark-menu-${depth}`;
    anchor.setAttribute('aria-expanded', 'true'); anchor.setAttribute('aria-controls', menu.id);
    host.append(menu); menus.push({ menu, anchor });
    menu.addEventListener('pointerenter', () => clearTimeout(hoverTimer));
    // Scrolling invalidates a cascading submenu's attachment point.
    menu.addEventListener('scroll', () => closeAfter(depth));
    menu.addEventListener('keydown', event => {
      const items = [...menu.querySelectorAll(':scope > button:not(:disabled)')];
      const index = items.indexOf(document.activeElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      } else if (event.key === 'Escape' || event.key === 'ArrowLeft') {
        event.preventDefault(); event.stopPropagation();
        if (depth === 0) close(true); else { closeAfter(depth - 1); anchor.focus(); }
      } else if (event.key === 'Tab') close();
    });
    position(menu, anchor, depth > 0);
    return menu;
  }
  function action(menu, label, glyph, handler, depth) {
    const button = element('button', 'bookmark-menu-item'); button.type = 'button'; button.setAttribute('role', 'menuitem');
    button.append(icon(glyph), element('span', 'bookmark-menu-label', label));
    button.addEventListener('click', handler);
    button.addEventListener('pointerenter', () => { clearTimeout(hoverTimer); hoverTimer = setTimeout(() => closeAfter(depth), 180); });
    menu.append(button); return button;
  }
  function folderEntry(menu, root, folder, depth) {
    const button = action(menu, folder.name, 'folder', () => showFolder(root, folder.path, button, depth + 1), depth);
    button.title = folder.path; button.dataset.path = folder.path;
    button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false'); button.append(icon('chevron'));
    button.addEventListener('contextmenu', event => {
      if (same(root, folder.path)) { management.context(event, root); return; }
      contextMenu.show(event, [
        { label: t("폴더 열기"), icon: 'folder', action: () => open(root, folder.path) },
        { label: t("북마크 추가"), icon: 'star', action: () => change('addFavorite', folder.path) },
        { label: t("탐색기에서 보기"), icon: 'external', action: () => api('reveal', folder.path, root) },
        { label: t("경로 복사"), action: async () => { await api('copyLocation', folder.path, 'path', root); toast(t("폴더 경로를 복사했습니다.")); } },
      ], t("폴더 관리"));
    });
    button.addEventListener('pointerenter', () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => { if (button.isConnected) showFolder(root, folder.path, button, depth + 1); }, 180);
    });
    button.addEventListener('keydown', event => {
      if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation(); showFolder(root, folder.path, button, depth + 1, true);
      }
    });
    return button;
  }
  async function open(root, target) {
    close();
    try { await onOpen(root, target); }
    catch (error) { toast(t("북마크 폴더를 열 수 없습니다. {0}", error.message), { type: 'error' }); }
  }
  async function showFolder(root, target, anchor, depth = 0, focus = false) {
    if (menus[depth]?.anchor === anchor) { if (focus) menus[depth].menu.querySelector('button')?.focus(); return; }
    const menu = makeMenu(anchor, depth, t("{0} 하위 폴더", name(target)));
    action(menu, t("폴더 열기"), 'folder', () => open(root, target), depth);
    const divider = element('div', 'bookmark-menu-divider'); divider.setAttribute('role', 'separator'); menu.append(divider);
    const note = element('p', 'bookmark-menu-note', t("폴더를 불러오는 중…")); note.setAttribute('role', 'status'); menu.append(note);
    position(menu, anchor, depth > 0);
    if (focus) menu.querySelector('button').focus();
    try {
      const { items } = await api('bookmarkFolders', root, target);
      if (!menu.isConnected) return;
      note.remove();
      for (const folder of items) folderEntry(menu, root, folder, depth);
      if (!items.length) menu.append(element('p', 'bookmark-menu-note', t("하위 폴더 없음")));
    } catch (error) { if (menu.isConnected) note.textContent = error.message; }
    if (menu.isConnected) position(menu, anchor, depth > 0);
  }
  function updateCurrent() {
    add.disabled = !ready || busy;
    const saved = favorites.some(path => same(path, getCurrent()));
    const label = saved ? t('북마크됨') : t('북마크 추가');
    add.setAttribute('aria-pressed', String(saved));
    add.replaceChildren(icon('star'), document.createTextNode(label));
    for (const row of list.children) {
      const active = same(row.dataset.path, getCurrent()); row.classList.toggle('active', active);
      if (active) row.querySelector('.bookmark-open').setAttribute('aria-current', 'location');
      else row.querySelector('.bookmark-open').removeAttribute('aria-current');
    }
  }
  function fit() {
    close(); hidden = []; overflow.hidden = true;
    const rows = [...list.children]; rows.forEach(row => { row.hidden = false; });
    if (list.scrollWidth > $('#bookmarks-track').clientWidth) {
      overflow.hidden = false;
      let used = 0; const available = $('#bookmarks-track').clientWidth;
      const widths = rows.map(row => row.getBoundingClientRect().width);
      for (const [index, row] of rows.entries()) {
        used += widths[index] + 6;
        if (used > available) { row.hidden = true; hidden.push(row.dataset.path); }
      }
    }
  }
  function render() {
    close(); list.replaceChildren(); $('#bookmarks-empty').hidden = favorites.length > 0;
    for (const path of favorites) {
      const row = element('li', 'bookmark'); row.dataset.path = path;
      const button = element('button', 'bookmark-open'); button.title = path; button.setAttribute('aria-label', t("북마크 {0} 열기", management.displayName(path)));
      button.append(icon('folder'), element('span', '', management.displayName(path))); button.addEventListener('click', () => open(path, path));
      const expand = element('button', 'bookmark-expand'); expand.title = t("{0} 하위 폴더 펼치기", management.displayName(path)); expand.setAttribute('aria-label', expand.title);
      expand.setAttribute('aria-haspopup', 'menu'); expand.setAttribute('aria-expanded', 'false'); expand.append(icon('chevron'));
      expand.addEventListener('click', () => menus[0]?.anchor === expand ? close() : showFolder(path, path, expand));
      for (const control of [button, expand]) control.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); showFolder(path, path, expand, 0, true); }
      });
      row.addEventListener('contextmenu', event => management.context(event, path)); management.attachDrag(row, path);
      row.append(button, expand); list.append(row);
    }
    updateCurrent(); fit(); management.render();
  }
  async function change(method, ...args) {
    if (!ready || busy) return false;
    busy = true; close(); updateCurrent();
    try {
      const snapshot = { type: 'restore', favorites: [...favorites], labels: { ...labels } };
      const next = await api(method, ...args);
      if (next === null) return false;
      const saved = Array.isArray(next) ? { favorites: next, labels: Object.fromEntries(Object.entries(labels).filter(([path]) => next.some(entry => same(path, entry)))) } : next;
      favorites = saved.favorites; labels = saved.labels || {}; render();
      toast(method === 'removeFavorite' ? t("북마크에서 삭제했습니다.") : method === 'addFavorite' || method === 'chooseFavorite' ? t("북마크에 추가했습니다.") : t("북마크를 변경했습니다."), method === 'removeFavorite'
        ? { action: { label: t('실행 취소'), run: () => change('editBookmark', null, snapshot) } } : {});
      return true;
    } catch (error) { toast(t("북마크를 변경하지 못했습니다. {0}", error.message), { type: 'error' }); }
    finally { busy = false; updateCurrent(); management.render(); }
  }
  function toggleCurrent() {
    const current = getCurrent();
    if (current) return change(favorites.some(path => same(path, current)) ? 'removeFavorite' : 'addFavorite', current);
  }
  add.addEventListener('click', () => {
    if (rootAnchor === add) { close(); return; }
    const menu = makeMenu(add, 0, t("북마크 추가"));
    const current = getCurrent(), saved = favorites.some(path => same(path, current));
    if (!saved) action(menu, t("현재 폴더 추가"), 'star', toggleCurrent, 0).disabled = !current;
    action(menu, t("다른 폴더 선택…"), 'folder-plus', () => change('chooseFavorite'), 0);
    action(menu, t("북마크 관리"), 'grid', () => management.show(), 0);
    if (saved) {
      const divider = element('div', 'bookmark-menu-divider'); divider.setAttribute('role', 'separator'); menu.append(divider);
      action(menu, t("현재 폴더 북마크 해제"), 'star', toggleCurrent, 0);
    }
    position(menu, add, false); menu.querySelector('button:not(:disabled)')?.focus();
  });
  overflow.addEventListener('click', () => {
    if (rootAnchor === overflow) { close(); return; }
    const menu = makeMenu(overflow, 0, t("더 많은 북마크"));
    for (const path of hidden) folderEntry(menu, path, { path, name: management.displayName(path) }, 0);
    position(menu, overflow, false); menu.querySelector('button')?.focus();
  });
  document.addEventListener('pointerdown', event => { if (!host.contains(event.target) && !event.target.closest('#bookmark-bar')) close(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && menus.length) { event.preventDefault(); close(true); } });
  new ResizeObserver(fit).observe($('#bookmarks-track'));
  window.addEventListener('resize', () => close());
  $('#bookmark-bar').addEventListener('contextmenu', event => {
    contextMenu.show(event, [
      { label: t("현재 폴더 추가"), icon: 'star', disabled: !getCurrent() || busy, action: () => change('addFavorite', getCurrent()) },
      { label: t("다른 폴더 추가…"), icon: 'folder-plus', disabled: busy, action: () => change('chooseFavorite') },
      { separator: true }, { label: t("북마크 관리"), icon: 'grid', action: () => management.show() },
    ], t("북마크 바 관리"));
  });
  return { initialize(paths, names = {}) { favorites = paths; labels = names; ready = true; render(); }, updateCurrent, toggleCurrent, close, add: path => change('addFavorite', path) };
}
