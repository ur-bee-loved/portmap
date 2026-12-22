// Landing page. One card per project in projects.json. A card's status comes
// from a real request to the project's status_url, so it shows what answers
// right now; nothing here is decorative.
//
// Names, descriptions and link labels in projects.json may be a plain string or
// an object per language: { "en": "...", "pt": "..." }.

import { adminUser, applyStatic, pick, switchLanguage, t } from './lang.js';

const GLYPH = { checking: '○', online: '●', locked: '◆', down: '✕' };
const STATUS_KEY = { checking: 'hub.checking', online: 'hub.up', locked: 'hub.locked', down: 'hub.down' };
const pad = (n) => String(n).padStart(2, '0');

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

// Same origin (a project under a path): the answer must be a success, or a
// 401 when the project needs the admin login (nginx answers that one, so
// whether the project itself is up is known only once logged in).
// Another origin (a project on its own port): the browser hides the answer,
// so all that can be told is whether something answered at all.
async function check(url) {
  const target = new URL(resolve(url), location.href);
  const sameOrigin = target.origin === location.origin;
  try {
    const res = await fetch(target, { cache: 'no-store', mode: sameOrigin ? 'same-origin' : 'no-cors', signal: AbortSignal.timeout(4000) });
    if (!sameOrigin || res.ok) return 'online';
    return res.status === 401 ? 'locked' : 'down';
  } catch {
    return 'down';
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

// The admin control: a login link, or the user and a logout button. Hidden
// when the login service (auth/) is not installed.
function adminControl(user) {
  if (user === undefined) return [];
  if (!user) return [el('a', { class: 'bar-btn', href: 'login.html' }, t('admin.login'))];
  return [
    el('span', { class: 'admin__user', title: t('admin.as', { user }) }, `● ${user}`),
    el('form', { method: 'post', action: 'auth/logout' }, el('button', { class: 'bar-btn', type: 'submit' }, t('admin.logout'))),
  ];
}

let data = null;
const status = new Map(); // project id -> 'online' | 'locked' | 'down'; missing while it is being checked
let failure = '';
let admin;

function draw() {
  applyStatic();
  document.getElementById('readouts').setAttribute('aria-label', t('hub.totals'));
  document.getElementById('host').textContent = t('hub.host', { host: location.host });
  const control = document.getElementById('admin');
  control.replaceChildren(...adminControl(admin));
  control.hidden = admin === undefined;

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
  const online = projects.filter((p) => status.get(p.id) === 'online').length;
  readouts.replaceChildren(readout(t('hub.projects'), pad(projects.length)), readout(t('hub.online'), `${pad(online)}/${pad(projects.length)}`));
  grid.replaceChildren(...projects.map((p) => projectCard(p, status.get(p.id) ?? 'checking')));
}

async function main() {
  document.getElementById('lang').addEventListener('click', () => {
    switchLanguage();
    draw();
  });
  draw();
  adminUser().then((user) => {
    admin = user;
    draw();
  });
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
    status.set(project.id, await check(project.status_url ?? project.links?.[0]?.href ?? ''));
    draw();
  }));
}

main();
