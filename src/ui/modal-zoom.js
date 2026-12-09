import { t } from './i18n.js';

export function createModalZoom({ getResult, loadFull, reportError }) {
  const $ = selector => document.querySelector(selector);
  let zoom = null, rotation = 0, panX = 0, panY = 0, drag = null, suppressStageClick = false;
  let fullRequest = null, modalImageResult = null;
  function resetZoom() {
    zoom = null; rotation = panX = panY = 0; drag = null; suppressStageClick = false;
    fullRequest = modalImageResult = null;
    $('#modal-preview').classList.remove('is-zoomed', 'is-panning');
  }
  function zoomGeometry() {
    const box = $('#modal-preview'), style = getComputedStyle(box), result = getResult();
    const image = box.querySelector(':scope > img');
    if (!image || !result) return null;
    const width = result.originalWidth || result.width || image.naturalWidth;
    const height = result.originalHeight || result.height || image.naturalHeight;
    if (!width || !height) return null;
    const roomX = Math.max(1, box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const roomY = Math.max(1, box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    const rotated = rotation % 180 !== 0;
    const fit = Math.min(roomX / (rotated ? height : width), roomY / (rotated ? width : height));
    return { image, width, height, fit, roomX, roomY, rotated };
  }
  function applyZoom() {
    const g = zoomGeometry(); if (!g) return;
    const scale = zoom ?? g.fit, width = g.width * scale, height = g.height * scale;
    const drawnW = g.rotated ? height : width, drawnH = g.rotated ? width : height;
    const limitX = Math.max(0, (drawnW - g.roomX) / 2);
    const limitY = Math.max(0, (drawnH - g.roomY) / 2);
    panX = Math.max(-limitX, Math.min(limitX, panX));
    panY = Math.max(-limitY, Math.min(limitY, panY));
    Object.assign(g.image.style, { width: width + 'px', height: height + 'px', maxWidth: 'none', maxHeight: 'none', flex: 'none',
      transform: 'translate(' + panX + 'px,' + panY + 'px) rotate(' + rotation + 'deg)', cursor: zoom === null ? 'zoom-in' : 'grab', touchAction: 'none' });
    $('#modal-preview').classList.toggle('is-zoomed', zoom !== null);
    $('#modal-zoom-controls [data-zoom=reset]').textContent = zoom === null ? t('맞춤') : Math.round(scale * 100) + '%';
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
      modalImageResult = original;
      const image = $('#modal-preview > img'); if (image) { image.src = original.dataUrl; applyZoom(); }
    } catch (error) { if (request === fullRequest) reportError(error); }
    finally { if (fullRequest === request) fullRequest = null; }
  }
  function changeZoom(action, cursor) {
    const g = zoomGeometry(); if (!g) return;
    const previousScale = zoom ?? g.fit;
    if (action === 'rotate') rotation = (rotation + 90) % 360;
    else if (action === 'reset') zoom = zoom === null ? 1 : null;
    else if (action === 'fit') zoom = null;
    else zoom = Math.min(Math.max(8, g.fit * 2), Math.max(Math.min(.25, g.fit), previousScale * (action === 'in' ? 1.25 : .8)));
    if (cursor && zoom !== null) {
      const bounds = $('#modal-preview').getBoundingClientRect();
      const cx = cursor.clientX - bounds.left - bounds.width / 2, cy = cursor.clientY - bounds.top - bounds.height / 2;
      const ratio = zoom / previousScale;
      panX = cx - (cx - panX) * ratio; panY = cy - (cy - panY) * ratio;
    }
    if (zoom === null) panX = panY = 0;
    applyZoom(); if (zoom >= 1) loadOriginal();
  }
  $('#modal-zoom-controls').onclick = event => { const button = event.target.closest('[data-zoom]'); if (button) changeZoom(button.dataset.zoom); };
  new ResizeObserver(applyZoom).observe($('#modal-stage'));
  const stage = $('#modal-stage');
  let stageDownTarget;
  stage.addEventListener('pointerdown', event => {
    stageDownTarget = event.target; suppressStageClick = false;
    if (event.button !== 0 || zoom === null || !event.target.matches('#modal-preview > img')) return;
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
    if (event.target.matches('#modal-preview > img')) changeZoom('reset');
    else if (event.target === stageDownTarget && (event.target === stage || event.target === $('#modal-preview'))) $('#preview-dialog').close();
  });
  stage.addEventListener('wheel', event => {
    if (event.shiftKey || event.metaKey || !event.deltaY || !zoomGeometry()) return;
    event.preventDefault(); changeZoom(event.deltaY < 0 ? 'in' : 'out', event);
  }, { passive: false });
  return { resetZoom, applyZoom, changeZoom, get original() { return modalImageResult; } };
}
