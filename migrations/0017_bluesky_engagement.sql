-- Bluesky counts per posted page, and which queued responses have been emailed.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

CREATE TABLE IF NOT EXISTS bluesky_stats (
  href TEXT PRIMARY KEY,
  likes INTEGER NOT NULL DEFAULT 0,
  reposts INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0,
  quotes INTEGER NOT NULL DEFAULT 0,
  -- replies + quotes when the page's discussion was last read in full
  scanned_responses INTEGER NOT NULL DEFAULT 0,
  scanned_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

ALTER TABLE bluesky_responses ADD COLUMN notified_at INTEGER;
