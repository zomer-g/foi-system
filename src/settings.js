// Settings an admin edits on #/admin/ai: today the petitioner's details for the petition generator (name, ID, address,
// phone, email, the opening "הצדדים" paragraph, the court fee and costs). Personal details live here, not in the code.

import { pool } from './db.js';
import { DEFAULT_PROFILE } from './template.js';

const FIELDS = Object.keys(DEFAULT_PROFILE);

export async function profile() {
  const { rows } = await pool.query("SELECT value FROM settings WHERE key='petitioner'");
  return { ...DEFAULT_PROFILE, ...(rows[0] ? JSON.parse(rows[0].value) : {}) };
}

// Standing guidance for the model, gathered from the user's comments on drafts ("לשמור כהנחיה קבועה") and editable on
// the admin page: one rule per line, appended to the drafting instructions of every petition.
export async function guidance() {
  const { rows } = await pool.query("SELECT value FROM settings WHERE key='guidance'");
  return rows[0]?.value || '';
}

export async function saveGuidance(text, username) {
  const clean = String(text || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n').slice(0, 20000);
  await pool.query(`INSERT INTO settings(key, value, updated_by, updated_at) VALUES('guidance', $1, $2, now())
    ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()`, [clean, username]);
  return clean;
}

export async function addGuidance(line, username) {
  const now = await guidance();
  return saveGuidance(`${now}\n${String(line || '').replace(/\s*\n\s*/g, ' ').trim()}`, username);
}

export async function saveProfile(values, username) {
  const clean = Object.fromEntries(FIELDS.map((f) => [f, String(values?.[f] ?? '').slice(0, f === 'bio' ? 4000 : 300).trim()]));
  await pool.query(`INSERT INTO settings(key, value, updated_by, updated_at) VALUES('petitioner', $1, $2, now())
    ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()`, [JSON.stringify(clean), username]);
  return profile();
}
