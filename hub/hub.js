// Landing page. One card per project in projects.json. A card's status comes
// from a real request to the project's status_url, so it shows what answers
// right now; nothing here is decorative.

const STATUS = {
  checking: { glyph: '○', word: 'CHECKING' },
  online: { glyph: '●', word: 'ONLINE' },
  down: { glyph: '✕', word: 'NO ANSWER' },
};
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

function setStatus(card, state) {
  card.dataset.status = state;
  card.querySelector('.card__status').textContent = `${STATUS[state].glyph} ${STATUS[state].word}`;
}

function projectCard(project) {
  const links = el('div', { class: 'card__links' },
    ...(project.links ?? []).map((l) => el('a', { class: 'btn', href: resolve(l.href) }, l.label)));
  const card = el('article', { class: 'card', 'data-status': 'checking', 'aria-label': project.name },
    el('header', { class: 'card__head' },
      el('h2', { class: 'card__title' }, project.name),
      el('span', { class: 'card__status', role: 'status' }, `${STATUS.checking.glyph} ${STATUS.checking.word}`)),
    el('div', { class: 'card__body' },
      project.description ? el('p', { class: 'card__text' }, project.description) : null,
      links));
  return card;
}

function render(readouts, total, online) {
  readouts.replaceChildren(readout('Projects', pad(total)), readout('Online', `${pad(online)}/${pad(total)}`));
}

async function main() {
  const grid = document.getElementById('projects');
  const readouts = document.getElementById('readouts');
  document.getElementById('host').textContent = `HOST ${location.host}`;
  let data;
  try {
    const res = await fetch('projects.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (err) {
    grid.append(el('p', { class: 'notice notice--fault' }, `✕ Cannot load projects.json (${err.message})`));
    return;
  }
  document.getElementById('title').textContent = data.title || 'Hub';
  document.title = `${data.title || 'Hub'} // projects`;
  const projects = Array.isArray(data.projects) ? data.projects : [];
  let online = 0;
  render(readouts, projects.length, online);
  await Promise.all(projects.map(async (project) => {
    const card = projectCard(project);
    grid.append(card);
    const up = await isUp(project.status_url ?? project.links?.[0]?.href ?? '');
    setStatus(card, up ? 'online' : 'down');
    if (up) online += 1;
    render(readouts, projects.length, online);
  }));
}

main();
