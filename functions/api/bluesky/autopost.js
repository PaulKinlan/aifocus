import { autopostNewEssays, backfillEssays, isBackfillRunning } from "../../_lib/bluesky-automation.js";
import { recoverStuckPosts } from "../../_lib/bluesky.js";
import { runScheduled } from "../../_lib/scheduled.js";

// Every 15 minutes: clears posts that were cut off part-way, moves new essays
// towards being posted (draft email, then the post an hour later), and carries
// on with an older-essay backfill that was started in /admin/.
export function onRequestPost(context) {
  return runScheduled(context, {
    job: "bluesky_autopost",
    minIntervalMs: 60_000,
    run: async ({ env, origin }) => {
      let recovery;
      try {
        recovery = await recoverStuckPosts(env);
      } catch (err) {
        console.error("bluesky recovery failed", err?.message || err);
        recovery = { error: true };
      }
      const result = await autopostNewEssays(env, { origin });
      const backfill = (await isBackfillRunning(env)) ? await backfillEssays(env, { origin }) : null;
      return { ...result, ok: result.ok && !recovery.error && (!backfill || backfill.ok), recovery, ...(backfill ? { backfill } : {}) };
    },
  });
}
