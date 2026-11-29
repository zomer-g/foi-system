import pg from 'pg';

const url = process.env.DATABASE_URL;
// Without DATABASE_URL (local development only) an in-memory PGlite stands in for Postgres. xhostd always sets it.
export const pool = url
  ? onError(new pg.Pool({ connectionString: url, max: 5, ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: false } : undefined }), 'app')
  : await devPool();

// An idle client that the server drops (restart, failover) makes the pool emit 'error'; unheard, that kills the process.
function onError(p, name) {
  p.on('error', (e) => console.error(`[db] ${name} pool:`, e.message));
  return p;
}

// The bridge and the commissioners sync (src/bridge, src/sync) keep their tables in their own Postgres schema of the same
// database, so their table names (settings, runs, ...) never meet the app's. Locally each gets its own PGlite.
export async function schemaPool(schema) {
  if (!/^[a-z_]+$/.test(schema)) throw new Error('bad schema name');
  if (!url) return devPool();
  const p = onError(new pg.Pool({ connectionString: url, max: 3, options: `-c search_path=${schema}`,
    ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: false } : undefined }), schema);
  await p.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  return p;
}

async function devPool() {
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is not set');
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  console.log('[db] no DATABASE_URL: using an in-memory PGlite (development only)');
  return { query: (sql, params) => (params ? db.query(sql, params) : db.exec(sql).then((r) => r.at(-1) || { rows: [] })) };
}

export async function migrate() {
  await pool.query(`
    -- One row per signed-in browser. The cookie holds a random id; only its SHA-256 is stored. The Salesforce refresh
    -- token is AES-GCM encrypted with SESSION_KEY, so a copy of the database (or a snapshot) cannot be used alone.
    -- Screenshots for the in-app guide (#/help). They show real htl3 data, so they are not in git: an admin uploads them
    -- on #/admin/ai and /help-img/ serves them to signed-in users only.
    CREATE TABLE IF NOT EXISTS help_images (
      name text PRIMARY KEY,
      data bytea NOT NULL,
      updated_by text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash text PRIMARY KEY,
      sf_user_id text NOT NULL,
      user_name text NOT NULL,
      username text NOT NULL,
      email text,
      instance_url text NOT NULL,
      refresh_enc text,                 -- null for a local dev session (DEV_SF_ACCESS_TOKEN)
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now()
    );
    -- PKCE state between /login and /oauth/callback, kept for 10 minutes.
    CREATE TABLE IF NOT EXISTS oauth_states (
      state_hash text PRIMARY KEY,
      verifier text NOT NULL,
      next text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- What users did through the app (no email text): sign-ins, sends, edits, links, uploads.
    CREATE TABLE IF NOT EXISTS audit (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL DEFAULT now(),
      sf_user_id text,
      username text,
      action text NOT NULL,
      record_id text,
      ok boolean NOT NULL,
      detail jsonb
    );
    CREATE INDEX IF NOT EXISTS audit_at ON audit(at DESC);
    -- Per user: when they last came back to the app (the counter shows email since the visit before), and how far the
    -- background push check got. No case data.
    CREATE TABLE IF NOT EXISTS user_state (
      sf_user_id text PRIMARY KEY,
      active_at timestamptz NOT NULL DEFAULT now(),   -- last request from the app
      mail_seen_at timestamptz NOT NULL DEFAULT now(), -- the counter counts incoming email after this
      push_mail_at timestamptz,                        -- newest incoming email already pushed
      push_daily_on date                               -- Israel day of the last morning summary
    );
    -- Emails a user snoozed (from the app or a notification): left out of their alerts, and pushed again at its until time.
    CREATE TABLE IF NOT EXISTS snoozes (
      sf_user_id text NOT NULL,
      record_id text NOT NULL,
      until timestamptz NOT NULL,
      PRIMARY KEY (sf_user_id, record_id)
    );
    -- Programs signed in through Salesforce (oauth.js): a session row with kind 'mcp' or 'api'; its id_hash is the
    -- SHA-256 of the bearer token, refresh_hash that of the MCP refresh token. Web sessions are kind 'web'.
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'web';
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS client_name text;
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS refresh_hash text;
    ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS pending jsonb;
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id text PRIMARY KEY,
      name text NOT NULL,
      redirect_uris jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- one-time authorization codes (10 minutes); the tokens they stand for are AES-GCM encrypted with SESSION_KEY
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash text PRIMARY KEY,
      access_enc text NOT NULL,
      refresh_enc text NOT NULL,
      client_id text NOT NULL,
      redirect_uri text NOT NULL,
      challenge text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- Web Push subscriptions, one per browser that opted in. Only the push service endpoint and its keys.
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint text PRIMARY KEY,
      sf_user_id text NOT NULL,
      p256dh text NOT NULL,
      auth text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_ok_at timestamptz
    );
    -- app settings an admin edits (the petitioner's details for petitions), JSON text by key
    CREATE TABLE IF NOT EXISTS settings (
      key text PRIMARY KEY,
      value text NOT NULL,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    -- every petition build: its stages (status, prompt, output) and the text, so a run can be reviewed later (MCP)
    CREATE TABLE IF NOT EXISTS petition_runs (
      id text PRIMARY KEY,
      sf_user_id text NOT NULL,
      case_id text NOT NULL,
      case_number text,
      kind text,
      model text,
      stages text NOT NULL,
      text text NOT NULL,
      warnings text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS petition_runs_user ON petition_runs(sf_user_id, created_at DESC);
    -- the document itself (template.js shape, with its annexes and their sources), the options it was built with (to
    -- revise it later from the app or MCP), and whether the user marked it final (the annex generator works from it)
    ALTER TABLE petition_runs ADD COLUMN IF NOT EXISTS doc text;
    ALTER TABLE petition_runs ADD COLUMN IF NOT EXISTS opts text;
    ALTER TABLE petition_runs ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'draft';
    ALTER TABLE petition_runs ADD COLUMN IF NOT EXISTS updated_at timestamptz;
    -- a build that was running when the server stopped (a deploy) never finishes: its done stages stay, marked as such
    UPDATE petition_runs SET status='interrupted', updated_at=now() WHERE status='building';
    -- AI provider API keys entered by an admin (ai.js), AES-GCM with SESSION_KEY. Only the last 4 characters are ever shown.
    CREATE TABLE IF NOT EXISTS ai_keys (
      provider text PRIMARY KEY,
      key_enc text NOT NULL,
      last4 text NOT NULL,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    -- an MCP action that leaves the org, waiting for the user's own approval in the app (approvals.js)
    CREATE TABLE IF NOT EXISTS mcp_approvals (
      id text PRIMARY KEY,
      sf_user_id text NOT NULL,
      tool text NOT NULL,
      args text NOT NULL,
      summary text NOT NULL,
      client_name text,
      status text NOT NULL DEFAULT 'pending',
      result text,
      created_at timestamptz NOT NULL DEFAULT now(),
      decided_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS mcp_approvals_user ON mcp_approvals(sf_user_id, created_at DESC);
  `);
}

export function audit(s, action, recordId, ok, detail) {
  return pool.query('INSERT INTO audit(sf_user_id, username, action, record_id, ok, detail) VALUES($1,$2,$3,$4,$5,$6)',
    [s?.sf_user_id || null, s?.username || null, action, recordId || null, ok, detail ? JSON.stringify(detail) : null])
    .catch((e) => console.error('[audit]', e.message));
}
