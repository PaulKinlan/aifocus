-- Bridge between essay comments/notes and Fabric inbox threads so the owner's
-- agent can read the full thread, stage private drafts, or reply publicly with
-- a Stop/Resume mute switch.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

ALTER TABLE fabric_inbox_threads ADD COLUMN source_type TEXT NOT NULL DEFAULT 'inbox';
ALTER TABLE fabric_inbox_threads ADD COLUMN source_post TEXT;
ALTER TABLE fabric_inbox_threads ADD COLUMN source_annotation_id TEXT;
ALTER TABLE fabric_inbox_threads ADD COLUMN agent_stopped INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS fabric_inbox_source_ann_idx
  ON fabric_inbox_threads (source_annotation_id)
  WHERE source_annotation_id IS NOT NULL;

ALTER TABLE fabric_inbox_messages ADD COLUMN annotation_id TEXT;
