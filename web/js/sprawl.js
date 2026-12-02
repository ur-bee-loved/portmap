import { DEFAULT_STATE } from './model.js';
import { store, subscribe } from './store.js';

// Header readouts and footer telemetry of the SPRAWL page. Every value is
// computed from the loaded data; nothing here is decorative.

const pad = (n, width = 2) => String(n).padStart(width, '0');

function totals(doc) {
  let ports = 0;
  let identified = 0;
  for (const device of doc.devices) {
    ports += device.ports;
    identified += Object.values(device.port_data ?? {}).filter((p) => (p.state ?? DEFAULT_STATE) !== DEFAULT_STATE).length;
  }
  return { devices: doc.devices.length, racks: doc.racks.length, desks: Object.keys(doc.desks ?? {}).length, ports, identified };
}

function readout(label, value) {
  const el = document.createElement('div');
  el.className = 'sp-readout';
  const v = document.createElement('span');
  v.className = 'sp-readout__value';
  v.textContent = value;
  const l = document.createElement('span');
  l.className = 'sp-readout__label';
  l.textContent = label;
  el.append(v, l);
  return el;
}

function render() {
  const doc = store.doc;
  if (!doc) return;
  const t = totals(doc);
  document.getElementById('readouts').replaceChildren(
    readout('Devices', pad(t.devices)),
    readout('Racks', pad(t.racks)),
    readout('Identified', `${pad(t.identified)}/${pad(t.ports)}`),
  );
  const items = [`REV ${pad(doc.revision ?? 0, 4)}`];
  if (doc.saved_utc) items.push(`SAVED ${doc.saved_utc}`);
  items.push(`${pad(t.desks)} DESKS`);
  items.push(store.source === 'example' ? 'EXAMPLE DATA' : 'DATA FILE');
  document.getElementById('telemetry').textContent = items.join(' · ');
}

subscribe(render);
render();
