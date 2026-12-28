import { deliverNewEssays } from "../../_lib/activitypub.js";
import { runScheduled } from "../../_lib/scheduled.js";

// Every 15 minutes: sends new essays to fediverse followers; see
// deliverNewEssays in functions/_lib/activitypub.js.
export function onRequestPost(context) {
  return runScheduled(context, {
    job: "activitypub_deliver",
    minIntervalMs: 5 * 60_000,
    run: ({ env, origin }) => deliverNewEssays(env, { origin }),
  });
}
