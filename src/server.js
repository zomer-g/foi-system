// FOI-zomerg: a fast Hebrew front end for the htl3 Salesforce org. Users sign in with Salesforce itself (OAuth
// web-server flow + PKCE, External Client App FOI_Zomerg) and every call runs as them. The server keeps no copy of
// cases or emails: only sessions (with the refresh token encrypted) and an audit log of actions. Plain node:http.
//   /login, /oauth/callback, /logout   sign-in
//   /api/*                              JSON for the app, session cookie + X-FOI header on writes; or a Bearer token
//   /mcp, /oauth/*, /.well-known/oauth-* MCP server and the OAuth server for programs (mcp.js, oauth.js)
//   POST /share                         share target fallback when the service worker isn't there (sw.js handles it)
//   everything else                     the PWA in public/

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pool, migrate, audit } from './db.js';
import { random, sha256, challenge, encrypt, decrypt } from './crypto.js';
import { Sf, LOGIN, SalesforceError, tokenRequest, revoke, rememberAccess, forgetAccess } from './sf.js';
import * as data from './data.js';
import * as push from './push.js';
import { act, snoozed } from './actions.js';
import * as oauth from './oauth.js';
import * as mcp from './mcp.js';
import * as approvals from './approvals.js';
import * as petition from './petition.js';
import * as ai from './ai.js';
import * as settings from './settings.js';
import * as cost from './cost.js';
import * as bridge from './bridge/index.js';
import * as sync from './sync/index.js';

const PORT = Number(process.env.XHOSTD_HTTP_PORT || process.env.PORT || 3000);
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
// the help screenshots show real case data: they live outside public/ and go only to signed-in users
const HELP = fileURLToPath(new URL('../help/', import.meta.url));
const COOKIE = '__Host-foi';
const SESSION_IDLE_DAYS = 30;
const API_TOKEN_DAYS = 365;
const DEV = process.env.DEV_SF_ACCESS_TOKEN && process.env.NODE_ENV !== 'production';

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // https only, from the first visit on (browsers ignore it on http://localhost)
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  // email bodies render in sandboxed srcdoc iframes, which inherit this policy: no scripts, no remote images
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    + "frame-src 'self' about:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self' " + LOGIN,
};

const send = (res, code, body, type = 'text/plain; charset=utf-8', extra = {}) => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY, ...extra });
  res.end(body);
};
const json = (res, code, obj, extra) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', extra);
const redirect = (res, to, extra = {}) => send(res, 303, '', 'text/plain', { Location: to, ...extra });

function cookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

const sessionCookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

function origin(req) {
  const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http');
  return `${proto}://${req.headers.host}`;
}

// the callback must match one registered on the External Client App exactly
function callbackUrl(req) {
  return process.env.OAUTH_CALLBACK_URL || `${origin(req)}/oauth/callback`;
}

const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s]*$/.test(n) && !n.startsWith('/oauth') ? n : '/');

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new data.BadRequest('הבקשה גדולה מדי');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

// ---------- sessions ----------

let lastSeenWrites = new Map();
async function loadSession(idHash, web) {
  // an API token (foi_…) also ends a year after it was made, however often it is used; MCP grants rotate on refresh
  const { rows: [s] } = await pool.query(`SELECT * FROM sessions WHERE id_hash=$1 AND ${web ? "kind = 'web'" : "kind <> 'web'"}
    AND last_seen_at > now() - interval '${SESSION_IDLE_DAYS} days'
    AND (kind <> 'api' OR created_at > now() - interval '${API_TOKEN_DAYS} days')`, [idHash]);
  if (!s) return null;
  if (Date.now() - (lastSeenWrites.get(idHash) || 0) > 5 * 60_000) {
    if (lastSeenWrites.size > 5000) lastSeenWrites = new Map(); // only throttles a write: forgetting is harmless
    lastSeenWrites.set(idHash, Date.now());
    pool.query('UPDATE sessions SET last_seen_at=now() WHERE id_hash=$1', [idHash]).catch(() => {});
  }
  return s;
}

// the browser: the session cookie (web sessions only)
async function session(req) {
  const raw = cookie(req, COOKIE);
  if (!raw || raw.length < 40) return null;
  return loadSession(sha256(raw), true);
}

// programs: Authorization: Bearer <token> from oauth.js (MCP grants and API tokens only). undefined = no header
async function bearer(req) {
  const h = req.headers.authorization;
  if (!h) return undefined;
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/i.exec(h);
  return m ? loadSession(sha256(m[1]), false) : null;
}

const unauthorized = (req, res, error) => json(res, 401, { error }, {
  ...oauth.CORS, 'WWW-Authenticate': `Bearer resource_metadata="${origin(req)}/.well-known/oauth-protected-resource"` });

// who the token is for, using a fresh access token
async function whoIs(instance, accessToken, userId) {
  const tmp = `tmp:${random(8)}`;
  rememberAccess(tmp, accessToken);
  try {
    const [u] = await new Sf({ id_hash: tmp, instance_url: instance, sf_user_id: userId }).query(`SELECT Id, Name, Username, Email FROM User WHERE Id = '${userId}'`, 1);
    return { id: userId, name: u.Name, username: u.Username, email: u.Email, instance };
  } finally {
    forgetAccess(tmp);
  }
}

