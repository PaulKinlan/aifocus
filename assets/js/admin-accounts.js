// /admin/accounts/: manage reader accounts, trust status, and blocks.

import { safeHref } from "./safe-href.js";

const statusEl = document.querySelector("#mod-status");
const list = document.querySelector("#mod-list");
const searchForm = document.querySelector("#mod-search");
const tabs = [...document.querySelectorAll(".mod-tabs button")];
let view = new URLSearchParams(location.search).get("view") === "trusted" ? "trusted" : "all";
for (const t of tabs) t.setAttribute("aria-pressed", String(t.dataset.view === view));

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

const profileLink = (user) => {
  const valid = safeHref(user.profile_url);
  const name = document.createElement(valid ? "a" : "span");
  if (valid) {
    name.href = safeHref(valid);
    name.rel = "noopener noreferrer";
    name.target = "_blank";
  }
  name.textContent = user.display_name;
  return name;
};

const renderTrusted = (user) => {
  const li = document.createElement("li");
  li.className = "mod-item";
  const meta = document.createElement("p");
  meta.className = "mod-meta";
  const ids = document.createElement("span");
  ids.textContent = user.identities || "";
  meta.append(profileLink(user), ids);
  const actions = document.createElement("div");
  actions.className = "mod-actions";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Stop trusting";
  button.addEventListener("click", () => setTrust(user.id, false));
  actions.append(button);
  li.append(meta, actions);
  return li;
};

const renderAccount = (user) => {
  const li = document.createElement("li");
  li.className = "mod-item";
  const meta = document.createElement("p");
  meta.className = "mod-meta";
  const ids = document.createElement("span");
  ids.textContent = user.identities || "";
  const joined = document.createElement("time");
  joined.dateTime = new Date(user.created_at).toISOString();
  joined.textContent = `joined ${new Date(user.created_at).toLocaleDateString()}`;
  meta.append(profileLink(user), ids, joined);
  for (const [flag, on] of [["Trusted", user.trusted], ["Blocked", user.status === "blocked"]]) {
    if (!on) continue;
    const badge = document.createElement("span");
    badge.className = flag === "Blocked" ? "mod-flag" : "bsky-badge";
    badge.textContent = flag;
    meta.append(badge);
  }
  const counts = document.createElement("p");
  counts.className = "mod-meta";
  counts.textContent = `${user.written} notes and comments: ${user.approved} published, ${user.pending} pending, ${user.rejected} rejected or spam`;
  const actions = document.createElement("div");
  actions.className = "mod-actions";
  if (user.status !== "blocked") {
    const trust = document.createElement("button");
    trust.type = "button";
    trust.textContent = user.trusted ? "Stop trusting" : "Trust";
    trust.addEventListener("click", () => setTrust(user.id, !user.trusted));
    actions.append(trust);
  }
  const block = document.createElement("button");
  block.type = "button";
  block.textContent = user.status === "blocked" ? "Unblock" : "Block";
  block.addEventListener("click", () => setBlocked(user.id, user.status !== "blocked"));
  actions.append(block);
  li.append(meta, counts, actions);
  return li;
};

const load = async () => {
  statusEl.textContent = "Loading…";
  searchForm.hidden = view !== "all";
  try {
    if (view === "trusted") {
      const data = await api("/api/admin/trust");
      list.replaceChildren(...data.users.map(renderTrusted));
      statusEl.textContent = data.users.length
        ? `Signed in as ${data.moderator}. ${data.users.length} trusted account(s).`
        : `Signed in as ${data.moderator}. Nobody is trusted yet.`;
      return;
    }
    const q = searchForm.elements.q.value.trim();
    const data = await api(`/api/admin/accounts${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    list.replaceChildren(...data.users.map(renderAccount));
    const plural = (n) => `${n} ${n === 1 ? "account" : "accounts"}`;
    const found = q ? ` ${plural(data.matched)} match "${q}".` : "";
    statusEl.textContent = `Signed in as ${data.moderator}. ${plural(data.total)}.${found}`;
  } catch (err) {
    list.replaceChildren();
    statusEl.textContent = err.status === 403
      ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
      : `Could not load accounts: ${err.message}`;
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

const setBlocked = async (userId, blocked) => {
  if (blocked && !confirm("Block this account? It will be signed out and cannot post.")) return;
  try {
    await api("/api/admin/accounts", { method: "POST", body: JSON.stringify({ userId, status: blocked ? "blocked" : "active" }) });
    await load();
  } catch (err) {
    statusEl.textContent = `Could not update: ${err.message}`;
  }
};

searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  load();
});

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    view = tab.dataset.view;
    for (const t of tabs) t.setAttribute("aria-pressed", String(t === tab));
    history.replaceState(null, "", view === "trusted" ? `${location.pathname}?view=trusted` : location.pathname);
    load();
  });
}

load();
