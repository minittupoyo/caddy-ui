// 辞書は /locales/<code>.json (en がCrowdinのソース)
const MESSAGES = {};
let LOCALES = [];
let LANG = 'en';

async function loadLang(code) {
  for (const c of new Set(['en', code])) {
    if (!MESSAGES[c]) MESSAGES[c] = await fetch(`/locales/${c}.json`).then((r) => r.json());
  }
}

async function initI18n() {
  LOCALES = await fetch('/locales/index.json').then((r) => r.json());
  const codes = LOCALES.map((l) => l.code);
  const preferred = (navigator.languages?.length ? navigator.languages : [navigator.language]).map((l) => (l || '').toLowerCase());
  const saved = localStorage.getItem('lang');
  LANG = codes.includes(saved)
    ? saved
    : preferred.map((l) => codes.find((c) => l === c || l.startsWith(`${c}-`))).find(Boolean) || 'en';
  await loadLang(LANG);
  document.documentElement.lang = LANG;
}

async function setLang(lang) {
  if (!LOCALES.some((l) => l.code === lang)) return;
  await loadLang(lang);
  LANG = lang;
  localStorage.setItem('lang', lang);
  document.documentElement.lang = lang;
}

const lookup = (key) => MESSAGES[LANG]?.[key] || MESSAGES.en?.[key];
const hasKey = (key) => !!lookup(key);

// 未定義のキーはそのまま返す
function t(key, params = {}) {
  return (lookup(key) ?? key).replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '');
}
