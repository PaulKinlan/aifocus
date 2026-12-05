import { getDomainDid, setDomainDid } from "../../../_lib/atproto-oauth.js";
import { auditAdminAction, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true });
  if (!ctx.ok) return ctx.response;

  const body = await request.json().catch(() => ({}));
  try {
    const saved = await setDomainDid(env, body?.did);
    const served = await getDomainDid(env);
    await auditAdminAction(ctx.db, {
      actor: ctx.who.email,
      action: "atproto_domain_did",
      subject: "atproto-did",
      before: null,
      after: { did: saved.did, served: served.did, source: served.source },
      now: Date.now(),
    });
    return json({ ok: true, did: saved.did, served: served.did, source: served.source });
  } catch (err) {
    return json({ ok: false, error: err?.message || "Invalid DID" }, err?.status || 400);
  }
}
