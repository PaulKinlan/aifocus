-- Resolving reader notes and comments. Either the writer of the annotation
-- or the site author may resolve (or reopen) a top-level note or comment
-- via PATCH /api/reader/annotations.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote
ALTER TABLE annotations ADD COLUMN resolved_at INTEGER;
ALTER TABLE annotations ADD COLUMN resolved_by TEXT;
