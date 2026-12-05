import { deleteBlueskyDraft, listBlueskyDrafts, saveBlueskyDraft } from "../../../_lib/bluesky.js";
import { auditAdminAction, requireAdmin } from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: false, needDb: true });
  if (!ctx.ok) return ctx.response;

  const drafts = await listBlueskyDrafts(env);
  return json({ ok: true, drafts });
}

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true });
  if (!ctx.ok) return ctx.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }
  const result = await saveBlueskyDraft(env, {
    id: typeof body.id === "string" ? body.id : undefined,
    title: typeof body.title === "string" ? body.title : undefined,
    data: body.data && typeof body.data === "object" ? body.data : body,
  });
  if (result.ok) {
    await auditAdminAction(ctx.db, {
      actor: ctx.who.email,
      action: "bluesky_draft_save",
      subject: result.draft.id,
      before: null,
      after: { title: result.draft.title },
      now: Date.now(),
    });
  }
  const status = typeof result.status === "number" ? result.status : result.ok ? 200 : 400;
  return json(result, status);
}

export async function onRequestDelete({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needDb: true });
  if (!ctx.ok) return ctx.response;

  const url = new URL(request.url);
  let id = url.searchParams.get("id") || "";
  if (!id) {
    const body = await request.json().catch(() => null);
    id = typeof body?.id === "string" ? body.id : "";
  }
  const result = await deleteBlueskyDraft(env, id);
  if (result.ok) {
    await auditAdminAction(ctx.db, {
      actor: ctx.who.email,
      action: "bluesky_draft_delete",
      subject: result.id,
      before: null,
      after: { deleted: result.deleted },
      now: Date.now(),
    });
  }
  const status = typeof result.status === "number" ? result.status : result.ok ? 200 : 400;
  return json(result, status);
}
