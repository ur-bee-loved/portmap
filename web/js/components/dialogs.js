import { h } from '../dom.js';
import { t, tn } from '../i18n.js';
import { DEVICE_TYPES } from '../deviceTypes.js';
import { findDevice, findRack, portsAbove, removeDevice, setLink, slugId } from '../model.js';
import { store, mutate, setExpanded } from '../store.js';
import { openDialog, confirmDialog, toast } from './overlay.js';
import { textField, selectField } from './fields.js';

function intInRange(field, min, max) {
  const v = Number(field.input.value);
  if (!Number.isInteger(v) || v < min || v > max) {
    field.setError(t('device.range', { min, max }));
    return null;
  }
  field.setError('');
  return v;
}

function required(field) {
  const v = field.input.value.trim();
  field.setError(v ? '' : t('common.required'));
  return v || null;
}

// Add a device (deviceId omitted) or edit an existing one.
export function deviceDialog(deviceId) {
  const existing = deviceId ? findDevice(store.doc, deviceId) : null;
  const type = selectField({
    label: t('device.type'),
    value: existing?.type ?? 'switch',
    options: Object.entries(DEVICE_TYPES).map(([value, def]) => ({ value, label: t(def.labelKey) })),
  });
  const name = textField({ label: t('device.name'), value: existing?.name ?? '', placeholder: t('device.namePlaceholder') });
  const ports = textField({ label: t('device.ports'), type: 'number', value: existing?.ports ?? DEVICE_TYPES.switch.defaultPorts, min: 1, max: 512, mono: true });
  const note = textField({ label: t('device.note'), value: existing?.note ?? '', placeholder: t('device.notePlaceholder') });
  if (!existing) {
    type.input.addEventListener('change', () => { ports.input.value = DEVICE_TYPES[type.input.value].defaultPorts; });
  }

  const submit = async () => {
    const n = required(name);
    const count = intInRange(ports, 1, 512);
    if (!n || !count) return false;
    if (existing) {
      const lost = portsAbove(existing, count);
      if (lost.length && !(await confirmDialog(t('device.shrinkTitle'),
        tn('device.shrinkMessage', lost.length, { list: lost.join(', ') }), { danger: true, confirmLabel: t('device.shrinkConfirm') }))) return false;
      mutate((doc) => {
        for (const p of lost) setLink(doc, { device: deviceId, port: p }, null);
        const d = findDevice(doc, deviceId);
        Object.assign(d, { type: type.input.value, name: n, ports: count, note: note.input.value.trim() || undefined });
        for (const p of lost) delete d.port_data[String(p)];
      });
      toast(t('device.updated', { name: n }), { kind: 'ok', timeout: 2000 });
    } else {
      const id = slugId(n, new Set(store.doc.devices.map((d) => d.id)));
      mutate((doc) => {
        doc.devices.push({ id, type: type.input.value, name: n, ports: count, note: note.input.value.trim() || undefined, port_data: {} });
      });
      setExpanded([`device:${id}`], true);
      toast(t('device.added', { name: n }), { kind: 'ok', timeout: 2000 });
    }
    return true;
  };

  openDialog({
    title: existing ? t('common.edit', { name: existing.name }) : t('devices.add'),
    body: h('div', { class: 'dialog-fields' }, type.el, name.el, ports.el, note.el),
    actions: [{ label: t('common.cancel') }, { label: existing ? t('common.save') : t('devices.add'), kind: 'primary', onClick: submit }],
  });
}

export async function deleteDevice(deviceId) {
  const d = findDevice(store.doc, deviceId);
  if (!(await confirmDialog(t('device.deleteTitle'), t('device.deleteMessage', { name: d.name, n: d.ports }),
    { danger: true, confirmLabel: t('common.delete') }))) return;
  mutate((doc) => removeDevice(doc, deviceId));
  toast(t('device.deleted', { name: d.name }), { kind: 'warn' });
}

// Add a rack (rackId omitted) or edit an existing one.
export function rackDialog(rackId) {
  const existing = rackId ? findRack(store.doc, rackId) : null;
  const taken = new Set(store.doc.racks.map((r) => r.id));
  const nextNum = store.doc.racks.length + 1;
  const id = textField({
    label: t('rack.code'),
    value: existing?.id ?? `R${nextNum}`,
    mono: true,
    hint: t('rack.codeHint'),
  });
  if (existing) id.input.disabled = true;
  const name = textField({ label: t('device.name'), value: existing?.name ?? t('rack.defaultName', { n: nextNum }) });
  const panels = textField({ label: t('rack.panels'), type: 'number', value: existing?.panels ?? 12, min: 1, max: 64, mono: true });
  const perPanel = textField({ label: t('rack.perPanel'), type: 'number', value: existing?.ports_per_panel ?? 24, min: 1, max: 96, mono: true });

  const submit = async () => {
    const n = required(name);
    const p = intInRange(panels, 1, 64);
    const pp = intInRange(perPanel, 1, 96);
    let code = existing?.id;
    if (!existing) {
      code = id.input.value.trim().toUpperCase();
      if (!/^R\d+$/.test(code)) { id.setError(t('rack.codeFormat')); return false; }
      if (taken.has(code)) { id.setError(t('rack.codeTaken')); return false; }
      id.setError('');
    }
    if (!n || !p || !pp) return false;
    if (existing) {
      const lost = Object.keys(existing.cells ?? {}).filter((k) => {
        const m = /^PP(\d+) T(\d+)$/.exec(k);
        return Number(m[1]) > p || Number(m[2]) > pp;
      });
      if (lost.length && !(await confirmDialog(t('rack.shrinkTitle'), tn('rack.shrinkMessage', lost.length),
        { danger: true, confirmLabel: t('device.shrinkConfirm') }))) return false;
      mutate((doc) => {
        const r = findRack(doc, rackId);
        Object.assign(r, { name: n, panels: p, ports_per_panel: pp });
        for (const k of lost) delete r.cells[k];
      });
    } else {
      mutate((doc) => doc.racks.push({ id: code, name: n, panels: p, ports_per_panel: pp, cells: {} }));
      setExpanded([`rack:${code}`], true);
    }
    toast(t('rack.saved', { name: n }), { kind: 'ok', timeout: 2000 });
    return true;
  };

  openDialog({
    title: existing ? t('common.edit', { name: existing.name }) : t('racks.add'),
    body: h('div', { class: 'dialog-fields' }, id.el, name.el, h('div', { class: 'field-grid' }, panels.el, perPanel.el)),
    actions: [{ label: t('common.cancel') }, { label: existing ? t('common.save') : t('racks.add'), kind: 'primary', onClick: submit }],
  });
}

export async function deleteRack(rackId) {
  const r = findRack(store.doc, rackId);
  if (!(await confirmDialog(t('rack.deleteTitle'), t('rack.deleteMessage', { name: r.name }),
    { danger: true, confirmLabel: t('common.delete') }))) return;
  mutate((doc) => { doc.racks = doc.racks.filter((x) => x.id !== rackId); });
  toast(t('rack.deleted', { name: r.name }), { kind: 'warn' });
}
