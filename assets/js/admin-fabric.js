// /admin/fabric/: 2-pane master-detail workspace for managing Fabric inbox
// threads and reviewing pull requests.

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
    else if (k === "ariaCurrent") node.setAttribute("aria-current", String(v));
    else if (k === "ariaPressed") node.setAttribute("aria-pressed", String(v));
    else if (k === "ariaLabel") node.setAttribute("aria-label", String(v));
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k === "rows") node.rows = Number(v);
    else if (k === "value") node.value = String(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
};

function verifiedAuthorBadge(va) {
  if (!va) return el("span", { className: "fab-tag", text: "Unverified" });
  const parts = [va.displayName];
  if (va.handle) parts.push(`@${va.handle}`);
  if (va.provider) parts.push(va.provider);
  const label = `${parts.join(" · ")}${va.agentName ? ` via ${va.agentName}` : ""}`;
  const href = safeHref(va.profileUrl);
  const chip = href
    ? el("a", { className: "fab-tag fab-tag-accent", rel: "noopener noreferrer", target: "_blank", text: `Verified: ${label}` })
    : el("span", { className: "fab-tag fab-tag-accent", text: `Verified: ${label}` });
  if (href) chip.href = safeHref(va.profileUrl);
  return chip;
}

function relativeTime(ts) {
  const diff = Math.max(0, Date.now() - Number(ts || 0));
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  return new Date(ts).toLocaleDateString();
}

function threadNeedsReply(thread) {
  const msgs = thread.messages || [];
  if (msgs.length === 0) return false;
  return msgs.at(-1).role !== "owner";
}

function latestVisitorSnippet(thread) {
  const msgs = thread.messages || [];
  const lastVisitor = [...msgs].reverse().find((m) => m.role === "visitor") || msgs.at(-1);
  return String(lastVisitor?.body || "(empty message)").trim().replace(/\s+/g, " ");
}

