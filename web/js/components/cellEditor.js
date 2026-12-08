import { h } from '../dom.js';
import { t } from '../i18n.js';
import {
  CABLING_STATUSES, DEFAULT_CABLING, DESK_FIELDS, cellKey, deskAt, findDevice, findRack, getCell,
  portsUsingPatch, setCell, setDesk, stateOf,
} from '../model.js';
import { store, mutate } from '../store.js';
import { nav } from '../nav.js';
import { openDrawer, closeDrawer, toast } from './overlay.js';
import { textField, selectField } from './fields.js';
import { pad } from './portCard.js';

export function openCellEditor(rackId, panel, port) {
  const doc = store.doc;
  const rack = findRack(doc, rackId);
  if (!rack) return;
  const cell = getCell(rack, panel, port);
  const patch = `${rackId} ${cellKey(panel, port)}`;
  const state = stateOf(doc, cell.state);
  const desk = deskAt(doc, patch) ?? {};

  const stateField = selectField({
    label: t('cell.state'),
    value: cell.state,
    options: doc.states.map((s) => ({ value: s.id, label: s.label })),
  });
  const note = textField({ label: t('field.note'), value: cell.note ?? '', multiline: true });

  // A patch position has exactly one place, so this is a fixed form, not a list.
  const deskFields = DESK_FIELDS.map((f) => ({
    key: f.key,
    ui: textField({ label: f.label, value: desk[f.key] ?? '', placeholder: f.placeholder }),
  }));
  const current = desk.cabling || DEFAULT_CABLING;
  const options = CABLING_STATUSES.map((c) => ({ value: c.id, label: c.label }));
  if (!options.some((o) => o.value === current)) options.push({ value: current, label: t('cell.unknownStatus', { value: current }) });
  const cabling = selectField({ label: 'Status infra cabeada', value: current, options });

  const users = portsUsingPatch(doc, patch);
  const usedBy = users.length
    ? h('ul', { class: 'used-by' }, users.map((r) => {
      const d = findDevice(doc, r.device);
      return h('li', {}, h('button', { type: 'button', class: 'linkish', onclick: () => nav.openPort(r.device, r.port) },
        t('cell.port', { device: d.name, n: pad(r.port) })));
    }))
    : h('p', { class: 'muted' }, t('cell.noPorts'));

  const save = () => {
    const place = Object.fromEntries(deskFields.map(({ key, ui }) => [key, ui.input.value.trim()]));
    mutate((d) => {
      setCell(findRack(d, rackId), panel, port, { ...getCell(rack, panel, port), state: stateField.input.value, note: note.input.value.trim() });
      setDesk(d, patch, { ...place, cabling: cabling.input.value });
    });
    closeDrawer();
    toast(t('cell.saved', { patch }), { kind: 'ok', timeout: 2000 });
  };

  const [setor, mesa, baia, letra] = deskFields.map((f) => f.ui.el);
  openDrawer({
    kicker: rack.name,
    title: patch,
    accent: state.color,
    state: cell.state,
    body: [
      stateField.el,
      note.el,
      h('h3', { class: 'section-title' }, t('cell.usedBy')),
      usedBy,
      h('h3', { class: 'section-title' }, t('cell.desk')),
      h('p', { class: 'muted hint' }, t('cell.deskHint')),
      h('div', { class: 'field-grid two' }, setor, mesa),
      h('div', { class: 'field-grid two' }, baia, letra),
      cabling.el,
    ],
    footer: [
      h('div', { class: 'foot-left' }),
      h('div', { class: 'foot-right' },
        h('button', { type: 'button', class: 'btn ghost', onclick: closeDrawer }, t('common.cancel')),
        h('button', { type: 'button', class: 'btn primary', onclick: save }, t('common.save'))),
    ],
    onSubmit: save,
  });
}
