// Landing page. One card per project in projects.json. A card's status comes
// from a real request to the project's status_url, so it shows what answers
// right now; nothing here is decorative.
//
// Names, descriptions and link labels in projects.json may be a plain string or
// an object per language: { "en": "...", "pt": "..." }.

import STRINGS from './strings.js';

const LANGUAGES = { en: { name: 'English', tag: 'en' }, pt: { name: 'Português', tag: 'pt-BR' } };
const STORAGE_KEY = 'ui-lang'; // the same key portmap uses: one choice for both when they share an address
const GLYPH = { checking: '○', online: '●', down: '✕' };
const STATUS_KEY = { checking: 'hub.checking', online: 'hub.up', down: 'hub.down' };
const pad = (n) => String(n).padStart(2, '0');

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

// ?lang=pt, else the remembered choice, else the browser's language, else English.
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
const t = (key, params = {}) =>
  (STRINGS[lang][key] ?? STRINGS.en[key] ?? key).replace(/\{(\w+)\}/g, (m, name) => (name in params ? params[name] : m));
const other = () => (lang === 'en' ? 'pt' : 'en');
const pick = (value) => (typeof value === 'string' ? value : value?.[lang] ?? value?.en ?? Object.values(value ?? {})[0] ?? '');

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

function readout(label, value) {
  return el('div', { class: 'readout' },
    el('span', { class: 'readout__value' }, value), el('span', { class: 'readout__label' }, label));
}

// Links may use {host} for this page's own host name, so a project that has
// its own port can be written as http://{host}:9000/.
const resolve = (href) => String(href ?? '').replaceAll('{host}', location.hostname);

// Same origin (a project under a path): the answer must be a success.
// Another origin (a project on its own port): the browser hides the answer,
// so all that can be told is whether something answered at all.
async function isUp(url) {
  const target = new URL(resolve(url), location.href);
  const sameOrigin = target.origin === location.origin;
  try {
    const res = await fetch(target, { cache: 'no-store', mode: sameOrigin ? 'same-origin' : 'no-cors', signal: AbortSignal.timeout(4000) });
    return sameOrigin ? res.ok : true;
  } catch {
    return false;
  }
}

function projectCard(project, state) {
  const links = el('div', { class: 'card__links' },
    ...(project.links ?? []).map((l) => el('a', { class: 'btn', href: resolve(l.href) }, pick(l.label))));
  return el('article', { class: 'card', 'data-status': state, 'aria-label': pick(project.name) },
    el('header', { class: 'card__head' },
      el('h2', { class: 'card__title' }, pick(project.name)),
      el('span', { class: 'card__status', role: 'status' }, `${GLYPH[state]} ${t(STATUS_KEY[state])}`)),
    el('div', { class: 'card__body' },
      project.description ? el('p', { class: 'card__text' }, pick(project.description)) : null,
      links));
}

let data = null;
const up = new Map(); // project id -> true | false; missing while it is being checked
let failure = '';

function draw() {
  document.documentElement.lang = LANGUAGES[lang].tag;
  document.querySelector('[data-i18n="hub.prompt"]').textContent = t('hub.prompt');
  document.getElementById('readouts').setAttribute('aria-label', t('hub.totals'));
  document.getElementById('host').textContent = t('hub.host', { host: location.host });
  const button = document.getElementById('lang');
  button.textContent = LANGUAGES[other()].name;
  button.title = t('hub.language');

  const grid = document.getElementById('projects');
  const readouts = document.getElementById('readouts');
  if (failure) {
    grid.replaceChildren(el('p', { class: 'notice notice--fault' }, `✕ ${t('hub.loadFailed', { error: failure })}`));
    return;
  }
  if (!data) return;
  const projects = Array.isArray(data.projects) ? data.projects : [];
  document.getElementById('title').textContent = pick(data.title) || 'Hub';
  document.title = `${pick(data.title) || 'Hub'} // ${t('hub.projects').toLowerCase()}`;
  const online = projects.filter((p) => up.get(p.id) === true).length;
  readouts.replaceChildren(readout(t('hub.projects'), pad(projects.length)), readout(t('hub.online'), `${pad(online)}/${pad(projects.length)}`));
  grid.replaceChildren(...projects.map((p) => projectCard(p, !up.has(p.id) ? 'checking' : up.get(p.id) ? 'online' : 'down')));
}

async function main() {
  document.getElementById('lang').addEventListener('click', () => {
    lang = other();
    remember(lang);
    draw();
  });
  draw();
  try {
    const res = await fetch('projects.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (err) {
    failure = err.message;
    draw();
    return;
  }
  draw();
  await Promise.all((data.projects ?? []).map(async (project) => {
    up.set(project.id, await isUp(project.status_url ?? project.links?.[0]?.href ?? ''));
    draw();
  }));
}

main();
