import { h, icon, ICONS } from '../dom.js';
import { t } from '../i18n.js';
import { DEFAULT_STATE, PORT_FIELDS, chainFor, stateOf } from '../model.js';
import { cablingTag } from './cabling.js';

export function pad(n) {
  return String(n).padStart(2, '0');
}

export function deskLabel(d) {
  return [d.setor, d.referencia, d.baia && `Baia ${d.baia}`, d.letra].filter(Boolean).join(' · ');
}

const META_LABELS = { ip: 'IP', mac: 'MAC', patch: 'PATCH' };

// dupes: Set of field keys ('ip', 'mac') that are shared with another port.
export function portCard(doc, device, n, { dupes, onOpen }) {
  const chain = chainFor(doc, device.id, n);
  const port = chain.port;
  const state = stateOf(doc, port.state);
  const empty = !port.name && !port.connected;

  const metaRows = PORT_FIELDS.filter((f) => f.card && META_LABELS[f.key]).map((f) =>
    h('div', { class: `pc-row${dupes.has(f.key) ? ' dupe' : ''}` },
      h('span', { class: 'pc-key' }, META_LABELS[f.key]),
      h('span', { class: `pc-val mono${port[f.key] ? '' : ' nil'}` }, port[f.key] || '—'),
      dupes.has(f.key) && h('span', { class: 'pc-flag', title: t('port.shared', { field: META_LABELS[f.key] }) }, icon(ICONS.warn, 13))));

  const trail = [];
  if (chain.link) {
    trail.push(h('div', { class: 'pc-trail link' }, icon(ICONS.link, 13),
      h('span', {}, `${chain.link.device.name} · ${pad(chain.link.port)}`)));
  }
  if (chain.desk) {
    trail.push(h('div', { class: 'pc-trail' }, icon(ICONS.arrow, 13), h('span', {}, deskLabel(chain.desk) || '—')));
  }
  if (chain.cell && chain.cell.state !== port.state && chain.cell.state !== DEFAULT_STATE) {
    const cs = stateOf(doc, chain.cell.state);
    trail.push(h('div', { class: 'pc-trail', dataset: { state: chain.cell.state }, style: { '--state': cs.color } },
      h('span', { class: 'dot' }), h('span', {}, t('patch.state', { state: cs.label }))));
  }

  const card = h('article', {
    class: `port-card${empty ? ' empty' : ''}`,
    tabindex: 0,
    role: 'button',
    'aria-label': `${t('port.aria', { n, state: state.label })}${port.name ? `, ${port.name}` : ''}`,
    dataset: { device: device.id, port: String(n), state: state.id, pattern: state.pattern ?? 'solid' },
    style: { '--state': state.color },
    onclick: () => onOpen(device.id, n),
    onkeydown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpen(device.id, n);
      }
    },
  },
  h('div', { class: 'pc-head' },
    h('span', { class: 'pc-num' }, pad(n)),
    port.collective && h('span', { class: 'pc-crit', title: t('port.collective') }, icon(ICONS.star, 13)),
    port.note && h('span', { class: 'pc-note', title: port.note }, t('port.noteBadge')),
    h('span', { class: 'pc-state' }, state.label)),
  h('div', { class: `pc-name${port.name ? '' : ' nil'}` }, port.name || t('port.unassigned')),
  h('div', { class: 'pc-connected' }, port.connected || ' '),
  h('div', { class: 'pc-meta' }, metaRows),
  trail.length > 0 && h('div', { class: 'pc-trails' }, trail));
  return card;
}

// Short read-only summary for the hover card: only the fields that are set.
export function portSummary(doc, device, n) {
  const chain = chainFor(doc, device.id, n);
  const port = chain.port;
  const state = stateOf(doc, port.state);
  const rows = Object.entries(META_LABELS).filter(([k]) => port[k]).map(([k, label]) =>
    h('div', { class: 'hc-row' }, h('span', { class: 'hc-key' }, label), h('span', { class: 'mono' }, port[k])));
  const trail = [];
  if (chain.link) trail.push(h('div', { class: 'hc-trail link' }, icon(ICONS.link, 13), `${chain.link.device.name} · ${pad(chain.link.port)}`));
  if (chain.desk) trail.push(h('div', { class: 'hc-trail' }, icon(ICONS.arrow, 13), deskLabel(chain.desk) || '—', cablingTag(chain.desk.cabling)));
  if (chain.cell && chain.cell.state !== DEFAULT_STATE) {
    const cs = stateOf(doc, chain.cell.state);
    trail.push(h('div', { class: 'hc-trail', dataset: { state: chain.cell.state }, style: { '--state': cs.color } }, h('span', { class: 'dot' }), t('patch.state', { state: cs.label })));
  }
  return {
    accent: state.color,
    state: state.id,
    content: h('div', {},
      h('div', { class: 'hc-head' },
        h('span', { class: 'hc-num' }, pad(n)),
        port.collective && h('span', { class: 'pc-crit', title: t('port.collective') }, icon(ICONS.star, 13)),
        h('span', { class: 'tag', dataset: { state: state.id }, style: { '--state': state.color } }, state.label)),
      h('div', { class: `hc-name${port.name ? '' : ' nil'}` }, port.name || t('port.unassigned')),
      port.connected && h('div', { class: 'hc-sub' }, port.connected),
      rows.length > 0 && h('div', { class: 'hc-rows' }, rows),
      trail.length > 0 && h('div', { class: 'hc-trails' }, trail),
      port.note && h('div', { class: 'hc-note' }, port.note),
      h('div', { class: 'hc-hint' }, t('hint.edit'))),
  };
}
