import { verifyAccess } from "../../../_lib/access.js";
import { getBlueskyStatus } from "../../../_lib/bluesky.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);

  const origin = new URL(request.url).origin;
  const status = await getBlueskyStatus(env, origin);
  return json({ ok: true, moderator: who.email, ...status });
}
