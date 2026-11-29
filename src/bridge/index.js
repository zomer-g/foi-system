// HTL bridge: a read-only REST API over the htl3 Salesforce org for Instinct (and other assistants), plus an admin
// page that issues one token per Salesforce user. Mounted by src/server.js under /bridge:
//   /bridge/api/v1/*  token auth (Authorization: Bearer or X-API-Key), each token sees only its own user's cases
//   /bridge/docs      the API description, public, no data
//   /bridge/admin     the app's own Salesforce sign-in, admins only (ADMIN_USERNAMES, see ai.isAdmin)

import { readFile } from 'node:fs/promises';
import { pool, migrate } from './db.js';
import { sf } from './sf.js';
import { authenticate, rateLimited, createToken, revokeToken, listTokens, listUserTokens, revokeUserToken } from './tokens.js';
import { Scope, NotFound, BadRequest, ID_RE, listRequests, deadlines, scheduled, requestDetail, inbox, emailBody, requestFiles, fileDownload } from './data.js';

export const B = '/bridge';
const TZ = 'Asia/Jerusalem';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => (d ? new Date(d).toLocaleString('he-IL', { timeZone: TZ }) : '');

const send = (res, code, body, type = 'text/html; charset=utf-8', extra = {}) => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(body);
};
const sendJson = (res, code, obj, extra = {}) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', extra);
const redirect = (res, to) => send(res, 303, '', 'text/plain', { Location: to });

function sameOrigin(req) {
  const src = req.headers.origin || req.headers.referer;
  if (!src) return false;
  try { return new URL(src).host === req.headers.host; } catch { return false; }
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 8192) throw new Error('body too large');
    chunks.push(c);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

// ---------- API ----------

// Salesforce user id → { active, at }, re-read every 10 minutes. A failed read lets the call through (logged): the
// check is on top of the token itself, and Instinct should not stop on a passing Salesforce error.
const active = new Map();
async function userActive(userId) {
  if (!userId || !ID_RE.test(userId)) return true;
  const c = active.get(userId);
  if (c && Date.now() - c.at < 600_000) return c.active;
  try {
    const [u] = await sf.query(`SELECT IsActive FROM User WHERE Id = '${userId}'`, 1);
    const on = u ? u.IsActive !== false : false;
    active.set(userId, { active: on, at: Date.now() });
    return on;
  } catch (e) {
    console.error('[bridge] user check', userId, e.message);
    return true;
  }
}

