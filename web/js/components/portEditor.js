import { h, icon, ICONS } from '../dom.js';
import { t, tl } from '../i18n.js';
import {
  PORT_FIELDS, auditHref, chainFor, deskAt, findDevice, findRack, formatPatch, getCell, getPort,
  normalizeField, onHub, parsePatch, portsUsingPatch, setLink, setPort, stateOf,
} from '../model.js';
import { deviceType } from '../deviceTypes.js';
import { store, mutate } from '../store.js';
import { nav } from '../nav.js';
import { openDrawer, closeDrawer, confirmDialog, toast } from './overlay.js';
import { textField, selectField, checkField } from './fields.js';
import { pad, deskLabel } from './portCard.js';
import { cablingTag } from './cabling.js';

let netaudit = null;

function netauditHere() {
  if (!onHub(location.pathname)) return Promise.resolve(false);
  netaudit ??= fetch('../netaudit/api/status', { cache: 'no-store' }).then((res) => res.ok, () => false);
  return netaudit;
}

export function openPortEditor(deviceId, n) {
  const doc = store.doc;
  const device = findDevice(doc, deviceId);
  if (!device) return;
  const port = getPort(device, n);
  const state = stateOf(doc, port.state);

  const stateField = selectField({
    label: t('editor.state'),
    value: port.state,
    options: doc.states.map((s) => ({ value: s.id, label: s.label })),
  });
  const swatch = h('span', { class: 'state-swatch', dataset: { state: state.id }, style: { '--state': state.color } });
  stateField.el.querySelector('label').prepend(swatch);
  stateField.input.addEventListener('change', () => {
    const chosen = stateOf(doc, stateField.input.value);
    swatch.style.setProperty('--state', chosen.color);
    swatch.dataset.state = chosen.id;
  });

  const collective = checkField({ label: t('editor.collective'), checked: port.collective });

  const fields = PORT_FIELDS.map((f) => ({
    def: f,
    ui: textField({
      label: t(f.labelKey),
      value: port[f.key] ?? '',
      placeholder: f.placeholder,
      multiline: f.kind === 'textarea',
      mono: ['ip', 'mac', 'patch'].includes(f.kind),
      suggestions: f.suggestions === 'connected' ? tl('connected.kinds') : undefined,
    }),
  }));

  const ipUi = fields.find((f) => f.def.key === 'ip').ui;
  const audit = h('a', { class: 'btn small audit-link', target: 'netaudit', hidden: true, title: t('editor.audit.title') }, t('editor.audit'));
  ipUi.el.append(audit);
  netauditHere().then((here) => {
    const sync = () => {
      const href = here && auditHref(ipUi.input.value);
      audit.hidden = !href;
      if (href) audit.href = href;
    };
    ipUi.input.addEventListener('input', sync);
    sync();
  });

  const others = doc.devices.filter((d) => d.id !== deviceId);
  const linkDevice = selectField({
    label: t('editor.link'),
    value: port.link?.device ?? '',
    options: [{ value: '', label: t('common.none') }, ...others.map((d) => ({ value: d.id, label: d.name }))],
    hint: t('editor.linkHint'),
  });
  const linkPort = textField({ label: t('editor.linkPort'), type: 'number', value: port.link?.port ?? '', min: 1, mono: true });
  const syncLinkPort = () => {
    const target = findDevice(doc, linkDevice.input.value);
    linkPort.input.disabled = !target;
    linkPort.input.max = target ? target.ports : '';
  };
  linkDevice.input.addEventListener('change', syncLinkPort);
  syncLinkPort();

  const preview = h('div', { class: 'chain-preview' });
  const patchUi = fields.find((f) => f.def.key === 'patch').ui;
  const renderPreview = () => preview.replaceChildren(chainView(doc, device, n, patchUi.input.value));
  patchUi.input.addEventListener('input', renderPreview);
  renderPreview();

  const save = () => {
    const next = { state: stateField.input.value, collective: collective.input.checked, link: port.link };
    let ok = true;
    for (const { def, ui } of fields) {
      const r = normalizeField(def.kind, ui.input.value);
      ui.setError(r.error);
      if (r.error) ok = false;
      else next[def.key] = r.value;
    }
    let linkTarget = null;
    linkPort.setError('');
    if (linkDevice.input.value) {
      const target = findDevice(doc, linkDevice.input.value);
      const p = Number(linkPort.input.value);
      if (!Number.isInteger(p) || p < 1 || p > target.ports) {
        linkPort.setError(t('editor.linkRange', { max: target.ports }));
        ok = false;
      } else linkTarget = { device: target.id, port: p };
    }
    if (!ok) return;
    const linkChanged = linkTarget?.device !== port.link?.device || linkTarget?.port !== port.link?.port;
    mutate((d) => {
      const dev = findDevice(d, deviceId);
      setPort(dev, n, next);
      if (linkChanged) setLink(d, { device: deviceId, port: n }, linkTarget);
    });
    closeDrawer();
    toast(t('editor.saved', { device: device.name, n: pad(n) }), { kind: 'ok', timeout: 2000 });
  };

  const clearPort = async () => {
    if (!(await confirmDialog(t('editor.clearTitle'), t('editor.clearMessage', { device: device.name, n: pad(n) }), { danger: true, confirmLabel: t('common.clear') }))) return;
    mutate((d) => {
      setLink(d, { device: deviceId, port: n }, null);
      setPort(findDevice(d, deviceId), n, {});
    });
    closeDrawer();
  };

  const step = (delta) => {
    const m = n + delta;
    if (m >= 1 && m <= device.ports) openPortEditor(deviceId, m);
  };

  openDrawer({
    kicker: `${t(deviceType(device.type).labelKey)} · ${device.name}`,
    title: t('editor.title', { n: pad(n) }),
    accent: state.color,
    state: state.id,
    body: [
      h('div', { class: 'field-grid' }, stateField.el, collective.el),
      fields.map((f) => f.ui.el),
      h('div', { class: 'field-grid link-grid' }, linkDevice.el, linkPort.el),
      h('h3', { class: 'section-title' }, t('editor.chain')),
      preview,
    ],
    footer: [
      h('div', { class: 'foot-left' },
        h('button', { type: 'button', class: 'icon-btn', title: t('editor.prev'), disabled: n <= 1, onclick: () => step(-1) }, '◀'),
        h('button', { type: 'button', class: 'icon-btn', title: t('editor.next'), disabled: n >= device.ports, onclick: () => step(1) }, '▶'),
        h('button', { type: 'button', class: 'btn danger ghost', onclick: clearPort }, icon(ICONS.trash, 15), t('common.clear'))),
      h('div', { class: 'foot-right' },
        h('button', { type: 'button', class: 'btn ghost', onclick: closeDrawer }, t('common.cancel')),
        h('button', { type: 'button', class: 'btn primary', onclick: save }, t('common.save'))),
    ],
    onSubmit: save,
  });
}

