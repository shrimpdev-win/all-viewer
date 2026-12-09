// The renderer can call the application API only, never shell or arbitrary files.
import { t } from './i18n.js';
const { invoke } = window.__TAURI__.core;
function decode(value) {
  if (value && typeof value === 'object') {
    if (typeof value.__bytes === 'string') return Uint8Array.from(atob(value.__bytes), c => c.charCodeAt(0));
    for (const key of Object.keys(value)) value[key] = decode(value[key]);
  }
  return value;
}
// The protocol caps each response at 4 MiB, including ordinary GETs.
async function readMedia(path, retry = true) {
  const url = 'http://avmedia.localhost/file?kind=binary&path=' + encodeURIComponent(path);
  const head = await fetch(url, { method: 'HEAD' });
  const etag = head.headers.get('ETag');
  const size = Number(head.headers.get('Content-Length'));
  if (!head.ok || !Number.isSafeInteger(size) || size <= 0 || size > 128 * 1024 ** 2) throw new Error(t('미리보기 파일의 크기를 확인할 수 없습니다.'));
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size;) {
    const end = Math.min(size, offset + 4 * 1024 ** 2) - 1;
    const headers = { Range: 'bytes=' + offset + '-' + end };
    if (etag) headers['If-Match'] = etag;
    const part = await fetch(url, { headers });
    if (part.status === 412) {
      if (retry) return readMedia(path, false);
      throw new Error(t('미리보기를 읽는 중 파일이 변경되었습니다. 다시 시도해 주세요.'));
    }
    const range = part.headers.get('Content-Range');
    if ((part.status !== 206 && !(part.status === 200 && offset === 0 && end === size - 1))
        || (range && range !== `bytes ${offset}-${end}/${size}`)) throw new Error(t('미리보기 파일을 끝까지 읽지 못했습니다.'));
    const chunk = new Uint8Array(await part.arrayBuffer());
    if (chunk.length !== end - offset + 1) throw new Error(t('미리보기 파일을 끝까지 읽지 못했습니다.'));
    bytes.set(chunk, offset); offset += chunk.length;
  }
  return { bytes, type: head.headers.get('Content-Type') };
}

const names = ['initial', 'choose-root', 'set-root', 'add-favorite', 'choose-favorite', 'remove-favorite', 'bookmark-folders', 'bookmark-state', 'edit-bookmark', 'choose-bookmark-target', 'list', 'preview', 'reveal', 'open-default', 'copy-location', 'copy-text', 'regenerate-preview', 'prepare-image-export', 'export-image', 'clear-cache', 'set-language', 'cancel-list', 'epub-chapter', 'set-theme', 'archive-entry'];
window.viewer = Object.fromEntries(names.map(method => [method.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), async (...args) => {
  try {
    const response = decode(await invoke('viewer_request', { method, args }));
    const result = response?.value;
    if (response.ok && result?.streamMedia && !result.archiveEntry && !result.bytes) {
      const media = await readMedia(args[0]);
      if (result.kind === 'image') result.imageBlob = new Blob([media.bytes], { type: media.type || '' });
      else result.bytes = media.bytes;
    }
    return response;
  }
  catch (error) { return { ok: false, error: String(error) }; }
}]));
window.viewer.restartService = async () => {
  try { await invoke('restart_service'); return { ok: true }; }
  catch (error) { return { ok: false, error: String(error) }; }
};
window.__TAURI__.event.listen('tauri://drag-enter', () => { document.querySelector('#drop-overlay').hidden = false; });
window.__TAURI__.event.listen('tauri://drag-leave', () => { document.querySelector('#drop-overlay').hidden = true; });
window.__TAURI__.event.listen('tauri://drag-drop', event => {
  document.querySelector('#drop-overlay').hidden = true;
  if (event.payload.paths?.[0]) window.dispatchEvent(new CustomEvent('viewer-folder-drop', { detail: { paths: event.payload.paths || [] } }));
});
window.__TAURI__.event.listen('viewer-dir-changed', event => {
  window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: event.payload.path }));
});
await Promise.all(['viewer-service-restarting', 'viewer-service-recovered', 'viewer-service-failed'].map(name =>
  window.__TAURI__.event.listen(name, event => window.dispatchEvent(new CustomEvent(name, { detail: event.payload })))));