function parseUnifiedDiff(diffText) {
  const files = [];
  const lines = String(diffText || "").replace(/\r\n/g, "\n").split("\n");
  let current = null;
  const ensure = (path = "patch") => {
    if (!current) {
      current = { path, mode: "modify", added: 0, removed: 0, lines: [] };
      files.push(current);
    }
    return current;
  };
  for (const line of lines) {
    const gitHeader = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
    if (gitHeader) {
      current = { path: gitHeader[2], mode: "modify", added: 0, removed: 0, lines: [] };
      files.push(current);
      continue;
    }
    if (current && current.lines.length === 0 && line.startsWith("new file mode ")) {
      current.mode = "new";
      continue;
    }
    if (current && current.lines.length === 0 && line.startsWith("deleted file mode ")) {
      current.mode = "deleted";
      continue;
    }
    if (line.startsWith("--- ")) {
      const fromPath = line.slice(4).trim();
      if (!current || current.lines.length > 0) {
        current = {
          path: fromPath === "/dev/null" ? "" : fromPath.replace(/^a\//, ""),
          mode: fromPath === "/dev/null" ? "new" : "modify",
          added: 0,
          removed: 0,
          lines: [],
        };
        files.push(current);
      } else if (fromPath === "/dev/null") {
        current.mode = "new";
      }
      continue;
    }
    if (line.startsWith("+++ ")) {
      const toPath = line.slice(4).trim();
      const target = ensure();
      if (toPath === "/dev/null") {
        target.mode = "deleted";
      } else {
        target.path = toPath.replace(/^b\//, "");
      }
      continue;
    }
    if (/^(index |similarity index |rename from |rename to |old mode |new mode )/.test(line)) {
      continue;
    }
    if (line === "" && !current) continue;
    const target = ensure();
    target.lines.push(line);
    if (line.startsWith("+") && !line.startsWith("+++")) target.added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) target.removed += 1;
  }
  return files.filter((f) => f.lines.length > 0 || f.mode !== "modify");
}

function renderDiffView(diffText, pr, data) {
  const files = parseUnifiedDiff(diffText);
  const totalAdd = files.reduce((n, f) => n + f.added, 0);
  const totalDel = files.reduce((n, f) => n + f.removed, 0);
  const hasChanges = Boolean(pr?.has_changes);
  const commitTag = /^[^@]+@[0-9a-f]{7,40}$/i.test(String(pr?.github_branch || ""))
    ? String(pr.github_branch)
    : "";

  const readiness = commitTag
    ? el("span", { className: "fab-tag fab-tag-accent", text: `Committed ${commitTag}` })
    : hasChanges && data?.gitConfigured && pr?.can_auto_commit
      ? el("span", { className: "fab-tag fab-tag-accent", text: "Ready to commit to main" })
      : hasChanges && !pr?.can_auto_commit
        ? el("span", { className: "fab-tag fab-tag-warn", text: "Manual .patch only (protected path)" })
        : null;

  const fileEls = files.map((file) => {
    const isDraftPost = /^content\/posts\/[a-zA-Z0-9._-]+\.md$/.test(file.path) && file.mode !== "deleted";
    const draftHref = isDraftPost ? safePostPath(`/admin/drafts/?path=${encodeURIComponent(file.path)}`) : null;
    const editLink = draftHref
      ? el("a", {
          className: "fab-diff-file-link",
          text: "Edit in Drafts",
          onClick: (ev) => ev.stopPropagation(),
        })
      : null;
    if (editLink) editLink.href = safePostPath(`/admin/drafts/?path=${encodeURIComponent(file.path)}`);

    const summary = el(
      "summary",
      {},
      el("span", { className: "fab-diff-file-path", text: file.path || "(unknown file)" }),
      file.mode === "new" ? el("span", { className: "fab-tag fab-tag-accent", text: "new" }) : null,
      file.mode === "deleted" ? el("span", { className: "fab-tag fab-tag-warn", text: "deleted" }) : null,
      el("span", { className: "fab-diff-stat-add", text: `+${file.added}` }),
      el("span", { className: "fab-diff-stat-del", text: `−${file.removed}` }),
      editLink,
    );

    const box = el("div", { className: "fab-diff" });
    for (const line of file.lines) {
      const cls = line.startsWith("@@")
        ? "fab-diff-hunk"
        : line.startsWith("+")
          ? "fab-diff-add"
          : line.startsWith("-")
            ? "fab-diff-del"
            : "";
      box.append(el("div", { className: cls || undefined, text: line }));
    }

    const details = el("details", { className: "fab-diff-file" }, summary, box);
    details.open = true;
    return details;
  });

  const summaryBar = el(
    "div",
    { className: "fab-diff-summary" },
    el("span", {
      text: `${files.length} file${files.length === 1 ? "" : "s"} · +${totalAdd} / −${totalDel}`,
    }),
    readiness,
  );
  if (files.length > 1) {
    const toggleBtn = el("button", {
      type: "button",
      className: "fab-diff-toggle",
      text: "Collapse all",
      onClick: () => {
        const shouldOpen = fileEls.some((d) => !d.open);
        for (const d of fileEls) d.open = shouldOpen;
        toggleBtn.textContent = shouldOpen ? "Collapse all" : "Expand all";
      },
    });
    summaryBar.append(toggleBtn);
  }

  return el("div", { className: "fab-diff-group" }, summaryBar, ...fileEls);
}

export function mountFabricAdmin({ container, statusEl, countEl }) {
  const params = new URLSearchParams(location.search);
  let view = params.get("view") === "prs" || params.has("pr") ? "prs" : "inbox";
  let inboxFilter = "all";
  let prFilter = "open";
  let scopeFilter = "all";
  let searchQuery = "";
  let selectedThreadId = params.get("thread") || null;
  let selectedPrId = params.get("pr") ? Number(params.get("pr")) : null;
  let mobilePane = selectedThreadId || selectedPrId ? "detail" : "list";
  let data = { pulls: [], threads: [], counts: {}, githubConfigured: false, moderator: "" };
  let keyHandlerBound = false;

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

  const syncUrl = () => {
    const p = new URLSearchParams();
    p.set("view", view);
    if (view === "inbox" && selectedThreadId) p.set("thread", selectedThreadId);
    if (view === "prs" && selectedPrId) p.set("pr", String(selectedPrId));
    history.replaceState(null, "", `${location.pathname}?${p.toString()}`);
  };

  const filteredThreads = () => {
    const q = searchQuery.trim().toLowerCase();
    return (data.threads || []).filter((t) => {
      if (scopeFilter !== "all" && (t.scope || "/") !== scopeFilter) return false;
      if (inboxFilter === "needs" && !threadNeedsReply(t)) return false;
      if (inboxFilter === "comments" && t.source_type !== "comment") return false;
      if (inboxFilter === "webhook" && !t.reply_to_verified) return false;
      if (q) {
        const hay = [t.id, t.scope, t.source_post || "", ...(t.messages || []).map((m) => m.body)].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const filteredPulls = () => {
    const q = searchQuery.trim().toLowerCase();
    return (data.pulls || []).filter((pr) => {
      if (scopeFilter !== "all" && (pr.scope || "/") !== scopeFilter) return false;
      if (prFilter !== "all" && pr.status !== prFilter) return false;
      if (q) {
        const hay = [String(pr.id), pr.note, pr.author_name, pr.scope].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const updateHeaderCounts = () => {
    const openPrs = data.counts?.open ?? 0;
    const needsReply = (data.threads || []).filter(threadNeedsReply).length;
    if (countEl) {
      const total = openPrs + needsReply;
      countEl.textContent = total ? `(${total})` : "";
    }
    if (statusEl && data.moderator) {
      statusEl.textContent = `Signed in as ${data.moderator} · ${needsReply} awaiting reply · ${openPrs} open PR(s)`;
    }
  };

  const renderInboxDetail = (threads, feedbackEl) => {
    const active =
      threads.find((t) => t.id === selectedThreadId) ||
      (threads.length > 0 ? threads[0] : null);
    if (!active) {
      const noThreads = (data.threads || []).length === 0;
      return el(
        "section",
        { className: "fab-detail-pane" },
        el(
          "div",
          { className: "fab-empty-state" },
          el("strong", { text: noThreads ? "Your Fabric inbox is quiet" : "No threads match this filter" }),
          el(
            "p",
            {},
            noThreads ? "Messages sent to " : "Try clearing your search or switching scope.",
            noThreads ? el("code", { text: "POST /_fabric/inbox" }) : null,
            noThreads ? " appear here." : null,
          ),
        ),
      );
    }
    if (active.id !== selectedThreadId) {
      selectedThreadId = active.id;
      syncUrl();
    }

    const scopePrefix = active.scope && active.scope !== "/" ? active.scope : "";
    const isCommentThread = active.source_type === "comment" && Boolean(active.source_post);
    const essayPath = isCommentThread ? safePostPath(active.source_post) : null;
    const rawPath = !isCommentThread ? safePostPath(`${scopePrefix}/_fabric/inbox/${active.id}`) : null;

    const headMeta = el(
      "div",
      { className: "fab-detail-head-meta" },
      el("button", {
        type: "button",
        className: "fab-back",
        text: "Back",
        onClick: () => {
          mobilePane = "list";
          render();
        },
      }),
      el("strong", { text: isCommentThread ? `Comment on ${active.source_post}` : `Thread ${active.id.slice(0, 8)}` }),
      verifiedAuthorBadge(active.verifiedAuthor),
      active.verifiedAuthor?.trusted ? el("span", { className: "fab-tag fab-tag-accent", text: "trusted" }) : null,
      active.agent_stopped ? el("span", { className: "fab-tag fab-tag-warn", text: "Muted" }) : null,
      !isCommentThread ? el("span", { className: "fab-tag", text: active.scope || "/" }) : null,
      isCommentThread
        ? el("span", { className: "fab-tag fab-tag-accent", text: "Essay comment" })
        : active.reply_to_webhook
          ? el("span", {
              className: active.reply_to_verified ? "fab-tag fab-tag-accent" : "fab-tag fab-tag-warn",
              text: active.reply_to_verified ? "Signed webhook" : "Unverified webhook",
            })
          : el("span", { className: "fab-tag", text: "Poll only" }),
      el("span", { text: `${(active.messages || []).length} messages` }),
    );

    const headActions = el("div", { className: "mod-actions" });
    if (essayPath) {
      const a = el("a", { text: "Open essay", rel: "noreferrer" });
      a.href = safePostPath(essayPath);
      headActions.append(a);
    }
    if (isCommentThread) {
      const stopped = Boolean(active.agent_stopped);
      headActions.append(
        el("button", {
          type: "button",
          text: stopped ? "Resume agent" : "Stop agent",
          onClick: async () => {
            try {
              await api("/api/admin/fabric/comment", {
                method: "POST",
                body: JSON.stringify({ action: stopped ? "resume" : "stop", threadId: active.id }),
              });
              feedbackEl.textContent = stopped ? "Agent resumed on this thread." : "Agent muted on this thread.";
              await load({ preserveSelection: true });
            } catch (err) {
              feedbackEl.textContent = `Could not update agent state: ${err.message}`;
            }
          },
        }),
      );
    }
    if (rawPath) {
      const a = el("a", { text: "Raw thread", rel: "noreferrer" });
      a.href = safePostPath(rawPath);
      headActions.append(a);
    }

    const body = el("div", { className: "fab-detail-body" });
    for (const m of active.messages || []) {
      const roleLabel = m.role === "owner" ? "Paul" : m.role === "agent" ? "Agent" : "Visitor";
      const cls =
        m.role === "owner"
          ? "fab-msg fab-msg-owner"
          : m.role === "agent"
            ? "fab-msg fab-msg-agent"
            : "fab-msg";
      const headRight = el("div", { className: "fab-row-sub" });
      if (isCommentThread && m.annotation_id) {
        headRight.append(el("span", { className: "fab-tag", text: "Published" }));
      } else if (isCommentThread && m.role === "agent" && !m.annotation_id) {
        headRight.append(el("span", { className: "fab-tag fab-tag-accent", text: "Inbox draft" }));
        headRight.append(
          el("button", {
            type: "button",
            text: "Publish to essay",
            onClick: async (ev) => {
              const btn = ev.currentTarget;
              btn.disabled = true;
              try {
                await api("/api/admin/fabric/comment", {
                  method: "POST",
                  body: JSON.stringify({ action: "publish", threadId: active.id, messageId: m.id }),
                });
                feedbackEl.textContent = "Published agent reply to the essay.";
                await load({ preserveSelection: true });
              } catch (err) {
                btn.disabled = false;
                feedbackEl.textContent = `Publish failed: ${err.message}`;
              }
            },
          }),
        );
      }
      headRight.append(el("time", { text: new Date(m.created_at).toLocaleString() }));
      body.append(
        el(
          "article",
          { className: cls },
          el("div", { className: "fab-msg-head" }, el("strong", { text: roleLabel }), headRight),
          el("p", { className: "fab-msg-body", text: m.body }),
        ),
      );
    }

    const replyBox = el("textarea", {
      rows: 3,
      placeholder: isCommentThread
        ? "Write a private note to your agent or reply publicly on the essay… (Ctrl/Cmd+Enter sends to inbox)"
        : "Write a reply as Paul… (Ctrl/Cmd+Enter to send)",
      ariaLabel: `Reply to thread ${active.id}`,
    });
    const sendBtn = el("button", {
      type: "button",
      className: isCommentThread ? undefined : "fab-primary",
      text: isCommentThread ? "Send to inbox" : "Send reply",
    });

    const sendReply = async () => {
      const text = replyBox.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      feedbackEl.textContent = "Sending reply…";
      try {
        const out = await api("/api/admin/fabric/reply", {
          method: "POST",
          body: JSON.stringify({ threadId: active.id, body: text }),
        });
        feedbackEl.textContent = out.webhookDelivered
          ? "Reply saved and delivered to verified webhook."
          : "Reply saved.";
        replyBox.value = "";
        await load({ preserveSelection: true });
      } catch (err) {
        feedbackEl.textContent = `Reply failed: ${err.message}`;
      } finally {
        sendBtn.disabled = false;
      }
    };
    sendBtn.addEventListener("click", sendReply);

    let publicBtn = null;
    if (isCommentThread) {
      publicBtn = el("button", {
        type: "button",
        className: "fab-primary",
        text: "Reply on essay",
      });
      publicBtn.addEventListener("click", async () => {
        const text = replyBox.value.trim();
        if (!text) return;
        publicBtn.disabled = true;
        feedbackEl.textContent = "Publishing reply to essay…";
        try {
          await api("/api/admin/fabric/comment", {
            method: "POST",
            body: JSON.stringify({ action: "reply_public", threadId: active.id, body: text }),
          });
          feedbackEl.textContent = "Reply published on the essay and mirrored in the inbox.";
          replyBox.value = "";
          await load({ preserveSelection: true });
        } catch (err) {
          feedbackEl.textContent = `Public reply failed: ${err.message}`;
        } finally {
          publicBtn.disabled = false;
        }
      });
    }

    replyBox.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
        ev.preventDefault();
        sendReply();
      }
    });

    const composerActions = el("div", { className: "mod-actions" }, sendBtn, publicBtn);
    const composer = el(
      "div",
      { className: "fab-composer" },
      replyBox,
      el(
        "div",
        { className: "fab-composer-foot" },
        el("span", {
          className: "fab-composer-hint",
          text: isCommentThread
            ? "Send to inbox stays private; Reply on essay posts publicly."
            : active.reply_to_verified
              ? "Delivers a signed fabric-signature webhook to the sender."
              : "Saved to the thread for the sender to poll via ETag.",
        }),
        composerActions,
      ),
    );

    const pane = el(
      "section",
      { className: "fab-detail-pane" },
      el("div", { className: "fab-detail-head" }, headMeta, headActions),
      body,
      composer,
    );
    queueMicrotask(() => {
      body.scrollTop = body.scrollHeight;
    });
    return pane;
  };

  const renderPullDetail = (pulls, feedbackEl) => {
    const active =
      pulls.find((p) => p.id === selectedPrId) ||
      (pulls.length > 0 ? pulls[0] : null);
    if (!active) {
      const noPulls = (data.pulls || []).length === 0;
      return el(
        "section",
        { className: "fab-detail-pane" },
        el(
          "div",
          { className: "fab-empty-state" },
          el("strong", { text: noPulls ? "No pull requests yet" : "No pull requests match this filter" }),
          el(
            "p",
            {},
            noPulls ? "Submissions to " : "Try switching the status filter or clearing your search.",
            noPulls ? el("code", { text: "POST /_fabric/pull-requests" }) : null,
            noPulls ? " appear here." : null,
          ),
        ),
      );
    }
    if (active.id !== selectedPrId) {
      selectedPrId = active.id;
      syncUrl();
    }

    const scopePrefix = active.scope && active.scope !== "/" ? active.scope : "";
    const statusPath = safePostPath(`${scopePrefix}/_fabric/pull-requests/status/${active.code}`);
    const patchPath = safePostPath(`/api/admin/fabric/patch?id=${encodeURIComponent(String(active.id))}`);
    const ghUrl = safeHref(active.github_pr_url);
    const patchPreview = active.patch_preview ?? active.patch_text ?? "";
    const hasChanges = Boolean(active.has_changes);
    const commitRefTag = /^[^@]+@[0-9a-f]{7,40}$/i.test(String(active.github_branch || ""))
      ? String(active.github_branch)
      : "";
    const canCommitToMain = Boolean(
      active.status === "open" && hasChanges && data.gitConfigured && active.can_auto_commit,
    );

    const headMeta = el(
      "div",
      { className: "fab-detail-head-meta" },
      el("button", {
        type: "button",
        className: "fab-back",
        text: "Back",
        onClick: () => {
          mobilePane = "list";
          render();
        },
      }),
      el("strong", { text: `PR #${active.id}` }),
      el("span", { className: "fab-tag fab-tag-accent", text: active.status }),
      el("span", { className: "fab-tag", text: active.scope || "/" }),
      el("span", { text: `base ${active.base_version}` }),
      verifiedAuthorBadge(active.verifiedAuthor),
      active.verifiedAuthor?.trusted ? el("span", { className: "fab-tag fab-tag-accent", text: "trusted" }) : null,
      !active.verifiedAuthor && active.author_name ? el("span", { text: `From (unverified): ${active.author_name}` }) : null,
      active.listed ? el("span", { className: "fab-tag", text: "public" }) : null,
      active.screen && active.screen !== "safe"
        ? el("span", { className: "fab-tag fab-tag-warn", text: `Screen: ${active.screen}` })
        : null,
    );

    const headActions = el("div", { className: "mod-actions" });
    if (statusPath) {
      const a = el("a", { text: "Status page", rel: "noreferrer" });
      a.href = safePostPath(statusPath);
      headActions.append(a);
    }
    if (patchPath && (patchPreview || hasChanges)) {
      const patchLink = el("a", { text: "Download .patch", download: `fabric-pr-${active.id}.patch` });
      patchLink.href = safePostPath(patchPath);
      headActions.append(patchLink);
      headActions.append(
        el("button", {
          type: "button",
          text: "Copy git apply",
          onClick: async (ev) => {
            const btn = ev.currentTarget;
            await navigator.clipboard
              .writeText(`git apply ~/Downloads/fabric-pr-${active.id}.patch`)
              .catch(() => {});
            btn.textContent = "Copied";
            setTimeout(() => {
              btn.textContent = "Copy git apply";
            }, 1500);
          },
        }),
      );
    }
    if (ghUrl) {
      const ghLink = el("a", { text: "GitHub PR", rel: "noopener noreferrer", target: "_blank" });
      ghLink.href = safeHref(ghUrl);
      headActions.append(ghLink);
    } else if (commitRefTag) {
      headActions.append(el("span", { className: "fab-tag fab-tag-accent", text: commitRefTag }));
    } else if (hasChanges && !data.gitConfigured && data.githubConfigured) {
      headActions.append(
        el("button", {
          type: "button",
          text: "Open GitHub PR",
          onClick: async () => {
            feedbackEl.textContent = `Opening GitHub PR for Fabric #${active.id}…`;
            try {
              const out = await api("/api/admin/fabric/pr", {
                method: "POST",
                body: JSON.stringify({ id: active.id, action: "github_pr" }),
              });
              feedbackEl.textContent = `Opened GitHub PR: ${out.githubPrUrl}`;
              await load({ preserveSelection: true });
            } catch (err) {
              feedbackEl.textContent = `Could not open GitHub PR: ${err.message}`;
            }
          },
        }),
      );
    }

    const reviewComments = String(active.answer || "")
      .split(/\n\n---\n\n/)
      .map((part) => part.trim())
      .filter(Boolean);
    const commentBubbles = reviewComments.map((comment) =>
      el(
        "article",
        { className: "fab-msg fab-msg-owner" },
        el(
          "div",
          { className: "fab-msg-head" },
          el("strong", { text: "You" }),
          el("span", { text: "Review note" }),
        ),
        el("p", { className: "fab-msg-body", text: comment }),
      ),
    );

    const body = el(
      "div",
      { className: "fab-detail-body" },
      el("p", { className: "fab-note", text: active.note || "(no note)" }),
      ...commentBubbles,
      patchPreview
        ? renderDiffView(
            active.patch_truncated
              ? `${patchPreview}\n... (preview truncated; download .patch for full diff)`
              : patchPreview,
            active,
            data,
          )
        : el("p", { className: "fab-composer-hint", text: "Note-only pull request (no file changes)." }),
    );

    const answerBox = el("textarea", {
      rows: 2,
      placeholder: "Write a review comment, request changes, or add a merge note…",
      ariaLabel: `Review comment for pull request #${active.id}`,
    });

    const deliveryHint = el("p", {
      className: "fab-composer-hint",
      text: active.has_reply_to
        ? "Reply-To webhook verified — comments and merge outcomes are sent back automatically and shown on the status page."
        : "No Reply-To webhook — comments and outcomes are shown on the PR status page.",
    });

    let busy = false;
    const syncCommentBtn = () => {
      sendCommentBtn.disabled = busy || !answerBox.value.trim();
    };

    const sendComment = async () => {
      const text = answerBox.value.trim();
      if (!text || busy) return;
      busy = true;
      syncCommentBtn();
      feedbackEl.textContent = `Sending comment on PR #${active.id}…`;
      try {
        const out = await api("/api/admin/fabric/pr", {
          method: "POST",
          body: JSON.stringify({ id: active.id, action: "comment", answer: text }),
        });
        answerBox.value = "";
        feedbackEl.textContent = out.webhookDelivered
          ? `Comment sent on PR #${active.id} and Reply-To webhook notified.`
          : `Comment saved on PR #${active.id} (visible on status page).`;
        await load({ preserveSelection: true });
      } catch (err) {
        feedbackEl.textContent = `Could not send comment on PR #${active.id}: ${err.message}`;
        busy = false;
        syncCommentBtn();
      }
    };

    const sendCommentBtn = el("button", {
      type: "button",
      text: "Send comment",
      disabled: true,
      onClick: () => sendComment(),
    });

    answerBox.addEventListener("input", syncCommentBtn);
    answerBox.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter" && answerBox.value.trim()) {
        ev.preventDefault();
        sendComment();
      }
    });

    const openCommitDialog = () => {
      const firstLine = String(active.note || "update")
        .split(/\r?\n/)[0]
        .trim()
        .slice(0, 72);
      const defaultMsg = `fabric: ${firstLine || "update"} (#${active.id})`;
      const noteText = answerBox.value.trim();
      const inputId = `fab-commit-msg-${active.id}`;
      const titleId = `fab-commit-title-${active.id}`;

      const commitInput = el("input", {
        type: "text",
        id: inputId,
        className: "fab-commit-input",
        value: defaultMsg,
      });
      commitInput.autofocus = true;

      const fileList = Array.isArray(active.changed_paths) && active.changed_paths.length > 0
        ? el(
            "ul",
            { className: "fab-commit-files" },
            ...active.changed_paths.map((p) => el("li", { text: p })),
          )
        : null;

      const webhookSummary = noteText
        ? active.has_reply_to
          ? "Your note will be saved on the status page and delivered to the sender's Reply-To webhook."
          : "Your note will be saved on the PR status page."
        : active.has_reply_to
          ? "The merge outcome will be sent to the sender's Reply-To webhook."
          : "The PR status page will be updated to merged.";

      const dialog = el(
        "dialog",
        { className: "draft-dialog fab-commit-dialog", "aria-labelledby": titleId },
        el("h1", { id: titleId, text: `Commit PR #${active.id} to main` }),
        el("p", { text: webhookSummary }),
        fileList,
        el(
          "form",
          { method: "dialog", className: "fab-commit-form" },
          el(
            "label",
            { className: "fab-commit-field", for: inputId },
            el("span", { text: "Commit message" }),
            commitInput,
          ),
          el(
            "div",
            { className: "draft-dialog-actions" },
            el("button", { type: "submit", value: "cancel", text: "Cancel" }),
            el("button", { type: "submit", value: "commit", className: "fab-primary", text: "Commit to main" }),
          ),
        ),
      );

      dialog.addEventListener("close", async () => {
        const choice = dialog.returnValue;
        dialog.returnValue = "";
        const commitMessage = commitInput.value.trim();
        dialog.remove();
        if (choice !== "commit") return;
        feedbackEl.textContent = `Committing PR #${active.id} to main…`;
        try {
          const out = await api("/api/admin/fabric/pr", {
            method: "POST",
            body: JSON.stringify({
              id: active.id,
              action: "merge_git",
              answer: answerBox.value,
              commitMessage,
            }),
          });
          answerBox.value = "";
          const suffix = out.webhookDelivered ? " and sender webhook notified." : " — rebuild started.";
          feedbackEl.textContent = `Merged ${out.shortCommit} to ${out.branch || "main"}${suffix}`;
          await load({ preserveSelection: true });
        } catch (err) {
          feedbackEl.textContent = `Could not merge to Git: ${err.message}`;
        }
      });

      document.body.append(dialog);
      dialog.showModal();
    };

    const transition = async (action) => {
      try {
        const out = await api("/api/admin/fabric/pr", {
          method: "POST",
          body: JSON.stringify({ id: active.id, action, answer: answerBox.value }),
        });
        if (answerBox.value.trim()) answerBox.value = "";
        feedbackEl.textContent = out.webhookDelivered
          ? `PR #${active.id} updated and sender webhook notified.`
          : `PR #${active.id} updated.`;
        await load({ preserveSelection: true });
      } catch (err) {
        feedbackEl.textContent = `Could not update PR #${active.id}: ${err.message}`;
      }
    };

    const actionButtons = el("div", { className: "mod-actions" });
    if (canCommitToMain) {
      actionButtons.append(
        el("button", {
          type: "button",
          className: "fab-primary",
          text: "Commit & merge to main",
          onClick: openCommitDialog,
        }),
      );
    }
    actionButtons.append(sendCommentBtn);
    if (active.status === "open") {
      actionButtons.append(
        el("button", {
          type: "button",
          className: canCommitToMain ? undefined : "fab-primary",
          text: canCommitToMain ? "Mark merged (no commit)" : "Mark merged",
          onClick: () => transition("merged"),
        }),
        el("button", { type: "button", text: "Accepted another way", onClick: () => transition("accepted") }),
        el("button", { type: "button", text: "Close", onClick: () => transition("closed") }),
      );
    } else {
      actionButtons.append(
        el("button", { type: "button", text: "Reopen", onClick: () => transition("open") }),
      );
    }
    actionButtons.append(
      el("button", {
        type: "button",
        text: active.listed ? "Make private" : "Make public",
        onClick: () => transition(active.listed ? "unlist" : "list"),
      }),
    );

    const composer = el(
      "div",
      { className: "fab-composer" },
      answerBox,
      deliveryHint,
      el("div", { className: "fab-composer-foot" }, actionButtons),
    );

    return el(
      "section",
      { className: "fab-detail-pane" },
      el("div", { className: "fab-detail-head" }, headMeta, headActions),
      body,
      composer,
    );
  };

  const render = () => {
    updateHeaderCounts();
    const threads = filteredThreads();
    const pulls = filteredPulls();
    const needsReplyCount = (data.threads || []).filter(threadNeedsReply).length;
    const openPrCount = data.counts?.open ?? 0;

    const feedbackEl = el("p", { className: "fab-feedback", role: "status" });

    const seg = el(
      "div",
      { className: "fab-seg", role: "group", ariaLabel: "Fabric view" },
      el("button", {
        type: "button",
        ariaPressed: view === "inbox" ? "true" : "false",
        text: `Inbox (${needsReplyCount})`,
        onClick: () => {
          view = "inbox";
          mobilePane = "list";
          syncUrl();
          render();
        },
      }),
      el("button", {
        type: "button",
        ariaPressed: view === "prs" ? "true" : "false",
        text: `Pull Requests (${openPrCount})`,
        onClick: () => {
          view = "prs";
          mobilePane = "list";
          syncUrl();
          render();
        },
      }),
    );

    const filterGroup = el("div", { className: "fab-seg", role: "group", ariaLabel: "Filter items" });
    const filterItems =
      view === "inbox"
        ? [
            ["needs", "Needs"],
            ["comments", "Comments"],
            ["all", "All"],
            ["webhook", "Webhook"],
          ]
        : [
            ["open", "Open"],
            ["merged", "Merged"],
            ["closed", "Closed"],
            ["all", "All"],
          ];
    for (const [id, label] of filterItems) {
      filterGroup.append(
        el("button", {
          type: "button",
          ariaPressed: (view === "inbox" ? inboxFilter : prFilter) === id ? "true" : "false",
          text: label,
          onClick: () => {
            if (view === "inbox") inboxFilter = id;
            else prFilter = id;
            render();
          },
        }),
      );
    }

    const scopeSelect = el(
      "select",
      { className: "fab-select", ariaLabel: "Filter by scope" },
      el("option", { value: "all", text: "All scopes" }),
      el("option", { value: "/", text: "/" }),
      el("option", { value: "/stats", text: "/stats" }),
      el("option", { value: "/browser-changes", text: "/browser-changes" }),
    );
    scopeSelect.value = scopeFilter;
    scopeSelect.addEventListener("change", () => {
      scopeFilter = scopeSelect.value;
      render();
    });

    const searchInput = el("input", {
      type: "search",
      className: "fab-search",
      placeholder: view === "inbox" ? "Search threads…" : "Search PRs…",
      ariaLabel: view === "inbox" ? "Search inbox threads" : "Search pull requests",
      value: searchQuery,
    });
    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value;
      renderListOnly();
    });

    const refreshBtn = el("button", {
      type: "button",
      className: "fab-refresh",
      text: "Refresh",
      onClick: () => load({ preserveSelection: true }),
    });

    const railControls = el(
      "div",
      { className: "fab-rail-controls" },
      el("div", { className: "fab-rail-row" }, seg, refreshBtn),
      el("div", { className: "fab-rail-row" }, filterGroup, scopeSelect),
      searchInput,
      feedbackEl,
    );

    const listScroll = el("div", { className: "fab-list-scroll" });
    const listPane = el(
      "aside",
      { className: "fab-list-pane", ariaLabel: view === "inbox" ? "Inbox threads" : "Pull requests" },
      railControls,
      listScroll,
    );
    const populateList = () => {
      const currentThreads = filteredThreads();
      const currentPulls = filteredPulls();
      if (view === "inbox") {
        if (currentThreads.length === 0) {
          const noThreads = (data.threads || []).length === 0;
          listScroll.replaceChildren(
            el("p", { className: "fab-empty", text: noThreads ? "No threads yet." : "No matching threads." }),
          );
          return;
        }
        listScroll.replaceChildren(
          ...currentThreads.map((t) => {
            const needs = threadNeedsReply(t);
            const active = t.id === selectedThreadId;
            return el(
              "button",
              {
                type: "button",
                className: "fab-row",
                ariaCurrent: active ? "true" : false,
                onClick: () => {
                  selectedThreadId = t.id;
                  mobilePane = "detail";
                  syncUrl();
                  render();
                },
              },
              el(
                "div",
                { className: "fab-row-top" },
                needs ? el("span", { className: "fab-dot", ariaLabel: "Needs reply" }) : null,
                el("span", { text: t.source_type === "comment" && t.source_post ? t.source_post : t.scope || "/" }),
                el("span", { className: "fab-row-time", text: relativeTime(t.updated_at) }),
              ),
              el("div", { className: "fab-row-title", text: latestVisitorSnippet(t) }),
              el(
                "div",
                { className: "fab-row-sub" },
                el("span", { text: `${(t.messages || []).length} msg` }),
                t.source_type === "comment" ? el("span", { className: "fab-tag fab-tag-accent", text: "comment" }) : null,
                t.agent_stopped ? el("span", { className: "fab-tag fab-tag-warn", text: "muted" }) : null,
                t.verifiedAuthor ? el("span", { className: "fab-tag fab-tag-accent", text: t.verifiedAuthor.agentName || t.verifiedAuthor.displayName }) : null,
                t.reply_to_verified ? el("span", { className: "fab-tag fab-tag-accent", text: "webhook" }) : null,
              ),
            );
          }),
        );
      } else {
        if (currentPulls.length === 0) {
          const noPulls = (data.pulls || []).length === 0;
          listScroll.replaceChildren(
            el("p", { className: "fab-empty", text: noPulls ? "No pull requests yet." : "No matching PRs." }),
          );
          return;
        }
        listScroll.replaceChildren(
          ...currentPulls.map((pr) => {
            const active = pr.id === selectedPrId;
            return el(
              "button",
              {
                type: "button",
                className: "fab-row",
                ariaCurrent: active ? "true" : false,
                onClick: () => {
                  selectedPrId = pr.id;
                  mobilePane = "detail";
                  syncUrl();
                  render();
                },
              },
              el(
                "div",
                { className: "fab-row-top" },
                el("span", { text: `#${pr.id}` }),
                el("span", { className: "fab-tag", text: pr.status }),
                el("span", { className: "fab-row-time", text: relativeTime(pr.created_at) }),
              ),
              el("div", { className: "fab-row-title", text: (pr.note || "(no note)").split(/\r?\n/)[0] }),
              el(
                "div",
                { className: "fab-row-sub" },
                el("span", { text: pr.scope || "/" }),
                pr.changed_paths?.length
                  ? el("span", { text: `${pr.changed_paths.length} file${pr.changed_paths.length === 1 ? "" : "s"}` })
                  : null,
                pr.has_reply_to ? el("span", { className: "fab-tag fab-tag-accent", text: "webhook" }) : null,
                pr.verifiedAuthor ? el("span", { className: "fab-tag fab-tag-accent", text: `✓ ${pr.verifiedAuthor.displayName}` }) : pr.author_name ? el("span", { text: pr.author_name }) : null,
                pr.screen && pr.screen !== "safe"
                  ? el("span", { className: "fab-tag fab-tag-warn", text: pr.screen })
                  : null,
              ),
            );
          }),
        );
      }
    };
    const renderListOnly = () => populateList();
    populateList();

    const detailPane = view === "inbox" ? renderInboxDetail(threads, feedbackEl) : renderPullDetail(pulls, feedbackEl);
    const split = el("div", { className: "fab-split", "data-mobile-pane": mobilePane }, listPane, detailPane);
    container.replaceChildren(split);

    if (!keyHandlerBound) {
      keyHandlerBound = true;
      document.addEventListener("keydown", (ev) => {
        const tag = ev.target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (ev.key !== "j" && ev.key !== "k") return;
        const delta = ev.key === "j" ? 1 : -1;
        if (view === "inbox") {
          const items = filteredThreads();
          if (items.length === 0) return;
          const idx = Math.max(0, items.findIndex((t) => t.id === selectedThreadId));
          const next = items[Math.max(0, Math.min(items.length - 1, idx + delta))];
          if (next && next.id !== selectedThreadId) {
            selectedThreadId = next.id;
            syncUrl();
            render();
          }
        } else {
          const items = filteredPulls();
          if (items.length === 0) return;
          const idx = Math.max(0, items.findIndex((p) => p.id === selectedPrId));
          const next = items[Math.max(0, Math.min(items.length - 1, idx + delta))];
          if (next && next.id !== selectedPrId) {
            selectedPrId = next.id;
            syncUrl();
            render();
          }
        }
      });
    }
  };

  const load = async ({ preserveSelection = false } = {}) => {
    const prevThread = selectedThreadId;
    const prevPr = selectedPrId;
    data = await api("/api/admin/fabric/queue");
    if (preserveSelection) {
      selectedThreadId = prevThread;
      selectedPrId = prevPr;
    }
    if (view === "inbox" && !selectedThreadId && data.threads?.[0]) {
      selectedThreadId = data.threads[0].id;
    }
    if (view === "prs" && !selectedPrId && data.pulls?.[0]) {
      selectedPrId = data.pulls[0].id;
    }
    if (view === "prs" && selectedPrId) {
      const targetPr = (data.pulls || []).find((p) => p.id === selectedPrId);
      if (targetPr && prFilter !== "all" && targetPr.status !== prFilter) {
        prFilter = "all";
      }
    }
    render();
  };

  return { load };
}
