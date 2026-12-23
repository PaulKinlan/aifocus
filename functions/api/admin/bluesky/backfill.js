import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { backfillEssays, getBackfillStatus } from "../../../_lib/bluesky-automation.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  const origin = new URL(request.url).origin;
  return json({ ok: true, ...(await getBackfillStatus(env, { origin })) });
}

// Posts the next few back-catalog essays with their original publish dates.
// The admin panel calls this repeatedly until `remaining` reaches 0.
export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const body = await request.json().catch(() => ({}));
  const origin = new URL(request.url).origin;
  let result;
  try {
    result = await backfillEssays(env, { origin, limit: body?.limit, dryRun: body?.dryRun === true });
  } catch (err) {
    return json({ ok: false, error: err?.message || "Backfill failed" }, err?.status || 500);
  }
  if (!result.dryRun && result.posted?.length) {
    await db
      .batch([
        adminActionStmt(db, {
          actor: who.email,
          action: "bluesky_backfill",
          subject: result.posted.map((p) => p.href).join(" "),
          before: null,
          after: { posted: result.posted, failed: result.failed },
          now: Date.now(),
        }),
      ])
      .catch(() => {});
  }
  return json(result, result.ok ? 200 : 502);
}
