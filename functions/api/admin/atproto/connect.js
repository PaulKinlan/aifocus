import { startOAuthConnect } from "../../../_lib/atproto-oauth.js";
import { auditAdminAction, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true });
  if (!ctx.ok) return ctx.response;

  const body = await request.json().catch(() => ({}));
  const input = String(body?.input ?? body?.handle ?? "").trim();
  if (!input) {
    return json(
      { ok: false, error: "Enter a handle (e.g. paul.kinlan.me), DID, or PDS URL (e.g. https://bsky.social)" },
      400,
    );
  }

  try {
    const res = await startOAuthConnect(env, ctx.db, input);
    await auditAdminAction(ctx.db, {
      actor: ctx.who.email,
      action: "atproto_oauth_start",
      subject: res.did || input,
      before: null,
      after: { issuer: res.issuer, did: res.did, handle: res.handle, pdsUrl: res.pdsUrl },
      now: Date.now(),
    });
    return json({
      ok: true,
      authorizeUrl: res.authorizeUrl,
      issuer: res.issuer,
      did: res.did,
      handle: res.handle,
      pdsUrl: res.pdsUrl,
    });
  } catch (err) {
    const status = err?.status && err.status >= 500 ? 502 : err?.status || 400;
    return json({ ok: false, error: err?.message || "Could not start ATProto OAuth" }, status);
  }
}
