import { t, html, locale } from './i18n.js';
export function createContextMenu({ icon, onError, onShow }) {
  let chain = [], trigger, timer;
  function trim(depth) {
    clearTimeout(timer);
    for (const entry of chain.splice(depth + 1)) { entry.anchor?.setAttribute('aria-expanded', 'false'); entry.menu.remove(); }
  }
  function close(restore = false) { trim(-1); if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true }); trigger = null; }
  function position(menu, x, y, parent) {
    const rect = menu.getBoundingClientRect();
    if (x + rect.width > innerWidth - 6) x = parent ? parent.left - rect.width : innerWidth - rect.width - 6;
    menu.style.left = `${Math.max(6, x)}px`; menu.style.top = `${Math.max(6, Math.min(y, innerHeight - rect.height - 6))}px`;
  }
  function build(items, depth, x, y, anchor, label) {
    trim(depth - 1);
    const menu = document.createElement('div'); menu.className = 'context-menu'; menu.popover = 'manual';
    menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', label);
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    (dialog || document.body).append(menu);
    const entry = { menu, anchor, items }; chain.push(entry);
    if (anchor) anchor.setAttribute('aria-expanded', 'true');
    for (const item of items) {
      if (item.separator) { const line = document.createElement('div'); line.className = 'context-divider'; line.setAttribute('role', 'separator'); menu.append(line); continue; }
      const button = document.createElement('button'); button.type = 'button'; button.className = 'context-item'; button.disabled = Boolean(item.disabled);
      button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      button.setAttribute('aria-label', item.label);
      if (item.shortcut) button.setAttribute('aria-keyshortcuts', item.shortcut);
      if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
      const marker = document.createElement('span'); marker.className = 'context-icon';
      if (item.checked) marker.textContent = '✓'; else if (item.icon) marker.append(icon(item.icon));
      const text = document.createElement('span'); text.className = 'context-label'; text.textContent = item.label; button.append(marker, text);
      const submenu = () => {
        if (chain[depth + 1]?.anchor === button) return chain[depth + 1].menu;
        const r = button.getBoundingClientRect();
        return build(item.children, depth + 1, r.right, r.top, button, item.label);
      };
      if (item.children) {
        button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false'); button.append(icon('chevron'));
        button.addEventListener('click', () => submenu().querySelector('button:not(:disabled)')?.focus());
        button.addEventListener('pointerenter', () => { clearTimeout(timer); timer = setTimeout(submenu, 160); });
        button.openSubmenu = submenu;
      } else {
        if (item.shortcut) { const shortcut = document.createElement('small'); shortcut.textContent = item.shortcut; button.append(shortcut); }
        button.addEventListener('pointerenter', () => { clearTimeout(timer); timer = setTimeout(() => trim(depth), 160); });
        button.addEventListener('click', async () => { close(true); try { await item.action?.(); } catch (error) { onError(error.message); } });
      }
      menu.append(button);
    }
    menu.addEventListener('pointerenter', () => clearTimeout(timer));
    menu.addEventListener('scroll', () => trim(depth));
    menu.showPopover(); position(menu, x, y, anchor?.getBoundingClientRect());
    return menu;
  }
  document.addEventListener('pointerdown', event => { if (chain.length && !event.target.closest('.context-menu')) close(); }, true);
  document.addEventListener('keydown', event => {
    if (!chain.length) return;
    const depth = chain.findIndex(entry => entry.menu.contains(document.activeElement));
    const active = chain[depth < 0 ? chain.length - 1 : depth], level = chain.indexOf(active);
    const buttons = [...active.menu.querySelectorAll(':scope > button:not(:disabled)')], index = buttons.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowRight', 'ArrowLeft', 'Escape', 'Enter', ' '].includes(event.key)) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === 'Escape' || event.key === 'ArrowLeft') {
        if (!level) close(true); else { const anchor = active.anchor; trim(level - 1); anchor.focus(); }
      } else if (event.key === 'ArrowRight') document.activeElement?.openSubmenu?.().querySelector('button:not(:disabled)')?.focus();
      else if (event.key === 'Enter' || event.key === ' ') document.activeElement?.closest('.context-item')?.click();
      else {
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    } else if (event.key === 'Tab') close();
  }, true);
  window.addEventListener('resize', () => close());
  document.addEventListener('close', event => { if (event.target.tagName === 'DIALOG') close(); }, true);
  return {
    close,
    show(event, items, label = t("관리 메뉴")) {
      event.preventDefault?.(); event.stopPropagation?.(); close(); onShow?.();
      trigger = event.target?.closest('button, [tabindex]') || document.activeElement;
      const rect = trigger?.getBoundingClientRect();
      const menu = build(items, 0, event.clientX || rect?.left || 6, event.clientY || rect?.bottom || 6, null, label);
      menu.querySelector('button:not(:disabled)')?.focus();
    },
  };
}
