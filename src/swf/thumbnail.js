window.RufflePlayer = { config: { publicPath: new URL('./engine/', location.href).href, polyfills: false, autoplay: 'on', unmuteOverlay: 'hidden', splashScreen: false, preloader: false, allowScriptAccess: false, allowNetworking: 'none', openUrlMode: 'deny', contextMenu: 'off', showSwfDownload: false, allowFullscreen: false, maxExecutionDuration: 2, preferredRenderer: 'canvas', logLevel: 'error', warnOnUnsupportedContent: false, letterbox: 'off' } };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
window.addEventListener('DOMContentLoaded', async () => {
  try {
    const job = await window.swfJob.read();
    const player = window.RufflePlayer.newest().createPlayer();
    document.body.append(player);
    const api = player.ruffle();
    await api.load({ data: new Uint8Array(job.bytes), ...window.RufflePlayer.config });
    api.volume = 0;
    for (let i = 0; i < 200 && !api.metadata; i++) await delay(25);
    const metadata = api.metadata;
    if (!metadata || !Number.isFinite(metadata.width * metadata.height) || metadata.width < 1 || metadata.height < 1 || metadata.width * metadata.height > 32 * 1024 * 1024) throw new Error('Invalid SWF stage');
    const scale = Math.min(1, 1200 / metadata.width, 1000 / metadata.height);
    const width = Math.max(1, Math.round(metadata.width * scale)), height = Math.max(1, Math.round(metadata.height * scale));
    player.style.width = `${width}px`; player.style.height = `${height}px`;
    await delay(600);
    api.suspend();
    const source = player.shadowRoot?.querySelector('canvas');
    if (!source || !source.width || !source.height) throw new Error('SWF canvas not ready');
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(source, 0, 0, width, height);
    window.swfJob.done({ kind: 'image', width, height, dataUrl: canvas.toDataURL('image/png') });
  } catch (error) {
    console.error('SWF thumbnail:', error.message);
    window.swfJob.done({ kind: 'unavailable' });
  }
});
