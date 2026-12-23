-- Fediverse (ActivityPub) followers of the blog and delivery of new essays to
-- them. See functions/_lib/activitypub.js. The actor's RSA key lives in
-- app_secrets under 'activitypub_actor_key', created on first use.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

CREATE TABLE IF NOT EXISTS ap_followers (
  actor_id TEXT PRIMARY KEY,
  inbox TEXT NOT NULL,
  shared_inbox TEXT,
  handle TEXT,
  name TEXT,
  follow_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per deployed essay. status: 'seeded' (never sent: back catalogue or
-- found too late), 'queued' (deliveries pending), 'sent'.
CREATE TABLE IF NOT EXISTS ap_posts (
  href TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per essay per distinct follower inbox (shared inbox when offered).
-- status: 'pending' | 'sent' | 'failed'
CREATE TABLE IF NOT EXISTS ap_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  href TEXT NOT NULL,
  inbox TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (href, inbox)
);

CREATE INDEX IF NOT EXISTS ap_deliveries_due ON ap_deliveries (status, next_at);
