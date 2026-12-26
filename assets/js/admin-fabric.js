// /admin/#fabric panel: review Fabric pull requests, download .patch files,
// optionally open GitHub PRs, and reply to Fabric inbox threads.

import { safeHref, safePostPath } from "./safe-href.js";

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k === "className") node.className = v;
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === "rel") node.setAttribute("rel", String(v));
    else if (k === "target") node.setAttribute("target", String(v));
    else if (k === "download") node.setAttribute("download", String(v));
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k === "rows") node.rows = Number(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
};

export function mountFabricAdmin({ container, statusEl, countEl }) {
  const api = async (path, options = {}) => {
    const res = await fetch(path, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      credentials: "same-origin",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(body?.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  };

  const renderPull = (pr, githubConfigured) => {
    const scopePrefix = pr.scope && pr.scope !== "/" ? pr.scope : "";
    const statusPath = safePostPath(`${scopePrefix}/_fabric/pull-requests/status/${pr.code}`);
    const patchPath = safePostPath(`/api/admin/fabric/patch?id=${encodeURIComponent(String(pr.id))}`);
    const ghUrl = safeHref(pr.github_pr_url);

    const meta = el(
      "p",
      { className: "mod-meta" },
      el("span", { text: `#${pr.id}` }),
      el("span", { className: "bsky-badge", text: pr.status }),
      el("span", { text: `scope ${pr.scope || "/"}` }),
      el("span", { text: `base ${pr.base_version}` }),
      el("time", { text: new Date(pr.created_at).toLocaleString() }),
    );
    if (pr.author_name) meta.append(el("span", { text: `From (unverified): ${pr.author_name}` }));
    if (pr.has_reply_to) meta.append(el("span", { className: "bsky-badge", text: "Webhook verified" }));
    if (pr.listed) meta.append(el("span", { className: "bsky-badge", text: "public" }));
    if (pr.screen && pr.screen !== "safe") {
      meta.append(el("span", { className: "mod-flag", text: `Screen: ${pr.screen}` }));
    }

    const patchPreview = pr.patch_preview ?? pr.patch_text ?? "";
    const hasChanges = Boolean(
      pr.has_changes || (pr.changes_json && pr.changes_json !== "[]"),
    );

    const actions = el("div", { className: "mod-actions" });
    if (statusPath) {
      const statusLink = el("a", { text: "Status page", rel: "noreferrer" });
      statusLink.href = safePostPath(statusPath);
      actions.append(statusLink);
    }
    if (patchPath && (patchPreview || hasChanges)) {
      const patchLink = el("a", { text: "Download .patch", download: `fabric-pr-${pr.id}.patch` });
      patchLink.href = safePostPath(patchPath);
      actions.append(patchLink);
      actions.append(
        el("button", {
          type: "button",
          text: "Copy git apply",
          onClick: async (ev) => {
            const btn = ev.currentTarget;
            await navigator.clipboard
              .writeText(`git apply ~/Downloads/fabric-pr-${pr.id}.patch`)
              .catch(() => {});
            btn.textContent = "Copied";
          },
        }),
      );
    }
    if (ghUrl) {
      const ghLink = el("a", { text: "GitHub PR", rel: "noopener noreferrer", target: "_blank" });
      ghLink.href = safeHref(ghUrl);
      actions.append(ghLink);
    } else if (hasChanges) {
      const ghBtn = el("button", {
        type: "button",
        text: githubConfigured ? "Open GitHub PR" : "Open GitHub PR (set GITHUB_PR_TOKEN)",
        disabled: !githubConfigured,
        onClick: async () => {
          statusEl.textContent = `Opening GitHub PR for Fabric #${pr.id}...`;
          try {
            const out = await api("/api/admin/fabric/pr", {
              method: "POST",
              body: JSON.stringify({ id: pr.id, action: "github_pr" }),
            });
            statusEl.textContent = `Opened GitHub PR: ${out.githubPrUrl}`;
            await load();
          } catch (err) {
            statusEl.textContent = `Could not open GitHub PR: ${err.message}`;
          }
        },
      });
      actions.append(ghBtn);
    }

    const answerBox = el("textarea", {
      className: "bsky-textarea",
      rows: 2,
      placeholder: "Answer to the sender (optional). Shown on the status page.",
      "aria-label": `Answer to the sender of pull request #${pr.id}`,
    });
    const transition = async (action) => {
      try {
        const out = await api("/api/admin/fabric/pr", {
          method: "POST",
          body: JSON.stringify({ id: pr.id, action, answer: answerBox.value }),
        });
        await load();
        if (out.webhookDelivered) {
          statusEl.textContent = `Pull request #${pr.id} updated, and the sender's webhook was told.`;
        } else if (pr.has_reply_to && out.status && out.status !== "open") {
          statusEl.textContent = `Pull request #${pr.id} updated, but the sender's webhook could not be reached.`;
        }
      } catch (err) {
        statusEl.textContent = `Could not update PR #${pr.id}: ${err.message}`;
      }
    };

    if (pr.status === "open") {
      actions.append(
        el("button", { type: "button", text: "Mark merged", onClick: () => transition("merged") }),
        el("button", {
          type: "button",
          text: "Accepted another way",
          onClick: () => transition("accepted"),
        }),
        el("button", { type: "button", text: "Close", onClick: () => transition("closed") }),
      );
    } else {
      actions.append(
        el("button", { type: "button", text: "Reopen", onClick: () => transition("open") }),
      );
    }
    actions.append(
      el("button", {
        type: "button",
        text: pr.listed ? "Make private" : "Make public",
        onClick: () => transition(pr.listed ? "unlist" : "list"),
      }),
    );

    const item = el(
      "li",
      { className: "mod-item" },
      meta,
      el("p", { text: pr.note || "(no note)" }),
      patchPreview
        ? el(
            "details",
            { className: "bsky-details" },
            el("summary", { text: "Diff" }),
            el("pre", {
              className: "bsky-pre",
              text: pr.patch_truncated
                ? `${patchPreview}\n... (preview truncated; download .patch for full diff)`
                : patchPreview,
            }),
          )
        : null,
      pr.answer ? el("p", { text: `Your answer: ${pr.answer}` }) : null,
      pr.status === "open" ? el("div", { className: "bsky-col" }, answerBox) : null,
      actions,
    );
    return item;
  };

  const renderThread = (thread) => {
    const scopePrefix = thread.scope && thread.scope !== "/" ? thread.scope : "";
    const meta = el(
      "p",
      { className: "mod-meta" },
      el("span", { text: `scope ${thread.scope || "/"}` }),
      el("time", { text: new Date(thread.updated_at).toLocaleString() }),
      thread.reply_to_webhook
        ? el("span", {
            className: "bsky-badge",
            text: thread.reply_to_verified ? "Webhook verified" : "Webhook unverified",
          })
        : null,
    );
    const threadLink = safePostPath(`${scopePrefix}/_fabric/inbox/${thread.id}`);
    if (threadLink) {
      const a = el("a", { text: "Thread JSON/text", rel: "noreferrer" });
      a.href = safePostPath(threadLink);
      meta.append(a);
    }

    const msgsEl = el("div");
    for (const m of thread.messages || []) {
      const role = m.role === "owner" ? "Paul" : m.role === "agent" ? "Agent" : "Visitor";
      msgsEl.append(
        el(
          "div",
          { className: "bsky-thread-item" },
          el("strong", { text: `${role} · ${new Date(m.created_at).toLocaleString()}` }),
          el("p", { text: m.body }),
        ),
      );
    }

    const replyBox = el("textarea", {
      className: "bsky-textarea",
      rows: 3,
      placeholder: "Write a reply...",
    });
    const sendBtn = el("button", { type: "button", text: "Send reply" });
    sendBtn.addEventListener("click", async () => {
      const body = replyBox.value.trim();
      if (!body) return;
      sendBtn.disabled = true;
      try {
        const out = await api("/api/admin/fabric/reply", {
          method: "POST",
          body: JSON.stringify({ threadId: thread.id, body }),
        });
        statusEl.textContent = out.webhookDelivered
          ? "Reply saved and delivered to verified webhook."
          : "Reply saved.";
        await load();
      } catch (err) {
        statusEl.textContent = `Reply failed: ${err.message}`;
      } finally {
        sendBtn.disabled = false;
      }
    });

    return el(
      "li",
      { className: "mod-item" },
      meta,
      msgsEl,
      el("div", { className: "bsky-col" }, replyBox, el("div", { className: "mod-actions" }, sendBtn)),
    );
  };

  const load = async () => {
    const data = await api("/api/admin/fabric/queue");
    if (countEl) {
      const openCount = data.counts?.open ?? 0;
      countEl.textContent = openCount ? `(${openCount})` : "";
    }
    const prSection = el(
      "section",
      { className: "bsky-section" },
      el("h2", { text: `Fabric pull requests (${data.pulls.length})` }),
      data.pulls.length
        ? el("ol", { className: "mod-list" }, ...data.pulls.map((pr) => renderPull(pr, data.githubConfigured)))
        : el("p", { className: "bsky-note", text: "No Fabric pull requests yet." }),
    );
    const inboxSection = el(
      "section",
      { className: "bsky-section" },
      el("h2", { text: `Fabric inbox threads (${data.threads.length})` }),
      data.threads.length
        ? el("ol", { className: "mod-list" }, ...data.threads.map(renderThread))
        : el("p", { className: "bsky-note", text: "No Fabric inbox messages yet." }),
    );
    container.replaceChildren(prSection, inboxSection);
    statusEl.textContent = `Signed in as ${data.moderator}. ${data.counts?.open ?? 0} open Fabric PR(s).`;
  };

  return { load };
}
