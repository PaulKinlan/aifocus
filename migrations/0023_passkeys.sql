-- WebAuthn / Passkey credentials and single-use challenges.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  device_type TEXT NOT NULL DEFAULT 'singleDevice',
  backed_up INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  aaguid TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id, created_at);

CREATE TABLE IF NOT EXISTS passkey_challenges (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('register', 'login')),
  challenge TEXT NOT NULL,
  user_id TEXT,
  display_name TEXT,
  user_verification TEXT NOT NULL DEFAULT 'preferred',
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS passkey_challenges_expires ON passkey_challenges (expires_at);
