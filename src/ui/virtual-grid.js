export function createVirtualGrid({ grid, scroller, makeCard, getPreview, renderThumbnail, onRemove }) {
  const cardsByPath = new Map();
  let items = [], recursive = false, firstIndex = -1, endIndex = -1, columns = 1, rowStride = 200;
  scroller.style.overflowAnchor = 'none';
  let jobs = [], running = 0;
  const observer = new IntersectionObserver(entries => {
    for (const { target: card, isIntersecting } of entries) {
      if (!isIntersecting || !card.isConnected) continue;
      observer.unobserve(card);
      jobs.push({ card, item: items[Number(card.dataset.index)] });
    }
    pump();
  }, { root: scroller, rootMargin: '200px' });

  function pump() {
    while (running < 4 && jobs.length) {
      const bounds = scroller.getBoundingClientRect();
      const visible = jobs.findIndex(({ card }) => {
        const rect = card.getBoundingClientRect();
        return card.isConnected && rect.bottom >= bounds.top && rect.top <= bounds.bottom;
      });
      const [{ card, item }] = jobs.splice(Math.max(visible, 0), 1);
      if (!card.isConnected) continue;
      running++;
      getPreview(item, { thumbnail: true }).catch(error => ({ kind: 'unavailable', reason: error.message })).then(result => {
        if (card.isConnected) renderThumbnail(card, item, result);
      }).finally(() => { running--; pump(); });
    }
  }
  function reset(nextItems, recursiveMode) {
    observer.disconnect(); jobs = [];
    items = nextItems; recursive = recursiveMode;
    cardsByPath.clear(); grid.replaceChildren(); grid.style.paddingBlock = '0px';
    firstIndex = endIndex = -1;
  }
  function renderWindow(offset) {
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
    for (const [path, card] of cardsByPath) {
      const index = Number(card.dataset.index);
      if (index >= start && index < end) continue;
      observer.unobserve(card); cardsByPath.delete(path); card.remove();
      onRemove(card);
    }
    let anchor = null;
    for (let index = end - 1; index >= start; index--) {
      const item = items[index];
      let card = cardsByPath.get(item.path);
      if (!card) {
        card = makeCard(item, index); cardsByPath.set(item.path, card); grid.insertBefore(card, anchor);
        if (!item.isDirectory && item.supported) observer.observe(card);
      }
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
  scroller.addEventListener('scroll', renderWindow, { passive: true });
  new ResizeObserver(renderWindow).observe(scroller);
  return { reset, renderWindow, ensureCard, cardsByPath, get columns() { return columns; } };
}
