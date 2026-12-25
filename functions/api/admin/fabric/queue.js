// GET /api/admin/fabric/queue
// Lists Fabric pull requests and inbox threads for review in /admin/#fabric.

import { verifyAccess } from "../../../_lib/access.js";
import { fetchFabricQueue } from "../../../_lib/fabric/admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  try {
    const data = await fetchFabricQueue(db, env);
    return json({ moderator: who.email, ...data });
  } catch (err) {
    console.error("fabric admin queue error:", err?.message ?? err);
    return json(
      { error: "Fabric tables unavailable. Apply D1 migration 0018_fabric.sql." },
      503,
    );
  }
}
