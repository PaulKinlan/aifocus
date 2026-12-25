-- Fabric protocol state: pull requests, capability status codes, inbox threads,
-- and per-IP rate limiting.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

CREATE TABLE IF NOT EXISTS fabric_pull_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT '/',
  base_version TEXT NOT NULL,
  note TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  patch_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  github_pr_url TEXT,
  github_branch TEXT,
  screen TEXT,
  author_name TEXT,
  ip_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_by TEXT,
  reviewed_at INTEGER
);
CREATE INDEX IF NOT EXISTS fabric_pr_status_idx ON fabric_pull_requests (status, created_at DESC);

CREATE TABLE IF NOT EXISTS fabric_inbox_threads (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT '/',
  reply_to_webhook TEXT,
  reply_to_verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fabric_inbox_updated_idx ON fabric_inbox_threads (updated_at DESC);

CREATE TABLE IF NOT EXISTS fabric_inbox_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fabric_inbox_msg_idx ON fabric_inbox_messages (thread_id, id ASC);

CREATE TABLE IF NOT EXISTS fabric_rate_events (
  bucket TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fabric_rate_idx ON fabric_rate_events (bucket, ip_hash, created_at);
