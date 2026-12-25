// POST /api/admin/fabric/reply  { threadId, body }
// Appends an owner reply to a Fabric inbox thread and delivers it to the
// caller's verified Reply-To webhook if one is configured and still passes SSRF checks.

import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { isPublicWebhookUrl, UUID_RE } from "../../../_lib/fabric/security.js";
import { scopePrefix } from "../../../_lib/fabric/source.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const threadId = String(input?.threadId || "").trim();
  const body = String(input?.body || "").trim();
  if (!UUID_RE.test(threadId) || !body || body.length > 8000) {
    return json({ error: "Provide a valid `threadId` and non-empty `body` (max 8000 chars)" }, 400);
  }

  const thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ?")
    .bind(threadId)
    .first();
  if (!thread) return json({ error: "Conversation not found" }, 404);

  const now = Date.now();
  await db.batch([
    db
      .prepare("INSERT INTO fabric_inbox_messages (thread_id, role, body, created_at) VALUES (?, 'owner', ?, ?)")
      .bind(threadId, body, now),
    db
      .prepare("UPDATE fabric_inbox_threads SET updated_at = ? WHERE id = ?")
      .bind(now, threadId),
    adminActionStmt(db, {
      actor: who.email,
      action: "fabric_inbox_reply",
      subject: `fabric_inbox:${threadId}`,
      after: { length: body.length },
      now,
    }),
  ]);

  let webhookDelivered = false;
  if (
    thread.reply_to_verified === 1 &&
    thread.reply_to_webhook &&
    isPublicWebhookUrl(thread.reply_to_webhook)
  ) {
    const origin = new URL(request.url).origin;
    const prefix = scopePrefix(thread.scope || "/");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(thread.reply_to_webhook, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "message",
          conversation: `${origin}${prefix}/_fabric/inbox/${threadId}`,
          from: `${origin}/`,
          text: body,
        }),
      });
      webhookDelivered = res.ok;
    } catch {
      webhookDelivered = false;
    } finally {
      clearTimeout(timer);
    }
  }

  return json({ ok: true, threadId, webhookDelivered });
}
