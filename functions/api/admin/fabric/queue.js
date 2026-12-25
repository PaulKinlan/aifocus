// GET /api/admin/fabric/queue
// Lists Fabric pull requests and inbox threads for review in /admin/#fabric.

import { verifyAccess } from "../../../_lib/access.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  try {
    const [prCountsRes, pullsRes, threadsRes] = await db.batch([
      db.prepare("SELECT status, COUNT(*) AS n FROM fabric_pull_requests GROUP BY status"),
      db.prepare(
        `SELECT id, code, scope, base_version, note, changes_json, patch_text, status,
                github_pr_url, github_branch, screen, author_name, created_at, updated_at,
                reviewed_by, reviewed_at
         FROM fabric_pull_requests
         ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, id DESC
         LIMIT 50`,
      ),
      db.prepare(
        `SELECT id, scope, reply_to_webhook, reply_to_verified, created_at, updated_at
         FROM fabric_inbox_threads
         ORDER BY updated_at DESC
         LIMIT 50`,
      ),
    ]);

    const threads = threadsRes?.results ?? [];
    let messagesByThread = new Map();
    if (threads.length > 0) {
      const ids = threads.map((t) => t.id);
      const placeholders = ids.map(() => "?").join(",");
      const msgRes = await db
        .prepare(
          `SELECT id, thread_id, role, body, created_at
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

    return json({
      moderator: who.email,
      githubConfigured: Boolean(env?.GITHUB_PR_TOKEN),
      counts: {
        open: counts.open ?? 0,
        merged: counts.merged ?? 0,
        closed: counts.closed ?? 0,
        threads: threads.length,
      },
      pulls: pullsRes?.results ?? [],
      threads: threads.map((t) => ({
        ...t,
        messages: messagesByThread.get(t.id) ?? [],
      })),
    });
  } catch (err) {
    console.error("fabric admin queue error:", err?.message ?? err);
    return json(
      { error: "Fabric tables unavailable. Apply D1 migration 0018_fabric.sql." },
      503,
    );
  }
}