async function createSession(res, { userId, instance, refreshToken, accessToken, next }) {
  const raw = random(32);
  const idHash = sha256(raw);
  const refreshEnc = refreshToken ? encrypt(refreshToken) : null;
  const u = await whoIs(instance, accessToken, userId);
  rememberAccess(idHash, accessToken);
  await pool.query(`INSERT INTO sessions(id_hash, sf_user_id, user_name, username, email, instance_url, refresh_enc)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [idHash, userId, u.name, u.username, u.email, instance, refreshEnc]);
  audit({ sf_user_id: userId, username: u.username }, 'login', null, true, { dev: !refreshToken });
  return redirect(res, next, { 'Set-Cookie': sessionCookie(raw, SESSION_IDLE_DAYS * 86400) });
}

// a grant for a program (oauth.finish): its own Salesforce sign-in, then a code for the client or the API token page
async function createGrant(res, pending, { userId, instance, refreshToken, accessToken }) {
  const u = await whoIs(instance, accessToken, userId);
  const out = await oauth.finish(pending, u, refreshToken);
  rememberAccess(out.idHash, accessToken);
  return out.redirect ? redirect(res, out.redirect) : send(res, 200, out.html, 'text/html; charset=utf-8');
}

async function login(req, res, url) {
  return startLogin(req, res, safeNext(url.searchParams.get('next')), url.searchParams.get('kind') === 'api' ? { kind: 'api' } : null,
    url.searchParams.get('switch') === '1');
}

// switchUser: Salesforce shows its sign-in page even when the browser is already signed in there (prompt=login)
async function startLogin(req, res, next, pending, switchUser = false) {
  if (!process.env.SF_CLIENT_ID) return send(res, 503, 'SF_CLIENT_ID is not set');
  const state = random(24);
  const verifier = random(48);
  await pool.query(`DELETE FROM oauth_states WHERE created_at < now() - interval '10 minutes'`);
  await pool.query(`DELETE FROM oauth_codes WHERE created_at < now() - interval '10 minutes'`);
  await pool.query('INSERT INTO oauth_states(state_hash, verifier, next, pending) VALUES($1,$2,$3,$4)',
    [sha256(state), verifier, next, pending ? JSON.stringify(pending) : null]);
  const q = new URLSearchParams({
    response_type: 'code', client_id: process.env.SF_CLIENT_ID, redirect_uri: callbackUrl(req), state,
    code_challenge: challenge(verifier), code_challenge_method: 'S256', scope: 'api refresh_token',
    ...(switchUser ? { prompt: 'login' } : {}),
  });
  return redirect(res, `${LOGIN}/services/oauth2/authorize?${q}`);
}

async function callback(req, res, url) {
  const state = url.searchParams.get('state') || '';
  const { rows: [st] } = await pool.query(
    `DELETE FROM oauth_states WHERE state_hash=$1 AND created_at > now() - interval '10 minutes' RETURNING verifier, next, pending`, [sha256(state)]);
  if (url.searchParams.get('error')) {
    // Salesforce's own words only for a sign-in this server started: a crafted link could put any text on the page
    const why = st ? String(url.searchParams.get('error_description') || url.searchParams.get('error')).slice(0, 200) : 'הכניסה נכשלה. נסו שוב.';
    return redirect(res, `/#/login?error=${encodeURIComponent(why)}`);
  }
  if (!st) return redirect(res, '/#/login?error=' + encodeURIComponent('תוקף הכניסה פג. נסו שוב.'));
  const t = await tokenRequest({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: callbackUrl(req), code_verifier: st.verifier });
  const userId = String(t.id || '').split('/').pop();
  if (!data.ID_RE.test(userId)) throw new Error('no user id in the token response');
  const tokens = { userId, instance: t.instance_url, refreshToken: t.refresh_token, accessToken: t.access_token };
  const pending = typeof st.pending === 'string' ? JSON.parse(st.pending) : st.pending;
  if (pending) return createGrant(res, pending, tokens);
  return createSession(res, { ...tokens, next: st.next });
}

// ---------- OAuth for programs (MCP clients, API tokens): see oauth.js ----------

async function form(req) {
  const raw = (await readBody(req, 16_000)).toString('utf8');
  return /application\/json/.test(req.headers['content-type'] || '') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
}

// a small in-memory limit on unauthenticated writes (client registration, sign-in starts): key → { start, n }
const limits = new Map();
function tooMany(key, max, windowMs, now = Date.now()) {
  if (limits.size > 10_000) for (const [k, v] of limits) if (now - v.start > windowMs) limits.delete(k);
  const w = limits.get(key);
  if (!w || now - w.start > windowMs) { limits.set(key, { start: now, n: 1 }); return false; }
  w.n += 1;
  return w.n > max;
}
// behind xhostd's proxy the client is the first X-Forwarded-For hop
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';

const oauthError = (res, e) => json(res, e.status || 400, { error: e.code || 'invalid_request', error_description: e.message }, oauth.CORS);

