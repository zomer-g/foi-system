// API tokens for Instinct (or any other client). A token belongs to exactly one Salesforce user, and every read the
// token makes is limited to that user's cases (data.js). The database keeps only an HMAC of the token, keyed by
// TOKEN_PEPPER, so a copy of the database alone cannot be used to call the API.

import { createHmac, randomBytes } from 'node:crypto';
import { pool } from './db.js';

const PREFIX = 'htlb_';
const TOKEN_RE = /^htlb_[A-Za-z0-9_-]{43}$/;

function pepper() {
  const p = process.env.TOKEN_PEPPER;
  if (!p || p.length < 32) throw new Error('TOKEN_PEPPER is not set');
  return p;
}

export const hashToken = (token) => createHmac('sha256', pepper()).update(token).digest('hex');

export function newToken() {
  return PREFIX + randomBytes(32).toString('base64url');
}

// Authorization: Bearer <token>, or X-API-Key: <token>
export function tokenFromHeaders(headers) {
  const auth = headers.authorization || '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  const t = m ? m[1] : (headers['x-api-key'] || '').trim();
  return TOKEN_RE.test(t) ? t : null;
}

// a token stops a year after it was issued: a new one is issued from the same page
export const TOKEN_DAYS = 365;

export async function createToken({ label, sfUserId, sfUserName, bodies, createdBy }) {
  const token = newToken();
  const { rows: [row] } = await pool.query(
    `INSERT INTO api_tokens(label, sf_user_id, sf_user_name, token_hash, token_prefix, bodies, created_by, expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7, now() + interval '${TOKEN_DAYS} days') RETURNING id`,
    [label, sfUserId, sfUserName, hashToken(token), token.slice(0, PREFIX.length + 6), Boolean(bodies), createdBy],
  );
  return { id: row.id, token };
}

export async function revokeToken(id, by) {
  await pool.query('UPDATE api_tokens SET revoked_at=now(), revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL', [id, by]);
}

// Self-service (the app's "API ו-MCP" page): a user sees and revokes only the tokens of their own Salesforce user.
export async function listUserTokens(sfUserId) {
  const { rows } = await pool.query(`SELECT t.id, t.label, t.token_prefix, t.bodies, t.created_at, t.last_used_at, t.expires_at,
    (SELECT count(*)::int FROM api_calls c WHERE c.token_id=t.id AND c.at > now() - interval '7 days') AS calls_7d
    FROM api_tokens t WHERE t.sf_user_id=$1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) ORDER BY t.created_at DESC`, [sfUserId]);
  return rows;
}

export async function revokeUserToken(sfUserId, id, by) {
  const r = await pool.query('UPDATE api_tokens SET revoked_at=now(), revoked_by=$3 WHERE id=$1 AND sf_user_id=$2 AND revoked_at IS NULL', [id, sfUserId, by]);
  return r.rowCount ?? r.affectedRows ?? 0; // pg / local PGlite
}

export async function listTokens() {
  const { rows } = await pool.query(`SELECT t.*, (SELECT count(*)::int FROM api_calls c WHERE c.token_id=t.id AND c.at > now() - interval '7 days') AS calls_7d
    FROM api_tokens t ORDER BY revoked_at IS NOT NULL, created_at DESC`);
  return rows;
}

// → the token row, or null for a missing, unknown or revoked token
export async function authenticate(headers) {
  const token = tokenFromHeaders(headers);
  if (!token) return null;
  const { rows: [row] } = await pool.query('SELECT * FROM api_tokens WHERE token_hash=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())', [hashToken(token)]);
  if (!row) return null;
  pool.query('UPDATE api_tokens SET last_used_at=now() WHERE id=$1', [row.id]).catch(() => {});
  return row;
}

// Simple per-token limit: 120 calls a minute.
const windows = new Map();
export function rateLimited(tokenId, now = Date.now()) {
  if (windows.size > 1000) for (const [k, v] of windows) if (now - v.start > 60_000) windows.delete(k);
  const w = windows.get(tokenId);
  if (!w || now - w.start > 60_000) {
    windows.set(tokenId, { start: now, n: 1 });
    return false;
  }
  w.n += 1;
  return w.n > 120;
}
