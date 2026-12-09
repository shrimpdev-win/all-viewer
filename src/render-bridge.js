function decode(value) {
  if (value && typeof value === 'object') {
    if (typeof value.__bytes === 'string') return Uint8Array.from(atob(value.__bytes), c => c.charCodeAt(0));
    for (const key of Object.keys(value)) value[key] = decode(value[key]);
  }
  return value;
}
if (window.__TAURI__) {
const job = {
  read: async () => decode(await window.__TAURI__.core.invoke('render_read')),
  done: result => window.__TAURI__.core.invoke('render_done', { result }),
};
window.flaJob = job;
window.swfJob = job;
}