// Device port -> link -> patch-panel cell -> desk. Uses the patch text being
// typed so the preview follows the input before it is saved.
function chainView(doc, device, n, patchText) {
  const chain = chainFor(doc, device.id, n);
  const p = parsePatch(patchText);
  const steps = [h('li', { class: 'step' }, h('span', { class: 'step-k' }, t('chain.port')), h('span', {}, `${device.name} · ${pad(n)}`))];

  if (chain.link) {
    steps.push(h('li', { class: 'step' }, h('span', { class: 'step-k' }, t('chain.link')),
      h('button', { type: 'button', class: 'linkish', onclick: () => nav.openPort(chain.link.device.id, chain.link.port) },
        `${chain.link.device.name} · ${pad(chain.link.port)}`)));
  }

  if (!p) {
    steps.push(h('li', { class: 'step muted' }, h('span', { class: 'step-k' }, t('chain.patch')), h('span', {}, patchText.trim() ? t('chain.invalid') : t('chain.noPatch'))));
    return h('ol', { class: 'chain' }, steps);
  }

  const patch = formatPatch(p);
  const rack = findRack(doc, p.rack);
  const inRange = rack && p.panel <= rack.panels && p.port <= rack.ports_per_panel;
  const cell = inRange ? getCell(rack, p.panel, p.port) : null;
  const cs = cell && stateOf(doc, cell.state);
  steps.push(h('li', { class: 'step', dataset: { state: cs?.id }, style: cs ? { '--state': cs.color } : null },
    h('span', { class: 'step-k' }, t('chain.patch')),
    inRange
      ? h('button', { type: 'button', class: 'linkish', onclick: () => nav.openCell(p.rack, p.panel, p.port) }, patch)
      : h('span', { class: 'warn-text' }, rack ? t('chain.outside', { patch }) : t('chain.noRack', { patch, rack: p.rack })),
    cs && h('span', { class: 'tag', dataset: { state: cs.id }, style: { '--state': cs.color } }, cs.label)));

  const sharing = portsUsingPatch(doc, patch).filter((r) => !(r.device === device.id && r.port === n));
  for (const r of sharing) {
    const d = findDevice(doc, r.device);
    steps.push(h('li', { class: 'step warn' }, h('span', { class: 'step-k' }, t('chain.also')),
      h('button', { type: 'button', class: 'linkish', onclick: () => nav.openPort(r.device, r.port) }, t('chain.shared', { device: d.name, n: pad(r.port) }))));
  }

  const desk = deskAt(doc, patch);
  steps.push(h('li', { class: `step${desk ? '' : ' muted'}` }, h('span', { class: 'step-k' }, t('chain.desk')),
    desk
      ? [h('span', {}, deskLabel(desk) || t('chain.noPlace')), cablingTag(desk.cabling)]
      : h('span', {}, t('chain.noDesk'))));
  return h('ol', { class: 'chain' }, steps);
}
