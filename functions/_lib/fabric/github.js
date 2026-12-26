// Optional GitHub PR creation helper for approved Fabric pull requests.
// Requires env.GITHUB_PR_TOKEN (fine-grained PAT or installation token with
// contents:write and pull_requests:write on the target repo).

import { firstLineTitle } from "./security.js";
import { applyChanges, isSafeGithubPrPath } from "./source.js";

const DEFAULT_REPO = "PaulKinlan/aifocus";

async function ghFetch(repo, token, path, { method = "GET", body, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "aifocus-fabric/1.0",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.message || `GitHub API HTTP ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data;
}

export async function openGithubPr(
  env,
  pr,
  manifest,
  loadFile,
  { fetchImpl = fetch } = {},
) {
  const token = env?.GITHUB_PR_TOKEN;
  if (!token) {
    return {
      ok: false,
      status: 501,
      error: "GITHUB_PR_TOKEN is not configured on this Pages project. Download the .patch file instead.",
    };
  }
  const repo = typeof env?.GITHUB_REPO === "string" && /^[^/\s]+\/[^/\s]+$/.test(env.GITHUB_REPO)
    ? env.GITHUB_REPO
    : DEFAULT_REPO;

  let changes;
  try {
    changes = JSON.parse(pr.changes_json || "[]");
  } catch {
    return { ok: false, status: 400, error: "Invalid changes_json on pull request" };
  }
  if (!Array.isArray(changes) || changes.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "This pull request contains no file changes to open on GitHub",
    };
  }

  for (const edit of changes) {
    if (!isSafeGithubPrPath(edit?.path)) {
      return {
        ok: false,
        status: 403,
        error: `Path cannot be pushed via automated GitHub PR; download the .patch file instead: ${String(edit?.path)}`,
      };
    }
  }

  let applied;
  try {
    applied = await applyChanges(changes, loadFile, manifest);
  } catch (err) {
    return {
      ok: false,
      status: err.status || 422,
      error: err.message || "Changes could not be applied cleanly to the current manifest",
    };
  }
  if (applied.touched.length === 0) {
    return { ok: false, status: 400, error: "Changes produce no diff against the base version" };
  }

  // `applied` holds whole files built from the deployed source. Commit them on top of the
  // deployed commit, not the tip of main: otherwise, when main is ahead of the deployment,
  // the new tree would silently revert newer edits to the same files. GitHub then merges
  // against main and reports any conflict.
  const baseSha = typeof manifest?.commit === "string" ? manifest.commit : "";
  if (!/^[0-9a-f]{40}$/.test(baseSha)) {
    return {
      ok: false,
      status: 503,
      error: "The deployed manifest does not record its commit. Download the .patch file instead.",
    };
  }

  const shortRand = crypto.randomUUID().slice(0, 8);
  const branch = `fabric/pr-${pr.id}-${shortRand}`;
  const title = `fabric: ${firstLineTitle(pr.note, 72)} (#${pr.id})`;

  try {
    const commitData = await ghFetch(repo, token, `/git/commits/${baseSha}`, { fetchImpl });
    const baseTreeSha = commitData?.tree?.sha;
    if (!baseTreeSha) throw new Error("Could not resolve base tree SHA");

    const tree = applied.touched.map((entry) =>
      entry.after === null
        ? { path: entry.path, mode: "100644", type: "blob", sha: null }
        : { path: entry.path, mode: "100644", type: "blob", content: entry.after },
    );

    const newTree = await ghFetch(repo, token, "/git/trees", {
      method: "POST",
      body: { base_tree: baseTreeSha, tree },
      fetchImpl,
    });

    const newCommit = await ghFetch(repo, token, "/git/commits", {
      method: "POST",
      body: {
        message: title,
        tree: newTree.sha,
        parents: [baseSha],
      },
      fetchImpl,
    });

    await ghFetch(repo, token, "/git/refs", {
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha: newCommit.sha },
      fetchImpl,
    });

    const prBody = [
      pr.note || "",
      "",
      "---",
      `Submitted via Fabric pull request #${pr.id} (scope \`${pr.scope}\`, base \`${pr.base_version}\`).`,
    ].join("\n");

    const created = await ghFetch(repo, token, "/pulls", {
      method: "POST",
      body: {
        title,
        head: branch,
        base: "main",
        body: prBody,
      },
      fetchImpl,
    });

    return { ok: true, url: created.html_url, branch };
  } catch (err) {
    return {
      ok: false,
      status: err.status || 502,
      error: err.message || "GitHub PR creation failed",
    };
  }
}
