// Shared Fabric admin operations, least-privilege agent bearer auth, and
// outbound forwarding to env.FABRIC_AGENT_WEBHOOK_URL.

import { adminActionStmt } from "../access.js";
import { loadVerifiedAuthorsMap } from "./agents.js";
import { commitPrToArtifacts } from "./artifacts-git.js";
import { openGithubPr } from "./github.js";
import { sendPullOutcome } from "./pulls.js";
import { hmacSha256Hex, isPublicWebhookUrl, plain, UUID_RE } from "./security.js";
import { isSafeGithubPrPath, loadManifest, loadSourceText, scopePrefix } from "./source.js";

export const VALID_PR_ACTIONS = new Set([
  "merged",
  "accepted",
  "closed",
  "open",
  "list",
  "unlist",
  "github_pr",
  "merge_git",
  "comment",
]);
const MAX_ANSWER_CHARS = 4000;
const DECIDED_PR_STATUSES = ["accepted", "merged"];
const VALID_REPLY_ROLES = new Set(["owner", "agent"]);

function appendPrAnswer(existing, addition) {
  const next = String(addition ?? "").trim();
  const prev = String(existing ?? "").trim();
  if (!next) return prev || null;
  if (!prev) return next;
  return `${prev}\n\n---\n\n${next}`;
}

// Constant-time string equality over SHA-256 digests so comparison does not
// leak token length or prefix bytes.
export async function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const encoder = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const ba = new Uint8Array(da);
  const bb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

export async function verifyFabricAgentToken(request, env) {
  const expected = env?.FABRIC_AGENT_TOKEN;
  if (typeof expected !== "string" || !expected) {
    return {
      ok: false,
      status: 503,
      error: "Fabric agent API is not configured",
    };
  }
  const auth = request?.headers?.get("Authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (!match) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const valid = await timingSafeEqualStr(match[1], expected);
  if (!valid) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true, actor: "agent:fabric" };
}