async function api(req, res, p, url) {
  const started = Date.now();
  let tok = null;
  let status = 200;
  let error = null;
  try {
    if (req.method !== 'GET') { status = 405; return sendJson(res, 405, { error: 'read-only API: GET only' }); }
    tok = await authenticate(req.headers);
    if (!tok) { status = 401; return sendJson(res, 401, { error: 'missing or invalid token' }); }
    // the integration user reads for the token's user: once that user is deactivated in Salesforce, the token stops
    if (!(await userActive(tok.sf_user_id))) { status = 401; error = 'user inactive'; return sendJson(res, 401, { error: 'the Salesforce user of this token is inactive' }); }
    if (rateLimited(tok.id)) { status = 429; return sendJson(res, 429, { error: 'too many requests (120 a minute)' }, { 'Retry-After': '60' }); }
    const scope = new Scope(tok.sf_user_id);
    const q = Object.fromEntries(url.searchParams);
    let m;
    let body;
    if (p === '/api/v1/ping') {
      body = { ok: true, user: tok.sf_user_name, label: tok.label, canReadBodies: tok.bodies, serverTime: new Date().toISOString(), hebrew: 'שלום, החיבור עובד' };
    } else if (p === '/api/v1/me') {
      body = { user: tok.sf_user_name, label: tok.label, canReadBodies: tok.bodies };
    } else if (p === '/api/v1/requests') {
      body = { items: await listRequests(sf, scope, q) };
    } else if (p === '/api/v1/deadlines') {
      body = { items: await deadlines(sf, scope, q) };
    } else if (p === '/api/v1/scheduled') {
      body = { items: await scheduled(sf, scope) };
    } else if (p === '/api/v1/inbox') {
      body = await inbox(sf, scope, q.since, new Date(), q.kind);
    } else if ((m = /^\/api\/v1\/requests\/(\d{1,10})$/.exec(p))) {
      body = await requestDetail(sf, scope, m[1], tok.bodies);
    } else if ((m = /^\/api\/v1\/requests\/(\d{1,10})\/files$/.exec(p))) {
      body = await requestFiles(sf, scope, m[1]);
    } else if ((m = /^\/api\/v1\/files\/([a-zA-Z0-9]{15,18})$/.exec(p))) {
      if (!tok.bodies) { status = 403; return sendJson(res, 403, { error: 'this token may not read file contents' }); }
      const f = await fileDownload(sf, scope, m[1]);
      return send(res, 200, f.data, f.type, {
        'Content-Disposition': `attachment; filename="${String(f.name).replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        'Content-Length': String(f.data.length),
      });
    } else if ((m = /^\/api\/v1\/emails\/([a-zA-Z0-9]{15,18})$/.exec(p))) {
      if (!tok.bodies) { status = 403; return sendJson(res, 403, { error: 'this token may not read email text' }); }
      body = await emailBody(sf, scope, m[1]);
    } else {
      status = 404;
      return sendJson(res, 404, { error: 'no such endpoint, see /docs' });
    }
    return sendJson(res, 200, body);
  } catch (e) {
    if (e instanceof NotFound) status = 404;
    else if (e instanceof BadRequest) status = 400;
    else status = 502;
    error = String(e.message).slice(0, 500);
    if (status === 502) console.error('[api]', p, e.message);
    return sendJson(res, status, { error: status === 502 ? 'Salesforce error, try again later' : e.message });
  } finally {
    pool.query('INSERT INTO api_calls(token_id, sf_user_id, method, path, status, ms, error) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [tok?.id || null, tok?.sf_user_id || null, req.method, (p + url.search).slice(0, 500), status, Date.now() - started, error])
      .catch((e) => console.error('[audit]', e.message));
  }
}

// ---------- admin ----------

function page(title, body) {
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · גשר HTL</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--muted:#6b6b66;--line:#ddddd8;--card:#fff;--accent:#1f5fbf;--bad:#b3261e;--ok:#1e7a3c;--warnbg:#fff4e0}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ececea;--muted:#a0a09a;--line:#34342f;--card:#1f1f1d;--accent:#7aa7ff;--bad:#ff7b72;--ok:#5fcf80;--warnbg:#3a2c12}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,"Segoe UI",Arial,sans-serif}
header{padding:12px 16px;border-bottom:1px solid var(--line);display:flex;gap:16px;flex-wrap:wrap;align-items:center}
header b{font-size:16px}header a{color:var(--accent);text-decoration:none}main{padding:16px;max-width:1200px;margin:auto}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px;margin-bottom:16px;overflow-x:auto}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:right;vertical-align:top}
th{font-weight:600;color:var(--muted);font-size:13px}a{color:var(--accent)}.muted{color:var(--muted)}.bad{color:var(--bad)}.ok{color:var(--ok)}
button{background:var(--accent);color:#fff;border:0;border-radius:6px;padding:7px 14px;font:inherit;cursor:pointer}button.danger{background:var(--bad)}
input[type=text],select{font:inherit;padding:5px 7px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--fg)}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.token{font:14px ui-monospace,Consolas,monospace;direction:ltr;user-select:all;word-break:break-all;
padding:10px;border:1px dashed var(--accent);border-radius:6px;display:block;margin:8px 0}.warn{background:var(--warnbg);padding:10px;border-radius:6px}
code{direction:ltr;unicode-bidi:embed}
</style></head><body><header><b>גשר HTL ← Salesforce</b><a href="${B}/admin">טוקנים</a><a href="${B}/admin/log">יומן קריאות</a><a href="${B}/docs">תיעוד ה-API</a>
<a href="/" style="margin-inline-start:auto">לאפליקציה</a></header><main>${body}</main></body></html>`;
}

// Users a token can be issued for: active internal users, without the integration and system users. The integration
// user cannot read Profile, so those are told apart by username (htl-api-*@htl.integration, *@00d8d000002dgxneae.*).
let usersCache = { at: 0, rows: [] };
async function sfUsers() {
  if (Date.now() - usersCache.at < 5 * 60_000) return usersCache.rows;
  const rows = await sf.query(`SELECT Id, Name, Username FROM User WHERE IsActive = true AND UserType = 'Standard'
    AND (NOT Username LIKE '%integration%') AND (NOT Username LIKE '%00d8d000002dgxneae%') ORDER BY Name`, 500);
  usersCache = { at: Date.now(), rows };
  return rows;
}

async function adminHome(notice = '') {
  const tokens = await listTokens();
  let users = [];
  let usersError = '';
  try { users = await sfUsers(); } catch (e) { usersError = e.message; }
  const rows = tokens.map((t) => `<tr class="${t.revoked_at ? 'muted' : ''}">
<td>${esc(t.label)}</td><td>${esc(t.sf_user_name)}<br><span class="muted" dir="ltr">${esc(t.sf_user_id)}</span></td>
<td><code>${esc(t.token_prefix)}…</code></td><td>${t.bodies ? 'מטא-דאטה + תוכן מיילים ובקשות' : 'מטא-דאטה בלבד'}</td>
<td>${esc(fmt(t.created_at))}<br><span class="muted">${esc(t.created_by)}</span>${t.expires_at ? `<br><span class="muted">בתוקף עד ${esc(fmt(t.expires_at))}</span>` : ''}</td><td>${esc(fmt(t.last_used_at)) || '<span class="muted">טרם</span>'}</td><td>${t.calls_7d}</td>
<td>${t.revoked_at ? `בוטל ${esc(fmt(t.revoked_at))}` : `<form method="post" action="${B}/admin/revoke" onsubmit="return confirm('לבטל את הטוקן? החיבור שמשתמש בו יפסיק לעבוד מיד.')">
<input type="hidden" name="id" value="${t.id}"><button class="danger">ביטול</button></form>`}</td></tr>`).join('');
  return page('טוקנים', `${notice}
<div class="card"><h3 style="margin-top:0">טוקן חדש</h3>
${usersError ? `<p class="bad">לא ניתן לטעון משתמשים מ-Salesforce: ${esc(usersError)}</p>` : `<form method="post" action="${B}/admin/create" class="row">
<label>משתמש Salesforce <select name="user" required><option value="">בחירה…</option>${users.map((u) => `<option value="${esc(u.Id)}">${esc(u.Name)} · ${esc(u.Username)}</option>`).join('')}</select></label>
<label>שם לזיהוי <input type="text" name="label" required maxlength="80" placeholder="למשל: אינסטינקט"></label>
<label><input type="checkbox" name="bodies" value="1"> מותר לקרוא תוכן מיילים ונוסח בקשות</label>
<button>יצירת טוקן</button></form>
<p class="muted">כל טוקן רואה רק את התיקים שהמשתמש שנבחר הוא הבעלים שלהם (ואת המענים והמיילים שבהם). בלי סימון "תוכן" הטוקן מקבל רק פרטים: רשות, נושא, תאריכים, סטטוס ומועדים.</p>`}
</div>
<div class="card"><table><tr><th>שם</th><th>משתמש</th><th>טוקן</th><th>הרשאה</th><th>נוצר</th><th>שימוש אחרון</th><th>קריאות (7 ימים)</th><th></th></tr>
${rows || '<tr><td colspan="8" class="muted">אין עדיין טוקנים</td></tr>'}</table></div>`);
}

async function adminLog() {
  const { rows } = await pool.query(`SELECT c.*, t.label FROM api_calls c LEFT JOIN api_tokens t ON t.id=c.token_id ORDER BY c.at DESC LIMIT 300`);
  return page('יומן קריאות', `<div class="card"><table><tr><th>זמן</th><th>טוקן</th><th>קריאה</th><th>תוצאה</th><th>זמן תגובה</th></tr>
${rows.map((r) => `<tr><td>${esc(fmt(r.at))}</td><td>${esc(r.label || '—')}</td><td dir="ltr" style="text-align:left"><code>${esc(r.method)} ${esc(r.path)}</code></td>
<td class="${r.status < 300 ? 'ok' : 'bad'}">${r.status}${r.error ? ` <span class="muted">${esc(r.error.slice(0, 120))}</span>` : ''}</td><td>${r.ms ?? ''} ms</td></tr>`).join('')
  || '<tr><td colspan="5" class="muted">אין קריאות</td></tr>'}</table></div>`);
}

async function admin(req, res, p, who) {
  if (!who) {
    if (req.method !== 'GET') return send(res, 401, 'not signed in', 'text/plain');
    return redirect(res, `/login?next=${encodeURIComponent(req.url)}`);
  }
  if (!who.admin) {
    return send(res, 403, page('אין הרשאה', `<div class="card"><p>החשבון ${esc(who.email)} אינו מורשה.</p><p><a href="/">לאפליקציה</a></p></div>`));
  }
  if (req.method === 'POST' && !sameOrigin(req)) return send(res, 403, 'bad origin', 'text/plain');

  if (req.method === 'GET' && p === '/admin') return send(res, 200, await adminHome());
  if (req.method === 'GET' && p === '/admin/log') return send(res, 200, await adminLog());
  if (req.method === 'POST' && p === '/admin/create') {
    const f = await readForm(req);
    const userId = f.get('user') || '';
    const label = (f.get('label') || '').trim().slice(0, 80);
    const user = ID_RE.test(userId) ? (await sfUsers()).find((u) => u.Id === userId) : null;
    if (!user || !label) return send(res, 400, await adminHome('<div class="card bad">חסר משתמש או שם.</div>'));
    const { token } = await createToken({ label, sfUserId: user.Id, sfUserName: user.Name, bodies: f.get('bodies') === '1', createdBy: who.email });
    console.log(`[admin] ${who.email} created token "${label}" for ${user.Name}`);
    return send(res, 200, await adminHome(`<div class="card warn"><b>הטוקן נוצר עבור ${esc(user.Name)}.</b> העתיקו אותו עכשיו: הוא לא יוצג שוב.
<span class="token">${esc(token)}</span>הזינו אותו בכספת של אינסטינקט בלבד, לא בצ'אט ולא במייל.</div>`));
  }
  if (req.method === 'POST' && p === '/admin/revoke') {
    const f = await readForm(req);
    const id = Number.parseInt(f.get('id'), 10);
    if (Number.isFinite(id)) await revokeToken(id, who.email);
    console.log(`[admin] ${who.email} revoked token ${id}`);
    return redirect(res, B + '/admin');
  }
  return send(res, 404, page('לא נמצא', '<div class="card">הדף לא נמצא</div>'));
}

// p is the path without the /bridge prefix. who = { email, admin } of the app's signed-in user, or null.
export async function handle(req, res, p, url, who) {
  if (p === '/') return redirect(res, B + '/docs');
  if (p === '/docs' && req.method === 'GET') {
    return send(res, 200, await readFile(new URL('../../docs/bridge-api.md', import.meta.url)), 'text/markdown; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
  }
  if (p.startsWith('/api/')) return api(req, res, p, url);
  if (p === '/admin' || p.startsWith('/admin/')) return admin(req, res, p, await who());
  return send(res, 404, 'not found', 'text/plain');
}

export const start = migrate;

// Self-service for any signed-in user of the app (#/connect): Instinct tokens for their OWN Salesforce user only, so a
// token can never read anyone else's cases. s is the app's web session row.
export const userTokens = (s) => listUserTokens(s.sf_user_id);
export async function createUserToken(s, { label, bodies }) {
  const name = String(label || '').trim().slice(0, 80) || 'Instinct';
  const { token } = await createToken({ label: name, sfUserId: s.sf_user_id, sfUserName: s.user_name, bodies: Boolean(bodies), createdBy: s.username });
  console.log(`[bridge] ${s.username} created their own token "${name}"`);
  return token;
}
export const revokeOwnToken = (s, id) => revokeUserToken(s.sf_user_id, Number.parseInt(id, 10), s.username);
