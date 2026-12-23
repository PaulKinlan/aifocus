-- Moderation for Bluesky replies, quote posts and mentions shown on essay and
-- lab pages. A response from someone new waits as 'pending' until approved in
-- /admin/; people marked 'trusted' appear straight away, 'blocked' never do.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

CREATE TABLE IF NOT EXISTS bluesky_people (
  did TEXT PRIMARY KEY,
  handle TEXT,
  display_name TEXT,
  status TEXT NOT NULL, -- 'trusted' | 'blocked'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- status: 'pending' | 'approved' | 'hidden'
CREATE TABLE IF NOT EXISTS bluesky_responses (
  uri TEXT PRIMARY KEY,
  post TEXT NOT NULL,
  kind TEXT NOT NULL,
  author_did TEXT NOT NULL,
  author_handle TEXT,
  author_name TEXT,
  text TEXT NOT NULL DEFAULT '',
  web_url TEXT,
  posted_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  first_seen_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bluesky_responses_status ON bluesky_responses (status, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_bluesky_responses_author ON bluesky_responses (author_did);

-- The site's own account and the author's personal account are trusted.
INSERT OR IGNORE INTO bluesky_people (did, handle, display_name, status, created_at, updated_at)
VALUES
  ('did:web:aifoc.us', 'aifoc.us', 'AI Focus', 'trusted', 0, 0),
  ('did:plc:pyiweakbkw2vqgku25f5fy5u', 'paul.kinlan.me', 'Paul Kinlan', 'trusted', 0, 0);