async function authorize(req, res, url) {
  const p = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await form(req);
  let a;
  try {
    a = await oauth.checkAuthorize(p);
  } catch (e) {
    if (e instanceof oauth.OAuthError) return send(res, 400, oauth.page('שגיאה', `<h1>בקשת גישה לא תקינה</h1><p>${e.message}</p>`), 'text/html; charset=utf-8');
    throw e;
  }
  if (req.method === 'GET') return send(res, 200, oauth.consentPage(a), 'text/html; charset=utf-8');
  // the consent form must come from this page: a cross-site form post would otherwise grant a token silently
  if (req.headers.origin !== origin(req) || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    return send(res, 403, 'bad request origin');
  }
  if (p.decision !== 'allow') {
    // a link, not a redirect: CSP form-action would block a redirect to the client after this form post
    const to = new URL(a.redirect_uri);
    to.searchParams.set('error', 'access_denied');
    if (a.state) to.searchParams.set('state', a.state);
    return send(res, 200, oauth.page('בוטל', `<h1>הגישה לא אושרה</h1><p><a class="button" href="${to.href.replace(/"/g, '%22')}">חזרה ל-${a.name.replace(/[<>&"]/g, '')}</a></p>`), 'text/html; charset=utf-8');
  }
  return startLogin(req, res, '/', { kind: 'mcp', ...a });
}

async function oauthRoutes(req, res, p, url) {
  if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain', oauth.CORS);
  const meta = oauth.metadata(origin(req));
  if (p.startsWith('/.well-known/oauth-protected-resource')) return json(res, 200, meta.resource, oauth.CORS);
  if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration') return json(res, 200, meta.server, oauth.CORS);
  try {
    if (p === '/oauth/register' && req.method === 'POST') {
      if (tooMany(`reg:${clientIp(req)}`, 20, 3600_000)) return oauthError(res, new oauth.OAuthError('slow_down', 'too many registrations, try later', 429));
      return json(res, 201, await oauth.register(await form(req)), oauth.CORS);
    }
    if (p === '/oauth/token' && req.method === 'POST') return json(res, 200, await oauth.token(await form(req)), oauth.CORS);
    if (p === '/oauth/authorize' && (req.method === 'GET' || req.method === 'POST')) return await authorize(req, res, url);
  } catch (e) {
    if (e instanceof oauth.OAuthError) return oauthError(res, e);
    if (e instanceof SyntaxError) return oauthError(res, new oauth.OAuthError('invalid_request', 'bad body'));
    throw e;
  }
  return send(res, 404, 'not found');
}

// ---------- MCP (mcp.js) ----------

const sfExpired = (e) => e instanceof SalesforceError && (e.status === 401 || e.code === 'invalid_grant' || e.code === 'session_expired');

async function mcpRoute(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain', oauth.CORS);
  if (req.method !== 'POST') return send(res, 405, 'method not allowed', 'text/plain', { ...oauth.CORS, Allow: 'POST, OPTIONS' });
  const s = await bearer(req);
  if (!s) return unauthorized(req, res, 'sign in required');
  let body;
  try {
    body = JSON.parse((await readBody(req, 2_000_000)).toString('utf8'));
  } catch {
    return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, oauth.CORS);
  }
  const ctx = { sf: new Sf(s), s, fatal: sfExpired, origin: origin(req) };
  try {
    const out = Array.isArray(body) ? (await Promise.all(body.map((m) => mcp.handle(m, ctx)))).filter(Boolean) : await mcp.handle(body, ctx);
    if (!out || (Array.isArray(out) && !out.length)) return send(res, 202, '', 'text/plain', oauth.CORS);
    return json(res, 200, out, oauth.CORS);
  } catch (e) {
    if (sfExpired(e)) {
      await pool.query('DELETE FROM sessions WHERE id_hash=$1', [s.id_hash]).catch(() => {});
      return unauthorized(req, res, 'the Salesforce sign-in expired');
    }
    throw e;
  }
}

// ?switch=1: sign out here, then straight to Salesforce's sign-in page to choose another user
async function logout(req, res, url) {
  const s = await session(req);
  if (s) {
    if (s.refresh_enc) await revoke(decrypt(s.refresh_enc));
    forgetAccess(s.id_hash);
    await pool.query('DELETE FROM sessions WHERE id_hash=$1', [s.id_hash]);
    audit(s, 'logout', null, true);
  }
  return redirect(res, url.searchParams.get('switch') === '1' ? '/login?switch=1' : '/#/login', { 'Set-Cookie': sessionCookie('', 0) });
}

