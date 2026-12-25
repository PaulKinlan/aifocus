// Grounded Fabric inbox endpoint (POST/GET <scope>/_fabric/inbox[/:id]).
// Supports Reply-To webhook verification with strict SSRF protection,
// D1 persistence, atomic per-IP rate limiting, and ETag/304 thread polling.

import { askArchive } from "../ai-search.js";
import { applySecurityHeaders } from "../headers.js";
import { sendModeratorEmail } from "../notify.js";
import { hashIp, json, UNKNOWN_IP_BUCKET } from "../reader.js";
import { forwardToAgentWebhook } from "./admin.js";
import {
  isPublicWebhookUrl,
  prefersJson,
  reserveFabricSlot,
  UUID_RE,
} from "./security.js";
import { scopePrefix } from "./source.js";

const INBOX_PER_HOUR = 20;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_DAILY_EMAILS = 10;

export const FABRIC_INBOX_SYSTEM_PROMPT = [
  "You answer questions and feedback sent to the Fabric inbox of aifoc.us by Paul Kinlan.",
  "Use only the retrieved excerpts and site facts provided in the prompt.",
  "If the excerpts do not cover a detail, state that clearly rather than inventing it.",
  "Use plain, direct, technically precise language. Do not anthropomorphize AI systems.",
  "Reply in plain text, in at most three short paragraphs.",
].join(" ");

export function parseReplyTo(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*Reply-To:\s*(\S+)\s*$/i.exec(line);
    if (match) return match[1].trim();
  }
  return null;
}

export async function verifyWebhookChallenge(
  webhookUrl,
  fromOrigin,
  { fetchImpl = fetch, timeoutMs = 5000 } = {},
) {
  if (!isPublicWebhookUrl(webhookUrl)) {
    return { verified: false, reason: "rejected_url" };
  }
  const challenge = crypto.randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        type: "challenge",
        from: `${fromOrigin}/`,
        challenge,
      }),
    });
    if (!res.ok) return { verified: false, reason: `http_${res.status}` };
    const data = await res.json().catch(() => null);
    if (data && data.challenge === challenge) {
      return { verified: true, reason: "ok" };
    }
    return { verified: false, reason: "challenge_mismatch" };
  } catch {
    return { verified: false, reason: "request_failed" };
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedText(request, maxBytes) {
  const cl = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) return null;
  return new TextDecoder().decode(buf);
}

async function generateGroundedReply(env, scope, manifest, history, message) {
  const toolCount = manifest?.tools?.length ?? 0;
  const datasets = Object.keys(manifest?.datasets || {}).join(", ") || "none";
  const siteSummary = [
    `Site: aifoc.us (scope: ${scope})`,
    `Version: ${manifest?.version || "unknown"}`,
    `Standalone HTML tools in static/: ${toolCount}`,
    `Datasets exposed at /_fabric/data/live: ${datasets}`,
  ].join("\n");

  const historyText = history
    .slice(-6)
    .map((m) => `${m.role === "visitor" ? "Visitor" : "Reply"}: ${m.body}`)
    .join("\n\n");

  const prompt = historyText
    ? `${siteSummary}\n\nPrevious conversation:\n${historyText}\n\nNew message:\n${message}`
    : `${siteSummary}\n\nMessage:\n${message}`;

  // Prefer AI Search retrieval when configured.
  if (env?.AI_SEARCH || env?.AI?.autorag || env?.AI_SEARCH_PUBLIC_URL) {
    try {
      const result = await askArchive(env, prompt, FABRIC_INBOX_SYSTEM_PROMPT, 6);
      if (result?.answer?.trim()) return result.answer.trim();
    } catch (err) {
      console.warn("fabric inbox ai-search failed:", err?.message ?? err);
    }
  }

  // Fallback to Workers AI chat model if available.
  if (env?.AI && typeof env.AI.run === "function") {
    try {
      const out = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [
          { role: "system", content: FABRIC_INBOX_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
      });
      const text = typeof out?.response === "string" ? out.response.trim() : "";
      if (text) return text;
    } catch (err) {
      console.warn("fabric inbox workers-ai failed:", err?.message ?? err);
    }
  }

  return "Received. Your message has been stored for Paul to review in /admin/#fabric. AI search retrieval is unavailable right now, so no automated answer was generated.";
}

