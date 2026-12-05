import { disconnectOAuth } from "../../../_lib/atproto-oauth.js";
import { auditAdminAction, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true });
  if (!ctx.ok) return ctx.response;

  const res = await disconnectOAuth(ctx.db);
  await auditAdminAction(ctx.db, {
    actor: ctx.who.email,
    action: "atproto_oauth_disconnect",
    subject: "active_session",
    before: null,
    after: { removed: res.removed },
    now: Date.now(),
  });
  return json(res);
}
