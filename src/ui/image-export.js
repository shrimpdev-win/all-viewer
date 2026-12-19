import { t, html, locale } from './i18n.js';
export function createImageExporter({ api, renderPdf, toast, onSaved, icon, revealAction }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'image-export-dialog'; dialog.className = 'bookmark-dialog image-export-dialog';
  dialog.setAttribute('aria-label', t("PNG / JPG로 변환"));
  dialog.innerHTML = html("<div class=\"dialog-bar\"><strong>이미지로 변환</strong><button type=\"button\" class=\"icon-button\" aria-label=\"이미지 변환 닫기\"></button></div><form><p class=\"export-filename\"></p><div class=\"export-sample\"><img alt=\"저장할 이미지\" hidden></div><p class=\"export-dimensions\" role=\"status\"></p><label for=\"export-format\">저장 형식</label><select id=\"export-format\"><option value=\"png\">PNG · 투명 배경 유지</option><option value=\"jpg\">JPG · 흰색 배경 / 품질 95</option></select><p class=\"field-note export-scope\"></p><p class=\"field-note\">새 파일로 저장합니다. 저장 위치와 파일 이름은 다음 창에서 선택하세요.</p><p class=\"form-error\" role=\"alert\"></p><div class=\"dialog-buttons\"><button type=\"button\" class=\"secondary-button\">취소</button><button type=\"submit\" class=\"primary-button\" disabled>저장 위치 선택…</button></div></form>");
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const image = find('img'), submit = find('[type=submit]'), cancel = find('.secondary-button'), close = find('.icon-button');
  close.append(icon('close'));
  let sample = null, decoding = null;
  function clearSample() {
    if (decoding) {
      decoding.removeAttribute('src');
      decoding = null;
    }
    sample?.removeAttribute('src');
    sample = prepared = null;
    image.removeAttribute('src'); image.hidden = true;
  }
  function updateSample() {
    if (!sample) return;
    if (find('select').value !== 'jpg') { image.src = prepared; return; }
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 640 / Math.max(sample.naturalWidth, sample.naturalHeight));
    canvas.width = Math.max(1, Math.round(sample.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(sample.naturalHeight * scale));
    try {
      const context = canvas.getContext('2d'); context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(sample, 0, 0, canvas.width, canvas.height); image.src = canvas.toDataURL('image/jpeg', .95);
    } finally { canvas.width = canvas.height = 0; }
  }
  find('select').onchange = updateSample;
  let current = null, prepared = null, generation = 0, saving = false;
  close.onclick = cancel.onclick = () => { if (!saving) dialog.close(); };
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => { if (dialog.open) return; generation++; current = null; clearSample(); });
  find('form').onsubmit = async event => {
    event.preventDefault();
    if (!current || !prepared || saving) return;
    saving = true; find('select').disabled = submit.disabled = cancel.disabled = close.disabled = true; find('.form-error').textContent = '';
    try {
      const saved = await api('exportImage', current.path, find('select').value, prepared);
      if (saved) {
        saving = false; dialog.close();
        toast(t("{0} 저장 완료 · {1} × {2}\n{3}", saved.format.toUpperCase(), saved.width, saved.height, saved.path), {
          action: revealAction(saved.path),
        });
        Promise.resolve().then(() => onSaved?.(saved)).catch(() => toast(t('파일 목록을 새로고침해 주세요.'), { type: 'error' }));
      }
    } catch (error) { find('.form-error').textContent = error.message; }
    finally { saving = false; submit.disabled = !prepared; find('select').disabled = cancel.disabled = close.disabled = false; }
  };
  return async function open(item, format = 'png', archiveEntryIndex) {
    if (saving) return;
    const id = ++generation; current = item; clearSample();
    find('.export-filename').textContent = item.name; find('select').value = format;
    find('.export-dimensions').textContent = t("저장할 이미지를 준비하는 중…");
    find('.export-scope').textContent = ''; find('.form-error').textContent = '';
    submit.disabled = true;
    if (!dialog.open) dialog.showModal();
    try {
      let result = await api('prepareImageExport', item.path, archiveEntryIndex);
      if (id !== generation || !dialog.open) return;
      if (result.kind === 'pdf') result = { ...await renderPdf(result), exportScope: 'preview' };
      if (id !== generation || !dialog.open) return;
      if (result.kind !== 'image') throw new Error(result.reason || t("이 파일은 이미지 미리보기가 없어 PNG/JPG로 변환할 수 없습니다. 텍스트·시트 내용만 표시되는 파일은 제외됩니다."));
      const decoded = new Image();
      const blobUrl = result.imageBlob && URL.createObjectURL(result.imageBlob);
      try {
        decoding = decoded;
        decoded.src = blobUrl || result.dataUrl;
        await decoded.decode();
      } finally {
        if (decoding === decoded) decoding = null;
        if (blobUrl) URL.revokeObjectURL(blobUrl);
      }
      if (id !== generation || !dialog.open) return;
      if (!decoded.naturalWidth || !decoded.naturalHeight || decoded.naturalWidth * decoded.naturalHeight > 32 * 1024 * 1024) throw new Error(t("이미지 해상도가 변환 범위를 넘습니다."));
      const canvas = document.createElement('canvas');
      try {
        canvas.width = decoded.naturalWidth; canvas.height = decoded.naturalHeight;
        canvas.getContext('2d').drawImage(decoded, 0, 0);
        prepared = canvas.toDataURL('image/png');
      } finally { canvas.width = canvas.height = 0; }
      sample = decoded; updateSample(); image.hidden = false;
      find('.export-dimensions').textContent = `${decoded.naturalWidth} × ${decoded.naturalHeight} px · ${result.exportScope === 'original' ? t("원본 해상도") : t("미리보기 해상도")}`;
      find('.export-scope').textContent = [result.source, result.note, result.exportScope === 'original' ? '' : t("표시된 이미지 한 장을 저장합니다. PDF는 첫 페이지, 영상·SWF는 대표 장면입니다.")].filter(Boolean).join(' · ');
      submit.disabled = false;
    } catch (error) {
      if (id === generation && dialog.open) { find('.export-dimensions').textContent = t("변환할 수 없습니다"); find('.form-error').textContent = error.message; }
    }
  };
}
