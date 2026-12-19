import { t, html, locale } from './i18n.js';
export function createBookmarkManagement({ api, icon, toast, contextMenu, getState, change, open, closeFolders }) {
  const same = (a, b) => Boolean(a && b) && a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
  const make = (tag, className, text) => { const node = document.createElement(tag); node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const displayName = path => Object.entries(getState().labels).find(([key]) => same(key, path))?.[1] || path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  const manager = make('dialog', 'bookmark-dialog'); manager.id = 'bookmark-manager'; manager.setAttribute('aria-label', t("북마크 관리"));
  manager.innerHTML = html("<div class=\"dialog-bar\"><strong>북마크 관리</strong><button type=\"button\" class=\"icon-button\" aria-label=\"북마크 관리 닫기\"></button></div><ul id=\"bookmark-manager-list\" aria-label=\"북마크 관리 목록\"></ul><footer class=\"manager-footer\"><p>드래그로 순서 변경 · 우클릭으로 관리</p><button type=\"button\" class=\"secondary-button\">폴더 추가</button></footer>");
  const editor = make('dialog', 'bookmark-dialog'); editor.id = 'bookmark-editor'; editor.setAttribute('aria-label', t("북마크 표시 이름 변경"));
  editor.innerHTML = html("<div class=\"dialog-bar\"><strong>표시 이름 변경</strong><button type=\"button\" class=\"icon-button\" aria-label=\"이름 변경 닫기\"></button></div><form><label for=\"bookmark-name-input\">북마크 표시 이름</label><input id=\"bookmark-name-input\" maxlength=\"80\" autocomplete=\"off\"><p class=\"field-note\">실제 폴더 이름은 바뀌지 않습니다. 비우면 원래 폴더 이름을 사용합니다.</p><p class=\"form-error\" role=\"status\"></p><div class=\"dialog-buttons\"><button type=\"button\" class=\"secondary-button\">취소</button><button type=\"submit\" class=\"primary-button\">저장</button></div></form>");
  for (const dialog of [manager, editor]) dialog.querySelector('.icon-button').append(icon('close'));
  document.body.append(manager, editor);
  manager.querySelector('.icon-button').onclick = () => manager.close();
  manager.querySelector('.manager-footer button').onclick = () => change('chooseFavorite');
  editor.querySelector('.icon-button').onclick = editor.querySelector('.secondary-button').onclick = () => editor.close();
  manager.addEventListener('close', () => { if (!manager.open) manager.querySelector('ul').replaceChildren(); });
  editor.addEventListener('close', () => { if (!editor.open) editor.querySelector('form').onsubmit = null; });
  function show() { closeFolders(); render(true); if (!manager.open) manager.showModal(); }
  function rename(path) {
    editor.querySelector('input').value = displayName(path); editor.querySelector('.form-error').textContent = '';
    editor.querySelector('form').onsubmit = async event => {
      event.preventDefault(); const button = editor.querySelector('[type=submit]'); button.disabled = true;
      if (await change('editBookmark', path, { type: 'rename', name: editor.querySelector('input').value })) editor.close();
      else editor.querySelector('.form-error').textContent = t("이름을 저장하지 못했습니다. 입력 내용을 확인해 주세요.");
      button.disabled = false;
    };
    editor.showModal(); editor.querySelector('input').focus(); editor.querySelector('input').select();
  }
  function items(path) {
    const { favorites, busy } = getState(), index = favorites.findIndex(item => same(item, path));
    return [
      { label: t("폴더 열기"), icon: 'folder', action: () => { if (manager.open) manager.close(); return open(path, path); } },
      { label: t("탐색기에서 보기"), icon: 'external', action: () => api('reveal', path, path) },
      { separator: true },
      { label: t("표시 이름 변경"), action: () => rename(path), disabled: busy },
      { label: t("순서 이동"), disabled: busy, children: [['first', t("맨 앞으로")], ['left', t("왼쪽으로")], ['right', t("오른쪽으로")], ['last', t("맨 뒤로")]].map(([direction, label]) => ({ label, disabled: ['first', 'left'].includes(direction) ? index === 0 : index === favorites.length - 1, action: () => change('editBookmark', path, { type: 'move', direction }) })) },
      { label: t("연결 폴더 변경…"), icon: 'folder-plus', disabled: busy, action: () => change('chooseBookmarkTarget', path) },
      { label: t("경로 복사"), action: async () => { await api('copyLocation', path, 'path', path); toast(t("폴더 경로를 복사했습니다.")); } },
      { separator: true },
      { label: t("북마크 삭제"), icon: 'close', disabled: busy, action: () => change('removeFavorite', path) },
    ];
  }
  function context(event, path) { contextMenu.show(event, items(path), t("{0} 북마크 관리", displayName(path))); }
  function attachDrag(row, path, vertical = false) {
    // Pointer dragging coexists with Tauri's native external folder drops on Windows.
    row.draggable = false;
    let drag = null, suppressClick = false;
    const clearMarkers = () => document.querySelectorAll('.drag-before,.drag-after').forEach(node => node.classList.remove('drag-before', 'drag-after'));
    row.addEventListener('pointerdown', event => {
      if (event.button !== 0 || getState().busy || event.target.closest('.icon-button,.bookmark-expand')) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false };
    });
    row.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId) return;
      if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      if (!drag.active) { drag.active = true; row.setPointerCapture(event.pointerId); closeFolders(); contextMenu.close(); }
      event.preventDefault(); clearMarkers();
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(vertical ? '.manager-bookmark' : '.bookmark');
      drag.target = target && target !== row ? target : null;
      if (drag.target) {
        const rect = target.getBoundingClientRect(); drag.after = vertical ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
        target.classList.add(drag.after ? 'drag-after' : 'drag-before');
      }
    });
    function finish(event) {
      if (!drag || drag.id !== event.pointerId) return;
      const previous = drag; drag = null; clearMarkers();
      if (row.hasPointerCapture(event.pointerId)) row.releasePointerCapture(event.pointerId);
      if (previous.active) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      if (event.type === 'pointerup' && previous.target) change('editBookmark', path, { type: 'place', target: previous.target.dataset.path, after: previous.after });
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) row.addEventListener(type, finish);
    row.addEventListener('click', event => { if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  }
  function render(opening = false) {
    if (!opening && !manager.open) return;
    const { favorites, busy } = getState(), container = manager.querySelector('ul'); container.replaceChildren();
    if (!favorites.length) container.append(make('p', 'bookmark-menu-note', t("등록한 북마크가 없습니다.")));
    for (const [index, path] of favorites.entries()) {
      const row = make('li', 'manager-bookmark'); row.dataset.path = path;
      const button = make('button', 'manager-open'); button.title = path;
      const label = make('span', 'manager-label'); label.append(make('strong', '', displayName(path)), make('small', '', path));
      button.append(icon('folder'), label); button.onclick = () => { manager.close(); open(path, path); }; row.append(button);
      for (const [direction, text] of [['left', t("앞으로 이동")], ['right', t("뒤로 이동")]]) {
        const control = make('button', 'icon-button'); control.setAttribute('aria-label', `${displayName(path)} ${text}`); control.title = text; control.append(icon(direction === 'left' ? 'back' : 'chevron'));
        control.disabled = busy || (direction === 'left' ? index === 0 : index === favorites.length - 1);
        control.onclick = () => change('editBookmark', path, { type: 'move', direction }); row.append(control);
      }
      const more = make('button', 'icon-button', '•••'); more.setAttribute('aria-label', t("{0} 관리 메뉴", displayName(path))); more.onclick = event => context(event, path); row.append(more);
      row.addEventListener('contextmenu', event => context(event, path)); attachDrag(row, path, true); container.append(row);
    }
  }
  return { show, context, render, attachDrag, displayName };
}