export async function handleInboxPost({
  request,
  env,
  scope,
  manifest,
  threadId = null,
  fetchImpl = fetch,
}) {
  const url = new URL(request.url);
  const origin = url.origin;
  const prefix = scopePrefix(scope);
  const db = env?.READER_DB;
  if (!db) {
    return json({ error: "Fabric inbox storage is unavailable" }, 503);
  }

  const raw = await readBoundedText(request, MAX_BODY_BYTES);
  if (raw === null) {
    return json({ error: "Message exceeds the 32 KB limit" }, 413);
  }
  const message = raw.trim();
  if (!message) {
    return json({ error: "Send a non-empty plain-text message" }, 400);
  }

  if (threadId !== null && !UUID_RE.test(threadId)) {
    return json({ error: "No such conversation" }, 404);
  }

  let ipHash = UNKNOWN_IP_BUCKET;
  try {
    ipHash = (await hashIp(db, request.headers.get("CF-Connecting-IP"))) ?? UNKNOWN_IP_BUCKET;
  } catch {
    return json({ error: "Fabric inbox storage is unavailable" }, 503);
  }

  const slot = await reserveFabricSlot(db, "inbox", ipHash, INBOX_PER_HOUR, 3600_000);
  if (!slot.ok) {
    return json(
      {
        error:
          slot.reason === "limited"
            ? "Too many inbox messages in the last hour. Try again later."
            : "Fabric inbox is temporarily unavailable",
      },
      slot.reason === "limited" ? 429 : 503,
    );
  }

  const now = Date.now();
  let id = threadId;
  let existingThread = null;
  let history = [];

  if (id) {
    existingThread = await db
      .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ? AND scope = ?")
      .bind(id, scope)
      .first();
    if (!existingThread) return json({ error: "No such conversation" }, 404);
    const msgs = await db
      .prepare("SELECT id, role, body, created_at FROM fabric_inbox_messages WHERE thread_id = ? ORDER BY id ASC")
      .bind(id)
      .all();
    history = msgs?.results ?? [];
  } else {
    id = crypto.randomUUID();
  }

  let webhookNote = "";
  let replyToWebhook = existingThread?.reply_to_webhook ?? null;
  let replyToVerified = existingThread?.reply_to_verified ?? 0;

  const candidateWebhook = parseReplyTo(message);
  if (candidateWebhook && !replyToWebhook) {
    if (!isPublicWebhookUrl(candidateWebhook)) {
      webhookNote =
        "\n\nNote: Reply-To webhook was rejected. Only public https:// URLs on port 443 are allowed.";
    } else {
      replyToWebhook = candidateWebhook;
      const check = await verifyWebhookChallenge(candidateWebhook, origin, { fetchImpl });
      replyToVerified = check.verified ? 1 : 0;
      webhookNote = check.verified
        ? "\n\nWebhook verified."
        : `\n\nNote: Reply-To webhook did not complete the challenge (${check.reason}).`;
    }
  }

  const reply = await generateGroundedReply(env, scope, manifest, history, message);

  if (!existingThread) {
    await db
      .prepare(
        `INSERT INTO fabric_inbox_threads (id, scope, reply_to_webhook, reply_to_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, scope, replyToWebhook, replyToVerified, now, now)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE fabric_inbox_threads SET reply_to_webhook = ?, reply_to_verified = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(replyToWebhook, replyToVerified, now, id)
      .run();
  }

  await db.batch([
    db
      .prepare("INSERT INTO fabric_inbox_messages (thread_id, role, body, created_at) VALUES (?, 'visitor', ?, ?)")
      .bind(id, message, now),
    db
      .prepare("INSERT INTO fabric_inbox_messages (thread_id, role, body, created_at) VALUES (?, 'agent', ?, ?)")
      .bind(id, reply, now),
  ]);

  const lastRow = await db
    .prepare("SELECT MAX(id) AS last_id FROM fabric_inbox_messages WHERE thread_id = ?")
    .bind(id)
    .first();
  const etag = `W/"${id}-${lastRow?.last_id ?? 0}"`;
  const location = `${prefix}/_fabric/inbox/${id}`;

  // Forward to the owner's configured agent relay webhook (new threads and follow-ups).
  await forwardToAgentWebhook(
    env,
    {
      type: "fabric_inbox",
      site: `${origin}/`,
      scope,
      threadId: id,
      isFollowUp: Boolean(existingThread),
      threadUrl: `${origin}${location}`,
      message,
      agentReply: reply,
      replyToVerified: Boolean(replyToVerified),
      adminUrl: `${origin}/admin/#fabric`,
    },
    { fetchImpl },
  );

  // Notify moderator on new threads, capped at 10 per day.
  if (!existingThread) {
    try {
      const countRow = await db
        .prepare("SELECT COUNT(*) AS n FROM fabric_inbox_threads WHERE created_at > ?")
        .bind(now - 86_400_000)
        .first();
      if ((countRow?.n ?? 0) <= MAX_DAILY_EMAILS) {
        const excerpt = message.length > 1200 ? `${message.slice(0, 1200)}…` : message;
        await sendModeratorEmail(env, {
          subject: `[aifoc.us] New Fabric inbox message (${scope})`,
          text: [
            `New Fabric inbox message on scope ${scope}`,
            "",
            excerpt,
            "",
            `Review and reply: ${origin}/admin/#fabric`,
            `Thread: ${origin}${location}`,
          ].join("\n"),
        });
      }
    } catch (err) {
      console.error("fabric inbox email failed:", err?.message ?? err);
    }
  }

  return applySecurityHeaders(
    new Response(`${reply}${webhookNote}\n`, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        Location: location,
        ETag: etag,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
      },
    }),
  );
}

