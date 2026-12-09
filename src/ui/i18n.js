let catalog = {}, language = 'en';
export let locale = 'en';
const startupMessages = {
  '뷰어를 시작할 수 없습니다.': ['The viewer could not start.', '无法启动查看器。', 'ビューアーを起動できません。'],
  '미리보기 서비스 연결이 끊겼습니다. 앱을 다시 시작해 주세요.': ['The preview service disconnected. Restart the app.', '预览服务已断开连接。请重启应用。', 'プレビューサービスの接続が切れました。アプリを再起動してください。'],
  '시작 중 오류가 발생했습니다. 다시 시도해 주세요.': ['An error occurred during startup. Try again.', '启动时发生错误。请重试。', '起動中にエラーが発生しました。もう一度お試しください。'],
  '다시 시도': ['Retry', '重试', '再試行'],
};
export function startupText(key) {
  const base = navigator.language.toLowerCase().split(/[-_]/)[0];
  document.documentElement.lang = ['ko', 'zh', 'ja'].includes(base) ? base : 'en';
  return base === 'ko' ? key : startupMessages[key][{ zh: 1, ja: 2 }[base] || 0];
}
export function t(key, ...values) {
  const text = language === 'ko' ? key : catalog[key]?.[{ en: 0, zh: 1, ja: 2 }[language]] || key;
  return text.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)] ?? ''));
}
export function translateStatic(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while (node = walker.nextNode()) {
    if (node.parentElement?.closest('script, style')) continue;
    const key = node.textContent.trim();
    if (catalog[key]) node.textContent = node.textContent.replace(key, t(key));
  }
  for (const node of root.querySelectorAll('*')) for (const attr of ['title', 'aria-label', 'placeholder', 'alt']) {
    const key = node.getAttribute(attr); if (key && catalog[key]) node.setAttribute(attr, t(key));
  }
}
export function html(markup) {
  const template = document.createElement('template'); template.innerHTML = markup;
  translateStatic(template.content); return template.innerHTML;
}
export async function initializeLanguage(initial) {
  try {
    const response = await fetch(new URL('../translations.json', import.meta.url));
    if (!response.ok) throw new Error(String(response.status));
    catalog = await response.json();
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) throw new TypeError('Invalid translation catalog');
  } catch {
    catalog = {}; language = locale = 'ko'; document.documentElement.lang = 'ko';
    return;
  }
  const preference = initial.language || 'system';
  const system = initial.systemLocale || navigator.language;
  const base = (preference === 'system' ? system : preference).toLowerCase().split(/[-_]/)[0];
  language = ['ko', 'en', 'zh', 'ja'].includes(base) ? base : 'en';
  locale = language === 'zh' ? 'zh-CN' : language;
  document.documentElement.lang = locale;
  document.documentElement.style.setProperty('--folder-open-label', JSON.stringify(t('열기 →')));
  translateStatic(document);
}
