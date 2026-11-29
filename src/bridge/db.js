// Tables of the HTL bridge, in Postgres schema "bridge" of the app's database (see schemaPool in ../db.js).
import { schemaPool } from '../db.js';

export const pool = await schemaPool('bridge');

export async function migrate() {
  await pool.query(`
    -- One row per API token. Only an HMAC of the token is kept; the token itself is shown once, when it is created.
    CREATE TABLE IF NOT EXISTS api_tokens (
      id serial PRIMARY KEY,
      label text NOT NULL,
      sf_user_id text NOT NULL,         -- the Salesforce user whose cases this token can read (Case.OwnerId)
      sf_user_name text NOT NULL,
      token_hash text NOT NULL UNIQUE,
      token_prefix text NOT NULL,       -- first characters, so a token can be recognised in the list
      bodies boolean NOT NULL DEFAULT false, -- may read full email text (otherwise metadata only)
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked_at timestamptz,
      revoked_by text
    );
    -- Every API call, for the audit page.
    CREATE TABLE IF NOT EXISTS api_calls (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL DEFAULT now(),
      token_id int REFERENCES api_tokens(id),
      sf_user_id text,
      method text NOT NULL,
      path text NOT NULL,
      status int NOT NULL,
      ms int,
      error text
    );
    CREATE INDEX IF NOT EXISTS api_calls_at ON api_calls(at DESC);
    CREATE INDEX IF NOT EXISTS api_calls_token ON api_calls(token_id, at DESC);
    -- a token lasts a year (TOKEN_DAYS in tokens.js); those issued before this column get a year from now
    ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz;
    UPDATE api_tokens SET expires_at = now() + interval '365 days' WHERE expires_at IS NULL AND revoked_at IS NULL;
  `);
}
