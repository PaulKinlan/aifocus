// /account/: the signed-in reader's profile, linked sign-in methods, and
// everything they have written on the essays. Data: GET /api/account
// (functions/api/account.js). Linking uses the normal sign-in flow: starting
// a sign-in while signed in adds that method to the current account.

import { loadArticleIndex } from "./site-search.js";
import { safeHref, safeImgSrc, safePostPath } from "./safe-href.js";
import { signInControls, takeSignInResult } from "./signin.js";

const RETURN = "/account/";
const statusEl = document.querySelector("#account-status");
const signedOut = document.querySelector("#account-signed-out");
const signedIn = document.querySelector("#account-signed-in");
const activityList = document.querySelector("#account-activity");
const filters = [...document.querySelectorAll(".account-filters button")];

const TYPE_LABELS = { comment: "Comment", note: "Note", highlight: "Highlight", reaction: "Reaction" };
const STATUS_LABELS = {
  approved: "Published",
  pending: "Awaiting approval, only you can see this",
  rejected: "Not published",
  spam: "Not published",
};
const REACTION_LABELS = { useful: "👍 Useful", "new-to-me": "💡 New to me", "not-convinced": "🤔 Not convinced" };

let items = [];
let counts = {};
let limitPerKind = Infinity;
let filter = "all";
let titles = new Map();

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
};

