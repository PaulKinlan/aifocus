-- Pull request follow-up: a verified webhook to tell about the outcome, the
-- owner's answer, and whether the owner has made the pull request public.
-- Apply before deploying the code that uses it: new pull requests fail without
-- these columns. ALTER TABLE is not re-runnable.
ALTER TABLE fabric_pull_requests ADD COLUMN reply_to_webhook TEXT;
ALTER TABLE fabric_pull_requests ADD COLUMN reply_to_secret TEXT;
ALTER TABLE fabric_pull_requests ADD COLUMN answer TEXT;
ALTER TABLE fabric_pull_requests ADD COLUMN listed INTEGER NOT NULL DEFAULT 0;
