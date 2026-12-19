import { t, html } from './i18n.js';
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
export function applyTheme(preference) {
  const pref = ['dark', 'light'].includes(preference) ? preference : 'system';
  const theme = pref === 'system' ? (systemTheme.matches ? 'dark' : 'light') : pref;
  document.documentElement.dataset.themePreference = pref;
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new CustomEvent('viewer-theme-change', { detail: theme }));
}
systemTheme.addEventListener('change', () => {
  if (document.documentElement.dataset.themePreference === 'system') applyTheme('system');
});
let themeQueue = Promise.resolve(), themeRevision = 0, savedTheme;
export function saveTheme(pref) {
  savedTheme ??= document.documentElement.dataset.themePreference || 'system';
  const revision = ++themeRevision;
  applyTheme(pref);
  const request = themeQueue.then(async () => {
    const response = await window.viewer.setTheme(pref);
    if (!response.ok) throw new Error(response.error);
    savedTheme = response.value.theme;
  });
  themeQueue = request.catch(() => { if (revision === themeRevision) applyTheme(savedTheme); });
  return request;
}

export function initializeSettings(initial, getView) {
  const button = document.createElement('button');
  button.id = 'settings-button'; button.className = 'icon-button'; button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>';
  button.title = t('설정'); button.setAttribute('aria-label', t('설정'));
  document.querySelector('#help-button').before(button);
  const dialog = document.createElement('dialog'); dialog.id = 'settings-dialog'; dialog.className = 'bookmark-dialog';
  dialog.setAttribute('aria-label', t('설정'));
  dialog.innerHTML = html('<div class="dialog-bar"><strong>설정</strong><button class="icon-button" aria-label="설정 닫기"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></div><form><label for="language-select">표시 언어</label><select id="language-select"><option value="system">시스템 언어 (기본)</option><option value="en">English</option><option value="ko">한국어</option><option value="zh">简体中文</option><option value="ja">日本語</option></select><p class="field-note">지원하지 않는 시스템 언어는 영어로 표시합니다. 적용하면 화면을 새로 불러옵니다.</p><label for="theme-select">테마</label><select id="theme-select"><option value="system">시스템 설정</option><option value="light">라이트</option><option value="dark">다크</option></select><p class="settings-system field-note"></p><p class="form-error" role="alert"></p><div class="dialog-buttons"><button type="button" class="secondary-button">취소</button><button type="submit" class="primary-button">적용</button></div></form>');
  document.body.append(dialog);
  const language = initial.language || 'system';
  const select = dialog.querySelector('select'); select.value = language;
  dialog.querySelector('.settings-system').textContent = t('시스템 언어: {0}', initial.systemLocale || navigator.language);
  const theme = dialog.querySelector('#theme-select');
  button.onclick = () => {
    select.value = language; theme.value = document.documentElement.dataset.themePreference;
    dialog.querySelector('.form-error').textContent = ''; dialog.showModal();
  };
  dialog.querySelector('.icon-button').onclick = dialog.querySelector('.secondary-button').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    const submit = dialog.querySelector('[type=submit]'); submit.disabled = true;
    try {
      if (theme.value !== document.documentElement.dataset.themePreference) await saveTheme(theme.value);
      if (select.value === language) { dialog.close(); return; }
      const response = await window.viewer.setLanguage(select.value);
      if (!response.ok) throw new Error(response.error);
      sessionStorage.setItem('viewer-language-view', JSON.stringify(getView()));
      location.reload();
    } catch (error) { dialog.querySelector('.form-error').textContent = error.message; }
    finally { submit.disabled = false; }
  };
}
