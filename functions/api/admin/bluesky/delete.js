import { deletePublishedPost } from "../../../_lib/bluesky.js";
import { auditAdminAction, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true });
  if (!ctx.ok) return ctx.response;

  const body = await request.json().catch(() => null);
  const target = typeof body?.target === "string"
    ? body.target.trim()
    : typeof body?.href === "string"
      ? body.href.trim()
      : "";
  if (!target) return json({ ok: false, error: "target is required" }, 400);

  let result;
  try {
    result = await deletePublishedPost(env, { origin: ctx.requestOrigin, href: target });
  } catch (err) {
    return json({ ok: false, error: err?.message || "Failed to delete Bluesky post" }, err?.status || 502);
  }

  if (result.ok) {
    await auditAdminAction(ctx.db, {
      actor: ctx.who.email,
      action: "bluesky_delete",
      subject: result.href,
      before: null,
      after: { deletedUris: result.deletedUris },
      now: Date.now(),
    });
  }

  const status = typeof result.status === "number" ? result.status : result.ok ? 200 : 502;
  return json(result, status);
}
