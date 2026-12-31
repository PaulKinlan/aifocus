// /admin/drafts/: private index of draft: true posts in content/posts/,
// built unlisted at /<slug>/ (noindex, no-store), with share links and
// one-click GitHub PR creation/publishing in place.
// Pure DOM construction, zero inline handlers — strict CSP 'self' compatible.

import { safeHref, safePostPath } from "./safe-href.js";

const container = document.querySelector("#mod-drafts");
const statusEl = document.querySelector("#mod-status");
const countEl = document.querySelector('[data-count="drafts"]');

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k === "className") node.className = String(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k === "required") node.required = Boolean(v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function setStatus(msg, isError = false, linkUrl = null, linkLabel = null) {
  if (statusEl) statusEl.textContent = msg;
  const feedback = container?.querySelector("#drafts-feedback");
  if (!feedback) return;
  feedback.className = isError ? "bsky-error" : "bsky-note";
  if (linkUrl && safeHref(linkUrl) && linkLabel) {
    const a = el("a", { text: linkLabel, target: "_blank", rel: "noopener" });
    a.href = safeHref(linkUrl);
    feedback.replaceChildren(msg, " ", a);
  } else {
    feedback.textContent = msg;
  }
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, { credentials: "same-origin", ...options });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function showPrOutcome(prefix, res) {
  if (res.commit) {
    const ref = res.shortCommit || String(res.commit).slice(0, 7);
    setStatus(`${prefix} Committed ${ref} to ${res.branch || "main"} — rebuild started.`, false);
  } else if (res.githubPrUrl) {
    setStatus(`${prefix} Opened GitHub PR.`, false, res.githubPrUrl, "View PR");
  } else {
    setStatus(
      `${prefix} Stored as Fabric PR #${res.id}${res.error ? ` (${res.error})` : ""}.`,
      false,
    );
  }
}

function renderDraftItem(item) {
  const openPath = safePostPath(item.pathUrl);
  const copyBtn = el("button", { type: "button", text: "Copy share link" });
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(item.url);
      setStatus(`Copied ${item.url}`);
    } catch {
      setStatus(`Share URL: ${item.url}`);
    }
  });

  const publishBtn = el("button", { type: "button", text: "Publish (draft: false)" });
  publishBtn.addEventListener("click", async () => {
    publishBtn.disabled = true;
    try {
      const res = await apiJson("/api/admin/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "publish", path: item.path }),
      });
      showPrOutcome(`Publishing ${item.path} (draft: false).`, res);
    } catch (err) {
      setStatus(`Could not publish draft: ${err.message}`, true);
    } finally {
      publishBtn.disabled = false;
    }
  });

  const openLink = openPath ? el("a", { text: "Open draft" }) : null;
  if (openLink && openPath) openLink.href = safePostPath(item.pathUrl);
  const mdPath = safePostPath(item.markdownUrl);
  const mdLink = mdPath ? el("a", { text: "Markdown" }) : null;
  if (mdLink && mdPath) mdLink.href = safePostPath(item.markdownUrl);

  return el("li", { className: "mod-item" }, [
    el("div", { className: "mod-meta" }, [
      el("strong", { text: item.title }),
      item.date ? el("span", { text: item.date }) : null,
      el("span", { className: "bsky-badge", text: item.built ? "Live unlisted" : "Pending build" }),
      el("code", { text: item.path }),
    ]),
    item.description ? el("p", { className: "bsky-note", text: item.description }) : null,
    el("div", { className: "mod-actions" }, [
      openLink,
      copyBtn,
      mdLink,
      publishBtn,
    ]),
  ]);
}

