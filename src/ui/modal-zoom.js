import { t } from './i18n.js';

// Large-view image zoom. Scale 1 = 100% = real size: image pixels, or for PDF pages the
// page at 96 dpi (result.pageWidthPx), so an A4 page is 794 px wide at 100%.
// zoom === null is the default view: PDF pages and very tall images (webtoons, long
// captures) open at 100% or narrower to fit the width; other images open at 100%, shrunk
// to fit when larger than the window (never enlarged). 'fit' = whole image/page fits.
export function createModalZoom({ getResult, loadFull, reportError, onChange = () => {}, onEdge = () => false }) {
  const $ = selector => document.querySelector(selector);
  let zoom = null, rotation = 0, panX = 0, panY = 0, drag = null, suppressStageClick = false, align = 'top';
  let fullRequest = null, modalImageResult = null, originalUrl = null;
  function resetZoom({ keepScale = false, edge = 'top' } = {}) {
    if (!keepScale) { zoom = null; rotation = 0; }
    panX = panY = 0; align = edge; drag = null; suppressStageClick = false;
    fullRequest = modalImageResult = null;
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    originalUrl = stageDownTarget = null;
    edgeTotal = edgeTime = 0;
    $('#modal-preview').classList.remove('is-zoomed', 'is-panning');
  }
  function zoomGeometry() {
    const box = $('#modal-preview'), style = getComputedStyle(box), result = getResult();
    const image = box.querySelector(':scope > img');
    if (!image || !result) return null;
    const width = (result.isPdf && result.pageWidthPx) || result.originalWidth || result.width || image.naturalWidth;
    const height = (result.isPdf && result.pageHeightPx) || result.originalHeight || result.height || image.naturalHeight;
    if (!width || !height) return null;
    const roomX = Math.max(1, box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const roomY = Math.max(1, box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    const rotated = rotation % 180 !== 0;
    const drawnW = rotated ? height : width, drawnH = rotated ? width : height;
    const fit = Math.min(roomX / drawnW, roomY / drawnH);
    const reading = Boolean(result.isPdf) || drawnH / drawnW > 2.5;
    const initial = reading ? Math.min(1, roomX / drawnW) : Math.min(1, fit);
    return { image, width, height, fit, initial, reading, roomX, roomY, rotated };
  }
  const scaleOf = g => zoom === null ? g.initial : zoom === 'fit' ? g.fit : zoom;
  function limits(g, scale = scaleOf(g)) {
    const drawnW = (g.rotated ? g.height : g.width) * scale, drawnH = (g.rotated ? g.width : g.height) * scale;
    return { x: Math.max(0, (drawnW - g.roomX) / 2), y: Math.max(0, (drawnH - g.roomY) / 2) };
  }
  function applyZoom() {
    const g = zoomGeometry();
    if (!g) { onChange(null); return; }
    const scale = scaleOf(g), width = g.width * scale, height = g.height * scale, limit = limits(g, scale);
    if (align) { panY = align === 'bottom' ? -limit.y : limit.y; panX = 0; align = null; }
    panX = Math.max(-limit.x, Math.min(limit.x, panX));
    panY = Math.max(-limit.y, Math.min(limit.y, panY));
    const overflows = limit.x > .5 || limit.y > .5;
    Object.assign(g.image.style, { width: width + 'px', height: height + 'px', maxWidth: 'none', maxHeight: 'none', flex: 'none',
      transform: 'translate(' + panX + 'px,' + panY + 'px) rotate(' + rotation + 'deg)', cursor: overflows ? 'grab' : 'zoom-in', touchAction: 'none' });
    $('#modal-preview').classList.toggle('is-zoomed', overflows);
    const percent = Math.round(scale * 100) + '%';
    const label = $('#modal-zoom-controls [data-zoom=reset]');
    label.textContent = percent; label.title = t('실제 크기(100%) / 기본 배율 전환 (0)');
    $('#modal-zoom-controls [data-zoom=actual]').setAttribute('aria-pressed', String(Math.abs(scale - 1) < .005));
    $('#modal-zoom-controls [data-zoom=fit]').setAttribute('aria-pressed', String(Math.abs(scale - g.fit) < .005 && Math.abs(scale - 1) >= .005));
    onChange({ scale, percent, reading: g.reading, top: panY >= limit.y - .5, bottom: panY <= -limit.y + .5, scrollable: limit.y > .5 });
    if (scale >= 1 || g.image.naturalWidth < width * (devicePixelRatio || 1) * .9) loadOriginal();
  }
  async function loadOriginal() {
    const result = getResult();
    if (fullRequest || modalImageResult || result?.imageBlob || result?.fullResolution || result?.animated) return;
    if (!result?.isPdf && !result?.archiveEntry && !(result?.originalWidth > result.width || result?.originalHeight > result.height)) return;
    const request = fullRequest = loadFull();
    try {
      const original = await request;
      if (request !== fullRequest || !$('#preview-dialog').open) return;
      if (original.kind !== 'image') throw new Error(original.reason || t('미리보기 없음'));
      const image = $('#modal-preview > img');
      if (!image) return;
      if (original.imageBlob) {
        // Keep this URL local to zoom, separate from app.js's shared preview cache.
        originalUrl = URL.createObjectURL(original.imageBlob);
        modalImageResult = { ...original, imageBlob: null, dataUrl: originalUrl };
      } else modalImageResult = original;
      if (modalImageResult.thumbUrl && !modalImageResult.imageBlob) image.crossOrigin = 'anonymous';
      else image.removeAttribute('crossorigin');
      image.src = modalImageResult.thumbUrl || modalImageResult.dataUrl;
      applyZoom();
    } catch (error) { if (request === fullRequest) reportError(error); }
    finally { if (fullRequest === request) fullRequest = null; }
  }
  function changeZoom(action, cursor) {
    const g = zoomGeometry(); if (!g) return;
    const previousScale = scaleOf(g);
    if (action === 'rotate') { rotation = (rotation + 90) % 360; panX = panY = 0; align = g.reading ? 'top' : null; }
    else if (action === 'reset') zoom = Math.abs(previousScale - 1) < .005 ? (Math.abs(g.initial - 1) < .005 ? 'fit' : null) : 1;
    else if (action === 'actual') zoom = 1;
    else if (action === 'fit') zoom = 'fit';
    else if (action === 'default') zoom = null;
    else zoom = Math.min(Math.max(8, g.fit * 2), Math.max(Math.min(.1, g.fit), previousScale * (action === 'in' ? 1.25 : .8)));
    const nextScale = scaleOf(g);
    if (cursor && action !== 'rotate') {
      const bounds = $('#modal-preview').getBoundingClientRect();
      const cx = cursor.clientX - bounds.left - bounds.width / 2, cy = cursor.clientY - bounds.top - bounds.height / 2;
      const ratio = nextScale / previousScale;
      panX = cx - (cx - panX) * ratio; panY = cy - (cy - panY) * ratio;
    } else if (action !== 'rotate') {
      // Keep the same spot of a reading-mode page in view; otherwise recentre.
      if (g.reading) { const ratio = nextScale / previousScale; panX *= ratio; panY *= ratio; } else panX = panY = 0;
    }
    applyZoom();
  }
  // Scrolls an overflowing page/image by dy screen pixels; returns false when already at that edge.
  function scrollBy(dy, dx = 0) {
    const g = zoomGeometry(); if (!g) return false;
    const limit = limits(g);
    if (limit.y <= .5 && limit.x <= .5) return false;
    const before = panY, beforeX = panX;
    panY = Math.max(-limit.y, Math.min(limit.y, panY - dy));
    panX = Math.max(-limit.x, Math.min(limit.x, panX - dx));
    if (Math.abs(before - panY) < .5 && Math.abs(beforeX - panX) < .5) return false;
    applyZoom(); return true;
  }
  function view() { const g = zoomGeometry(); if (!g) return null; const limit = limits(g); return { reading: g.reading, roomY: g.roomY, top: panY >= limit.y - .5, bottom: panY <= -limit.y + .5 }; }
  $('#modal-zoom-controls').onclick = event => { const button = event.target.closest('[data-zoom]'); if (button) changeZoom(button.dataset.zoom); };
  new ResizeObserver(() => {
    if ($('#preview-dialog')?.open) applyZoom();
  }).observe($('#modal-stage'));
  const stage = $('#modal-stage');
  let stageDownTarget;
  stage.addEventListener('pointerdown', event => {
    stageDownTarget = event.target === stage || event.target === $('#modal-preview') ? event.target : null;
    suppressStageClick = false;
    if (event.button !== 0 || !$('#modal-preview').classList.contains('is-zoomed') || !event.target.matches('#modal-preview > img')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, panX, panY };
    event.target.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.hypot(dx, dy) < 4 && !suppressStageClick) return;
    suppressStageClick = true; $('#modal-preview').classList.add('is-panning');
    panX = drag.panX + dx;
    panY = drag.panY + dy;
    applyZoom();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, () => {
    drag = null; $('#modal-preview').classList.remove('is-panning');
  });
  stage.addEventListener('click', event => {
    if (suppressStageClick || event.button !== 0) return;
    if (event.target.matches('#modal-preview > img')) changeZoom('reset', getResult()?.isPdf ? null : event);
    else if (event.target === stageDownTarget && (event.target === stage || event.target === $('#modal-preview'))) $('#preview-dialog').close();
  });
  // Wheel: Ctrl+wheel always zooms at the cursor. Reading views (PDF pages, very tall images)
  // scroll with the plain wheel and turn the page after one more notch at the top/bottom edge;
  // other images keep the classic wheel zoom. Shift+wheel (file navigation) is handled in app.js.
  let edgeTotal = 0, edgeTime = 0;
  stage.addEventListener('wheel', event => {
    if (event.shiftKey || (!event.deltaY && !event.deltaX)) return;
    const g = zoomGeometry(); if (!g) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || !g.reading) { if (event.deltaY) changeZoom(event.deltaY < 0 ? 'in' : 'out', event); return; }
    const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? g.roomY : 1;
    if (scrollBy(event.deltaY * unit, event.deltaX * unit)) { edgeTotal = 0; return; }
    const now = performance.now();
    if (now - edgeTime > 800 || Math.sign(event.deltaY) !== Math.sign(edgeTotal)) edgeTotal = 0;
    edgeTime = now; edgeTotal += event.deltaY * unit;
    if (Math.abs(edgeTotal) >= 150 && onEdge(Math.sign(edgeTotal))) edgeTotal = 0;
  }, { passive: false });
  return { resetZoom, applyZoom, changeZoom, scrollBy, view, get original() { return modalImageResult; } };
}
