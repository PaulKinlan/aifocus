import { verifyAccess } from "../../../_lib/access.js";
import { listStats } from "../../../_lib/bluesky-watch.js";
import { json } from "../../../_lib/reader.js";

// Likes, reposts, replies and quotes for each posted page, most first.
export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  return json({ ok: true, items: await listStats(env) });
}