// local development only: sign in with an access token from `sf org display` (never set on xhostd)
// ?kind=api makes a dev API token instead (to try /mcp and Bearer calls locally)
async function devLogin(req, res, url) {
  // the Host header is the caller's to set: check where the connection comes from
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (!DEV || !local || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return send(res, 404, 'not found');
  const instance = process.env.DEV_SF_INSTANCE || LOGIN;
  // a CLI session id is not accepted by /oauth2/userinfo, so ask the REST API who it is
  const r = await fetch(`${instance}/services/data/v62.0/chatter/users/me`, { headers: { Authorization: `Bearer ${process.env.DEV_SF_ACCESS_TOKEN}` } });
  const u = await r.json().catch(() => ({}));
  if (!data.ID_RE.test(u.id || '')) return send(res, 502, 'dev token rejected');
  const tokens = { userId: u.id, instance, refreshToken: null, accessToken: process.env.DEV_SF_ACCESS_TOKEN };
  if (url.searchParams.get('kind') === 'api') return createGrant(res, { kind: 'api' }, tokens);
  return createSession(res, { ...tokens, next: '/' });
}

// ---------- API ----------

async function api(req, res, p, url) {
  // a program (Bearer token from oauth.js) or the browser (session cookie); only the browser needs the CSRF checks
  const b = await bearer(req);
  if (b === null) return unauthorized(req, res, 'invalid or expired token');
  const s = b || await session(req);
  if (!s) return json(res, 401, { error: 'לא מחובר', login: true });
  if (!b && req.method !== 'GET') {
    // CSRF: a custom header can't be sent cross-site without a CORS preflight, which this server never allows
    if (req.headers['x-foi'] !== '1') return json(res, 403, { error: 'bad request origin' });
    const o = req.headers.origin;
    if (o && o !== origin(req)) return json(res, 403, { error: 'bad request origin' });
  }
  const sf = new Sf(s);
  const q = Object.fromEntries(url.searchParams);
  let m;
  try {
    if (req.method === 'GET' && p === '/api/me') {
      return json(res, 200, { id: s.sf_user_id, name: s.user_name, username: s.username, email: s.email, instance: s.instance_url, dev: !s.refresh_enc, kind: s.kind, admin: !b && ai.isAdmin(s) });
    }
    if (req.method === 'GET' && p === '/api/grants') return json(res, 200, { grants: await oauth.grants(s.sf_user_id), mcpUrl: `${origin(req)}/mcp`, tools: mcp.toolNames() });
    // Instinct (HTL bridge) tokens for the signed-in user's own cases; browser session only, never minted by a token
    if (p === '/api/bridge-tokens' || p === '/api/bridge-tokens/revoke') {
      if (b) return json(res, 403, { error: 'רק מהדפדפן' });
      if (req.method === 'GET' && p === '/api/bridge-tokens') {
        return json(res, 200, { tokens: await bridge.userTokens(s), apiUrl: `${origin(req)}${bridge.B}/api/v1`, docsUrl: `${origin(req)}${bridge.B}/docs` });
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 2_000)).toString('utf8') || '{}');
        if (p === '/api/bridge-tokens') {
          const token = await bridge.createUserToken(s, body);
          audit(s, 'bridgeTokenCreate', null, true, { bodies: !!body.bodies });
          return json(res, 200, { token });
        }
        const n = await bridge.revokeOwnToken(s, body.id);
        audit(s, 'bridgeTokenRevoke', null, true, { id: body.id });
        return json(res, 200, { revoked: n });
      }
    }
    if (req.method === 'POST' && p === '/api/grants/revoke') {
      const body = JSON.parse((await readBody(req, 2_000)).toString('utf8') || '{}');
      const gone = await oauth.revokeGrant(s.sf_user_id, body.id);
      for (const g of gone) {
        forgetAccess(g.id_hash);
        if (g.refresh_enc) await revoke(decrypt(g.refresh_enc));
      }
      audit(s, 'grantRevoke', null, true, { count: gone.length });
      return json(res, 200, { revoked: gone.length });
    }
    if (req.method === 'GET' && p === '/api/alerts') return json(res, 200, await data.alerts(sf, await snoozed(s.sf_user_id)));
    if (req.method === 'POST' && p === '/api/alerts/act') {
      return json(res, 200, await act(s, sf, JSON.parse((await readBody(req, 8_000)).toString('utf8') || '{}')));
    }
    if (req.method === 'GET' && p === '/api/templates') return json(res, 200, await data.templates(sf));
    if (req.method === 'GET' && p === '/api/tasks') return json(res, 200, await data.tasks(sf, q));
    if (req.method === 'POST' && (m = /^\/api\/task\/(\w+)$/.exec(p))) {
      const body = JSON.parse((await readBody(req, 4_000)).toString('utf8') || '{}');
      const out = await data.updateTask(sf, m[1], body);
      data.forgetAlerts(s.sf_user_id);
      audit(s, body.done ? 'taskDone' : 'taskDate', m[1], true, out.ActivityDate ? { date: out.ActivityDate } : null);
      return json(res, 200, out);
    }
    if (req.method === 'GET' && p === '/api/push') return json(res, 200, await push.state(s.sf_user_id));
    if (req.method === 'POST' && (m = /^\/api\/push\/(subscribe|unsubscribe|test)$/.exec(p))) {
      const body = JSON.parse((await readBody(req, 8_000)).toString('utf8') || '{}');
      if (m[1] === 'subscribe') {
        const out = await push.subscribe(s.sf_user_id, body);
        audit(s, 'pushOn', null, true);
        return json(res, 200, out);
      }
      if (m[1] === 'unsubscribe') {
        audit(s, 'pushOff', null, true);
        return json(res, 200, await push.unsubscribe(s.sf_user_id, body.endpoint));
      }
      return json(res, 200, await push.sendTo(s.sf_user_id, { title: 'בדיקת התראות', body: 'ההתראות פועלות במכשיר הזה', url: '/#/tasks', tag: 'test' }));
    }
    if (req.method === 'GET' && p === '/api/inbox') return json(res, 200, await data.inbox(sf, q));
    if (req.method === 'GET' && p === '/api/inbox/count') return json(res, 200, await data.unreadCount(sf));
    if (req.method === 'GET' && p === '/api/cases') return json(res, 200, await data.cases(sf, q));
    if (req.method === 'GET' && p === '/api/deadlines') return json(res, 200, await data.deadlines(sf, q));
    if (req.method === 'GET' && p === '/api/foi/control') return json(res, 200, await data.control(sf, q));
    if (req.method === 'GET' && p === '/api/intake') return json(res, 200, await data.intake(sf, q));
    if (req.method === 'GET' && p === '/api/intake/count') return json(res, 200, await data.intakeCount(sf));
    if (req.method === 'GET' && p === '/api/search') return json(res, 200, await data.search(sf, q));
    if (req.method === 'GET' && (m = /^\/api\/account\/(\w+)$/.exec(p))) return json(res, 200, await data.account(sf, m[1]));
    if (req.method === 'GET' && (m = /^\/api\/contact\/(\w+)$/.exec(p))) return json(res, 200, await data.contact(sf, m[1]));
    if (req.method === 'GET' && (m = /^\/api\/bulk\/(\w+)$/.exec(p))) return json(res, 200, await data.bulk(sf, m[1]));
    if (req.method === 'GET' && (m = /^\/api\/case\/(\w+)\/fields$/.exec(p))) return json(res, 200, await data.caseFields(sf, m[1]));
    if (req.method === 'GET' && (m = /^\/api\/case\/(\w+)\/correspondence$/.exec(p))) {
      const out = await data.correspondence(sf, m[1]);
      audit(s, 'read:correspondence', m[1], true, null);
      return json(res, 200, out);
    }
    if (req.method === 'GET' && (m = /^\/api\/case\/(\w+)$/.exec(p))) return json(res, 200, await data.caseDetail(sf, m[1]));
    if (req.method === 'GET' && (m = /^\/api\/case\/(\w+)\/form$/.exec(p))) return json(res, 200, await data.caseForm(sf, m[1]));
    // AI provider keys (#/admin/ai): admins only, from the browser session only; the value never comes back
    let hm;
    if (req.method === 'POST' && (hm = /^\/api\/admin\/help-img\/([a-z0-9-]+\.jpg)$/.exec(p))) {
      if (b || !ai.isAdmin(s)) return json(res, 403, { error: 'אין הרשאה' });
      const img = await readBody(req, 2_000_000);
      if (img.length < 4 || img[0] !== 0xff || img[1] !== 0xd8) return json(res, 400, { error: 'לא קובץ JPEG' });
      await pool.query(`INSERT INTO help_images(name, data, updated_by) VALUES($1,$2,$3)
        ON CONFLICT (name) DO UPDATE SET data=EXCLUDED.data, updated_by=EXCLUDED.updated_by, updated_at=now()`, [hm[1], img, s.username]);
      audit(s, 'helpImage', null, true, { name: hm[1] });
      return json(res, 200, { ok: true });
    }
    if (p === '/api/admin/ai') {
      if (b || !ai.isAdmin(s)) return json(res, 403, { error: 'אין הרשאה' });
      if (req.method === 'GET') {
        const { rows: [h] } = await pool.query('SELECT count(*)::int AS n FROM help_images');
        return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), guidance: await settings.guidance(), prices: await cost.prices(), helpImages: h.n });
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 4_000)).toString('utf8') || '{}');
        try {
          if (body.prices) {
            const prices = await cost.savePrices(body.prices, s.username);
            audit(s, 'pricesSave', null, true, null);
            return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), prices, warning: null });
          }
          if (typeof body.guidance === 'string') {
            const guidance = await settings.saveGuidance(body.guidance, s.username);
            audit(s, 'guidanceSave', null, true, null);
            return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), guidance, warning: null });
          }
          if (body.provider !== undefined || body.geminiModel !== undefined) {
            await ai.setDrafter({ provider: body.provider, geminiModel: body.geminiModel }, s.username);
            audit(s, 'drafter', null, true, { provider: body.provider ?? null, geminiModel: body.geminiModel ?? null });
            return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), warning: null });
          }
          if (typeof body.drafting === 'boolean') {
            await ai.setDrafting(body.drafting, s.username);
            audit(s, 'drafting', null, true, { on: body.drafting });
            return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), warning: null });
          }
          if (body.profile) {
            const profile = await settings.saveProfile(body.profile, s.username);
            audit(s, 'petitionerSaved', null, true, null);
            return json(res, 200, { ...(await ai.status()), profile, warning: null });
          }
          if (body.remove) {
            await ai.remove(body.provider);
            audit(s, 'aiKeyRemove', null, true, { provider: body.provider });
            return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), warning: null });
          }
          const { warning } = await ai.save(body.provider, body.key, s.username);
          audit(s, 'aiKeySet', null, true, { provider: body.provider });
          return json(res, 200, { ...(await ai.status()), profile: await settings.profile(), warning });
        } catch (e) {
          if (e instanceof ai.BadKey) return json(res, 400, { error: e.message });
          throw e;
        }
      }
    }
    // petition generator: the form's context, then a draft as a job (it can take minutes); nothing is filed or sent
    if (req.method === 'GET' && (m = /^\/api\/case\/(\w+)\/petition$/.exec(p))) return json(res, 200, await petition.summary(sf, data, m[1], { accountId: data.ID_RE.test(q.accountId || '') ? q.accountId : null }));
    if (req.method === 'POST' && (m = /^\/api\/case\/(\w+)\/petition$/.exec(p))) {
      // a revision round carries the previous draft back, so the body may be large
      const body = JSON.parse((await readBody(req, 400_000)).toString('utf8') || '{}');
      const opts = { kind: body.kind, sections: Array.isArray(body.sections) ? body.sections.slice(0, 10).map(String) : [],
        courtKey: body.courtKey || null,
        use: Array.isArray(body.use) ? body.use.filter((x) => /^[ER]\d{1,3}$/.test(x)).slice(0, 60) : [], accountId: data.ID_RE.test(body.accountId || '') ? body.accountId : null, notes: String(body.notes || '').slice(0, 8000),
        revise: body.revise && typeof body.revise.previous === 'object' && String(body.revise.comments || '').trim()
          ? { previous: body.revise.previous, comments: String(body.revise.comments).slice(0, 8000) } : null };
      // a comment kept as standing guidance for every petition (admins only: it changes how the generator writes)
      if (opts.revise && body.saveGuidance && ai.isAdmin(s)) {
        await settings.addGuidance(opts.revise.comments, s.username);
        audit(s, 'guidanceAdd', m[1], true, null);
      }
      const caseId = m[1];
      const id = await petition.launch(s, sf, data, caseId, opts, {
        onDone: (out) => audit(s, 'petitionDraft', caseId, true, { kind: out.kind, court: out.court.key, sections: out.sections, generated: out.generated }),
      });
      return json(res, 202, { job: id });
    }
    // saved petition builds, the same as MCP petition_runs / petition_run: read, edit, revise, mark final, annexes
    if (req.method === 'GET' && p === '/api/petition-runs') return json(res, 200, { runs: await petition.runs(s.sf_user_id, q.limit, { all: ai.isAdmin(s) }) });
    if ((m = /^\/api\/petition-runs\/([\w-]+)(?:\/(doc|edit|final|annexes|annexes\.pdf|revise))?$/.exec(p))) {
      const [, runId, what] = m;
      const all = await petition.adminAll(s, sf, runId, ai.isAdmin(s));
      try {
        if (req.method === 'GET' && !what) return json(res, 200, await petition.run(s.sf_user_id, runId, { prompts: q.prompts === '1', all, doc: q.doc === '1' }));
        if (req.method === 'GET' && what === 'annexes.pdf') {
          const { bytes, name } = await petition.annexPdf(s.sf_user_id, sf, data, runId, { all });
          audit(s, 'petitionAnnexes', runId, true, { size: bytes.length });
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': bytes.length,
            'Content-Disposition': `attachment; filename="annexes.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' });
          return res.end(Buffer.from(bytes));
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const body = JSON.parse((await readBody(req, 2_000_000)).toString('utf8') || '{}');
          let out = null;
          if (req.method === 'PUT' && what === 'doc') out = await petition.setDoc(s.sf_user_id, runId, body.doc, { all });
          else if (req.method === 'POST' && what === 'edit') out = await petition.edit(s.sf_user_id, runId, Array.isArray(body.edits) ? body.edits.slice(0, 200) : [], { all });
          else if (req.method === 'POST' && what === 'final') out = await petition.finalize(s.sf_user_id, runId, { all });
          else if (req.method === 'PUT' && what === 'annexes') out = await petition.setAnnexes(s.sf_user_id, runId, Array.isArray(body.annexes) ? body.annexes.slice(0, 60) : [], { all });
          else if (req.method === 'POST' && what === 'revise') {
            const comments = String(body.comments || '').trim();
            if (!comments) return json(res, 400, { error: 'לא נכתבו הערות' });
            if (body.saveGuidance && ai.isAdmin(s)) await settings.addGuidance(comments, s.username);
            out = { job: await petition.revise(s, sf, data, runId, comments, { all }) };
          }
          if (out) {
            audit(s, `petition:${what}`, runId, true, null);
            return json(res, 200, out);
          }
        }
      } catch (e) {
        if (e instanceof petition.NotFoundRun) return json(res, 404, { error: e.message });
        if (e instanceof petition.BadRun) return json(res, 400, { error: e.message });
        throw e;
      }
    }
    if (req.method === 'GET' && (m = /^\/api\/petition\/([\w-]+)$/.exec(p))) {
      const j = petition.job(s.sf_user_id, m[1]);
      return j ? json(res, 200, j) : json(res, 404, { error: 'הבנייה לא נמצאה: ייתכן שהשרת הופעל מחדש באמצע. השלבים שהושלמו נשמרו ברשימת הריצות.' });
    }
    // reads of message bodies and files are logged too (who saw what), not only writes
    if (req.method === 'GET' && (m = /^\/api\/email\/(\w+)$/.exec(p))) {
      const out = await data.email(sf, m[1]);
      audit(s, 'read:email', m[1], true, null);
      return json(res, 200, out);
    }
    if (req.method === 'GET' && (m = /^\/api\/file\/(cv|att)\/(\w+)$/.exec(p))) {
      const { res: sfRes, name } = await data.file(sf, m[1], m[2]);
      res.writeHead(200, {
        ...SECURITY,
        'Content-Type': sfRes.headers.get('content-type') || 'application/octet-stream',
        'Content-Disposition': `${q.dl === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name || 'file')}`,
        'Cache-Control': 'private, max-age=300',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      });
      audit(s, 'read:file', m[2], true, { name: name || null });
      // streamed with backpressure; a client that goes away also stops the download from Salesforce
      return await pipeline(Readable.fromWeb(sfRes.body), res).catch((e) => { if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e; });
    }
    if (req.method === 'POST' && (m = /^\/api\/case\/(\w+)$/.exec(p))) {
      const body = JSON.parse((await readBody(req, 64_000)).toString('utf8') || '{}');
      const out = await data.updateCase(sf, m[1], body);
      audit(s, 'update', m[1], true, { fields: out.changed });
      return json(res, 200, out);
    }
    if (req.method === 'POST' && (m = /^\/api\/case\/(\w+)\/upload$/.exec(p))) {
      const name = decodeURIComponent(req.headers['x-filename'] || 'file').replace(/[\\/\r\n]/g, '_').slice(0, 200);
      const out = await data.upload(sf, m[1], name, await readBody(req, 15 * 1024 * 1024));
      audit(s, 'upload', m[1], true, { name, size: out.size });
      return json(res, 200, out);
    }
    if (req.method === 'POST' && p === '/api/library/upload') {
      const name = decodeURIComponent(req.headers['x-filename'] || 'file').replace(/[\\/\r\n]/g, '_').slice(0, 200);
      const out = await data.uploadLibrary(sf, name, await readBody(req, 15 * 1024 * 1024));
      audit(s, 'upload', null, true, { name, size: out.size, library: true });
      return json(res, 200, out);
    }
    // MCP actions waiting for the user's approval (approvals.js): read with any session, decided only in the browser
    if ((m = /^\/api\/approvals\/([\w-]+)$/.exec(p))) {
      if (req.method === 'GET') return json(res, 200, await approvals.get(s.sf_user_id, m[1], b ? null : sf));
      if (req.method === 'POST') {
        if (b) return json(res, 403, { error: 'אישור רק מהאפליקציה בדפדפן' });
        const body = JSON.parse((await readBody(req, 2_000)).toString('utf8') || '{}');
        return json(res, 200, await approvals.decide(s, sf, m[1], body.approve === true));
      }
    }
    if (req.method === 'POST' && p === '/api/apex') {
      const body = JSON.parse((await readBody(req, 2_000_000)).toString('utf8') || '{}');
      // an MCP grant sends only through the MCP tools, which wait for the user's approval in the app
      if (b?.kind === 'mcp' && OUTGOING.has(body.action)) return json(res, 403, { error: 'פעולה זו זמינה לחיבור MCP רק דרך כלי ה-MCP, באישור באפליקציה' });
      const logged = data.APEX_WRITES.has(body.action);
      const target = body.caseId || body.scheduleId || body.draft?.id || null;
      try {
        const out = await data.apex(sf, body);
        if (logged) audit(s, body.action, target || out.bulkId || out.scheduleId || null, true, auditDetail(body, out));
        else if (body.action === 'export') audit(s, 'read:export', target, true, null);
        return json(res, 200, out);
      } catch (e) {
        if (logged) audit(s, body.action, target, false, { error: e.message });
        throw e;
      }
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    if (e instanceof data.NotFound) return json(res, 404, { error: e.message });
    if (e instanceof approvals.ApprovalError) return json(res, 400, { error: e.message });
    if (e instanceof data.BadRequest || e instanceof SyntaxError) return json(res, 400, { error: e.message });
    if (e instanceof SalesforceError) {
      if (sfExpired(e)) {
        await pool.query('DELETE FROM sessions WHERE id_hash=$1', [s.id_hash]).catch(() => {});
        return json(res, 401, { error: 'החיבור ל-Salesforce פג. יש להתחבר מחדש.', login: true });
      }
      console.error('[sf]', e.status, e.code, e.path, e.message);
      return json(res, e.status >= 500 ? 502 : 400, { error: e.message, code: e.code });
    }
    throw e;
  }
}

// Apex actions whose effect leaves the org (mail, uploads, sends that a schedule makes)
const OUTGOING = new Set(['send', 'bulkSend', 'outreachSend', 'odataSend', 'odataPrepare', 'odataUpload', 'scheduleSave', 'scheduleRunNow']);

function auditDetail(body, out) {
  switch (body.action) {
    case 'send': return { to: out.to, cc: body.cc, subject: body.subject, files: (body.contentVersionIds || []).length, emailMessageId: out.emailMessageId };
    case 'link': return { requestId: body.requestId, docType: body.docType };
    case 'emailType': return { emailId: body.emailId, type: body.type };
    case 'odataSend': return { files: (body.versionIds || []).length, message: !!body.messageId, subject: body.subject };
    case 'odataUpload': return { datasetUrl: out.datasetUrl || null, files: out.files ?? null, private: out.isPrivate ?? null, error: out.error || null };
    case 'bulkSend': return { bulkId: out.bulkId, accounts: (body.req?.accountIds || []).length, subject: body.req?.subject, test: body.req?.testAddress || null };
    case 'outreachSend': return { bulkId: out.bulkId, accounts: (body.req?.accountIds || []).length, subject: body.req?.subject,
      role: body.req?.recipientRole || null, test: body.req?.testAddress || null };
    case 'scheduleSave': return { scheduleId: out.scheduleId, name: body.draft?.name, frequency: body.draft?.frequency, nextRun: body.draft?.nextRun };
    case 'schedulePause': return { paused: !!body.paused };
    default: return { result: out?.message || null };
  }
}

// ---------- static ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json',
  '.jpg': 'image/jpeg',
};

async function asset(res, p) {
  const rel = p === '/' ? 'index.html' : p.slice(1);
  const full = normalize(join(PUBLIC, rel));
  if (!full.startsWith(PUBLIC)) return send(res, 404, 'not found');
  try {
    if (!(await stat(full)).isFile()) throw new Error('dir');
  } catch {
    return send(res, 404, 'not found');
  }
  const type = TYPES[extname(full)] || 'application/octet-stream';
  // the shell and the service worker revalidate every time; versioned icons can be cached
  const cache = rel.startsWith('icons/') || rel.startsWith('screens/') ? 'public, max-age=86400' : 'no-cache';
  return send(res, 200, await readFile(full), type, { 'Cache-Control': cache, ...(rel === 'sw.js' ? { 'Service-Worker-Allowed': '/' } : {}) });
}

async function helpImage(req, res, p) {
  const name = p.slice('/help-img/'.length);
  if (!/^[a-z0-9-]+\.jpg$/.test(name)) return send(res, 404, 'not found');
  if (!(await session(req))) return send(res, 401, 'sign in first');
  try {
    // uploaded by an admin (table help_images); locally, the files in help/ (not in git)
    const { rows: [img] } = await pool.query('SELECT data FROM help_images WHERE name=$1', [name]);
    return send(res, 200, img ? img.data : await readFile(join(HELP, name)), 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' });
  } catch {
    return send(res, 404, 'not found');
  }
}

// the signed-in web user for the /bridge and /sync admin pages: { email, admin }, or null when not signed in
async function adminWho(req) {
  const s = await session(req);
  return s ? { email: String(s.username).toLowerCase(), admin: ai.isAdmin(s) } : null;
}

// public download of the FOI Claude skills (no sign-in), built by tools/claude-skills/package.py
const SKILLS = {
  '/skills': ['site/skills.html', 'text/html; charset=utf-8', {}],
  '/skills/htl-foi-request.zip': ['dist/htl-foi-request.zip', 'application/zip', { 'Content-Disposition': 'attachment; filename="htl-foi-request.zip"' }],
  '/skills/foi-request-il.zip': ['dist/foi-request-il.zip', 'application/zip', { 'Content-Disposition': 'attachment; filename="foi-request-il.zip"' }],
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  try {
    // the database answers (sessions live there): otherwise the platform should see the app as down
    if (p === '/healthz') {
      const ok = await Promise.race([pool.query('SELECT 1').then(() => true, () => false), new Promise((r) => setTimeout(() => r(false), 3000))]);
      return send(res, ok ? 200 : 503, ok ? 'ok' : 'database unavailable');
    }
    if (p === '/login' && req.method === 'GET') return await login(req, res, url);
    if (p === '/oauth/callback' && req.method === 'GET') return await callback(req, res, url);
    if (p === '/logout' && req.method === 'POST') return await logout(req, res, url);
    if (p === '/dev-login' && req.method === 'GET') return await devLogin(req, res, url);
    if (p.startsWith('/api/')) return await api(req, res, p, url);
    // the read-only API for Instinct and the commissioners sync, each with its own admin pages (src/bridge, src/sync)
    if (p === bridge.B || p.startsWith(bridge.B + '/')) return await bridge.handle(req, res, p.slice(bridge.B.length) || '/', url, () => adminWho(req));
    if (p === sync.B || p.startsWith(sync.B + '/')) return await sync.handle(req, res, p.slice(sync.B.length) || '/', url, () => adminWho(req));
    if (req.method === 'GET' && Object.hasOwn(SKILLS, p)) {
      const [file, type, extra] = SKILLS[p];
      return send(res, 200, await readFile(new URL(`../tools/claude-skills/${file}`, import.meta.url)), type, { ...extra, 'Cache-Control': 'public, max-age=300' });
    }
    if (p.startsWith('/help-img/') && req.method === 'GET') return await helpImage(req, res, p);
    if (p === '/mcp') return await mcpRoute(req, res);
    if (p.startsWith('/.well-known/oauth') || p === '/.well-known/openid-configuration' || p.startsWith('/oauth/')) {
      if (p !== '/oauth/callback') return await oauthRoutes(req, res, p, url);
    }
    // share target (manifest): the service worker answers this POST itself (sw.js). Only a phone without the worker
    // reaches here; the body is dropped unread and nothing is done with it, so a cross-site form can't use it either
    if (p === '/share' && req.method === 'POST') {
      req.resume();
      return redirect(res, '/#/share?nosw=1');
    }
    if (req.method === 'GET') return await asset(res, p);
    return send(res, 405, 'method not allowed');
  } catch (e) {
    console.error('[server]', req.method, p, e.message);
    if (!res.headersSent) {
      if (p.startsWith('/api/')) json(res, 500, { error: 'שגיאת שרת' });
      else redirect(res, '/#/login?error=' + encodeURIComponent('הכניסה נכשלה. נסו שוב.'));
    }
  }
});

// Log a forgotten rejection instead of letting Node 22 end the process on it.
process.on('unhandledRejection', (e) => console.error('[server] unhandled rejection', e?.stack || e));

await migrate();
// the bridge and the sync are side parts: a failure there (a migration, a permission) must not keep the app down
await bridge.start().catch((e) => console.error('[bridge] start failed:', e.message));
await sync.start().catch((e) => console.error('[sync] start failed:', e.message));
push.start();
// old petition runs and approval requests (petition.cleanup): now, then daily
const tidy = () => petition.cleanup().catch((e) => console.error('[petition] cleanup', e.message));
tidy();
setInterval(tidy, 24 * 3600_000).unref();
server.listen(PORT, DEV ? '127.0.0.1' : '0.0.0.0', () => console.log(`[server] listening on ${PORT}${DEV ? ' (dev login enabled, localhost only)' : ''}`));

// A redeploy stops this process with SIGTERM: stop taking requests, let the open ones finish (a send to Apex, an
// upload, a PDF) for up to 20 s, then close the database pool.
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] ${sig}: finishing open requests`);
    push.stop();
    const done = () => Promise.resolve(pool.end?.()).catch(() => {}).finally(() => process.exit(0));
    server.close(done);
    server.closeIdleConnections?.();
    setTimeout(done, 20_000).unref();
  });
}
