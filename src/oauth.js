// Sign-in for programs: MCP clients (claude.ai, Claude Code, MCP Inspector) and personal API tokens. The app is an
// OAuth 2.1 authorization server for them, and Salesforce stays the identity: every grant goes through the user's own
// Salesforce sign-in (the same External Client App and callback as the web app) and gets its own Salesforce refresh
// token, so a program acts exactly as that user, with their permissions, and can be revoked on its own.
//   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728: where to get a token for /mcp
//   GET  /.well-known/oauth-authorization-server        RFC 8414
//   POST /oauth/register                                RFC 7591 dynamic client registration (public clients, PKCE)
//   GET  /oauth/authorize → consent page → POST /oauth/authorize → Salesforce → /oauth/callback → client redirect_uri
//   POST /oauth/token                                   authorization_code (PKCE S256) and refresh_token (rotating)
// A grant is a row in `sessions` with kind 'mcp' or 'api'; its id_hash is the SHA-256 of the bearer token.

import { pool, audit } from './db.js';
import { random, sha256, challenge, encrypt, decrypt } from './crypto.js';

const CODE_MINUTES = 10;
export const TOKEN_DAYS = 30; // idle lifetime, the same as a web session

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
};

export function metadata(base) {
  return {
    resource: { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'], resource_name: 'FOI-zomerg' },
    server: {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['foi'],
    },
  };
}

// Where a client may send the user back with a code. Registration is open (RFC 7591), so without a list anyone could
// register "Claude" with their own server as the redirect and phish a full token with one click on the consent page.
// Allowed: Claude (claude.ai, claude.com and their subdomains), local programs (Claude Code, MCP Inspector) on
// localhost, and the hosts an admin adds in OAUTH_REDIRECT_HOSTS (plain env, comma-separated, e.g. "chatgpt.com").
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
const allowedHosts = () => ['claude.ai', 'claude.com',
  ...String(process.env.OAUTH_REDIRECT_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)];
const okRedirect = (u) => {
  try {
    const x = new URL(u);
    if (x.hash || x.username || x.password) return false;
    if (LOCAL.includes(x.hostname)) return x.protocol === 'http:' || x.protocol === 'https:';
    if (x.protocol !== 'https:') return false;
    return allowedHosts().some((h) => x.hostname === h || x.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
};

export class OAuthError extends Error {
  constructor(code, description, status = 400) {
    super(description);
    this.code = code;
    this.status = status;
  }
}

export async function register(body) {
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length < 500 && okRedirect(u))) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be on an allowed host (claude.ai, claude.com, localhost, or OAUTH_REDIRECT_HOSTS)');
  }
  const name = String(body.client_name || 'MCP client').replace(/[\u0000-\u001f]/g, '').slice(0, 100);
  const clientId = `mcp_${random(18)}`;
  await pool.query('INSERT INTO oauth_clients(client_id, name, redirect_uris) VALUES($1,$2,$3)', [clientId, name, JSON.stringify(uris)]);
  return {
    client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  };
}

// the authorize request, checked: the client is registered and the redirect is one of its own
export async function checkAuthorize(p) {
  const { rows: [client] } = await pool.query('SELECT client_id, name, redirect_uris FROM oauth_clients WHERE client_id=$1', [String(p.client_id || '')]);
  if (!client) throw new OAuthError('invalid_client', 'unknown client_id');
  const uris = typeof client.redirect_uris === 'string' ? JSON.parse(client.redirect_uris) : client.redirect_uris;
  if (!uris.includes(p.redirect_uri)) throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client');
  // clients registered before the host list existed are held to it as well
  if (!okRedirect(p.redirect_uri)) throw new OAuthError('invalid_request', 'redirect_uri is not on an allowed host');
  if (p.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be code');
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge || '') || p.code_challenge_method !== 'S256') {
    throw new OAuthError('invalid_request', 'PKCE with S256 is required');
  }
  return { client_id: client.client_id, name: client.name, redirect_uri: p.redirect_uri, challenge: p.code_challenge, state: String(p.state || '').slice(0, 500) };
}

export function consentPage(a) {
  const host = new URL(a.redirect_uri).host;
  const hidden = ['client_id', 'redirect_uri', 'state'].map((k) => `<input type="hidden" name="${k}" value="${esc(a[k])}">`).join('')
    + `<input type="hidden" name="response_type" value="code"><input type="hidden" name="code_challenge" value="${esc(a.challenge)}">`
    + '<input type="hidden" name="code_challenge_method" value="S256">';
  const local = LOCAL.includes(new URL(a.redirect_uri).hostname);
  return page('אישור גישה', `<h1>אישור גישה ל-FOI</h1>
    <p>תוכנה שקוראת לעצמה <b>${esc(a.name)}</b> מבקשת לפעול בשמך: לקרוא תיקים, מיילים ומשימות, ולבצע פעולות
    כמו עדכון תיק או שליחת מייל, בדיוק בהרשאות שיש לך ב-Salesforce.</p>
    <p>הגישה תימסר אל: <b class="ltr" dir="ltr">${esc(host)}</b>${local ? ' (תוכנה שרצה על המחשב הזה)' : ''}</p>
    <p class="muted">השם נקבע על ידי התוכנה עצמה. יש לאשר רק אם ביקשת עכשיו לחבר אותה, ורק אם הכתובת למעלה מוכרת לך.</p>
    <p class="muted">בשלב הבא תתבקשו להתחבר ל-Salesforce. אפשר לבטל את הגישה בכל עת במסך "API ו-MCP" באפליקציה.</p>
    <form method="POST" action="/oauth/authorize">${hidden}
      <button name="decision" value="allow">אישור והתחברות ל-Salesforce</button>
      <button name="decision" value="deny" class="ghost">ביטול</button></form>`);
}

