import { t } from './i18n.js';

// Large-view chrome: the info line and tool bar float over the content and fade out while
// the pointer rests (unless pinned), plus a left rail for long documents: PDF page
// thumbnails and outline, Markdown headings. The PDF parts come from app.js through `pdf`.
const PIN_KEY = 'large-view-pinned', RAIL_KEY = 'large-view-rail';
export function createLargeView({ pdf }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#preview-dialog'), rail = $('#modal-rail'), list = $('#modal-rail-list');
  let idleTimer = null, lastPointer = null, holdUntil = 0;
  let kind = null, docKey = null, tab = 'pages', token = 0, observer = null, current = 0;
  let outlineItems = null, outlineLoading = null, headingNodes = [], returnTarget = null, returnTimer = null, scrollWatch = null;

  // ---------- auto-hiding chrome ----------
  const isPinned = () => localStorage.getItem(PIN_KEY) === '1';
  function syncPin() {
    const pinned = isPinned();
    dialog.classList.toggle('lv-pinned', pinned);
    $('#modal-pin').setAttribute('aria-pressed', String(pinned));
    $('#modal-pin').title = pinned ? t('도구 자동 숨김으로 바꾸기 (P)') : t('도구 항상 표시 (P)');
  }
  function togglePin() { localStorage.setItem(PIN_KEY, isPinned() ? '0' : '1'); syncPin(); reveal(); }
  function chromeBusy() {
    if (dialog.querySelector('.lv-chrome:hover, .rich-preview-bar:hover, .preview-arrow:hover, .lv-return:hover, .lv-rail:hover')) return true;
    const active = document.activeElement;
    return Boolean(active && active.id !== 'close-preview' && active.closest('#preview-dialog .lv-chrome, #preview-dialog .rich-preview-bar') && active.matches(':focus-visible'));
  }
  function hideLater(ms) {
    clearTimeout(idleTimer);
    ms = Math.max(ms, holdUntil - performance.now());
    idleTimer = setTimeout(function idle() {
      if (!dialog.open) return;
      if (chromeBusy()) { idleTimer = setTimeout(idle, 700); return; }
      dialog.classList.add('lv-idle');
    }, ms);
  }
  // hold: keep the chrome up at least this long (file opened/changed), even if the pointer
  // immediately rests over an HTML frame.
  function reveal(ms = 1800, hold = false) { if (hold) holdUntil = performance.now() + ms; dialog.classList.remove('lv-idle'); hideLater(ms); }
  dialog.addEventListener('pointermove', event => {
    if (lastPointer && Math.hypot(event.clientX - lastPointer.x, event.clientY - lastPointer.y) < 3) return;
    lastPointer = { x: event.clientX, y: event.clientY };
    reveal();
  });
  dialog.addEventListener('pointerdown', () => reveal());
  // The pointer moved into an iframe (HTML preview): the dialog stops seeing it, so fade soon.
  dialog.addEventListener('pointerover', event => { if (event.target.matches('iframe')) hideLater(500); });
  dialog.addEventListener('focusin', event => { if (event.target.closest('.lv-chrome, .rich-preview-bar, .lv-rail') && event.target.matches(':focus-visible')) reveal(); });
  dialog.addEventListener('keyup', event => { if (event.key === 'Tab') reveal(); });
  $('#modal-pin').addEventListener('click', togglePin);

  // ---------- long-document rail ----------
  const wantsRail = () => localStorage.getItem(RAIL_KEY) !== '0';
  function setRailOpen(open, remember = false) {
    if (remember) localStorage.setItem(RAIL_KEY, open ? '1' : '0');
    const shown = Boolean(open && kind);
    rail.hidden = !shown; dialog.classList.toggle('lv-rail-open', shown);
    $('#modal-rail-toggle').setAttribute('aria-pressed', String(shown));
    if (shown) renderTab();
  }
  function toggleRail() { if (kind) setRailOpen(rail.hidden, true); }
  $('#modal-rail-toggle').addEventListener('click', toggleRail);
  rail.querySelector('.lv-rail-close').addEventListener('click', () => setRailOpen(false, true));
  for (const button of rail.querySelectorAll('[data-rail-tab]')) button.addEventListener('click', () => { tab = button.dataset.railTab; renderTab(); });

  function stage() { return $('#modal-preview .rich-preview-stage'); }
  function markdownHeadings() {
    const root = $('#modal-preview .md-preview');
    return root && root.offsetParent !== null ? [...root.querySelectorAll('h1, h2, h3')].filter(node => node.textContent.trim()) : [];
  }
  function setStatus(text) { $('#modal-rail-status').textContent = text || ''; }
  function syncTabs(hasPages, hasOutline) {
    const [pagesTab, outlineTab] = rail.querySelectorAll('[data-rail-tab]');
    pagesTab.hidden = !hasPages; outlineTab.hidden = !hasOutline;
    if (tab === 'pages' && !hasPages) tab = 'outline';
    if (tab === 'outline' && !hasOutline) tab = 'pages';
    for (const button of [pagesTab, outlineTab]) button.setAttribute('aria-selected', String(button.dataset.railTab === tab));
  }
  function renderTab() {
    if (rail.hidden) return;
    observer?.disconnect(); observer = null;
    const myToken = ++token;
    if (kind === 'markdown') {
      headingNodes = markdownHeadings();
      syncTabs(false, true);
      list.replaceChildren(...headingNodes.map((node, index) => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'lv-outline-item'; button.textContent = node.textContent.trim();
        button.style.paddingLeft = (8 + (Number(node.tagName[1]) - 1) * 12) + 'px';
        button.dataset.index = String(index);
        button.onclick = () => jumpToHeading(index);
        return button;
      }));
      setStatus(t('제목 {0}개', headingNodes.length)); syncHeading();
      return;
    }
    if (kind !== 'pdf') return;
    const info = pdf.info();
    syncTabs(true, outlineItems === null || outlineItems.length > 0);
    if (outlineItems === null && !outlineLoading) {
      const myDoc = docKey;
      outlineLoading = pdf.outline().catch(() => []).then(items => {
        if (docKey !== myDoc) return;
        outlineItems = items; outlineLoading = null;
        if (tab === 'outline' || !items.length) renderTab(); else syncTabs(true, true);
      });
    }
    if (tab === 'outline') {
      const items = outlineItems || [];
      list.replaceChildren(...items.map(item => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'lv-outline-item';
        button.style.paddingLeft = (8 + Math.min(item.level, 3) * 12) + 'px';
        if (item.page) { const page = document.createElement('span'); page.className = 'lv-outline-page'; page.textContent = String(item.page); button.append(page); }
        button.append(item.title || '—');
        button.disabled = !item.page; button.dataset.page = String(item.page || '');
        button.onclick = () => item.page && jumpToPage(item.page);
        return button;
      }));
      if (outlineItems === null) setStatus(t('목차를 읽는 중…'));
      else setStatus(t('{0} / {1}쪽', info.pageNumber, info.pageCount));
      syncCurrent(false);
      return;
    }
    const count = info.pageCount;
    const queue = [], loading = new Set();
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) { const n = Number(entry.target.dataset.page); observer?.unobserve(entry.target); queue.push(n); }
      pump();
    }, { root: list, rootMargin: '400px 0px' });
    function pump() {
      while (loading.size < 2 && queue.length) {
        const n = queue.shift(); loading.add(n);
        pdf.thumbnail(n).then(({ url, ratio }) => {
          if (myToken !== token) { URL.revokeObjectURL(url); return; }
          const box = list.querySelector(`.lv-thumb[data-page="${n}"] .lv-thumb-box`);
          if (!box) return;
          box.style.setProperty('--lv-thumb-ratio', String(ratio));
          const image = document.createElement('img'); image.alt = ''; image.src = url; image.decoding = 'async';
          image.onload = () => URL.revokeObjectURL(url);
          box.replaceChildren(image);
        }).catch(() => {}).finally(() => { loading.delete(n); if (myToken === token) pump(); });
      }
    }
    const buttons = [];
    for (let n = 1; n <= count; n++) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'lv-thumb'; button.dataset.page = String(n);
      button.setAttribute('aria-label', t('{0}쪽으로 이동', n));
      const box = document.createElement('span'); box.className = 'lv-thumb-box';
      button.append(box, String(n));
      button.onclick = () => jumpToPage(n);
      buttons.push(button);
    }
    list.replaceChildren(...buttons);
    for (const button of buttons) observer.observe(button);
    setStatus(t('{0} / {1}쪽', info.pageNumber, info.pageCount));
    syncCurrent(true);
  }
  function syncCurrent(scroll) {
    if (kind !== 'pdf') return;
    const info = pdf.info(); if (!info) return;
    current = info.pageNumber;
    for (const node of list.querySelectorAll('.lv-thumb')) {
      const on = Number(node.dataset.page) === current;
      if (on) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current');
      if (on && scroll) node.scrollIntoView({ block: 'nearest' });
    }
    let best = null;
    for (const node of list.querySelectorAll('.lv-outline-item[data-page]')) { const page = Number(node.dataset.page); if (page && page <= current && (!best || page >= Number(best.dataset.page))) best = node; }
    for (const node of list.querySelectorAll('.lv-outline-item')) node.setAttribute('aria-current', String(node === best));
    if (!rail.hidden) setStatus(t('{0} / {1}쪽', info.pageNumber, info.pageCount));
  }
  function syncHeading() {
    const box = stage(); if (!box || kind !== 'markdown') return;
    const top = box.getBoundingClientRect().top + 24;
    let index = 0;
    headingNodes.forEach((node, i) => { if (node.getBoundingClientRect().top <= top) index = i; });
    for (const node of list.querySelectorAll('.lv-outline-item')) node.setAttribute('aria-current', String(Number(node.dataset.index) === index));
  }
  function offerReturn(label, run) {
    clearTimeout(returnTimer);
    const button = $('#modal-return');
    button.textContent = label; button.hidden = false;
    button.onclick = () => { button.hidden = true; run(); };
    returnTimer = setTimeout(() => { button.hidden = true; }, 12000);
  }
  function hideReturn() { clearTimeout(returnTimer); $('#modal-return').hidden = true; }
  function jumpToPage(page) {
    const info = pdf.info(); if (!info || page === info.pageNumber) return;
    const from = info.pageNumber;
    if (Math.abs(page - from) > 1) offerReturn(t('◀ {0}쪽으로 돌아가기', from), () => pdf.go(from));
    pdf.go(page);
  }
  function jumpToHeading(index) {
    const box = stage(), node = headingNodes[index]; if (!box || !node) return;
    const before = box.scrollTop;
    node.scrollIntoView({ block: 'start' });
    if (Math.abs(box.scrollTop - before) > box.clientHeight) offerReturn(t('◀ 이전 위치로 돌아가기'), () => { box.scrollTop = before; });
  }

  // Called after every large-view render.
  let lastResult = null, lastKey = null;
  // Rendered <-> source switches in Markdown change which headings exist.
  dialog.addEventListener('click', event => { if (event.target.closest('.rich-mode-btn')) requestAnimationFrame(() => dialog.open && update(lastResult, { key: lastKey })); });
  function update(result, { key, fileChanged } = {}) {
    lastResult = result; lastKey = key;
    const nextKind = result?.isPdf && result.pageCount > 1 ? 'pdf' : result?.kind === 'markdown' && markdownHeadings().length >= 2 ? 'markdown' : null;
    const nextKey = nextKind ? key + '|' + nextKind + (result?.archiveEntryIndex ?? '') : null;
    if (fileChanged) { hideReturn(); reveal(2200, true); }
    $('#modal-rail-toggle').hidden = !nextKind;
    scrollWatch?.(); scrollWatch = null;
    if (nextKind === 'markdown') {
      const box = stage(), onScroll = () => requestAnimationFrame(syncHeading);
      box?.addEventListener('scroll', onScroll, { passive: true });
      scrollWatch = () => box?.removeEventListener('scroll', onScroll);
    }
    if (nextKey !== docKey || nextKind !== kind) {
      kind = nextKind; docKey = nextKey; outlineItems = outlineLoading = null; tab = nextKind === 'markdown' ? 'outline' : 'pages';
      token++; list.replaceChildren(); setStatus('');
      setRailOpen(wantsRail());
      return;
    }
    if (kind === 'pdf') syncCurrent(true); else if (kind === 'markdown') syncHeading();
  }
  function opened() { syncPin(); reveal(2400, true); }
  function closed() {
    clearTimeout(idleTimer); hideReturn(); scrollWatch?.(); scrollWatch = null;
    observer?.disconnect(); observer = null; token++;
    kind = docKey = outlineLoading = null; dialog.classList.remove('lv-idle', 'lv-rail-open'); rail.hidden = true; list.replaceChildren();
  }
  syncPin();
  return { update, opened, closed, reveal, togglePin, toggleRail };
}
