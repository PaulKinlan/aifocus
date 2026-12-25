// GET /api/admin/fabric/patch?id=<id>
// Downloads the unified diff patch for a Fabric pull request.

import { verifyAccess } from "../../../_lib/access.js";
import { applySecurityHeaders } from "../../../_lib/headers.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  const id = Number.parseInt(new URL(request.url).searchParams.get("id") || "", 10);
  if (!Number.isFinite(id) || id <= 0) {
    return json({ error: "Invalid pull request id" }, 400);
  }

  const pr = await db
    .prepare("SELECT id, patch_text FROM fabric_pull_requests WHERE id = ?")
    .bind(id)
    .first();
  if (!pr) return json({ error: "Pull request not found" }, 404);

  return applySecurityHeaders(
    new Response(pr.patch_text || "", {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="fabric-pr-${pr.id}.patch"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }),
  );
}