function mountShell() {
  if (!container) return;

  const feedback = el("p", {
    id: "drafts-feedback",
    className: "bsky-note",
    role: "status",
    "aria-live": "polite",
  });
  const stats = el("div", { className: "bsky-grid", id: "drafts-stats" });
  const list = el("ul", { className: "mod-list", id: "drafts-list" });

  const titleInput = el("input", {
    id: "draft-new-title",
    type: "text",
    className: "bsky-input",
    placeholder: "lowercase, specific draft title",
    required: true,
  });
  const slugInput = el("input", {
    id: "draft-new-slug",
    type: "text",
    className: "bsky-input",
    placeholder: "optional-url-slug",
  });
  const descInput = el("input", {
    id: "draft-new-desc",
    type: "text",
    className: "bsky-input",
    placeholder: "One-line summary",
  });
  const bodyInput = el("textarea", {
    id: "draft-new-body",
    rows: "6",
    className: "bsky-textarea",
    placeholder: "Write the opening Markdown paragraphs…",
  });
  const createBtn = el("button", {
    type: "submit",
    className: "bsky-primary",
    text: "Create draft",
  });
  const createForm = el("form", { className: "bsky-col" }, [
    el("label", { for: "draft-new-title", text: "Title" }),
    titleInput,
    el("label", { for: "draft-new-slug", text: "Slug (optional)" }),
    slugInput,
    el("label", { for: "draft-new-desc", text: "Description (optional)" }),
    descInput,
    el("label", { for: "draft-new-body", text: "Opening Markdown (optional)" }),
    bodyInput,
    el("div", { className: "bsky-row" }, [createBtn]),
  ]);
  createForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    createBtn.disabled = true;
    try {
      const res = await apiJson("/api/admin/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          title: titleInput.value,
          slug: slugInput.value,
          description: descInput.value,
          body: bodyInput.value,
        }),
      });
      titleInput.value = "";
      slugInput.value = "";
      descInput.value = "";
      bodyInput.value = "";
      showPrOutcome(`Created draft PR for ${res.targetPath}.`, res);
    } catch (err) {
      setStatus(`Create failed: ${err.message}`, true);
    } finally {
      createBtn.disabled = false;
    }
  });

  container.replaceChildren(
    el("p", {
      className: "bsky-note",
      text: "Every draft: true post in content/posts/ is built unlisted at /<slug>/ (noindex, no-store, editable in place and via /<slug>/api/suggest) and excluded from sitemap, RSS, homepage, search, OG cards, and public inbox grounding. Publish flips draft: true to draft: false in place.",
    }),
    feedback,
    stats,
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "Draft posts (content/posts/ with draft: true)" }),
      list,
    ]),
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "New draft (content/posts/<slug>.md)" }),
      el("div", { className: "bsky-card" }, [createForm]),
    ]),
  );
}

function renderData(data) {
  const drafts = Array.isArray(data?.drafts) ? data.drafts : [];
  const builtCount = drafts.filter((d) => d.built).length;
  if (countEl) {
    countEl.textContent = drafts.length > 0 ? String(drafts.length) : "";
  }
  const stats = container?.querySelector("#drafts-stats");
  if (stats) {
    stats.replaceChildren(
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: "Total drafts" }),
        el("span", { text: String(drafts.length) }),
      ]),
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: "Built unlisted" }),
        el("span", { text: String(builtCount) }),
      ]),
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: "Indexing" }),
        el("span", { text: "noindex, no-store" }),
      ]),
    );
  }
  const list = container?.querySelector("#drafts-list");
  if (list) {
    if (drafts.length === 0) {
      list.replaceChildren(
        el("li", {
          className: "mod-item bsky-note",
          text: "No draft: true files in content/posts/.",
        }),
      );
    } else {
      list.replaceChildren(...drafts.map(renderDraftItem));
    }
  }
  if (statusEl) {
    statusEl.textContent = `${drafts.length} draft(s), ${builtCount} live unlisted`;
  }
}

mountShell();
apiJson("/api/admin/drafts")
  .then(renderData)
  .catch((err) => {
    setStatus(
      err.status === 403
        ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
        : `Could not load drafts: ${err.message}`,
      true,
    );
  });
