// The Pi's vitals above the project cards, from vitals/api (vitals/vitals.py),
// read again every few seconds while the page is visible. The section stays
// hidden when the service is not installed.

import { el } from './dom.js';
import { LANGUAGES, current, t } from './lang.js';

const REFRESH_MS = 5000;
// Usage levels: [warn from, alarm from]. 80-85 °C is where a Pi slows itself down.
const LEVELS = { cpu: [75, 90], memory: [80, 90], disk: [80, 90], temperature: [70, 80] };
const TEMP_SCALE = 85;

let data = null;
let lastOk = 0;
let failed = false;

const number = (value, digits = 1, fixed = false) => new Intl.NumberFormat(LANGUAGES[current()].tag,
  { maximumFractionDigits: digits, minimumFractionDigits: fixed ? digits : 0 }).format(value);
const gib = (bytes) => (bytes < 2 ** 30 ? `${number(bytes / 2 ** 20, 0)} MiB` : `${number(bytes / 2 ** 30)} GiB`);
const clock = (ms) => new Date(ms).toLocaleTimeString(LANGUAGES[current()].tag);

function level(kind, value) {
  const [warn, alarm] = LEVELS[kind];
  return value >= alarm ? 'alarm' : value >= warn ? 'warn' : 'ok';
}

function uptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? t('vitals.uptime.days', { d, h, m }) : t('vitals.uptime.hours', { h, m });
}

function meter(label, value, detail, percent, state) {
  return el('div', { class: 'meter', 'data-level': state ?? 'none' },
    el('span', { class: 'meter__label' }, label),
    el('span', { class: 'meter__value' }, value),
    percent == null ? null : el('span', { class: 'meter__bar', 'aria-hidden': 'true' },
      el('span', { class: 'meter__fill', style: `width: ${Math.min(100, Math.max(0, percent))}%` })),
    detail ? el('span', { class: 'meter__detail' }, detail) : null);
}

function powerMeter(power) {
  const label = t('vitals.power');
  if (!power) return meter(label, t('vitals.power.unknown'), t('vitals.power.unknownHint'), null, 'none');
  const names = (flags) => flags.map((f) => t(`vitals.flag.${f}`)).join(', ');
  if (power.now.length) return meter(label, t('vitals.power.now', { flags: names(power.now) }), power.raw, null, 'alarm');
  if (power.since_boot.length) {
    return meter(label, t('vitals.power.ok'), t('vitals.power.since', { flags: names(power.since_boot) }), null, 'warn');
  }
  return meter(label, t('vitals.power.ok'), t('vitals.power.clean'), null, 'ok');
}

function meters(v) {
  const dash = '—';
  const cpu = v.cpu?.percent;
  const load = v.cpu?.load;
  const mem = v.memory;
  const disk = v.disk;
  const temp = v.temperature;
  return el('div', { class: 'meters' },
    meter(t('vitals.uptime'), v.uptime == null ? dash : uptime(v.uptime), null, null, 'none'),
    meter(t('vitals.cpu'), cpu == null ? dash : `${number(cpu)}%`,
      load ? t('vitals.load', { a: number(load[0], 2, true), b: number(load[1], 2, true), c: number(load[2], 2, true) }) : null,
      cpu, cpu == null ? 'none' : level('cpu', cpu)),
    meter(t('vitals.memory'), mem ? `${number(mem.percent)}%` : dash,
      mem ? t('vitals.of', { used: gib(mem.used), total: gib(mem.total) }) : null,
      mem?.percent, mem ? level('memory', mem.percent) : 'none'),
    meter(t('vitals.temperature'), temp == null ? dash : `${number(temp)} °C`, null,
      temp == null ? null : (100 * temp) / TEMP_SCALE, temp == null ? 'none' : level('temperature', temp)),
    meter(t('vitals.disk'), disk ? `${number(disk.percent)}%` : dash,
      disk ? t('vitals.free', { free: gib(disk.free), total: gib(disk.total) }) : null,
      disk?.percent, disk ? level('disk', disk.percent) : 'none'),
    powerMeter(v.power));
}

// A tunnel (a VPN such as WireGuard or Tailscale) reports its state as
// "unknown"; with an address it is in use, so it is shown as up.
const isUp = (iface) => iface.state === 'up' || (iface.state === 'unknown' && iface.addresses.length > 0);

function hubUrl(address) {
  const host = address.family === 'ipv6' ? `[${address.address}]` : address.address;
  return `${location.protocol}//${host}${location.port ? `:${location.port}` : ''}/`;
}

function interfaces(list) {
  const head = ['interface', 'state', 'addresses', 'mac', 'route', 'access'];
  const rows = list.map((iface) => {
    const shown = iface.addresses.filter((a) => a.scope !== 'link');
    const reachable = shown.filter((a) => a.scope === 'global');
    return el('tr', { 'data-up': String(isUp(iface)) },
      el('th', { scope: 'row' }, iface.name),
      el('td', { class: 'iface__state' }, isUp(iface) ? `● ${t('vitals.up')}` : `○ ${t('vitals.down')}`),
      el('td', {}, shown.length ? el('ul', { class: 'iface__list' }, ...shown.map((a) => el('li', {}, `${a.address}/${a.prefix}`)))
        : el('span', { class: 'iface__none' }, t('vitals.noAddress'))),
      el('td', { class: 'iface__mac' }, iface.mac ?? '—'),
      el('td', {}, iface.default_gateway ? t('vitals.via', { gateway: iface.default_gateway }) : '—'),
      el('td', {}, reachable.length ? el('ul', { class: 'iface__list' },
        ...reachable.map((a) => el('li', {}, el('a', { href: hubUrl(a) }, hubUrl(a))))) : '—'));
  });
  return el('div', { class: 'ifaces' },
    el('h3', { class: 'vitals__sub' }, t('vitals.interfaces')),
    el('div', { class: 'ifaces__scroll' },
      el('table', { class: 'ifaces__table' },
        el('thead', {}, el('tr', {}, ...head.map((k) => el('th', { scope: 'col' }, t(`vitals.col.${k}`))))),
        el('tbody', {}, ...rows))));
}

export function drawVitals() {
  const section = document.getElementById('vitals');
  if (!data) {
    section.hidden = true;
    return;
  }
  const host = data.host ?? {};
  const about = [host.model, host.os, host.kernel && `Linux ${host.kernel}`].filter(Boolean).join(' · ');
  section.hidden = false;
  section.setAttribute('aria-label', t('vitals.label'));
  section.dataset.stale = String(failed);
  section.replaceChildren(
    el('header', { class: 'vitals__head' },
      el('div', {},
        el('h2', { class: 'vitals__title' }, host.name ?? t('vitals.label')),
        about ? el('p', { class: 'vitals__about' }, about) : null),
      el('span', { class: 'vitals__time', role: 'status' },
        failed ? t('vitals.stale', { time: clock(lastOk) }) : t('vitals.updated', { time: clock(lastOk) }))),
    meters(data),
    Array.isArray(data.interfaces) ? interfaces(data.interfaces) : null);
}

async function refresh() {
  try {
    const res = await fetch('vitals/api', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    lastOk = Date.now();
    failed = false;
  } catch {
    failed = true;
  }
  drawVitals();
}

export function startVitals() {
  let timer = null;
  const tick = async () => {
    await refresh();
    timer = document.hidden ? null : setTimeout(tick, REFRESH_MS);
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && timer === null) tick();
  });
  tick();
}
