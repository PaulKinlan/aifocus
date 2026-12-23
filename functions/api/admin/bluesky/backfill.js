import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { backfillEssays, getBackfillStatus, setBackfillRunning } from "../../../_lib/bluesky-automation.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  const origin = new URL(request.url).origin;
  return json({ ok: true, ...(await getBackfillStatus(env, { origin })) });
}

// { } starts (or continues) the backfill: posts the next few older essays with
// their original publish dates and marks it running, so the aifocus-cron
// Worker posts whatever is left if this page is closed. { stop: true } stops.
export async function onRequestPost({ request, env, waitUntil }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const body = await request.json().catch(() => ({}));
  const origin = new URL(request.url).origin;
  const audit = (action, subject, after) =>
    db
      .batch([adminActionStmt(db, { actor: who.email, action, subject, before: null, after, now: Date.now() })])
      .catch(() => {});

  if (body?.stop === true) {
    await setBackfillRunning(env, false);
    await audit("bluesky_backfill_stop", "backfill", null);
    return json({ ok: true, running: false });
  }

  const run = async () => {
    if (body?.dryRun === true) return backfillEssays(env, { origin, limit: body?.limit, dryRun: true });
    await setBackfillRunning(env, true);
    const result = await backfillEssays(env, { origin, limit: body?.limit });
    if (result.posted.length) {
      await audit("bluesky_backfill", result.posted.map((p) => p.href).join(" "), { posted: result.posted, failed: result.failed });
    }
    return result;
  };
  try {
    const running = run();
    // Finish the batch even if the browser goes away part-way.
    if (typeof waitUntil === "function") waitUntil(running.catch(() => {}));
    const result = await running;
    return json(result, result.ok ? 200 : 502);
  } catch (err) {
    return json({ ok: false, error: err?.message || "Backfill failed" }, err?.status || 500);
  }
}
