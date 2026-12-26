// POST /api/admin/fabric/comment
// Owner actions on essay-linked Fabric inbox threads:
//   - { action: "publish", threadId, messageId }  -> publish an inbox draft to the essay
//   - { action: "stop" | "resume", threadId }       -> mute/resume agent wakes on this thread
//   - { action: "reply_public", threadId, body }    -> publish Paul's reply to the essay & mirror

import { verifyAccess } from "../../../_lib/access.js";
import {
  OWNER_READER_ID,
  publishInboxMessageToEssay,
  replyToCommentThread,
  setThreadAgentStopped,
} from "../../../_lib/fabric/comments.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  const waitUntil =
    typeof context.waitUntil === "function" ? (work) => context.waitUntil(work) : undefined;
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

  const action = String(input?.action || "");
  const origin = new URL(request.url).origin;

  if (action === "publish") {
    const out = await publishInboxMessageToEssay({
      db,
      actor: who.email,
      threadId: String(input?.threadId || ""),
      messageId: Number.parseInt(input?.messageId, 10),
    });
    return out.ok ? json(out) : json({ error: out.error }, out.status || 400);
  }

  if (action === "stop" || action === "resume") {
    const out = await setThreadAgentStopped({
      db,
      env,
      origin,
      actor: who.email,
      threadId: String(input?.threadId || ""),
      stopped: action === "stop",
      waitUntil,
    });
    return out.ok ? json(out) : json({ error: out.error }, out.status || 400);
  }

  if (action === "reply_public") {
    const out = await replyToCommentThread({
      db,
      actor: who.email,
      threadId: String(input?.threadId || ""),
      parentCommentId: input?.parentCommentId || null,
      body: input?.body,
      visibility: "public",
      role: "owner",
      readerId: OWNER_READER_ID,
      authorLabel: "Paul Kinlan",
    });
    return out.ok ? json(out) : json({ error: out.error }, out.status || 400);
  }

  return json({ error: "Unknown action" }, 400);
}
