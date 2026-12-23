import { checkBluesky } from "../../_lib/bluesky-watch.js";
import { runScheduled } from "../../_lib/scheduled.js";

// Every 15 minutes: updates like and reply counts, finds new replies, quotes
// and mentions, and emails the moderator about ones that need review.
export function onRequestPost(context) {
  return runScheduled(context, {
    job: "bluesky_check",
    minIntervalMs: 5 * 60_000,
    run: ({ env, origin }) => checkBluesky(env, { origin }),
  });
}
