export function createVirtualGrid({ grid, scroller, makeCard, getPreview, renderThumbnail, onRemove }) {
  const cardsByPath = new Map();
  const cardItems = new WeakMap();
  let items = [], recursive = false, firstIndex = -1, endIndex = -1, columns = 1, rowStride = 200;
  scroller.style.overflowAnchor = 'none';
  const jobs = new Set();
  let running = 0, frame = 0;
  const margin = 200;
  const observer = new IntersectionObserver(entries => {
    for (const { target: card, isIntersecting } of entries) {
      if (isIntersecting && card.isConnected && cardItems.has(card)) jobs.add(card);
      else jobs.delete(card);
    }
    pump();
  }, { root: scroller, rootMargin: margin + 'px' });

  function pump() {
    if (running >= 4 || !jobs.size) return;
    const bounds = scroller.getBoundingClientRect();
    while (running < 4 && jobs.size) {
      let card;
      for (const candidate of jobs) {
        const rect = candidate.getBoundingClientRect();
        if (!candidate.isConnected || !rect.height || rect.bottom < bounds.top - margin || rect.top > bounds.bottom + margin) {
          jobs.delete(candidate);
          continue;
        }
        card ||= candidate;
        if (rect.bottom >= bounds.top && rect.top <= bounds.bottom) { card = candidate; break; }
      }
      if (!card) break;
      jobs.delete(card); observer.unobserve(card);
      const item = cardItems.get(card);
      running++;
      getPreview(item, { thumbnail: true }).catch(error => ({ kind: 'unavailable', reason: error.message })).then(result => {
        if (!card.isConnected || !cardItems.has(card)) return;
        if (!result.stale) renderThumbnail(card, item, result);
        else if (card.querySelector('.loading-thumb')) observer.observe(card);
      }).finally(() => { running--; pump(); });
    }
  }
  function removeCard(path, card) {
    observer.unobserve(card); jobs.delete(card);
    cardsByPath.delete(path); cardItems.delete(card);
    onRemove(card); card.remove();
  }
  function reset(nextItems, recursiveMode, invalidated = new Set()) {
    items = nextItems; recursive = recursiveMode;
    firstIndex = endIndex = -1;
    if (!items.length || !scroller.clientHeight) {
      for (const [path, card] of cardsByPath) removeCard(path, card);
      grid.style.paddingBlock = '0px';
      return;
    }
    renderWindow(scroller.scrollTop, invalidated);
  }
  function renderWindow(offset, invalidated) {
    if (!items.length || !scroller.clientHeight) return;
    const oldColumns = columns, oldStride = rowStride;
    let top = typeof offset === 'number' ? offset : scroller.scrollTop;
    const style = getComputedStyle(grid), tracks = style.gridTemplateColumns.split(' ');
    columns = Math.max(1, tracks.length);
    const gap = parseFloat(style.rowGap) || 0;
    const height = Math.ceil((parseFloat(tracks[0]) || 190) * .75 + (recursive ? 78 : 62));
    grid.style.gridAutoRows = height + 'px'; rowStride = height + gap;
    const rows = Math.ceil(items.length / columns);
    const resized = firstIndex >= 0 && (oldColumns !== columns || oldStride !== rowStride);
    if (resized && top > 0) {
      const oldRows = Math.ceil(items.length / oldColumns);
      const atEnd = top + scroller.clientHeight >= oldRows * oldStride - oldStride;
      if (atEnd) {
        const inset = getComputedStyle(scroller);
        top = Math.max(0, rows * rowStride - gap + parseFloat(inset.paddingTop) + parseFloat(inset.paddingBottom) - scroller.clientHeight);
      } else top = Math.floor(Math.floor(top / oldStride) * oldColumns / columns) * rowStride;
    }
    const virtualized = items.length > 120;
    const row = Math.min(Math.max(0, rows - 1), Math.floor(top / rowStride));
    const first = virtualized ? Math.max(0, row - 3) : 0;
    const last = virtualized ? Math.min(rows, row + Math.ceil(scroller.clientHeight / rowStride) + 4) : rows;
    const start = virtualized ? first * columns : 0;
    const end = virtualized ? Math.min(last * columns, items.length) : items.length;
    grid.style.paddingTop = virtualized ? first * rowStride + 'px' : '0px';
    grid.style.paddingBottom = virtualized ? (rows - last) * rowStride + 'px' : '0px';
    if (start === firstIndex && end === endIndex) {
      if (resized) scroller.scrollTop = top;
      return;
    }
    firstIndex = start; endIndex = end;
    const windowItems = new Map();
    for (let index = start; index < end; index++) windowItems.set(items[index].path, items[index]);
    for (const [path, card] of cardsByPath) {
      const old = cardItems.get(card), next = windowItems.get(path);
      if (!next || invalidated?.has(path) || old.size !== next.size || old.modified !== next.modified ||
          old.isDirectory !== next.isDirectory || old.supported !== next.supported || old.relativeDir !== next.relativeDir) {
        removeCard(path, card);
      }
    }
    let anchor = null;
    for (let index = end - 1; index >= start; index--) {
      const item = items[index];
      let card = cardsByPath.get(item.path);
      if (!card) {
        card = makeCard(item, index); cardsByPath.set(item.path, card);
        grid.insertBefore(card, anchor);
        if (!item.isDirectory && item.supported) observer.observe(card);
      } else {
        if (Number(card.dataset.index) !== index) card.dataset.index = String(index);
        if (card.nextElementSibling !== anchor) grid.insertBefore(card, anchor);
      }
      cardItems.set(card, item);
      anchor = card;
    }
    if (resized) scroller.scrollTop = top;
  }
  function ensureCard(item) {
    let card = cardsByPath.get(item.path);
    if (!card) {
      const index = items.indexOf(item);
      if (index < 0) return null;
      scroller.scrollTop = Math.floor(index / columns) * rowStride; renderWindow();
      card = cardsByPath.get(item.path);
    }
    return card;
  }
  function scheduleRender() {
    frame ||= requestAnimationFrame(() => { frame = 0; renderWindow(); });
  }
  scroller.addEventListener('scroll', scheduleRender, { passive: true });
  new ResizeObserver(scheduleRender).observe(scroller);
  return { reset, renderWindow, ensureCard, cardsByPath, get columns() { return columns; } };
}