const api = async (path, options = {}) => {
  const res = await fetch(path, {
    ...options,
    headers: { Accept: "application/json", ...(options.headers || {}) },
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

// item.post is reader-supplied: the same sink-side rule as every other link
// on this page. normalizePostPath keeps written values clean, but the sink
// does not trust the writer - a legacy, migrated or manually corrected row
// reaches this page without passing through today's writer - so only a
// root-relative path may become an anchor, anything else renders as plain
// text (aifocus-twij, mirroring admin-page's renderItem and the aifocus-dsqv
// contract in safe-href.js).
const postLink = (post) => {
  const path = safePostPath(post);
  return path
    ? el("a", { href: path, text: titles.get(post) || post })
    : el("span", { text: typeof post === "string" ? post : "" });
};

const when = (ms) => el("time", { datetime: new Date(ms).toISOString(), text: new Date(ms).toLocaleDateString() });

const newsletterNote = document.querySelector("#account-newsletter-note");
const newsletterToggle = document.querySelector("#account-newsletter-toggle");
let newsletterSubscribed = false;

const syncLocalSubscribed = (subscribed) => {
  try {
    if (subscribed) localStorage.setItem("aifocus_subscribed", "1");
    else localStorage.removeItem("aifocus_subscribed");
  } catch {}
  if (subscribed) document.documentElement.dataset.subscribed = "1";
  else delete document.documentElement.dataset.subscribed;
};

const renderNewsletter = (user) => {
  newsletterSubscribed = Boolean(user?.newsletterSubscribed);
  if (!newsletterNote || !newsletterToggle) return;
  if (newsletterSubscribed) {
    newsletterNote.textContent = "Newsletter signup prompts are hidden for this account across your devices.";
    newsletterToggle.textContent = "Show subscribe prompts again";
    syncLocalSubscribed(true);
  } else {
    newsletterNote.textContent = "Newsletter signup prompts are currently shown on essays.";
    newsletterToggle.textContent = "I'm already subscribed — hide prompts";
  }
};

const toggleNewsletter = async () => {
  if (!newsletterToggle) return;
  const next = !newsletterSubscribed;
  newsletterToggle.disabled = true;
  try {
    const result = await api("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newsletterSubscribed: next }),
    });
    renderNewsletter({ newsletterSubscribed: result.newsletterSubscribed });
    syncLocalSubscribed(Boolean(result.newsletterSubscribed));
    statusEl.textContent = result.newsletterSubscribed
      ? "Newsletter prompts hidden for this account."
      : "Newsletter prompts will be shown again.";
  } catch (err) {
    statusEl.textContent = `Could not update newsletter preference: ${err.message}`;
  } finally {
    newsletterToggle.disabled = false;
  }
};

const renderProfile = (user) => {
  const profile = document.querySelector("#account-profile");
  const nodes = [];
  const avatarSrc = safeImgSrc(user.avatarUrl);
  if (avatarSrc) {
    const img = el("img", { src: avatarSrc, alt: "", width: "48", height: "48", referrerpolicy: "no-referrer" });
    nodes.push(img);
  }
  nodes.push(el("strong", { text: user.displayName }));
  const out = el("button", { type: "button", text: "Sign out" });
  out.addEventListener("click", signOut);
  nodes.push(out);
  profile.replaceChildren(...nodes);
};

const renderIdentities = (identities, providers) => {
  const labels = new Map(providers.map((p) => [p.id, p.label]));
  document.querySelector("#account-identities").replaceChildren(
    ...identities.map((identity) => {
      const href = safeHref(identity.profileUrl);
      const name = href
        ? el("a", { href, rel: "noopener noreferrer", text: identity.handle })
        : el("span", { text: identity.handle });
      return el("li", {}, el("p", {}, `${labels.get(identity.provider) || identity.provider}: `, name));
    }),
  );
  const linked = new Set(identities.map((i) => i.provider));
  const remaining = providers.filter((p) => !linked.has(p.id));
  const box = document.querySelector("#account-link");
  box.replaceChildren(
    ...(remaining.length
      ? [el("p", { class: "account-meta", text: "Link another account so you can sign in with either:" }),
        ...signInControls(remaining, RETURN, { verb: "Link" })]
      : []),
  );
};

const statusBadge = (status) =>
  el("span", { class: "account-badge", "data-status": status, text: STATUS_LABELS[status] || status });

const renderItem = (item) => {
  const meta = el("p", { class: "account-meta" }, el("span", { class: "account-badge", text: TYPE_LABELS[item.type] }),
    postLink(item.post), when(item.createdAt));
  if (item.type === "reaction") {
    meta.append(el("span", { text: REACTION_LABELS[item.kind] || item.kind }));
    return el("li", {}, meta);
  }
  if (item.type !== "highlight") meta.append(statusBadge(item.status));
  const remove = el("button", { type: "button", text: "Delete" });
  remove.addEventListener("click", () => deleteItem(item, remove));
  meta.append(remove);
  const li = el("li", {}, meta);
  if (item.quote) li.append(el("blockquote", { text: item.quote }));
  if (item.body) li.append(el("p", { text: item.body }));
  return li;
};

const renderActivity = () => {
  const shown = filter === "all" ? items : items.filter((item) => item.type === filter);
  activityList.replaceChildren(...shown.map(renderItem));
  if (shown.length === 0) {
    activityList.append(el("li", {}, el("p", { class: "account-meta", text: "Nothing here yet." })));
  }
  const parts = ["comment", "note", "highlight", "reaction"]
    .filter((type) => counts[type])
    .map((type) => `${counts[type]} ${TYPE_LABELS[type].toLowerCase()}${counts[type] === 1 ? "" : "s"}`);
  const truncated = Object.values(counts).some((n) => n > limitPerKind);
  document.querySelector("#account-summary").textContent = parts.length
    ? `${parts.join(", ")} in total.${truncated ? ` The ${limitPerKind} most recent of each kind are listed.` : ""}`
    : "You have not written anything on the essays yet.";
};

const deleteItem = async (item, button) => {
  if (!confirm(`Delete this ${TYPE_LABELS[item.type].toLowerCase()}?`)) return;
  button.disabled = true;
  try {
    await api(`/api/reader/annotations?id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
    items = items.filter((other) => other !== item);
    counts[item.type] = Math.max(0, (counts[item.type] || 1) - 1);
    renderActivity();
    statusEl.textContent = `${TYPE_LABELS[item.type]} deleted.`;
  } catch (err) {
    button.disabled = false;
    statusEl.textContent = `Could not delete: ${err.message}`;
  }
};

const signOut = async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    await load();
    statusEl.textContent = "Signed out.";
  } catch (err) {
    statusEl.textContent = `Could not sign out: ${err.message}`;
  }
};

const showSignedOut = async () => {
  signedIn.hidden = true;
  let providers = [];
  try {
    providers = (await api("/api/auth/me")).providers || [];
  } catch {
    // Shown as "not available" below.
  }
  signedOut.replaceChildren(
    el("p", { text: providers.length
      ? "Sign in to see your comments, notes, highlights and reactions, and the accounts linked to your profile."
      : "Accounts are not available right now." }),
    ...signInControls(providers, RETURN),
  );
  signedOut.hidden = false;
};

const load = async () => {
  let data;
  try {
    data = await api("/api/account");
  } catch (err) {
    if (err.status === 401) {
      if (statusEl.textContent === "Loading…") statusEl.textContent = "";
      await showSignedOut();
      return;
    }
    statusEl.textContent = `Could not load your account: ${err.message}`;
    return;
  }
  try {
    const index = await loadArticleIndex();
    titles = new Map(index.articles.map((a) => [new URL(a.url, location.origin).pathname, a.title]));
  } catch {
    // Without titles, posts are shown by path.
  }
  items = [
    ...data.annotations,
    ...data.reactions.map((r) => ({ ...r, type: "reaction" })),
  ].sort((a, b) => b.createdAt - a.createdAt);
  counts = data.counts || {};
  limitPerKind = data.limitPerKind || Infinity;
  signedOut.hidden = true;
  renderProfile(data.user);
  renderIdentities(data.identities, data.providers);
  renderNewsletter(data.user);
  renderActivity();
  signedIn.hidden = false;
  if (statusEl.textContent === "Loading…") statusEl.textContent = "";
};

// Erasure needs an explicit, typed confirmation - not a single click and not a
// link - so a stray click or an entrained agent cannot delete an account. The
// button stays disabled until the reader types the word.
const DELETE_WORD = "delete";
const deleteConfirmInput = document.querySelector("#account-delete-confirm");
const deleteButton = document.querySelector("#account-delete");

const syncDeleteButton = () => {
  if (!deleteConfirmInput || !deleteButton) return;
  deleteButton.disabled = deleteConfirmInput.value.trim().toLowerCase() !== DELETE_WORD;
};

const deleteAccount = async (button) => {
  if (!deleteConfirmInput || deleteConfirmInput.value.trim().toLowerCase() !== DELETE_WORD) return;
  button.disabled = true;
  if (deleteConfirmInput) deleteConfirmInput.disabled = true;
  try {
    const result = await api("/api/account", { method: "DELETE" });
    const { annotations = 0, reactions = 0, identities = 0 } = result.deleted || {};
    items = [];
    counts = {};
    signedIn.hidden = true;
    await showSignedOut();
    statusEl.textContent = `Account deleted: ${annotations} item${annotations === 1 ? "" : "s"}, `
      + `${reactions} reaction${reactions === 1 ? "" : "s"} and ${identities} sign-in method${identities === 1 ? "" : "s"} removed.`;
  } catch (err) {
    // Keep the account usable after a failure: re-enable only after the reader
    // retypes the word, so a retry is still deliberate.
    if (deleteConfirmInput) {
      deleteConfirmInput.disabled = false;
      deleteConfirmInput.value = "";
    }
    syncDeleteButton();
    statusEl.textContent = `Could not delete the account: ${err.message}`;
  }
};

if (deleteConfirmInput) {
  deleteConfirmInput.addEventListener("input", syncDeleteButton);
  // Enter in the field only submits once the word matches, via the button.
  deleteConfirmInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (deleteButton && !deleteButton.disabled) deleteButton.click();
  });
}
syncDeleteButton();

for (const button of filters) {
  button.addEventListener("click", () => {
    filter = button.dataset.filter;
    for (const other of filters) other.setAttribute("aria-pressed", String(other === button));
    renderActivity();
  });
}

newsletterToggle?.addEventListener("click", toggleNewsletter);
deleteButton?.addEventListener("click", (event) => deleteAccount(event.currentTarget));

const signinResult = takeSignInResult();
if (signinResult) statusEl.textContent = signinResult;
load();
