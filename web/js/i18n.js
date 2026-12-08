import en from './i18n/en.js';
import pt from './i18n/pt.js';

// Interface language. Dictionaries live in i18n/<code>.js; to add a language,
// add a file there and an entry to LANGUAGES. The first visit follows the
// browser; the choice is kept per browser, and ?lang=pt (or en) forces one.
// The key is shared with the landing page, so a choice made there carries over
// when both are served from the same address.

export const LANGUAGES = {
  en: { name: 'English', tag: 'en' },
  pt: { name: 'Português', tag: 'pt-BR' },
};
export const DEFAULT_LANGUAGE = 'en';
const STORAGE_KEY = 'ui-lang';
const dictionaries = { en, pt };
const listeners = new Set();

function readStored() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(code) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // The choice then lasts only until the page is closed.
  }
}

// Which language to start in. `search` and `navigatorLanguages` are parameters
// so the rule can be tested without a browser.
export function detectLanguage({ search = '', stored = null, navigatorLanguages = [] } = {}) {
  const asked = new URLSearchParams(search).get('lang');
  if (asked && asked in LANGUAGES) return { code: asked, persist: true };
  if (stored && stored in LANGUAGES) return { code: stored, persist: false };
  for (const tag of navigatorLanguages) {
    const base = String(tag).toLowerCase().split('-')[0];
    if (base in LANGUAGES) return { code: base, persist: false };
  }
  return { code: DEFAULT_LANGUAGE, persist: false };
}

const initial = typeof window === 'undefined'
  ? { code: DEFAULT_LANGUAGE, persist: false }
  : detectLanguage({ search: window.location.search, stored: readStored(), navigatorLanguages: navigator.languages ?? [navigator.language] });
let lang = initial.code;
if (initial.persist) writeStored(lang);

export const getLanguage = () => lang;

function fill(text, params) {
  return text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function entry(key) {
  return dictionaries[lang][key] ?? dictionaries[DEFAULT_LANGUAGE][key];
}

// t('save') -> "Save" / "Salvar"; t('port.title', { n: '05' }) fills {n}.
export function t(key, params = {}) {
  const value = entry(key);
  if (typeof value !== 'string') return key;
  return fill(value, params);
}

// Plural form by the language's own rules: the entry is { one, other }.
export function tn(key, n, params = {}) {
  const value = entry(key);
  if (!value || typeof value !== 'object') return key;
  const category = n === 0 && value.zero ? 'zero' : new Intl.PluralRules(LANGUAGES[lang].tag).select(n);
  return fill(value[category] ?? value.other, { n, ...params });
}

// A list of strings, such as the suggestions of a field.
export function tl(key) {
  const value = entry(key);
  return Array.isArray(value) ? value : [];
}

// Text that is written in the HTML files: data-i18n="key" sets the text,
// data-i18n-attr="placeholder:key; title:key" sets attributes.
export function applyStatic(root = document) {
  document.documentElement.lang = LANGUAGES[lang].tag;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of el.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split(':').map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, t(key));
    }
  }
}

export function onLanguageChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setLanguage(code) {
  if (!(code in LANGUAGES) || code === lang) return;
  lang = code;
  writeStored(code);
  applyStatic();
  for (const fn of listeners) fn(code);
}

// The language a "switch" button should offer: the next one in LANGUAGES.
export function otherLanguage() {
  const codes = Object.keys(LANGUAGES);
  return codes[(codes.indexOf(lang) + 1) % codes.length];
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => applyStatic());
  else applyStatic();
}
