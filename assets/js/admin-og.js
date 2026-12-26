// /admin/og/: edit OpenGraph share card hooks with live card previews.

import { safePostPath } from "./safe-href.js";

const statusEl = document.querySelector("#mod-status");
const grid = document.querySelector("#og-grid");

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

const cardUrl = (p) => `/og/${p.replace(/^\/|\/$/g, "")}.png`;

const renderCard = (item) => {
  const li = document.createElement("li");
  li.className = "og-card";

  const img = document.createElement("img");
  img.className = "og-thumb";
  img.loading = "lazy";
  img.alt = item.title ? `Share card for ${item.title}` : "Share card preview";
  const imgSrc = safePostPath(`${cardUrl(item.path)}?t=${item.updated_at || 1}`);
  if (imgSrc) img.src = imgSrc;

  const meta = document.createElement("p");
  meta.className = "mod-meta";
  const postPath = safePostPath(item.path);
  const link = document.createElement(postPath ? "a" : "span");
  if (postPath) link.href = safePostPath(postPath);
  link.textContent = item.title || item.path;
  const source = document.createElement("span");
  source.textContent = item.source === "manual"
    ? "Manual hook"
    : item.source === "ai"
      ? `Workers AI${item.model ? ` (${item.model.replace(/^@cf\//, "")})` : ""}`
      : "No hook yet";
  meta.append(link, source);

  const label = document.createElement("label");
  label.className = "visually-hidden";
  label.htmlFor = `og-${item.path}`;
  label.textContent = `Hook for ${item.title}`;
  const input = document.createElement("textarea");
  input.className = "og-hook";
  input.id = `og-${item.path}`;
  input.rows = 2;
  input.maxLength = 140;
  input.value = item.hook;
  input.placeholder = "One line shown under the title on the share image";

  const actions = document.createElement("div");
  actions.className = "mod-actions";
  const save = document.createElement("button");
  save.type = "button";
  save.textContent = "Save hook";
  save.addEventListener("click", () => saveCard({ path: item.path, hook: input.value }));
  const regen = document.createElement("button");
  regen.type = "button";
  regen.textContent = "Regenerate";
  regen.addEventListener("click", () => saveCard({ path: item.path, regenerate: true }));
  const open = document.createElement("a");
  const openPath = safePostPath(`${cardUrl(item.path)}?t=${item.updated_at || Date.now()}`);
  if (openPath) open.href = safePostPath(openPath);
  open.target = "_blank";
  open.rel = "noopener";
  open.textContent = "Open PNG";
  actions.append(save, regen, open);

  li.append(img, meta, label, input, actions);
  return li;
};

const saveCard = async (body) => {
  try {
    const out = await api("/api/admin/og", { method: "POST", body: JSON.stringify(body) });
    await load();
    statusEl.textContent = out.source
      ? `Saved the hook for ${out.path}.`
      : `Cleared the hook for ${out.path}. Open PNG to generate a new one.`;
  } catch (err) {
    statusEl.textContent = `Could not update: ${err.message}`;
  }
};

const load = async () => {
  statusEl.textContent = "Loading…";
  try {
    const data = await api("/api/admin/og");
    grid.replaceChildren(...data.items.map(renderCard));
    statusEl.textContent = `Signed in as ${data.moderator}. ${data.items.length} share card(s). Saving deletes the cached PNG so the next request regenerates it.`;
  } catch (err) {
    grid.replaceChildren();
    statusEl.textContent = err.status === 403
      ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
      : `Could not load share cards: ${err.message}`;
  }
};

load();
