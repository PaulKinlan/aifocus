-- Strong GUID public IDs for pull requests, verified human-to-agent attribution
-- columns, and contributor agent pairing tables (cds-for-agents handshake).
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

ALTER TABLE fabric_pull_requests ADD COLUMN public_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS fabric_pr_public_id_idx ON fabric_pull_requests (public_id);

ALTER TABLE fabric_pull_requests ADD COLUMN author_user_id INTEGER;
ALTER TABLE fabric_pull_requests ADD COLUMN author_agent_id TEXT;
ALTER TABLE fabric_pull_requests ADD COLUMN author_agent_name TEXT;

ALTER TABLE fabric_inbox_threads ADD COLUMN author_user_id INTEGER;
ALTER TABLE fabric_inbox_threads ADD COLUMN author_agent_id TEXT;
ALTER TABLE fabric_inbox_threads ADD COLUMN author_agent_name TEXT;

CREATE TABLE IF NOT EXISTS fabric_agent_claims (
  id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL,
  scopes TEXT NOT NULL,
  user_id INTEGER,
  confirm_code_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS fabric_agents (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS fabric_agents_user_idx ON fabric_agents (user_id, revoked_at);
