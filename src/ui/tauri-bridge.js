// The renderer can call the application API only, never shell or arbitrary files.
import { t } from './i18n.js';
const { invoke } = window.__TAURI__.core;
function decode(value) {
  if (value && typeof value === 'object') {
    if (typeof value.__bytes === 'string') {
      if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value.__bytes);
      const bin = atob(value.__bytes), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    }
    for (const key of Object.keys(value)) value[key] = decode(value[key]);
  }
  return value;
}
// The protocol caps each response at 4 MiB, including ordinary GETs.
const chunkSize = 4 * 1024 ** 2;
async function readMedia(path, asImage) {
  const url = 'http://avmedia.localhost/file?kind=binary&path=' + encodeURIComponent(path);
  const head = await fetch(url, { method: 'HEAD' });
  const etag = head.headers.get('ETag');
  const size = Number(head.headers.get('Content-Length'));
  if (!head.ok || !Number.isSafeInteger(size) || size <= 0 || size > 128 * 1024 ** 2) throw new Error(t('미리보기 파일의 크기를 확인할 수 없습니다.'));
  // Blob parts avoid a second contiguous allocation for large images.
  const parts = asImage ? [] : null;
  let bytes = !asImage && size > chunkSize ? new Uint8Array(size) : null;
  for (let offset = 0; offset < size;) {
    const end = Math.min(size, offset + chunkSize) - 1;
    const headers = { Range: 'bytes=' + offset + '-' + end };
    if (etag) headers['If-Match'] = etag;
    const part = await fetch(url, { headers });
    if (part.status === 412) { await part.body?.cancel(); return null; }
    const range = part.headers.get('Content-Range');
    if ((part.status !== 206 && !(part.status === 200 && offset === 0 && end === size - 1))
        || (part.status === 206 && range !== `bytes ${offset}-${end}/${size}`)) {
      await part.body?.cancel();
      throw new Error(t('미리보기 파일을 끝까지 읽지 못했습니다.'));
    }
    const chunk = asImage ? await part.blob() : new Uint8Array(await part.arrayBuffer());
    if ((asImage ? chunk.size : chunk.length) !== end - offset + 1) throw new Error(t('미리보기 파일을 끝까지 읽지 못했습니다.'));
    if (asImage) parts.push(chunk);
    else if (bytes) bytes.set(chunk, offset);
    else bytes = chunk;
    offset = end + 1;
  }
  return asImage ? { imageBlob: new Blob(parts, { type: head.headers.get('Content-Type') || '' }) } : { bytes };
}

const names = ['initial', 'choose-root', 'set-root', 'add-favorite', 'choose-favorite', 'remove-favorite', 'bookmark-folders', 'bookmark-state', 'edit-bookmark', 'choose-bookmark-target', 'list', 'preview', 'reveal', 'open-default', 'copy-location', 'copy-text', 'regenerate-preview', 'prepare-image-export', 'export-image', 'clear-cache', 'set-language', 'cancel-list', 'epub-chapter', 'set-theme', 'archive-entry'];
window.viewer = Object.fromEntries(names.map(method => [method.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), async (...args) => {
  try {
    const response = decode(await invoke('viewer_request', { method, args }));
    const result = response?.value;
    if (response.ok && result?.streamMedia && !result.archiveEntry && !result.bytes) {
      const read = () => readMedia(args[0], result.kind === 'image');
      const media = await read() ?? await read();
      if (!media) throw new Error(t('미리보기를 읽는 중 파일이 변경되었습니다. 다시 시도해 주세요.'));
      Object.assign(result, media);
    }
    return response;
  }
  catch (error) { return { ok: false, error: String(error) }; }
}]));
window.viewer.restartService = async () => {
  try { await invoke('restart_service'); return { ok: true }; }
  catch (error) { return { ok: false, error: String(error) }; }
};
const listeners = [];
function listen(name, handler) {
  listeners.push(window.__TAURI__.event.listen(name, handler));
}
listen('tauri://drag-enter', () => { document.querySelector('#drop-overlay').hidden = false; });
listen('tauri://drag-leave', () => { document.querySelector('#drop-overlay').hidden = true; });
listen('tauri://drag-drop', event => {
  document.querySelector('#drop-overlay').hidden = true;
  if (event.payload.paths?.[0]) window.dispatchEvent(new CustomEvent('viewer-folder-drop', { detail: { paths: event.payload.paths || [] } }));
});
listen('viewer-dir-changed', event => {
  window.dispatchEvent(new CustomEvent('viewer-dir-changed', { detail: event.payload.path }));
});
// Recursive and large flat directory scans stream files in chunks; app.js matches each chunk to its listId.
listen('viewer-list-progress', event => {
  window.dispatchEvent(new CustomEvent('viewer-list-progress', { detail: event.payload }));
});
for (const name of ['viewer-service-restarting', 'viewer-service-recovered', 'viewer-service-failed']) {
  listen(name, event => window.dispatchEvent(new CustomEvent(name, { detail: event.payload })));
}
window.addEventListener('pagehide', event => {
  if (!event.persisted) {
    for (const listener of listeners.splice(0)) Promise.resolve(listener).then(remove => remove?.()).catch(() => {});
  }
});
await Promise.all(listeners);
