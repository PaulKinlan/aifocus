-- Bluesky publishing ledger, ATProto publisher OAuth state/sessions, and
-- confidential OAuth client secrets / domain DID override for READER_DB.

CREATE TABLE IF NOT EXISTS app_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS atproto_oauth_states (
  state TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  did TEXT,
  handle TEXT,
  pds_url TEXT NOT NULL,
  issuer TEXT NOT NULL,
  token_endpoint TEXT NOT NULL,
  dpop_private_jwk TEXT NOT NULL,
  dpop_public_jwk TEXT NOT NULL,
  dpop_nonce TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_atproto_oauth_states_exp ON atproto_oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS atproto_sessions (
  did TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  pds_url TEXT NOT NULL,
  issuer TEXT NOT NULL,
  token_endpoint TEXT NOT NULL,
  scope TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  dpop_private_jwk TEXT NOT NULL,
  dpop_public_jwk TEXT NOT NULL,
  as_dpop_nonce TEXT,
  pds_dpop_nonce TEXT,
  updated_at INTEGER NOT NULL
);

-- status: 'seeded' (baseline essay, not promoted) | 'skipped' (dismissed by author)
--       | 'posting' (atomically claimed / ambiguous RPC in flight) | 'posted' | 'failed'.
CREATE TABLE IF NOT EXISTS bluesky_posts (
  href TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'essay',
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  post_text TEXT,
  link_url TEXT,
  embed_kind TEXT NOT NULL DEFAULT 'none',
  at_uri TEXT,
  cid TEXT,
  web_url TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  posted_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bluesky_posts_status ON bluesky_posts (status, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_bluesky_posts_kind ON bluesky_posts (kind, updated_at DESC);
