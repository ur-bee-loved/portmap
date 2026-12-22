import { t } from './i18n.js';

// Talks to server.py. The whole network document is loaded and saved at once;
// `revision` lets the server refuse a save based on stale data (HTTP 409).

export class ConflictError extends Error {}

// Behind the hub, nginx refuses a save without the admin login (HTTP 401).
export class LoginNeededError extends Error {}

export async function loadNetwork() {
  const res = await fetch('api/network', { cache: 'no-store' });
  if (!res.ok) throw new Error(t('api.loadFailed', { status: res.status }));
  return { doc: await res.json(), source: res.headers.get('X-Portmap-Source') ?? 'data' };
}

export async function saveNetwork(doc) {
  const res = await fetch('api/network', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409) throw new ConflictError(body.error ?? t('api.conflict'));
  if (res.status === 401) throw new LoginNeededError(t('api.loginNeeded'));
  if (!res.ok) throw new Error(body.error ?? t('api.saveFailed', { status: res.status }));
  return body;
}
