// POST /api/admin/drafts/ai
//   { mode: "metadata" | "assist", path?, title?, description?, body?, selection?,
//     userMessage?, history?, contextFiles?, model?: "deepseek" | "llama" }
//
// Admin-only writing & review assistant powered by Cloudflare Workers AI
// (env.AI) and read-only aifoc.us / aifocus-corpus grounding tools.
// Strictly locked down behind Cloudflare Access (verifyAccess) + same-origin check.

import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { generateDraftMetadata, runEditorAssist } from "../../../_lib/drafts-ai.js";
import { readBoundedBytes } from "../../../_lib/read-bounded.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

const MAX_BODY_BYTES = 256 * 1024;
const NO_STORE = { "Cache-Control": "no-store" };

export async function onRequestPost({ request, env }) {
  // Verify Cloudflare Access BEFORE touching any binding or reading the body.
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403, NO_STORE);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403, NO_STORE);

  if (!env?.AI || typeof env.AI.run !== "function") {
    return json({ error: "Workers AI binding is not configured." }, 503, NO_STORE);
  }

  const raw = await readBoundedBytes(request, MAX_BODY_BYTES);
  if (raw === null) {
    return json({ error: "Request body is too large (max 256 KB)." }, 413, NO_STORE);
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json({ error: "Invalid JSON." }, 400, NO_STORE);
  }

  const mode = body?.mode === "metadata" ? "metadata" : "assist";
  const modelKey = typeof body?.model === "string" ? body.model : "deepseek";
  const draftPath = typeof body?.path === "string" ? body.path.slice(0, 200) : "";
  const origin = new URL(request.url).origin;

  const result =
    mode === "metadata"
      ? await generateDraftMetadata({
          env,
          title: body?.title,
          description: body?.description,
          body: body?.body,
          modelKey,
        })
      : await runEditorAssist({
          env,
          origin,
          title: body?.title,
          description: body?.description,
          body: body?.body,
          selection: body?.selection,
          userMessage: body?.userMessage,
          history: body?.history,
          contextFiles: body?.contextFiles,
          modelKey,
        });

  if (!result.ok) {
    return json({ error: result.error }, result.status || 400, NO_STORE);
  }

  // Best-effort audit record (never stores raw draft text or fails the request).
  if (env?.READER_DB) {
    try {
      await adminActionStmt(env.READER_DB, {
        actor: who.email,
        action: mode === "metadata" ? "draft_ai_metadata" : "draft_ai_assist",
        subject: draftPath ? `draft:${draftPath}` : "draft:new",
        after: { mode, model: result.model, toolsUsed: result.toolsUsed || [] },
        now: Date.now(),
      }).run();
    } catch {
      // Audit failures must not block editor assistance.
    }
  }

  return json(result, 200, NO_STORE);
}
