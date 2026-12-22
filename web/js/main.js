import { h, clear, icon, ICONS } from './dom.js';
import { loadNetwork } from './api.js';
import { store, init, subscribe, setUi, setExpanded, replaceDoc, flush } from './store.js';
import { nav } from './nav.js';
import { onHub } from './model.js';
import { LANGUAGES, applyStatic, onLanguageChange, otherLanguage, setLanguage, t } from './i18n.js';
import { closeDrawer, isDrawerOpen, confirmDialog, toast } from './components/overlay.js';
import { openPortEditor } from './components/portEditor.js';
import { hide as hideHoverCard } from './components/hoverCard.js';
import { openCellEditor } from './components/cellEditor.js';
import { devicesView } from './views/devicesView.js';
import { racksView } from './views/racksView.js';

// To add a view, write a module exporting { id, label, icon, render(root) }
// and list it here. It gets a tab and a #hash route.
const VIEWS = [devicesView, racksView];

const $ = (id) => document.getElementById(id);

function currentView() {
  return VIEWS.find((v) => v.id === store.ui.view) ?? VIEWS[0];
}

function renderTabs() {
  clear($('tabs')).append(...VIEWS.map((v) => h('a', {
    href: `#${v.id}`,
    class: `tab${v.id === store.ui.view ? ' active' : ''}`,
    'aria-current': v.id === store.ui.view ? 'page' : null,
  }, icon(v.icon, 16), t(v.labelKey))));
}

function renderView() {
  const root = $('view');
  const y = window.scrollY;
  clear(root);
  currentView().render(root);
  window.scrollTo(0, y);
}

function renderStatusText() {
  const { saveStatus, saveError } = store.ui;
  const el = $('status');
  el.dataset.status = saveStatus;
  el.title = saveError || (saveStatus === 'saved' && store.doc ? t('status.saved.title', { n: store.doc.revision ?? 0 }) : '');
  el.textContent = t(`status.${saveStatus}`);
}

// Errors also pop a toast, once per change of status (not on every redraw).
let loginToast = null;
function renderStatus() {
  const { saveStatus, saveError } = store.ui;
  renderStatusText();
  if (saveStatus === 'error') {
    toast(t('toast.notSaved', { error: saveError }), { kind: 'error', timeout: 0, action: { label: t('common.retry'), onClick: flush } });
  } else if (saveStatus === 'conflict') {
    toast(t('toast.conflict'), { kind: 'error', timeout: 0, action: { label: t('common.reload'), onClick: () => location.reload() } });
  } else if (saveStatus === 'locked' && !loginToast?.isConnected) {
    loginToast = toast(t('toast.loginNeeded'), { kind: 'error', timeout: 0, action: { label: t('common.login'), onClick: openLogin } });
  } else if (saveStatus === 'saved') {
    loginToast?.remove();
  }
}

// The login opens in another tab so the edits in this one are kept; coming
// back to this tab saves them again.
function openLogin() {
  window.open(new URL('../login.html', location.href), 'hub-login');
}

window.addEventListener('focus', () => {
  if (store.ui.saveStatus === 'locked') flush();
});

function renderSite() {
  $('site').textContent = store.doc?.site || t('site.default');
}

function renderLanguageButton() {
  const el = $('lang');
  if (!el) return;
  el.textContent = LANGUAGES[otherLanguage()].name;
  el.title = t('header.language.title');
}

// Everything built from JavaScript, after the language or the data changed.
function renderAll() {
  hideHoverCard();
  renderTabs();
  renderView();
  renderBanner();
  renderStatusText();
  renderSite();
  renderLanguageButton();
}

function renderBanner() {
  const el = $('banner');
  el.hidden = store.source !== 'example';
  if (!el.hidden) {
    clear(el).append(
      h('strong', {}, t('banner.title')),
      h('span', {}, t('banner.before'), h('code', {}, 'python3 import_xlsx.py your.xlsx'), t('banner.after')));
  }
}

