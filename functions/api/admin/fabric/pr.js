// POST /api/admin/fabric/pr  { id, action: "merged" | "closed" | "open" | "github_pr" }
// Updates status or optionally opens a real GitHub PR when GITHUB_PR_TOKEN is set.

import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { openGithubPr } from "../../../_lib/fabric/github.js";
import { loadManifest, loadSourceText } from "../../../_lib/fabric/source.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

const VALID_ACTIONS = new Set(["merged", "closed", "open", "github_pr"]);

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const id = Number.parseInt(body?.id, 10);
  const action = String(body?.action || "");
  if (!Number.isFinite(id) || id <= 0 || !VALID_ACTIONS.has(action)) {
    return json({ error: "Provide a valid pull request `id` and `action`" }, 400);
  }

  const pr = await db
    .prepare("SELECT * FROM fabric_pull_requests WHERE id = ?")
    .bind(id)
    .first();
  if (!pr) return json({ error: "Pull request not found" }, 404);

  const now = Date.now();
  if (action === "github_pr") {
    const origin = new URL(request.url).origin;
    const manifest = await loadManifest(env, origin);
    if (!manifest) {
      return json({ error: "Fabric manifest unavailable" }, 503);
    }
    const result = await openGithubPr(
      env,
      pr,
      manifest,
      (repoPath) => loadSourceText(env, origin, manifest, repoPath),
    );
    if (!result.ok) {
      return json({ error: result.error }, result.status || 502);
    }
    await db.batch([
      db
        .prepare(
          `UPDATE fabric_pull_requests
           SET github_pr_url = ?, github_branch = ?, updated_at = ?, reviewed_by = ?, reviewed_at = ?
           WHERE id = ?`,
        )
        .bind(result.url, result.branch, now, who.email, now, id),
      adminActionStmt(db, {
        actor: who.email,
        action: "fabric_pr_github",
        subject: `fabric_pr:${id}`,
        before: { github_pr_url: pr.github_pr_url },
        after: { github_pr_url: result.url, branch: result.branch },
        now,
      }),
    ]);
    return json({ ok: true, id, githubPrUrl: result.url, branch: result.branch });
  }

  await db.batch([
    db
      .prepare(
        `UPDATE fabric_pull_requests
         SET status = ?, updated_at = ?, reviewed_by = ?, reviewed_at = ?
         WHERE id = ?`,
      )
      .bind(action, now, who.email, now, id),
    adminActionStmt(db, {
      actor: who.email,
      action: `fabric_pr_${action}`,
      subject: `fabric_pr:${id}`,
      before: { status: pr.status },
      after: { status: action },
      now,
    }),
  ]);
  return json({ ok: true, id, status: action });
}
