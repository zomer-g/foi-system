// Tables of the commissioners sync, in Postgres schema "sync" of the app's database (see schemaPool in ../db.js).
import { schemaPool } from '../db.js';

export const pool = await schemaPool('sync');

export async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS runs (
      id serial PRIMARY KEY,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      mode text NOT NULL,               -- dry | live
      trigger text NOT NULL,            -- manual | schedule
      status text NOT NULL DEFAULT 'running', -- running | ok | error
      source_modified text,
      summary jsonb,
      report jsonb,
      error text
    );
    -- One row per field change (planned in a dry run, applied/failed in a live run).
    CREATE TABLE IF NOT EXISTS changes (
      id bigserial PRIMARY KEY,
      run_id int NOT NULL REFERENCES runs(id),
      kind text NOT NULL,               -- account_create | account_update | contact_create | contact_update | contact_retire
      authority text,
      account_id text,
      contact_id text,
      field text,
      old_value text,
      new_value text,
      decided boolean NOT NULL DEFAULT false,
      status text NOT NULL,             -- planned | applied | failed
      error text
    );
    CREATE INDEX IF NOT EXISTS changes_run ON changes(run_id);
    -- The alias table: official name (normalised) → what to do with it. Survives renames on either side.
    CREATE TABLE IF NOT EXISTS match_decisions (
      norm text PRIMARY KEY,
      source_name text NOT NULL,
      action text NOT NULL,             -- link | create | ignore
      account_id text,
      decided_by text NOT NULL,         -- auto | user | created
      decided_at timestamptz NOT NULL DEFAULT now()
    );
    -- Open items from the latest run that need a human: ambiguous matches.
    CREATE TABLE IF NOT EXISTS review_items (
      norm text PRIMARY KEY,
      source_name text NOT NULL,
      type text,
      candidates jsonb NOT NULL,
      record jsonb,
      run_id int
    );
    -- Field conflicts (Salesforce value ≠ list value) and the user's decision for that exact list value.
    CREATE TABLE IF NOT EXISTS conflicts (
      key text PRIMARY KEY,
      account_id text,
      contact_id text,
      authority text,
      field text,
      label text,
      sf_value text,
      list_value text,
      sf_modified text,
      open boolean NOT NULL DEFAULT true,
      decision text,                    -- keep_sf | take_list | take_list_replace
      decided_list_value text,
      decided_at timestamptz,
      run_id int
    );
    CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text);
    -- A commissioners file loaded by an admin (from the gov.il page). Runs read their records from here, so the
    -- dry run and the live run after it reconcile exactly the same list.
    CREATE TABLE IF NOT EXISTS uploads (
      id serial PRIMARY KEY,
      uploaded_at timestamptz NOT NULL DEFAULT now(),
      uploaded_by text,
      filename text,
      source_url text,                  -- the gov.il link, when loaded by link
      sha256 text NOT NULL,
      format text NOT NULL,             -- xlsx | csv
      file_modified text,               -- the file's own "modified" stamp (xlsx docProps), if any
      row_count int NOT NULL,
      records jsonb NOT NULL
    );
    -- Runs before 28.11.2026 read data.gov.il and have no upload.
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS upload_id int REFERENCES uploads(id);
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS source_label text;
  `);
  // The monthly data.gov.il schedule is gone: drop its leftover settings.
  await pool.query("DELETE FROM settings WHERE key IN ('schedule_mode', 'last_scheduled_month')");
}

export async function saveUpload({ filename, sourceUrl, sha256, format, fileModified, records, by }) {
  const { rows: [u] } = await pool.query(`INSERT INTO uploads(uploaded_by, filename, source_url, sha256, format, file_modified, row_count, records)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [by ?? null, filename ?? null, sourceUrl ?? null, sha256, format, fileModified ?? null, records.length, JSON.stringify(records)]);
  return u.id;
}

export async function getUpload(id) {
  const { rows: [u] } = await pool.query('SELECT * FROM uploads WHERE id=$1', [id]);
  return u || null;
}

export async function getSetting(key, fallback = null) {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key=$1', [key]);
  return rows[0]?.value ?? fallback;
}

export async function setSetting(key, value) {
  await pool.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [key, value]);
}

export async function loadDecisions() {
  const m = await pool.query('SELECT * FROM match_decisions');
  const c = await pool.query('SELECT key, decision, decided_list_value FROM conflicts WHERE decision IS NOT NULL');
  return {
    matchDecisions: new Map(m.rows.map((r) => [r.norm, r])),
    conflictDecisions: new Map(c.rows.map((r) => [r.key, { decision: r.decision, list_value: r.decided_list_value }])),
  };
}