function exportJson() {
  const blob = new Blob([JSON.stringify(store.doc, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `portmap-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importJson(file) {
  let doc;
  try {
    doc = JSON.parse(await file.text());
    if (!Array.isArray(doc.devices) || !Array.isArray(doc.racks) || !Array.isArray(doc.states)) throw new Error(t('import.missing'));
  } catch (err) {
    toast(t('import.cannot', { file: file.name, error: err.message }), { kind: 'error' });
    return;
  }
  if (!(await confirmDialog(t('import.title'), t('import.message', { file: file.name }),
    { danger: true, confirmLabel: t('common.replace') }))) return;
  try {
    await replaceDoc(doc);
    toast(t('import.done', { file: file.name }), { kind: 'ok' });
  } catch (err) {
    toast(t('import.rejected', { error: err.message }), { kind: 'error', timeout: 8000 });
  }
}

function flashPort(deviceId, n) {
  const el = document.querySelector(`.jack[data-device="${CSS.escape(deviceId)}"][data-port="${n}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1400);
}

function wireNav() {
  // pushState does not fire hashchange, so the drawer opened right after stays open.
  nav.setView = (id) => {
    if (store.ui.view === id) return;
    history.pushState(null, '', `#${id}`);
    setUi({ view: id });
  };
  nav.openPort = (deviceId, n) => {
    nav.setView('devices');
    if (!store.ui.expanded[`device:${deviceId}`]) setExpanded([`device:${deviceId}`], true);
    requestAnimationFrame(() => {
      flashPort(deviceId, n);
      openPortEditor(deviceId, n);
    });
  };
  nav.openCell = (rackId, panel, port) => {
    nav.setView('racks');
    if (!store.ui.expanded[`rack:${rackId}`]) setExpanded([`rack:${rackId}`], true);
    requestAnimationFrame(() => openCellEditor(rackId, panel, port));
  };
}

function wireHeader() {
  const search = $('search');
  search.addEventListener('input', () => setUi({ query: search.value }));
  $('export').addEventListener('click', exportJson);
  $('lang')?.addEventListener('click', () => setLanguage(otherLanguage()));
  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) importJson(f);
  });

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (e.key === '/' && !typing) {
      e.preventDefault();
      search.focus();
      search.select();
    } else if (e.key === 'Escape' && isDrawerOpen() && !document.querySelector('dialog[open]')) {
      closeDrawer();
    } else if (e.key === 'Escape' && document.activeElement === search && search.value) {
      search.value = '';
      setUi({ query: '' });
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (['pending', 'saving', 'error'].includes(store.ui.saveStatus)) e.preventDefault();
  });
}

function syncRoute() {
  const id = location.hash.slice(1);
  const view = VIEWS.find((v) => v.id === id) ?? VIEWS[0];
  closeDrawer();
  setUi({ view: view.id });
}

async function main() {
  wireNav();
  wireHeader();
  subscribe((kind) => {
    if (kind === 'status') return renderStatus();
    hideHoverCard();
    renderTabs();
    renderView();
    renderBanner();
  });
  onLanguageChange(() => {
    closeDrawer();
    if (store.doc) renderAll();
    else renderLanguageButton();
  });
  applyStatic();
  renderLanguageButton();
  if (onHub(location.pathname)) {
    $('hub-link').href = '../';
    $('hub-link').hidden = false;
  }
  window.addEventListener('hashchange', syncRoute);
  try {
    const { doc, source } = await loadNetwork();
    store.ui.view = (VIEWS.find((v) => v.id === location.hash.slice(1)) ?? VIEWS[0]).id;
    init(doc, source);
    renderStatus();
    renderSite();
  } catch (err) {
    clear($('view')).append(h('div', { class: 'empty-state error' },
      h('p', {}, t('load.failed', { error: err.message })),
      h('p', { class: 'muted' }, t('load.hint'))));
  }
}

main();
