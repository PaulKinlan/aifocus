// /admin/: moderation queue for reader notes and comments.
// Accounts, Share cards, Bluesky, and Fabric now live at dedicated URLs.

import { safeHref, safePostPath } from "./safe-href.js";

if (location.hash === "#fabric") {
  location.replace("/admin/fabric/");
} else if (location.hash === "#bluesky" || location.hash === "#atproto") {
  location.replace("/admin/bluesky/");
} else {
  const statusEl = document.querySelector("#mod-status");
  const list = document.querySelector("#mod-list");
  const tabs = [...document.querySelectorAll(".mod-tabs button")];
  const validStatuses = new Set(["pending", "approved", "rejected", "spam"]);
  const initialParam = new URLSearchParams(location.search).get("status");
  let current = validStatuses.has(initialParam) ? initialParam : "pending";
  for (const t of tabs) t.setAttribute("aria-pressed", String(t.dataset.status === current));

  const ACTIONS = {
    pending: [
      ["approved", "Approve"],
      ["approved", "Approve & ask agent", { askAgent: true }],
      ["rejected", "Reject"],
      ["spam", "Spam"],
    ],
    approved: [["rejected", "Unpublish"]],
    rejected: [
      ["approved", "Approve"],
      ["approved", "Approve & ask agent", { askAgent: true }],
      ["spam", "Spam"],
    ],
    spam: [["approved", "Approve"], ["rejected", "Not spam, reject"]],
  };

  const api = async (path, options = {}) => {
    const res = await fetch(path, {
      ...options,
      headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}) },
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

  const renderItem = (item) => {
    const li = document.createElement("li");
    li.className = "mod-item";

    const meta = document.createElement("p");
    meta.className = "mod-meta";
    const postPath = safePostPath(item.post);
    const link = document.createElement(postPath ? "a" : "span");
    if (postPath) link.href = safePostPath(postPath);
    link.textContent = typeof item.post === "string" ? item.post : "";
    const type = document.createElement("span");
    type.textContent = item.parent_id ? "reply" : item.type;
    const authorHref = safeHref(item.author_profile_url);
    const who = document.createElement(authorHref ? "a" : "span");
    if (authorHref) {
      who.href = safeHref(authorHref);
      who.rel = "noopener noreferrer";
      who.target = "_blank";
    }
    who.textContent = `${item.author_name || "Anonymous reader"}${item.author_trusted ? " (trusted)" : ""}`;
    const when = document.createElement("time");
    when.dateTime = new Date(item.created_at).toISOString();
    when.textContent = new Date(item.created_at).toLocaleString();
    meta.append(link, type, who, when);
    if (item.screen && item.screen !== "safe") {
      const flag = document.createElement("span");
      flag.className = "mod-flag";
      flag.textContent = item.screen === "error" ? "Not screened" : `Flagged: ${item.screen.replace(/^unsafe:?/, "") || "unsafe"}`;
      meta.append(flag);
    }
    li.append(meta);

    if (item.parent_id) {
      const context = document.createElement("blockquote");
      context.className = "mod-parent";
      const label = document.createElement("span");
      label.className = "mod-parent-label";
      label.textContent = item.parent_body
        ? `In reply to ${item.parent_author_name || "a reader"}${item.parent_status && item.parent_status !== "approved" ? ` (${item.parent_status})` : ""}:`
        : "In reply to a comment that has been deleted";
      context.append(label);
      if (item.parent_body) {
        const text = document.createElement("p");
        text.textContent = item.parent_body;
        context.append(text);
      }
      li.append(context);
    }
    if (item.quote_exact) {
      const quote = document.createElement("blockquote");
      quote.textContent = item.quote_exact;
      li.append(quote);
    }
    const body = document.createElement("p");
    body.textContent = item.body || "";
    li.append(body);

    const actions = document.createElement("div");
    actions.className = "mod-actions";
    for (const [status, label, extra] of ACTIONS[current] ?? []) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => moderate([item.id], status, extra));
      actions.append(button);
    }
    if (item.author_id) {
      const trust = document.createElement("button");
      trust.type = "button";
      trust.textContent = item.author_trusted ? "Stop trusting this person" : "Trust this person";
      trust.addEventListener("click", () => setTrust(item.author_id, !item.author_trusted));
      actions.append(trust);
    }
    li.append(actions);
    return li;
  };

  const load = async () => {
    statusEl.textContent = "Loading…";
    try {
      const data = await api(`/api/admin/queue?status=${current}`);
      for (const span of document.querySelectorAll("[data-count]")) {
        const n = data.counts?.[span.dataset.count] ?? 0;
        span.textContent = n ? `(${n})` : "";
      }
      list.replaceChildren(...data.items.map(renderItem));
      statusEl.textContent = data.items.length
        ? `Signed in as ${data.moderator}.`
        : `Signed in as ${data.moderator}. Nothing ${current}.`;
    } catch (err) {
      list.replaceChildren();
      statusEl.textContent = err.status === 403
        ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access, and ACCESS_TEAM_DOMAIN and ACCESS_AUD must be set on the Pages project."
        : `Could not load the queue: ${err.message}`;
    }
  };

  const moderate = async (ids, status, extra = {}) => {
    try {
      await api("/api/admin/moderate", { method: "POST", body: JSON.stringify({ ids, status, ...extra }) });
      await load();
    } catch (err) {
      statusEl.textContent = `Could not update: ${err.message}`;
    }
  };

  const setTrust = async (userId, trusted) => {
    try {
      await api("/api/admin/trust", { method: "POST", body: JSON.stringify({ userId, trusted }) });
      await load();
    } catch (err) {
      statusEl.textContent = `Could not update: ${err.message}`;
    }
  };

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      current = tab.dataset.status;
      for (const t of tabs) t.setAttribute("aria-pressed", String(t === tab));
      const url = current === "pending" ? location.pathname : `${location.pathname}?status=${encodeURIComponent(current)}`;
      history.replaceState(null, "", url);
      load();
    });
  }

  load();
}
