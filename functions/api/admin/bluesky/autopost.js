import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { isAutopostEnabled, setAutopostEnabled } from "../../../_lib/bluesky-automation.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  return json({ ok: true, enabled: await isAutopostEnabled(env) });
}

// Turns automatic posting of new essays on or off.
export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);
  const body = await request.json().catch(() => null);
  if (typeof body?.enabled !== "boolean") return json({ ok: false, error: "enabled must be true or false" }, 400);
  const result = await setAutopostEnabled(env, body.enabled);
  await db
    .batch([
      adminActionStmt(db, {
        actor: who.email,
        action: "bluesky_autopost",
        subject: body.enabled ? "on" : "off",
        before: null,
        after: result,
        now: Date.now(),
      }),
    ])
    .catch(() => {});
  return json(result);
}
