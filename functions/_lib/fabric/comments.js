// Bridge between essay comments/notes (`annotations`) and Fabric inbox threads
// (`fabric_inbox_threads` / `fabric_inbox_messages`), inspired by Steve Krouse's
// ai-reply-to-comments.js plugin.
//
// Security invariants:
// - Untrusted/pending comments never wake the owner's agent until approved.
// - Agent-authored replies (`reader = 'agent:paul'`) never re-trigger wakes.
// - Muted threads (`agent_stopped = 1`) suppress further wakes until resumed.
// - Private drafts (`visibility = 'inbox_only'`) stay out of `annotations` until
//   explicitly published by the owner or sent with `visibility = 'public'`.

import { adminActionStmt } from "../access.js";
import { randomId } from "../reader.js";
import { forwardToAgentWebhook } from "./admin.js";
import { plain, runAfterResponse, UUID_RE } from "./security.js";

const ANN_ID_RE = /^[0-9a-f]{32}$/;
const MAX_REPLY_CHARS = 8000;
export const AGENT_READER_ID = "agent:paul";
export const OWNER_READER_ID = "owner:paul";
export const SITE_AGENT_HANDLE = "aifocus";
export const SITE_AGENT_ALIASES = new Set(["aifocus", "site-agent", "paul-agent"]);

export function normalizeAgentHandle(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 48);
}

export function parseAgentMentions(body, { userAgents = [] } = {}) {
  const text = typeof body === "string" ? body : "";
  const agentByHandle = new Map();
  for (const agent of userAgents) {
    const handle = normalizeAgentHandle(agent?.handle || agent?.name || "");
    if (handle && !SITE_AGENT_ALIASES.has(handle) && !agentByHandle.has(handle)) {
      agentByHandle.set(handle, {
        id: agent.id,
        name: agent.name || handle,
        handle,
      });
    }
  }

  let mentionedSiteAgent = false;
  const mentionedUserAgents = [];
  const seenHandles = new Set();
  const mentions = [];
  const re = /(?:^|[^\w@.])@([a-z0-9][a-z0-9._-]{0,47})\b/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const rawHandle = normalizeAgentHandle(m[1]);
    if (!rawHandle) continue;
    if (SITE_AGENT_ALIASES.has(rawHandle)) {
      if (!seenHandles.has(SITE_AGENT_HANDLE)) {
        seenHandles.add(SITE_AGENT_HANDLE);
        mentionedSiteAgent = true;
        mentions.push({
          kind: "site_agent",
          handle: SITE_AGENT_HANDLE,
          label: "Site agent (aifoc.us)",
        });
      }
      continue;
    }
    const matched = agentByHandle.get(rawHandle);
    if (matched && !seenHandles.has(matched.handle)) {
      seenHandles.add(matched.handle);
      mentionedUserAgents.push(matched);
      mentions.push({
        kind: "user_agent",
        handle: matched.handle,
        agentId: matched.id,
        agentName: matched.name,
      });
    }
  }
  return { mentionedSiteAgent, mentionedUserAgents, mentions };
}

export async function findRootAnnotation(db, annotationId) {
  if (!db || !ANN_ID_RE.test(annotationId || "")) return null;
  const row = await db
    .prepare(
      `WITH RECURSIVE chain(id, parent_id, post, type, quote_exact, body, author_name, user_id, status, depth) AS (
         SELECT id, parent_id, post, type, quote_exact, body, author_name, user_id, status, 0
         FROM annotations WHERE id = ?1
         UNION ALL
         SELECT a.id, a.parent_id, a.post, a.type, a.quote_exact, a.body, a.author_name, a.user_id, a.status, chain.depth + 1
         FROM annotations a JOIN chain ON a.id = chain.parent_id
         WHERE chain.depth < 20
       )
       SELECT id, parent_id, post, type, quote_exact, body, author_name, user_id, status
       FROM chain
       ORDER BY depth DESC
       LIMIT 1`,
    )
    .bind(annotationId)
    .first();
  return row || null;
}

function formatAnnotationForInbox(row) {
  const quote = typeof row.quote_exact === "string" ? row.quote_exact.trim() : "";
  const body = typeof row.body === "string" ? row.body.trim() : "";
  if (quote && body) return `> ${quote}\n\n${body}`;
  return quote ? `> ${quote}` : body;
}

