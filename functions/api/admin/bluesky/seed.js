import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { seedBlueskyBaseline } from "../../../_lib/bluesky.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const origin = new URL(request.url).origin;
  const result = await seedBlueskyBaseline(env, origin);
  await db
    .batch([
      adminActionStmt(db, {
        actor: who.email,
        action: "bluesky_seed",
        subject: "baseline",
        before: null,
        after: { seededCount: result.seededCount, totalEssays: result.totalEssays },
        now: Date.now(),
      }),
    ])
    .catch(() => {});

  return json(result);
}
