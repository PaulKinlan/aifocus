import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { setEssaySkipped } from "../../../_lib/bluesky.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const body = await request.json().catch(() => null);
  const href = typeof body?.href === "string" ? body.href.trim() : "";
  if (!href) return json({ ok: false, error: "href is required" }, 400);
  const skipped = body?.skipped !== false;

  const origin = new URL(request.url).origin;
  const result = await setEssaySkipped(env, origin, href, skipped);
  if (result.ok) {
    await db
      .batch([
        adminActionStmt(db, {
          actor: who.email,
          action: skipped ? "bluesky_skip" : "bluesky_unskip",
          subject: result.href,
          before: null,
          after: { status: result.status },
          now: Date.now(),
        }),
      ])
      .catch(() => {});
  }
  const httpStatus = typeof result.status === "number" ? result.status : result.ok ? 200 : 400;
  return json(result, httpStatus);
}
