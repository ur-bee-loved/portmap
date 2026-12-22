// Language for the hub's pages: ?lang=pt, else the remembered choice, else the
// browser's language, else English. The choice is stored under the same key
// portmap uses, so one choice covers both when they share an address.

import STRINGS from './strings.js';

export const LANGUAGES = { en: { name: 'English', tag: 'en' }, pt: { name: 'Português', tag: 'pt-BR' } };
const STORAGE_KEY = 'ui-lang';

function stored() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function remember(code) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // The choice then lasts only until the page is closed.
  }
}

function detect() {
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked in LANGUAGES) {
    remember(asked);
    return asked;
  }
  if (stored() in LANGUAGES) return stored();
  for (const tag of navigator.languages ?? [navigator.language]) {
    const base = String(tag).toLowerCase().split('-')[0];
    if (base in LANGUAGES) return base;
  }
  return 'en';
}

let lang = detect();

export const current = () => lang;
export const other = () => (lang === 'en' ? 'pt' : 'en');

export function switchLanguage() {
  lang = other();
  remember(lang);
  document.documentElement.lang = LANGUAGES[lang].tag;
}

export const t = (key, params = {}) =>
  (STRINGS[lang][key] ?? STRINGS.en[key] ?? key).replace(/\{(\w+)\}/g, (m, name) => (name in params ? params[name] : m));

// A plain string, or an object per language: { "en": "...", "pt": "..." }.
export const pick = (value) => (typeof value === 'string' ? value : value?.[lang] ?? value?.en ?? Object.values(value ?? {})[0] ?? '');

export function applyStatic(root = document) {
  document.documentElement.lang = LANGUAGES[lang].tag;
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  const button = document.getElementById('lang');
  if (button) {
    button.textContent = LANGUAGES[other()].name;
    button.title = t('hub.language');
  }
}

// Who is logged in as admin: a name, null when nobody is, or undefined when
// the login service is not installed or does not answer.
export async function adminUser() {
  try {
    const res = await fetch('auth/me', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!res.ok) return undefined;
    return (await res.json()).user ?? null;
  } catch {
    return undefined;
  }
}