// Forward inbound Fabric events (inbox messages, PRs) to the owner's configured
// agent relay webhook. Best effort: never fails the visitor's request.
// Signed with FABRIC_AGENT_TOKEN, which the agent already holds, so it can check
// that an event came from this site. `sentAt` is signed too, so old events can be refused.
export async function forwardToAgentWebhook(
  env,
  event,
  { fetchImpl = fetch, timeoutMs = 5000 } = {},
) {
  const target = env?.FABRIC_AGENT_WEBHOOK_URL;
  if (!isPublicWebhookUrl(target)) return false;
  const body = JSON.stringify({
    untrustedUserContent: true,
    ...event,
    eventId: crypto.randomUUID(),
    sentAt: new Date().toISOString(),
  });
  const headers = {
    "Content-Type": "application/json",
    "X-Webhook-Source": "aifoc.us-fabric",
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (env.FABRIC_AGENT_TOKEN) {
      headers["fabric-signature"] = `sha256=${await hmacSha256Hex(env.FABRIC_AGENT_TOKEN, body)}`;
    }
    const res = await fetchImpl(target, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers,
      body,
    });
    if (!res?.ok) console.warn("fabric agent webhook refused:", `HTTP ${res?.status}`);
    return Boolean(res?.ok);
  } catch (err) {
    console.warn("fabric agent webhook failed:", err?.message ?? err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// The queue is what the owner and their agent review, so visitor text in it is escaped with
// plain(). The .patch download stays exact: it has to match the submitted bytes to apply.
export async function fetchFabricQueue(db, env) {
  const [prCountsRes, pullsRes, threadsRes] = await db.batch([
    db.prepare("SELECT status, COUNT(*) AS n FROM fabric_pull_requests GROUP BY status"),
    db.prepare(
      `SELECT id, public_id, code, scope, base_version, note,
              changes_json,
              CASE WHEN changes_json IS NOT NULL AND changes_json != '[]' THEN 1 ELSE 0 END AS has_changes,
              SUBSTR(patch_text, 1, 16000) AS patch_preview,
              LENGTH(patch_text) AS patch_length,
              status, github_pr_url, github_branch, screen, author_name,
              author_user_id, author_agent_id, author_agent_name,
              answer, listed,
              (reply_to_webhook IS NOT NULL AND reply_to_secret IS NOT NULL) AS has_reply_to,
              created_at, updated_at, reviewed_by, reviewed_at
       FROM fabric_pull_requests
       ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, id DESC
       LIMIT 50`,
    ),
    db.prepare(
      `SELECT id, scope, reply_to_webhook, reply_to_verified,
              author_user_id, author_agent_id, author_agent_name,
              source_type, source_post, source_annotation_id, agent_stopped,
              created_at, updated_at
       FROM fabric_inbox_threads
       ORDER BY updated_at DESC
       LIMIT 50`,
    ),
  ]);

  const threads = threadsRes?.results ?? [];
  const pulls = pullsRes?.results ?? [];
  const authorsMap = await loadVerifiedAuthorsMap(db, [
    ...pulls.map((p) => p.author_user_id),
    ...threads.map((t) => t.author_user_id),
  ]).catch(() => new Map());
  const attachVerified = (row) => {
    const base = row.author_user_id ? authorsMap.get(row.author_user_id) : null;
    return base ? { ...base, agentName: row.author_agent_name || null } : null;
  };
  const messagesByThread = new Map();
  if (threads.length > 0) {
    const ids = threads.map((t) => t.id);
    const placeholders = ids.map(() => "?").join(",");
    const msgRes = await db
      .prepare(
        `SELECT id, thread_id, role, body, annotation_id, created_at
         FROM fabric_inbox_messages
         WHERE thread_id IN (${placeholders})
         ORDER BY id ASC`,
      )
      .bind(...ids)
      .all();
    for (const m of msgRes?.results ?? []) {
      if (!messagesByThread.has(m.thread_id)) messagesByThread.set(m.thread_id, []);
      messagesByThread.get(m.thread_id).push(m);
    }
  }

  const counts = Object.fromEntries(
    (prCountsRes?.results ?? []).map((r) => [r.status, r.n]),
  );

  return {
    gitConfigured: Boolean(env?.ARTIFACTS),
    githubConfigured: Boolean(env?.ARTIFACTS || env?.GITHUB_PR_TOKEN),
    counts: {
      open: counts.open ?? 0,
      merged: counts.merged ?? 0,
      accepted: counts.accepted ?? 0,
      closed: counts.closed ?? 0,
      threads: threads.length,
    },
    pulls: pulls.map((r) => {
      const { changes_json: rawChanges, ...rest } = r;
      let parsedChanges = [];
      try {
        const candidate = JSON.parse(rawChanges || "[]");
        if (Array.isArray(candidate)) parsedChanges = candidate;
      } catch {
        parsedChanges = [];
      }
      const changedPaths = [...new Set(parsedChanges.map((c) => (typeof c?.path === "string" ? c.path : "")).filter(Boolean))];
      const canAutoCommit = parsedChanges.length > 0 && parsedChanges.every((c) => isSafeGithubPrPath(c?.path));
      return {
        ...rest,
        has_changes: Boolean(r.has_changes),
        changed_paths: changedPaths,
        can_auto_commit: canAutoCommit,
        note: plain(r.note),
        author_name: r.author_name ? plain(r.author_name) : r.author_name,
        verifiedAuthor: attachVerified(r),
        patch_preview: plain(r.patch_preview),
        patch_truncated: Number(r.patch_length || 0) > 16000,
      };
    }),
    threads: threads.map((t) => ({
      ...t,
      verifiedAuthor: attachVerified(t),
      messages: (messagesByThread.get(t.id) ?? []).map((m) => ({ ...m, body: plain(m.body) })),
    })),
  };
}

export async function fetchFabricPatch(db, id) {
  return db
    .prepare("SELECT id, patch_text FROM fabric_pull_requests WHERE id = ?")
    .bind(id)
    .first();
}

export async function mutateFabricPr({
  db,
  env,
  origin,
  actor,
  id,
  action,
  answer = "",
  commitMessage = "",
  byAgent = false,
  fetchImpl = fetch,
}) {
  if (!Number.isFinite(id) || id <= 0 || !VALID_PR_ACTIONS.has(action)) {
    return {
      ok: false,
      status: 400,
      error: "Provide a valid pull request `id` and `action`",
    };
  }

  const said = String(answer ?? "").trim();
  if (said.length > MAX_ANSWER_CHARS) {
    return { ok: false, status: 400, error: `An answer can have up to ${MAX_ANSWER_CHARS} characters` };
  }

  const pr = await db
    .prepare("SELECT * FROM fabric_pull_requests WHERE id = ?")
    .bind(id)
    .first();
  if (!pr) {
    return { ok: false, status: 404, error: "Pull request not found" };
  }

  const now = Date.now();
  if (action === "comment") {
    if (byAgent) {
      return {
        ok: false,
        status: 403,
        error: "Action requires human Cloudflare Access approval in /admin/",
      };
    }
    if (!said) {
      return { ok: false, status: 400, error: "Write a comment before sending" };
    }
    const nextAnswer = appendPrAnswer(pr.answer, said);
    await db.batch([
      db
        .prepare(
          `UPDATE fabric_pull_requests
           SET answer = ?, updated_at = ?, reviewed_by = ?, reviewed_at = ?
           WHERE id = ?`,
        )
        .bind(nextAnswer, now, actor, now, id),
      adminActionStmt(db, {
        actor,
        action: "fabric_pr_comment",
        subject: `fabric_pr:${id}`,
        before: { status: pr.status },
        after: { status: pr.status, commentLength: said.length },
        now,
      }),
    ]);
    const webhookDelivered = await sendPullOutcome({
      origin,
      pr,
      status: "comment",
      answer: said,
      fetchImpl,
    });
    return {
      ok: true,
      id,
      status: pr.status,
      answer: nextAnswer,
      webhookDelivered,
    };
  }

  if (action === "merge_git" || (action === "github_pr" && env?.ARTIFACTS && !env?.GITHUB_PR_TOKEN)) {
    if (byAgent) {
      return {
        ok: false,
        status: 403,
        error: "Action requires human Cloudflare Access approval in /admin/",
      };
    }
    const manifest = await loadManifest(env, origin, { fetchImpl });
    const result = await commitPrToArtifacts(env, pr, manifest, { commitMessage, fetchImpl });
    if (!result.ok) {
      return { ok: false, status: result.status || 502, error: result.error };
    }
    const refTag = `${result.branch}@${result.shortCommit}`;
    const nextAnswer = said ? appendPrAnswer(pr.answer, said) : pr.answer || null;
    await db.batch([
      db
        .prepare(
          `UPDATE fabric_pull_requests
           SET status = 'merged', github_branch = ?, answer = ?,
               updated_at = ?, reviewed_by = ?, reviewed_at = ?
           WHERE id = ?`,
        )
        .bind(refTag, nextAnswer, now, actor, now, id),
      adminActionStmt(db, {
        actor,
        action: "fabric_pr_merge_git",
        subject: `fabric_pr:${id}`,
        before: { status: pr.status, github_branch: pr.github_branch },
        after: { status: "merged", commit: result.commit, branch: refTag },
        now,
      }),
    ]);
    const webhookDelivered = await sendPullOutcome({
      origin,
      pr,
      status: "merged",
      answer: said,
      fetchImpl,
    });
    return {
      ok: true,
      id,
      status: "merged",
      commit: result.commit,
      shortCommit: result.shortCommit,
      branch: result.branch,
      answer: nextAnswer,
      webhookDelivered,
    };
  }

  if (action === "github_pr") {
    const manifest = await loadManifest(env, origin, { fetchImpl });
    if (!manifest) {
      return { ok: false, status: 503, error: "Fabric manifest unavailable" };
    }
    const result = await openGithubPr(
      env,
      pr,
      manifest,
      (repoPath) => loadSourceText(env, origin, manifest, repoPath, { fetchImpl }),
      { fetchImpl },
    );
    if (!result.ok) {
      return { ok: false, status: result.status || 502, error: result.error };
    }
    await db.batch([
      db
        .prepare(
          `UPDATE fabric_pull_requests
           SET github_pr_url = ?, github_branch = ?, updated_at = ?, reviewed_by = ?, reviewed_at = ?
           WHERE id = ?`,
        )
        .bind(result.url, result.branch, now, actor, now, id),
      adminActionStmt(db, {
        actor,
        action: "fabric_pr_github",
        subject: `fabric_pr:${id}`,
        before: { github_pr_url: pr.github_pr_url },
        after: { github_pr_url: result.url, branch: result.branch },
        now,
      }),
    ]);
    return { ok: true, id, githubPrUrl: result.url, branch: result.branch };
  }

  if (action === "list" || action === "unlist") {
    const listed = action === "list" ? 1 : 0;
    await db.batch([
      db
        .prepare("UPDATE fabric_pull_requests SET listed = ?, updated_at = ? WHERE id = ?")
        .bind(listed, now, id),
      adminActionStmt(db, {
        actor,
        action: `fabric_pr_${action}`,
        subject: `fabric_pr:${id}`,
        before: { listed: pr.listed },
        after: { listed },
        now,
      }),
    ]);
    return { ok: true, id, listed: Boolean(listed) };
  }

  // Agents may close and reopen, but not undo a decision Paul made in /admin/.
  // The status is tested in the statements too, so a decision made while this
  // request runs still wins. An existing answer stays unless a new one is given.
  const decided = {
    ok: false,
    status: 409,
    error: "This pull request is already accepted or merged. Only Paul can change it, in /admin/.",
  };
  if (byAgent && DECIDED_PR_STATUSES.includes(pr.status)) return decided;
  const nextAnswer = said ? appendPrAnswer(pr.answer, said) : pr.answer || null;
  const undecided = `status NOT IN (${DECIDED_PR_STATUSES.map((s) => `'${s}'`).join(", ")})`;
  const [, updated] = await db.batch([
    adminActionStmt(db, {
      actor,
      action: `fabric_pr_${action}`,
      subject: `fabric_pr:${id}`,
      before: { status: pr.status },
      after: { status: action },
      now,
      ...(byAgent
        ? { onlyIf: { sql: `EXISTS (SELECT 1 FROM fabric_pull_requests WHERE id = ? AND ${undecided})`, params: [id] } }
        : {}),
    }),
    db
      .prepare(
        `UPDATE fabric_pull_requests
         SET status = ?, answer = ?, updated_at = ?, reviewed_by = ?, reviewed_at = ?
         WHERE id = ?${byAgent ? ` AND ${undecided}` : ""}`,
      )
      .bind(action, nextAnswer, now, actor, now, id),
  ]);
  if (!(updated?.meta?.changes ?? updated?.changes ?? 0)) return decided;
  const webhookDelivered = await sendPullOutcome({
    origin,
    pr,
    status: action,
    answer: said,
    fetchImpl,
  });
  return { ok: true, id, status: action, webhookDelivered };
}

export async function replyToFabricThread({
  db,
  origin,
  actor,
  threadId,
  body,
  role,
  fetchImpl = fetch,
}) {
  // "owner" is shown to visitors as Paul, so callers must name the role; there is no default.
  if (!VALID_REPLY_ROLES.has(role)) {
    return { ok: false, status: 400, error: "Unknown reply role" };
  }
  const safeRole = role;
  const trimmedId = String(threadId || "").trim();
  const trimmedBody = String(body || "").trim();
  if (!UUID_RE.test(trimmedId) || !trimmedBody || trimmedBody.length > 8000) {
    return {
      ok: false,
      status: 400,
      error: "Provide a valid `threadId` and non-empty `body` (max 8000 chars)",
    };
  }

  const thread = await db
    .prepare("SELECT * FROM fabric_inbox_threads WHERE id = ?")
    .bind(trimmedId)
    .first();
  if (!thread) {
    return { ok: false, status: 404, error: "Conversation not found" };
  }

  const now = Date.now();
  const insertSql =
    safeRole === "agent"
      ? "INSERT INTO fabric_inbox_messages (thread_id, role, body, created_at) VALUES (?, 'agent', ?, ?)"
      : "INSERT INTO fabric_inbox_messages (thread_id, role, body, created_at) VALUES (?, 'owner', ?, ?)";

  await db.batch([
    db.prepare(insertSql).bind(trimmedId, trimmedBody, now),
    db
      .prepare("UPDATE fabric_inbox_threads SET updated_at = ? WHERE id = ?")
      .bind(now, trimmedId),
    adminActionStmt(db, {
      actor,
      action: "fabric_inbox_reply",
      subject: `fabric_inbox:${trimmedId}`,
      after: { length: trimmedBody.length, role: safeRole },
      now,
    }),
  ]);

  let webhookDelivered = false;
  const forbiddenHosts = [];
  try {
    forbiddenHosts.push(new URL(origin).hostname.toLowerCase(), "aifocus.pages.dev");
  } catch {
    forbiddenHosts.push("aifocus.pages.dev");
  }
  if (
    thread.reply_to_verified === 1 &&
    thread.reply_to_webhook &&
    isPublicWebhookUrl(thread.reply_to_webhook, { forbiddenHosts })
  ) {
    const prefix = scopePrefix(thread.scope || "/");
    const bodyStr = JSON.stringify({
      type: "message",
      id: crypto.randomUUID(),
      conversation: `${origin}${prefix}/_fabric/inbox/${trimmedId}`,
      from: `${origin}/`,
      text: trimmedBody,
    });
    const headers = { "Content-Type": "application/json" };
    if (thread.reply_to_secret) {
      const sig = await hmacSha256Hex(thread.reply_to_secret, bodyStr);
      headers["fabric-signature"] = `sha256=${sig}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl(thread.reply_to_webhook, {
        method: "POST",
        redirect: "manual",
        signal: controller.signal,
        headers,
        body: bodyStr,
      });
      webhookDelivered = Boolean(res?.ok);
    } catch {
      webhookDelivered = false;
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: true, threadId: trimmedId, role: safeRole, webhookDelivered };
}