async function deliverCommentWebhookWithRetry(env, event, { fetchImpl = fetch } = {}) {
  const ok = await forwardToAgentWebhook(env, event, { fetchImpl });
  if (ok) return true;
  // Retry once (matching Steve's tell().catch(tell) pattern) so a transient blip
  // does not silently drop an authorized comment event.
  return forwardToAgentWebhook(env, event, { fetchImpl });
}

export async function syncAnnotationToInboxAndWakeAgent({
  db,
  env,
  origin,
  row,
  isAuthor = false,
  isTrusted = false,
  event = "created",
  forceWake = false,
  mentions = null,
  waitUntil,
  fetchImpl = fetch,
}) {
  if (!db || !row || row.type === "highlight") {
    return { linked: false, woke: false };
  }
  // Hard loop guard: agent replies never re-wake the agent.
  if (row.reader === AGENT_READER_ID) {
    return { linked: false, woke: false, skipped: "agent_authored" };
  }
  const shouldWake = forceWake || (row.status === "approved" && (isAuthor || isTrusted));
  if (!shouldWake) {
    return { linked: false, woke: false };
  }

  const root = row.parent_id ? await findRootAnnotation(db, row.parent_id) : row;
  const rootId = root?.id || row.id;
  const now = Date.now();

  let thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE source_annotation_id = ?")
    .bind(rootId)
    .first();

  if (!thread) {
    const newThreadId = crypto.randomUUID();
    await db
      .prepare(
        `INSERT INTO fabric_inbox_threads
         (id, scope, reply_to_webhook, reply_to_verified, reply_to_secret,
          author_user_id, author_agent_id, author_agent_name,
          source_type, source_post, source_annotation_id, agent_stopped,
          created_at, updated_at)
         VALUES (?, '/', NULL, 0, NULL, ?, NULL, NULL, 'comment', ?, ?, 0, ?, ?)`,
      )
      .bind(newThreadId, row.user_id ?? null, row.post, rootId, now, now)
      .run()
      .catch(() => {});
    thread = await db
      .prepare("SELECT * FROM fabric_inbox_threads WHERE source_annotation_id = ?")
      .bind(rootId)
      .first();
  }
  if (!thread) {
    return { linked: false, woke: false };
  }

  const existingMsg = await db
    .prepare("SELECT id FROM fabric_inbox_messages WHERE thread_id = ? AND annotation_id = ?")
    .bind(thread.id, row.id)
    .first();

  if (!existingMsg) {
    const role = isAuthor ? "owner" : "visitor";
    const bodyText = formatAnnotationForInbox(row);
    await db.batch([
      db
        .prepare(
          `INSERT INTO fabric_inbox_messages (thread_id, role, body, annotation_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(thread.id, role, bodyText, row.id, row.created_at ?? now),
      db
        .prepare("UPDATE fabric_inbox_threads SET updated_at = ? WHERE id = ?")
        .bind(now, thread.id),
    ]);
  }

  if (Number(thread.agent_stopped) === 1) {
    return { linked: true, threadId: thread.id, woke: false, stopped: true };
  }

  const mentionInfo = mentions || parseAgentMentions(row.body || "");

  await runAfterResponse(waitUntil, async () => {
    await deliverCommentWebhookWithRetry(
      env,
      {
        type: "comment_event",
        event,
        site: `${origin}/`,
        post: row.post,
        postUrl: `${origin}${row.post}`,
        commentId: row.id,
        parentId: row.parent_id ?? null,
        rootCommentId: rootId,
        threadId: thread.id,
        by: {
          name: plain(row.author_name || "Reader"),
          isAuthor: Boolean(isAuthor),
          trusted: Boolean(isTrusted),
        },
        quote: row.quote_exact ? plain(row.quote_exact) : null,
        body: plain(row.body || ""),
        mentions: mentionInfo.mentions,
        mentionedSiteAgent: mentionInfo.mentionedSiteAgent,
        mentionedUserAgents: mentionInfo.mentionedUserAgents,
        adminUrl: `${origin}/admin/fabric/?view=inbox&thread=${thread.id}`,
      },
      { fetchImpl },
    );
  });

  return { linked: true, threadId: thread.id, woke: true };
}

export async function readCommentThread(db, { threadId, commentId } = {}) {
  if (!db) return { ok: false, status: 503, error: "Database unavailable" };
  let thread = null;
  if (threadId && UUID_RE.test(threadId)) {
    thread = await db
      .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ?")
      .bind(threadId)
      .first();
  } else if (commentId && ANN_ID_RE.test(commentId)) {
    const root = await findRootAnnotation(db, commentId);
    if (root) {
      thread = await db
        .prepare("SELECT * FROM fabric_inbox_threads WHERE source_annotation_id = ?")
        .bind(root.id)
        .first();
    }
  } else {
    return { ok: false, status: 400, error: "Provide a valid threadId or commentId" };
  }
  if (!thread) return { ok: false, status: 404, error: "Comment thread not found" };

  const messagesRes = await db
    .prepare(
      `SELECT id, thread_id, role, body, annotation_id, created_at
       FROM fabric_inbox_messages
       WHERE thread_id = ?
       ORDER BY id ASC`,
    )
    .bind(thread.id)
    .all();

  let comments = [];
  if (thread.source_annotation_id && thread.source_post) {
    const treeRes = await db
      .prepare(
        `WITH RECURSIVE tree(id, parent_id, post, type, quote_exact, body, author_name, reader, status, created_at, depth) AS (
           SELECT id, parent_id, post, type, quote_exact, body, author_name, reader, status, created_at, 0
           FROM annotations WHERE id = ?1 AND post = ?2
           UNION ALL
           SELECT a.id, a.parent_id, a.post, a.type, a.quote_exact, a.body, a.author_name, a.reader, a.status, a.created_at, tree.depth + 1
           FROM annotations a JOIN tree ON a.parent_id = tree.id
           WHERE a.post = ?2 AND tree.depth < 20
         )
         SELECT id, parent_id, post, type, quote_exact, body, author_name, reader, status, created_at
         FROM tree
         ORDER BY created_at ASC`,
      )
      .bind(thread.source_annotation_id, thread.source_post)
      .all();
    comments = (treeRes?.results ?? []).map((c) => ({
      id: c.id,
      parentId: c.parent_id ?? null,
      post: c.post,
      type: c.type,
      quote: c.quote_exact ? plain(c.quote_exact) : null,
      body: plain(c.body || ""),
      authorName: plain(c.author_name || "Reader"),
      isAgent: c.reader === AGENT_READER_ID,
      status: c.status,
      createdAt: c.created_at,
    }));
  }

  return {
    ok: true,
    thread: {
      id: thread.id,
      sourceType: thread.source_type || "inbox",
      sourcePost: thread.source_post || null,
      sourceAnnotationId: thread.source_annotation_id || null,
      agentStopped: Boolean(thread.agent_stopped),
      updatedAt: thread.updated_at,
    },
    comments,
    messages: (messagesRes?.results ?? []).map((m) => ({
      id: m.id,
      role: m.role,
      body: plain(m.body || ""),
      annotationId: m.annotation_id ?? null,
      createdAt: m.created_at,
    })),
  };
}

async function resolvePublicReplyParentId(db, thread, preferredParentId) {
  if (!thread.source_annotation_id || !thread.source_post) return null;
  const root = await db
    .prepare("SELECT id, type FROM annotations WHERE id = ? AND post = ?")
    .bind(thread.source_annotation_id, thread.source_post)
    .first();
  // Notes do not support nested parent_id replies in reader/state.js; reply as a top-level comment.
  if (!root || root.type !== "comment") return null;

  if (preferredParentId && ANN_ID_RE.test(preferredParentId)) {
    const candidate = await db
      .prepare("SELECT id, type FROM annotations WHERE id = ? AND post = ?")
      .bind(preferredParentId, thread.source_post)
      .first();
    if (candidate?.type === "comment") return candidate.id;
  }

  const latestLinked = await db
    .prepare(
      `SELECT m.annotation_id
       FROM fabric_inbox_messages m
       JOIN annotations a ON a.id = m.annotation_id
       WHERE m.thread_id = ? AND m.annotation_id IS NOT NULL AND a.type = 'comment' AND a.post = ?
       ORDER BY m.id DESC
       LIMIT 1`,
    )
    .bind(thread.id, thread.source_post)
    .first();
  return latestLinked?.annotation_id || root.id;
}

export async function replyToCommentThread({
  db,
  actor,
  threadId,
  parentCommentId = null,
  body,
  visibility = "inbox_only",
  role = "agent",
  readerId = AGENT_READER_ID,
  authorLabel = "Paul's Agent",
}) {
  if (!db) return { ok: false, status: 503, error: "Database unavailable" };
  if (!UUID_RE.test(threadId || "")) {
    return { ok: false, status: 400, error: "Invalid threadId" };
  }
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return { ok: false, status: 400, error: "Write a reply first." };
  if (text.length > MAX_REPLY_CHARS) {
    return { ok: false, status: 400, error: `Reply exceeds ${MAX_REPLY_CHARS} characters.` };
  }
  if (visibility !== "public" && visibility !== "inbox_only") {
    return { ok: false, status: 400, error: 'visibility must be "public" or "inbox_only".' };
  }

  const thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ?")
    .bind(threadId)
    .first();
  if (!thread) return { ok: false, status: 404, error: "Thread not found" };
  if (thread.source_type !== "comment" || !thread.source_post) {
    return { ok: false, status: 400, error: "This thread is not linked to an essay comment." };
  }

  const now = Date.now();
  if (visibility === "inbox_only") {
    const ins = await db
      .prepare(
        `INSERT INTO fabric_inbox_messages (thread_id, role, body, annotation_id, created_at)
         VALUES (?, ?, ?, NULL, ?)`,
      )
      .bind(threadId, role, text, now)
      .run();
    await db.batch([
      db
        .prepare("UPDATE fabric_inbox_threads SET updated_at = ? WHERE id = ?")
        .bind(now, threadId),
      adminActionStmt(db, {
        actor,
        action: "fabric_comment_draft",
        subject: `fabric_inbox:${threadId}`,
        before: null,
        after: { role, length: text.length },
        now,
      }),
    ]);
    return {
      ok: true,
      threadId,
      visibility: "inbox_only",
      messageId: ins?.meta?.last_row_id ?? null,
    };
  }

  const targetParentId = await resolvePublicReplyParentId(db, thread, parentCommentId);
  const newAnnotationId = randomId();
  const cols = [
    "id", "post", "reader", "type", "quote_exact", "quote_prefix", "quote_suffix",
    "body", "author_name", "user_id", "status", "screen", "ip_hash", "created_at",
    "moderated_at", "moderated_by",
  ];
  const vals = [
    newAnnotationId, thread.source_post, readerId, "comment", null, null, null,
    text, authorLabel, null, "approved", "safe", null, now,
    now, actor,
  ];
  if (targetParentId) {
    cols.push("parent_id");
    vals.push(targetParentId);
  }

  await db.batch([
    db
      .prepare(
        `INSERT INTO annotations (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
      )
      .bind(...vals),
    db
      .prepare(
        `INSERT INTO fabric_inbox_messages (thread_id, role, body, annotation_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(threadId, role, text, newAnnotationId, now),
    db
      .prepare("UPDATE fabric_inbox_threads SET updated_at = ? WHERE id = ?")
      .bind(now, threadId),
    adminActionStmt(db, {
      actor,
      action: "fabric_comment_reply_public",
      subject: `annotation:${newAnnotationId}`,
      before: null,
      after: { threadId, post: thread.source_post, parentId: targetParentId, role },
      now,
    }),
  ]);

  return {
    ok: true,
    threadId,
    visibility: "public",
    annotationId: newAnnotationId,
    parentId: targetParentId,
  };
}

export async function publishInboxMessageToEssay({ db, actor, threadId, messageId }) {
  if (!db) return { ok: false, status: 503, error: "Database unavailable" };
  if (!UUID_RE.test(threadId || "") || !Number.isInteger(messageId) || messageId <= 0) {
    return { ok: false, status: 400, error: "Invalid threadId or messageId" };
  }
  const thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ?")
    .bind(threadId)
    .first();
  if (!thread || thread.source_type !== "comment" || !thread.source_post) {
    return { ok: false, status: 404, error: "Linked comment thread not found" };
  }
  const msg = await db
    .prepare("SELECT * FROM fabric_inbox_messages WHERE id = ? AND thread_id = ?")
    .bind(messageId, threadId)
    .first();
  if (!msg) return { ok: false, status: 404, error: "Message not found" };
  if (msg.annotation_id) {
    return { ok: false, status: 409, error: "Message is already published on the essay" };
  }

  const isOwnerMsg = msg.role === "owner";
  const readerId = isOwnerMsg ? OWNER_READER_ID : AGENT_READER_ID;
  const authorLabel = isOwnerMsg ? "Paul Kinlan" : "Paul's Agent";
  const targetParentId = await resolvePublicReplyParentId(db, thread, null);
  const newAnnotationId = randomId();
  const now = Date.now();

  const cols = [
    "id", "post", "reader", "type", "quote_exact", "quote_prefix", "quote_suffix",
    "body", "author_name", "user_id", "status", "screen", "ip_hash", "created_at",
    "moderated_at", "moderated_by",
  ];
  const vals = [
    newAnnotationId, thread.source_post, readerId, "comment", null, null, null,
    msg.body, authorLabel, null, "approved", "safe", null, now,
    now, actor,
  ];
  if (targetParentId) {
    cols.push("parent_id");
    vals.push(targetParentId);
  }

  // The first statement claims the message; the others are one transaction with
  // it. When two publishes race, the second changes nothing and `claimed` is 0.
  const claimedByUs = "EXISTS (SELECT 1 FROM fabric_inbox_messages WHERE id = ? AND annotation_id = ?)";
  const [claimed] = await db.batch([
    db
      .prepare("UPDATE fabric_inbox_messages SET annotation_id = ? WHERE id = ? AND annotation_id IS NULL")
      .bind(newAnnotationId, messageId),
    db
      .prepare(
        `INSERT INTO annotations (${cols.join(", ")})
         SELECT ${cols.map(() => "?").join(", ")} WHERE ${claimedByUs}`,
      )
      .bind(...vals, messageId, newAnnotationId),
    db
      .prepare("UPDATE fabric_inbox_threads SET updated_at = ? WHERE id = ?")
      .bind(now, threadId),
    adminActionStmt(db, {
      actor,
      action: "fabric_comment_publish_draft",
      subject: `annotation:${newAnnotationId}`,
      before: { messageId },
      after: { threadId, post: thread.source_post, parentId: targetParentId },
      now,
      onlyIf: { sql: claimedByUs, params: [messageId, newAnnotationId] },
    }),
  ]);
  if (!(claimed?.meta?.changes ?? claimed?.changes ?? 0)) {
    return { ok: false, status: 409, error: "Message is already published on the essay" };
  }

  return { ok: true, threadId, messageId, annotationId: newAnnotationId };
}

export async function setThreadAgentStopped({
  db,
  env,
  origin,
  actor,
  threadId,
  stopped,
  waitUntil,
  fetchImpl = fetch,
}) {
  if (!db) return { ok: false, status: 503, error: "Database unavailable" };
  if (!UUID_RE.test(threadId || "")) {
    return { ok: false, status: 400, error: "Invalid threadId" };
  }
  const thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ?")
    .bind(threadId)
    .first();
  if (!thread) return { ok: false, status: 404, error: "Thread not found" };

  const flag = stopped ? 1 : 0;
  const now = Date.now();
  await db.batch([
    db
      .prepare("UPDATE fabric_inbox_threads SET agent_stopped = ?, updated_at = ? WHERE id = ?")
      .bind(flag, now, threadId),
    adminActionStmt(db, {
      actor,
      action: stopped ? "fabric_thread_stop_agent" : "fabric_thread_resume_agent",
      subject: `fabric_inbox:${threadId}`,
      before: { agent_stopped: Boolean(thread.agent_stopped) },
      after: { agent_stopped: Boolean(flag) },
      now,
    }),
  ]);

  if (stopped) {
    await runAfterResponse(waitUntil, async () => {
      await forwardToAgentWebhook(
        env,
        {
          type: "comment_event",
          event: "stopped",
          site: `${origin}/`,
          threadId,
          post: thread.source_post || null,
          rootCommentId: thread.source_annotation_id || null,
          stopped: true,
        },
        { fetchImpl },
      );
    });
  }

  return { ok: true, threadId, agentStopped: Boolean(flag) };
}
