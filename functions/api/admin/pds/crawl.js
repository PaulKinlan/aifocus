import { assertPublicHttpsUrl } from "../../../_lib/atproto-oauth.js";
import { auditAdminAction, pdsErrorResponse, releaseAdminStub, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needStub: true });
  if (!ctx.ok) return ctx.response;
  try {
    const body = await request.json().catch(() => ({}));
    let relay;
    if (typeof body?.relay === "string" && body.relay.trim()) {
      try {
        relay = assertPublicHttpsUrl(body.relay.trim(), "Relay URL").toString().replace(/\/+$/, "");
      } catch (err) {
        return json({ ok: false, error: err?.message || "Invalid relay URL" }, 400);
      }
    }

    try {
      const res = await ctx.stub.requestCrawl(ctx.siteOrigin, relay);
      await auditAdminAction(ctx.db, {
        actor: ctx.who.email,
        action: "pds_crawl",
        subject: res.relay || relay || "default",
        before: null,
        after: { ok: res.ok, status: res.status, error: res.error || null },
        now: Date.now(),
      });
      return json(res);
    } catch (err) {
      return pdsErrorResponse(err);
    }
  } finally {
    releaseAdminStub(ctx);
  }
}
