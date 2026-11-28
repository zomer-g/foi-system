// AI provider keys for the petition generator, entered by an admin on #/admin/ai. Stored encrypted (crypto.js, the
// same SESSION_KEY as refresh tokens: rotating it makes the stored keys unreadable, so they must be entered again).
// The value never leaves the server: the page sees whether a key is set, its last 4 characters and who set it.
//
// Drafting with a model is a switch on the same page (settings key "drafting", off unless an admin turns it on): with
// it off, keys are only stored and nothing calls a provider. Only Anthropic is wired to drafting today.

import { pool } from './db.js';
import { encrypt, decrypt } from './crypto.js';

export async function drafting() {
  const { rows } = await pool.query("SELECT value FROM settings WHERE key='drafting'");
  return rows[0]?.value === 'true';
}

async function setting(key, value, username) {
  await pool.query(`INSERT INTO settings(key, value, updated_by, updated_at) VALUES($1, $2, $3, now())
    ON CONFLICT (key) DO UPDATE SET value=$2, updated_by=$3, updated_at=now()`, [key, value, username]);
}
async function read(key) {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key=$1', [key]);
  return rows[0]?.value ?? null;
}

export const setDrafting = (on, username) => setting('drafting', on ? 'true' : 'false', username);

// which provider drafts, and the Gemini model (names change, so it is a setting, not code)
export const DRAFTERS = ['anthropic', 'gemini'];
export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-pro-preview';
// models Google has closed to new keys (5.11.2026: "gemini-2.5-pro is no longer available to new users"); a saved one
// falls back to the default
const RETIRED = new Set(['gemini-2.5-pro']);
export async function setDrafter({ provider, geminiModel }, username) {
  if (provider !== undefined) {
    if (!DRAFTERS.includes(provider)) throw new BadKey('ספק לא מוכר');
    await setting('provider', provider, username);
  }
  if (geminiModel !== undefined) {
    const m = String(geminiModel).trim();
    if (!/^[\w.-]{3,80}$/.test(m)) throw new BadKey('שם מודל לא תקין');
    await setting('geminiModel', m, username);
  }
}

// the drafter to call, or null: drafting off, or no key for the chosen provider
export async function active() {
  if (!(await drafting())) return null;
  const provider = (await read('provider')) || 'anthropic';
  const key = await keyFor(provider);
  if (!key) return null;
  const saved = await read('geminiModel');
  return { provider, key, model: provider === 'gemini' ? (saved && !RETIRED.has(saved) ? saved : DEFAULT_GEMINI_MODEL) : null };
}

export const PROVIDERS = [
  { key: 'anthropic', label: 'Anthropic (Claude)', hint: 'sk-ant-…', shape: /^sk-ant-[\w-]{20,}$/ },
  { key: 'openai', label: 'OpenAI', hint: 'sk-…', shape: /^sk-[\w-]{20,}$/ },
  { key: 'gemini', label: 'Google Gemini', hint: 'AIza…', shape: /^AIza[\w-]{30,}$/ },
];
const byKey = new Map(PROVIDERS.map((p) => [p.key, p]));

// Salesforce usernames allowed to manage keys
const admins = () => new Set(String(process.env.ADMIN_USERNAMES || 'zomerg@gmail.com').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
export const isAdmin = (s) => !!s?.username && admins().has(String(s.username).toLowerCase());

export async function status() {
  const { rows } = await pool.query('SELECT provider, last4, updated_by, updated_at FROM ai_keys');
  const set = new Map(rows.map((r) => [r.provider, r]));
  return {
    drafting: await drafting(), provider: (await read('provider')) || 'anthropic',
    geminiModel: (await read('geminiModel')) || DEFAULT_GEMINI_MODEL, guidance: (await read('guidance')) || '',
    providers: PROVIDERS.map((p) => ({ key: p.key, label: p.label, hint: p.hint, set: set.has(p.key),
      last4: set.get(p.key)?.last4 || null, updatedBy: set.get(p.key)?.updated_by || null, updatedAt: set.get(p.key)?.updated_at || null })),
  };
}

export class BadKey extends Error {}

// returns a warning when the value doesn't look like that provider's key (it is stored anyway: formats change)
export async function save(provider, value, username) {
  const p = byKey.get(provider);
  if (!p) throw new BadKey('ספק לא מוכר');
  const v = String(value || '').trim();
  if (v.length < 20 || v.length > 400 || /\s/.test(v)) throw new BadKey('המפתח לא תקין');
  await pool.query(`INSERT INTO ai_keys(provider, key_enc, last4, updated_by, updated_at) VALUES($1,$2,$3,$4,now())
    ON CONFLICT (provider) DO UPDATE SET key_enc=$2, last4=$3, updated_by=$4, updated_at=now()`, [provider, encrypt(v), v.slice(-4), username]);
  return { warning: p.shape.test(v) ? null : `המפתח לא נראה כמו מפתח של ${p.label} (${p.hint}). נשמר בכל זאת.` };
}

export async function remove(provider) {
  if (!byKey.has(provider)) throw new BadKey('ספק לא מוכר');
  await pool.query('DELETE FROM ai_keys WHERE provider=$1', [provider]);
}

// the key for a provider, for the server's own use only; null while drafting is off
export async function keyFor(provider) {
  if (!(await drafting())) return null;
  const { rows } = await pool.query('SELECT key_enc FROM ai_keys WHERE provider=$1', [provider]);
  return rows[0] ? decrypt(rows[0].key_enc) : null;
}