export async function handleInboxGet({ request, env, scope, threadId }) {
  if (!UUID_RE.test(threadId || "")) {
    return json({ error: "No such conversation" }, 404);
  }
  const db = env?.READER_DB;
  if (!db) {
    return json({ error: "Fabric inbox storage is unavailable" }, 503);
  }

  const thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ? AND scope = ?")
    .bind(threadId, scope)
    .first();
  if (!thread) return json({ error: "No such conversation" }, 404);

  const msgs = await db
    .prepare("SELECT id, role, body, created_at FROM fabric_inbox_messages WHERE thread_id = ? ORDER BY id ASC")
    .bind(threadId)
    .all();
  const messages = msgs?.results ?? [];
  const lastId = messages.at(-1)?.id ?? 0;
  const etag = `W/"${threadId}-${lastId}"`;

  const commonHeaders = {
    ETag: etag,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    Vary: "Accept",
  };

  if (request.headers.get("If-None-Match") === etag) {
    return applySecurityHeaders(
      new Response(null, { status: 304, headers: commonHeaders }),
    );
  }

  if (prefersJson(request)) {
    return json(
      {
        id: thread.id,
        scope: thread.scope,
        webhookVerified: Boolean(thread.reply_to_verified),
        messages: messages.map((m) => ({
          id: m.id,
          role: m.role,
          body: m.body,
          createdAt: m.created_at,
        })),
      },
      200,
      commonHeaders,
    );
  }

  const transcript = messages
    .map((m) => {
      const label =
        m.role === "owner" ? "Paul" : m.role === "agent" ? "Agent" : "Visitor";
      return `[${label}]\n${m.body}`;
    })
    .join("\n\n---\n\n");

  return applySecurityHeaders(
    new Response(`${transcript}\n`, {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": "text/plain; charset=utf-8",
      },
    }),
  );
}
