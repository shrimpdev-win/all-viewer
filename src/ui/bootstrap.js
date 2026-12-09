import { initializeLanguage, startupText } from './i18n.js';
import { applyTheme, initializeSettings } from './settings.js';
applyTheme('system');
if (window.__TAURI__) await import('./tauri-bridge.js');
let startupFailed = false;
let startupAttempt = 0;
window.addEventListener('viewer-service-recovered', () => { if (startupFailed) start(); });
async function startupReason(error) {
  const message = String(error?.message ?? error).replace(/^Error:\s*/, '');
  let key;
  if (/^SERVICE_UNAVAILABLE\b|preview service (?:disconnected|stopped|unavailable)/i.test(message)) key = '미리보기 서비스 연결이 끊겼습니다. 다시 시도해 주세요.';
  else if (/^(?:REQUEST_DENIED\b|Request denied)/i.test(message)) key = '요청이 거부되었습니다.';
  else if (/^(?:REQUEST_TIMEOUT\b|Request timed out)/i.test(message)) key = '요청 시간이 초과되었습니다. 다시 시도해 주세요.';
  const fallback = startupText('시작 중 오류가 발생했습니다. 다시 시도해 주세요.');
  if (!key) return fallback;
  const language = document.documentElement.lang;
  if (language === 'ko') return key;
  try {
    const response = await fetch(new URL('../translations.json', import.meta.url));
    const catalog = await response.json();
    return catalog[key]?.[{ en: 0, zh: 1, ja: 2 }[language]] || fallback;
  } catch { return fallback; }
}
async function start() {
  const attempt = ++startupAttempt;
  startupFailed = false;
  const previousRetry = document.querySelector('#welcome [role=alert] button');
  if (previousRetry) previousRetry.disabled = true;
  let initial;
  try {
    const response = await window.viewer.initial();
    if (!response.ok) throw new Error(response.error);
    initial = response.value;
    applyTheme(initial.theme);
  } catch (error) {
    startupFailed = true;
    const welcome = document.querySelector('#welcome');
    const card = document.createElement('section');
    card.setAttribute('role', 'alert');
    const title = document.createElement('h2'), reason = document.createElement('p'), retry = document.createElement('button');
    title.textContent = startupText('뷰어를 시작할 수 없습니다.');
    reason.textContent = await startupReason(error);
    if (attempt !== startupAttempt) return;
    reason.title = error.message;
    retry.className = 'primary-button'; retry.textContent = startupText('다시 시도');
    retry.onclick = async () => {
      retry.disabled = true;
      try { await window.viewer?.restartService?.(); } catch {}
      if (attempt === startupAttempt) await start();
    };
    card.append(title, reason, retry);
    welcome.querySelector('[role=alert]')?.remove();
    for (const child of welcome.children) {
      if (!child.hidden) { child.hidden = true; child.dataset.startupHidden = ''; }
    }
    welcome.prepend(card);
    return;
  }
  document.querySelector('#welcome [role=alert]')?.remove();
  for (const child of document.querySelectorAll('#welcome [data-startup-hidden]')) { child.hidden = false; delete child.dataset.startupHidden; }
  await initializeLanguage(initial);
  const { initializeApp, sessionView } = await import('./app.js');
  initializeSettings(initial, sessionView);
  await initializeApp(initial);
}
await start();
