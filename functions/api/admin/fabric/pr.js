// POST /api/admin/fabric/pr
//   { id, action: "merged" | "accepted" | "closed" | "open" | "list" | "unlist" | "github_pr", answer? }
// Updates status or optionally opens a real GitHub PR when GITHUB_PR_TOKEN is set.

import { verifyAccess } from "../../../_lib/access.js";
import { mutateFabricPr } from "../../../_lib/fabric/admin.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const result = await mutateFabricPr({
    db,
    env,
    origin: new URL(request.url).origin,
    actor: who.email,
    id: Number.parseInt(body?.id, 10),
    action: String(body?.action || ""),
    answer: body?.answer,
  });
  if (!result.ok) {
    return json({ error: result.error }, result.status || 400);
  }
  return json(result);
}