export function page(title, body) {
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · FOI</title><link rel="stylesheet" href="/app.css"></head>
<body><main id="view"><div class="card login" style="max-width:560px;margin:24px auto;text-align:start">${body}</div></main></body></html>`;
}

// After Salesforce sign-in for a grant: store it, then hand the client a one-time code (mcp) or show the token (api)
export async function finish(pending, user, refreshToken) {
  const refreshEnc = refreshToken ? encrypt(refreshToken) : null;
  const insert = (idHash, kind, name, refreshHash) => pool.query(`INSERT INTO sessions(id_hash, sf_user_id, user_name, username, email,
    instance_url, refresh_enc, kind, client_name, refresh_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [idHash, user.id, user.name, user.username, user.email, user.instance, refreshEnc, kind, name, refreshHash]);
  if (pending.kind === 'api') {
    const token = `foi_${random(32)}`;
    await insert(sha256(token), 'api', 'טוקן API', null);
    audit({ sf_user_id: user.id, username: user.username }, 'grant', null, true, { kind: 'api' });
    return { idHash: sha256(token), html: page('טוקן API', `<h1>טוקן API נוצר</h1>
      <p>העתיקו אותו עכשיו: הוא לא יוצג שוב. שמרו אותו כמו סיסמה.</p>
      <input readonly dir="ltr" style="width:100%;font-family:monospace" value="${esc(token)}">
      <p class="muted small">שימוש: <span dir="ltr">Authorization: Bearer &lt;token&gt;</span> על כל כתובת /api/… וגם על /mcp.
      הטוקן פג אחרי ${TOKEN_DAYS} יום ללא שימוש, ואפשר לבטל אותו במסך "API ו-MCP".</p>
      <p><a class="button" href="/#/connect">חזרה לאפליקציה</a></p>`) };
  }
  const access = random(32);
  const refresh = random(32);
  await insert(sha256(access), 'mcp', pending.name, sha256(refresh));
  const code = random(32);
  await pool.query(`INSERT INTO oauth_codes(code_hash, access_enc, refresh_enc, client_id, redirect_uri, challenge)
    VALUES($1,$2,$3,$4,$5,$6)`, [sha256(code), encrypt(access), encrypt(refresh), pending.client_id, pending.redirect_uri, pending.challenge]);
  audit({ sf_user_id: user.id, username: user.username }, 'grant', null, true, { kind: 'mcp', client: pending.name });
  const to = new URL(pending.redirect_uri);
  to.searchParams.set('code', code);
  if (pending.state) to.searchParams.set('state', pending.state);
  return { idHash: sha256(access), redirect: to.href };
}

const tokenResponse = (access, refresh) => ({ access_token: access, token_type: 'Bearer', expires_in: TOKEN_DAYS * 86400, refresh_token: refresh, scope: 'foi' });

// → [idHashToForget | null, response]
export async function token(p) {
  if (p.grant_type === 'authorization_code') {
    const { rows: [c] } = await pool.query(`DELETE FROM oauth_codes WHERE code_hash=$1 AND created_at > now() - interval '${CODE_MINUTES} minutes'
      RETURNING access_enc, refresh_enc, client_id, redirect_uri, challenge`, [sha256(String(p.code || ''))]);
    if (!c) throw new OAuthError('invalid_grant', 'the code is unknown, used or expired');
    if (p.client_id && p.client_id !== c.client_id) throw new OAuthError('invalid_grant', 'the code was issued to another client');
    if (p.redirect_uri && p.redirect_uri !== c.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match');
    if (!p.code_verifier || challenge(String(p.code_verifier)) !== c.challenge) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    return tokenResponse(decrypt(c.access_enc), decrypt(c.refresh_enc));
  }
  if (p.grant_type === 'refresh_token') {
    const access = random(32);
    const refresh = random(32);
    const { rows: [s] } = await pool.query(`UPDATE sessions SET id_hash=$2, refresh_hash=$3, last_seen_at=now()
      WHERE refresh_hash=$1 AND kind='mcp' AND last_seen_at > now() - interval '${TOKEN_DAYS} days' RETURNING sf_user_id`,
    [sha256(String(p.refresh_token || '')), sha256(access), sha256(refresh)]);
    if (!s) throw new OAuthError('invalid_grant', 'the refresh token is unknown, used or expired');
    return tokenResponse(access, refresh);
  }
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

// the signed-in user's programs, for the "API ו-MCP" screen; `id` is a prefix of the token's hash, never the token
export async function grants(userId) {
  const { rows } = await pool.query(`SELECT substr(id_hash, 1, 16) AS id, kind, client_name, created_at, last_seen_at FROM sessions
    WHERE sf_user_id=$1 AND kind <> 'web' AND last_seen_at > now() - interval '${TOKEN_DAYS} days' ORDER BY created_at DESC`, [userId]);
  return rows;
}

// → the deleted grants' refresh tokens, to revoke at Salesforce
export async function revokeGrant(userId, idPrefix) {
  if (!/^[0-9a-f]{16}$/.test(idPrefix || '')) throw new OAuthError('invalid_request', 'bad id');
  const { rows } = await pool.query(`DELETE FROM sessions WHERE sf_user_id=$1 AND kind <> 'web' AND substr(id_hash, 1, 16)=$2
    RETURNING id_hash, refresh_enc`, [userId, idPrefix]);
  return rows;
}
