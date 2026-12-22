-- Newsletter subscription preference attached to reader accounts so signed-in
-- readers who subscribe (or dismiss prompts) stay suppressed across devices.
-- Apply with: npx wrangler d1 migrations apply aifocus-reader --remote

ALTER TABLE users ADD COLUMN newsletter_subscribed_at INTEGER;
