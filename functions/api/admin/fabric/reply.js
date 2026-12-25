// POST /api/admin/fabric/reply  { threadId, body }
// Appends an owner reply to a Fabric inbox thread and delivers it to the
// caller's verified Reply-To webhook if one is configured and still passes SSRF checks.

import { verifyAccess } from "../../../_lib/access.js";
import { replyToFabricThread } from "../../../_lib/fabric/admin.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const result = await replyToFabricThread({
    db,
    origin: new URL(request.url).origin,
    actor: who.email,
    threadId: input?.threadId,
    body: input?.body,
    role: "owner",
  });
  if (!result.ok) {
    return json({ error: result.error }, result.status || 400);
  }
  return json(result);
}
