// Salesforce REST client that acts as one signed-in user. Every call carries that user's own access token, so their
// profile, permission sets, field-level security and sharing (Case OWD is Private) apply, and Salesforce's audit
// fields name them. Access tokens live in memory only; the refresh token is read from the session row when needed.

import { pool } from './db.js';
import { decrypt, encrypt } from './crypto.js';

export const LOGIN = (process.env.SF_LOGIN_URL || 'https://htl3.my.salesforce.com').replace(/\/$/, '');
export const VERSION = process.env.SF_API_VERSION || '62.0';
const CLIENT_ID = () => process.env.SF_CLIENT_ID;
const CLIENT_SECRET = () => process.env.SF_CLIENT_SECRET;

export class SalesforceError extends Error {
  constructor(status, body, path) {
    const first = Array.isArray(body) ? body[0] : body;
    super(first?.message || first?.error_description || first?.error || `Salesforce ${status}`);
    this.status = status;
    this.code = first?.errorCode || first?.error;
    this.path = path;
  }
}

// session id hash → { token, at }
const access = new Map();
// session id hash → in-flight refresh, so parallel calls never spend a rotated refresh token twice
const refreshing = new Map();

export function forgetAccess(idHash) {
  access.delete(idHash);
}

export function rememberAccess(idHash, token) {
  // an entry is dropped on 401 or sign-out; past this size the oldest go (they are re-fetched by refresh when needed)
  if (access.size > 5000) for (const k of [...access.keys()].slice(0, 1000)) access.delete(k);
  access.set(idHash, { token, at: Date.now() });
}

export async function tokenRequest(params) {
  const res = await fetch(`${LOGIN}/services/oauth2/token`, {
    signal: AbortSignal.timeout(30_000),
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: CLIENT_ID(), ...(CLIENT_SECRET() ? { client_secret: CLIENT_SECRET() } : {}), ...params }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new SalesforceError(res.status, body, '/services/oauth2/token');
  return body;
}

export async function revoke(refreshToken) {
  await fetch(`${LOGIN}/services/oauth2/revoke`, {
    signal: AbortSignal.timeout(30_000),
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken }),
  }).catch(() => {});
}

async function refresh(session) {
  if (!session.refresh_enc) throw new SalesforceError(401, { error: 'session_expired', error_description: 'החיבור ל-Salesforce פג. יש להתחבר מחדש.' });
  const current = async () => {
    const { rows: [row] } = await pool.query('SELECT refresh_enc FROM sessions WHERE id_hash=$1', [session.id_hash]);
    if (!row) throw new SalesforceError(401, { error: 'session_expired' });
    return row.refresh_enc;
  };
  const used = await current();
  let body;
  try {
    body = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(used) });
  } catch (e) {
    // the lock above is per process: during a deploy the old and the new process can both refresh, and the loser's
    // token is already spent. If the row holds a newer one, the other process rotated it: use that one instead.
    if (!(e instanceof SalesforceError && e.code === 'invalid_grant')) throw e;
    const now = await current();
    if (now === used) throw e;
    body = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(now) });
  }
  if (body.refresh_token) {
    // refresh token rotation: the old one is now spent, so the new one must reach the row (a lost write signs the user out)
    const enc = encrypt(body.refresh_token);
    for (let i = 0; ; i += 1) {
      try {
        await pool.query('UPDATE sessions SET refresh_enc=$2 WHERE id_hash=$1', [session.id_hash, enc]);
        break;
      } catch (e) {
        if (i >= 3) throw e;
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
  }
  rememberAccess(session.id_hash, body.access_token);
  return body.access_token;
}

function accessToken(session, force) {
  const a = access.get(session.id_hash);
  if (a && !force) return Promise.resolve(a.token);
  if (!refreshing.has(session.id_hash)) {
    refreshing.set(session.id_hash, refresh(session).finally(() => refreshing.delete(session.id_hash)));
  }
  return refreshing.get(session.id_hash);
}

export class Sf {
  constructor(session) {
    this.session = session;
    this.base = session.instance_url.replace(/\/$/, '');
  }

  // → parsed JSON, or the Response itself when raw is set (file downloads)
  async request(method, path, body, { raw = false, retried = false, busyRetried = false } = {}) {
    const token = await accessToken(this.session, retried);
    const url = path.startsWith('http') ? path : `${this.base}${path.startsWith('/services/') ? '' : `/services/data/v${VERSION}`}${path}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(raw ? 180_000 : 90_000), // a hung Salesforce call would otherwise wait forever
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried && this.session.refresh_enc) {
      forgetAccess(this.session.id_hash);
      return this.request(method, path, body, { raw, retried: true });
    }
    // a passing limit or outage (429 / 503): one more try for a read, after Retry-After (at most 5 s)
    if ((res.status === 429 || res.status === 503) && method === 'GET' && !busyRetried) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 1, 5) * 1000;
      await res.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, wait));
      return this.request(method, path, body, { raw, retried, busyRetried: true });
    }
    if (raw && res.ok) return res;
    const text = await res.text();
    const parsed = text ? safeJson(text) : null;
    if (!res.ok) throw new SalesforceError(res.status, parsed ?? { message: text.slice(0, 300) }, path.split('?')[0]);
    return parsed;
  }

  get(path) { return this.request('GET', path); }

  async query(soql, max = 200) {
    const out = [];
    let page = await this.get(`/query?q=${encodeURIComponent(soql)}`);
    out.push(...page.records);
    while (!page.done && out.length < max) {
      page = await this.get(page.nextRecordsUrl);
      out.push(...page.records);
    }
    return out.slice(0, max).map(strip);
  }

  apex(body) {
    return this.request('POST', '/services/apexrest/htl/workspace', body);
  }
}

function safeJson(t) {
  try { return JSON.parse(t); } catch { return { message: t.slice(0, 300) }; }
}

// drop the "attributes" noise from query results, recursively
export function strip(r) {
  if (!r || typeof r !== 'object') return r;
  if (Array.isArray(r)) return r.map(strip);
  const o = {};
  for (const [k, v] of Object.entries(r)) if (k !== 'attributes') o[k] = strip(v);
  return o;
}
