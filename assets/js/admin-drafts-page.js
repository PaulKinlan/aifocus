// /admin/drafts/: private index of unlisted /drafts/ pages and draft: true
// repo posts, with share links and one-click GitHub PR creation/promotion.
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
  if (res.githubPrUrl) {
    setStatus(`${prefix} Opened GitHub PR.`, false, res.githubPrUrl, "View PR");
  } else {
    setStatus(
      `${prefix} Stored as Fabric PR #${res.id}${res.error ? ` (${res.error})` : ""}.`,
      false,
    );
  }
}

function renderUnlistedItem(item) {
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

  const publishBtn = el("button", { type: "button", text: "Graduate to /posts/ (PR)" });
  publishBtn.addEventListener("click", async () => {
    publishBtn.disabled = true;
    try {
      const res = await apiJson("/api/admin/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "publish", path: item.path }),
      });
      showPrOutcome(`Graduating ${item.slug} to ${res.targetPath}.`, res);
    } catch (err) {
      setStatus(`Could not graduate draft: ${err.message}`, true);
    } finally {
      publishBtn.disabled = false;
    }
  });

  const openLink = openPath ? el("a", { text: "Open draft" }) : null;
  if (openLink && openPath) openLink.href = openPath;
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

function renderRepoDraftItem(item) {
  const stageBtn = el("button", {
    type: "button",
    className: "bsky-primary",
    text: "Share as unlisted draft (PR)",
  });
  stageBtn.addEventListener("click", async () => {
    stageBtn.disabled = true;
    try {
      const res = await apiJson("/api/admin/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stage", path: item.path }),
      });
      showPrOutcome(`Staging ${item.path} -> ${res.targetPath}.`, res);
    } catch (err) {
      setStatus(`Could not stage draft: ${err.message}`, true);
    } finally {
      stageBtn.disabled = false;
    }
  });

  return el("li", { className: "mod-item" }, [
    el("div", { className: "mod-meta" }, [
      el("strong", { text: item.title }),
      item.date ? el("span", { text: item.date }) : null,
      el("span", { className: "bsky-badge", text: "draft: true" }),
      el("code", { text: item.path }),
    ]),
    item.description ? el("p", { className: "bsky-note", text: item.description }) : null,
    el("div", { className: "mod-actions" }, [stageBtn]),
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
  const unlistedList = el("ul", { className: "mod-list", id: "drafts-unlisted-list" });
  const repoList = el("ul", { className: "mod-list", id: "drafts-repo-list" });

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
    text: "Create draft (PR)",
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
      text: "Private index of unlisted shareable drafts (/drafts/<slug>/). Public /drafts/ stays 404, and unlisted drafts are noindex and excluded from sitemap, RSS, search, and public inbox grounding.",
    }),
    feedback,
    stats,
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "Unlisted shareable drafts (content/drafts/)" }),
      unlistedList,
    ]),
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "New unlisted draft" }),
      el("div", { className: "bsky-card" }, [createForm]),
    ]),
    el("div", { className: "bsky-section" }, [
      el("h2", { text: "Unbuilt repo drafts (content/posts/ with draft: true)" }),
      repoList,
    ]),
  );
}

function renderData(data) {
  const unlisted = Array.isArray(data?.unlisted) ? data.unlisted : [];
  const repoDrafts = Array.isArray(data?.repoDrafts) ? data.repoDrafts : [];
  if (countEl) {
    countEl.textContent = unlisted.length > 0 ? String(unlisted.length) : "";
  }
  const stats = container?.querySelector("#drafts-stats");
  if (stats) {
    stats.replaceChildren(
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: "Unlisted drafts" }),
        el("span", { text: String(unlisted.length) }),
      ]),
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: "Repo drafts (draft: true)" }),
        el("span", { text: String(repoDrafts.length) }),
      ]),
      el("div", { className: "bsky-stat" }, [
        el("strong", { text: "Public /drafts/" }),
        el("span", { text: "404 (unlisted)" }),
      ]),
    );
  }
  const unlistedList = container?.querySelector("#drafts-unlisted-list");
  if (unlistedList) {
    if (unlisted.length === 0) {
      unlistedList.replaceChildren(
        el("li", {
          className: "mod-item bsky-note",
          text: "No unlisted drafts in content/drafts/ yet. Create one below or stage a draft: true post.",
        }),
      );
    } else {
      unlistedList.replaceChildren(...unlisted.map(renderUnlistedItem));
    }
  }
  const repoList = container?.querySelector("#drafts-repo-list");
  if (repoList) {
    if (repoDrafts.length === 0) {
      repoList.replaceChildren(
        el("li", {
          className: "mod-item bsky-note",
          text: "No draft: true files in content/posts/.",
        }),
      );
    } else {
      repoList.replaceChildren(...repoDrafts.map(renderRepoDraftItem));
    }
  }
  if (statusEl) {
    statusEl.textContent = `${unlisted.length} unlisted, ${repoDrafts.length} repo draft(s)`;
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
