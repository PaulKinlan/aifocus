-- Standard.site synced document ledger, cached Bluesky discussion/backlinks
-- per essay, Bluesky composer drafts, and metadata JSON on bluesky_posts
-- (thread URIs, quote URI, threadgate/postgate URIs for delete/unpublish).

ALTER TABLE bluesky_posts ADD COLUMN meta_json TEXT;

CREATE TABLE IF NOT EXISTS standard_documents (
  href TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'essay',
  rkey TEXT NOT NULL,
  at_uri TEXT NOT NULL,
  cid TEXT NOT NULL,
  publication_uri TEXT NOT NULL,
  bsky_post_uri TEXT,
  bsky_post_cid TEXT,
  content_hash TEXT NOT NULL,
  synced_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_standard_documents_kind ON standard_documents (kind, updated_at DESC);

CREATE TABLE IF NOT EXISTS bluesky_thread_cache (
  post TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bluesky_thread_cache_exp ON bluesky_thread_cache (expires_at);

CREATE TABLE IF NOT EXISTS bluesky_drafts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bluesky_drafts_updated ON bluesky_drafts (updated_at DESC);
