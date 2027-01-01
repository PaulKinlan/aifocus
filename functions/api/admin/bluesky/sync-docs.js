import { syncAllStandardDocuments } from "../../../_lib/bluesky.js";
import { auditAdminAction, pdsErrorResponse, releaseAdminStub, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true, needStub: true });
  if (!ctx.ok) return ctx.response;
  try {
    const body = await request.json().catch(() => ({}));
    try {
      const result = await syncAllStandardDocuments(env, {
        origin: ctx.siteOrigin,
        force: body?.force === true,
      });
      if (result.ok) {
        await auditAdminAction(ctx.db, {
          actor: ctx.who.email,
          action: "bluesky_sync_docs",
          subject: result.publicationUri || "standard.site",
          before: null,
          after: {
            syncedCount: result.syncedCount,
            skippedCount: result.skippedCount,
            totalCount: result.totalCount,
          },
          now: Date.now(),
        });
      }
      const status = typeof result.status === "number" ? result.status : result.ok ? 200 : 502;
      return json(result, status);
    } catch (err) {
      return err?.status ? json({ ok: false, error: err.message }, err.status) : pdsErrorResponse(err);
    }
  } finally {
    releaseAdminStub(ctx);
  }
}
