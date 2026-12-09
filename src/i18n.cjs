const catalog = require('./translations.json');
const languages = ['system', 'en', 'ko', 'zh', 'ja'];
function resolveLanguage(preference = 'system', system = 'en-US') {
  const value = String(languages.includes(preference) && preference !== 'system' ? preference : system).toLowerCase().split(/[-_]/)[0];
  return ['en', 'ko', 'zh', 'ja'].includes(value) ? value : 'en';
}
let language = 'ko';
function setLanguage(preference, system) { language = resolveLanguage(preference, system); return language; }
function t(key, ...values) {
  const text = language === 'ko' ? key : catalog[key]?.[{ en: 0, zh: 1, ja: 2 }[language]] || key;
  return text.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)] ?? ''));
}
module.exports = { t, resolveLanguage, setLanguage, languages };
