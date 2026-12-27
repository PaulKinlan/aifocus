// /account/: the signed-in reader's profile, linked sign-in methods, and
// everything they have written on the essays. Data: GET /api/account
// (functions/api/account.js). Linking uses the normal sign-in flow: starting
// a sign-in while signed in adds that method to the current account.

import { buildAgentLaunchers, buildAgentPrompt, launchWithFallback } from "./fabric-widget.js";
import { loadArticleIndex } from "./site-search.js";
import { safeHref, safeImgSrc, safePostPath } from "./safe-href.js";
import { signInControls, takeSignInResult } from "./signin.js";
import {
  abortConditionalSignIn,
  getPasskeyCapabilities,
  registerPasskey,
  startConditionalSignIn,
  syncAcceptedCredentials,
} from "./passkey-client.js";

const CLAIM_ID = new URLSearchParams(location.search).get("claim") || "";
const CLAIM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_CLAIM = CLAIM_RE.test(CLAIM_ID) ? CLAIM_ID : "";
const RETURN = VALID_CLAIM ? `/account/?claim=${encodeURIComponent(VALID_CLAIM)}` : "/account/";
const statusEl = document.querySelector("#account-status");
const signedOut = document.querySelector("#account-signed-out");
const signedIn = document.querySelector("#account-signed-in");
const activityList = document.querySelector("#account-activity");
const filters = [...document.querySelectorAll(".ui-filters button")];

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
    const img = el("img", { class: "ui-avatar", src: avatarSrc, alt: "", width: "48", height: "48", referrerpolicy: "no-referrer" });
    nodes.push(img);
  }
  nodes.push(el("strong", { text: user.displayName }));
  const out = el("button", { type: "button", text: "Sign out" });
  out.addEventListener("click", signOut);
  nodes.push(out);
  profile.replaceChildren(...nodes);

  const idRow = document.querySelector("#account-id-row");
  if (idRow && user?.id !== undefined && user?.id !== null) {
    const idText = String(user.id);
    const copyIdBtn = el("button", { type: "button", text: "Copy ID" });
    copyIdBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(idText).catch(() => {});
      copyIdBtn.textContent = "Copied";
      setTimeout(() => { copyIdBtn.textContent = "Copy ID"; }, 1500);
    });
    idRow.replaceChildren(el("span", {}, "Account ID: ", el("code", { text: idText })), copyIdBtn);
  }
};

const renderIdentities = (identities, providers) => {
  const labels = new Map(providers.map((p) => [p.id, p.label]));
  const listEl = document.querySelector("#account-identities");
  if (identities.length === 0) {
    listEl.replaceChildren(el("li", {}, el("p", { class: "ui-note", text: "No external accounts linked yet." })));
  } else {
    listEl.replaceChildren(
      ...identities.map((identity) => {
        const href = safeHref(identity.profileUrl);
        const name = href
          ? el("a", { href, rel: "noopener noreferrer", text: identity.handle })
          : el("span", { text: identity.handle });
        return el("li", {}, el("p", {}, `${labels.get(identity.provider) || identity.provider}: `, name));
      }),
    );
  }
  const linked = new Set(identities.map((i) => i.provider));
  const remaining = providers.filter((p) => !linked.has(p.id));
  const box = document.querySelector("#account-link");
  box.replaceChildren(
    ...(remaining.length
      ? [el("p", { class: "ui-note", text: "Link another account so you can sign in with either:" }),
        el("div", { class: "ui-stack-sm" }, ...signInControls(remaining, RETURN, { verb: "Link" }))]
      : []),
  );
};

let currentPasskeys = [];
let currentRpId = "";
let currentUserId = "";
const passkeyListEl = document.querySelector("#account-passkeys");
const passkeyAddBtn = document.querySelector("#account-passkey-add");
const passkeyStatusEl = document.querySelector("#account-passkey-status");

const renderPasskeys = (passkeys = currentPasskeys) => {
  currentPasskeys = passkeys;
  if (!passkeyListEl) return;
  if (!passkeys.length) {
    passkeyListEl.replaceChildren(el("li", {}, el("p", { class: "ui-note", text: "No passkeys registered yet." })));
    return;
  }
  passkeyListEl.replaceChildren(
    ...passkeys.map((pk) => {
      const meta = el(
        "p",
        { class: "ui-meta" },
        el("strong", { text: pk.name || "Passkey" }),
        pk.backedUp ? el("span", { class: "ui-badge", text: "Synced" }) : el("span", { class: "ui-badge", text: "Device-bound" }),
        el("span", {}, "Added ", when(pk.createdAt)),
        pk.lastUsedAt ? el("span", {}, "Last used ", when(pk.lastUsedAt)) : el("span", { text: "Never used" }),
      );
      const renameBtn = el("button", { type: "button", text: "Rename" });
      const removeBtn = el("button", { type: "button", text: "Remove" });
      const li = el("li", {}, meta);

      renameBtn.addEventListener("click", () => {
        const existingForm = li.querySelector(".account-passkey-rename-form");
        if (existingForm) {
          existingForm.remove();
          return;
        }
        const form = el("form", { class: "ui-form-row account-passkey-rename-form" });
        const inputId = `pk-rename-${pk.id.slice(0, 8)}`;
        const label = el("label", { for: inputId, class: "ui-label", text: "Name" });
        const input = el("input", { id: inputId, type: "text", maxlength: "60", required: "true", value: pk.name || "" });
        const save = el("button", { type: "submit", text: "Save" });
        const cancel = el("button", { type: "button", text: "Cancel" });
        cancel.addEventListener("click", () => form.remove());
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const nextName = input.value.trim();
          if (!nextName) return;
          save.disabled = true;
          try {
            const res = await api("/api/auth/passkey/rename", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: pk.id, name: nextName }),
            });
            currentPasskeys = currentPasskeys.map((item) => (item.id === pk.id ? { ...item, name: res.name } : item));
            renderPasskeys(currentPasskeys);
            if (passkeyStatusEl) passkeyStatusEl.textContent = `Renamed passkey to ${res.name}.`;
          } catch (err) {
            save.disabled = false;
            if (passkeyStatusEl) passkeyStatusEl.textContent = `Could not rename: ${err.message}`;
          }
        });
        form.append(label, input, save, cancel);
        li.append(form);
        input.focus();
      });

      removeBtn.addEventListener("click", async () => {
        if (!confirm(`Remove passkey "${pk.name || "Passkey"}"?`)) return;
        removeBtn.disabled = true;
        try {
          const res = await api("/api/auth/passkey/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: pk.id }),
          });
          currentPasskeys = currentPasskeys.filter((item) => item.id !== pk.id);
          renderPasskeys(currentPasskeys);
          await syncAcceptedCredentials({
            rpId: res.rpId || currentRpId,
            userId: res.userId || currentUserId,
            allAcceptedCredentialIds: res.remainingIds || currentPasskeys.map((p) => p.id),
          });
          if (passkeyStatusEl) passkeyStatusEl.textContent = "Passkey removed.";
        } catch (err) {
          removeBtn.disabled = false;
          if (passkeyStatusEl) passkeyStatusEl.textContent = `Could not remove: ${err.message}`;
        }
      });

      meta.append(renameBtn, removeBtn);
      return li;
    }),
  );
};

passkeyAddBtn?.addEventListener("click", async () => {
  passkeyAddBtn.disabled = true;
  if (passkeyStatusEl) passkeyStatusEl.textContent = "Follow your browser prompt to save a passkey…";
  try {
    const res = await registerPasskey();
    if (res?.passkey) {
      currentPasskeys = [...currentPasskeys, res.passkey];
      renderPasskeys(currentPasskeys);
    } else {
      const list = await api("/api/auth/passkey/list");
      renderPasskeys(list.passkeys || []);
    }
    if (passkeyStatusEl) passkeyStatusEl.textContent = `Added passkey "${res?.passkey?.name || "Passkey"}".`;
  } catch (err) {
    if (err?.name !== "AbortError" && passkeyStatusEl) {
      passkeyStatusEl.textContent = err?.message || "Could not add passkey.";
    }
  } finally {
    passkeyAddBtn.disabled = false;
  }
});

const statusBadge = (status) =>
  el("span", { class: "ui-badge", "data-status": status, text: STATUS_LABELS[status] || status });

const renderItem = (item) => {
  const meta = el("p", { class: "ui-meta" }, el("span", { class: "ui-badge", text: TYPE_LABELS[item.type] }),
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
    activityList.append(el("li", {}, el("p", { class: "ui-note", text: "Nothing here yet." })));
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

const renderAgents = async () => {
  const listEl = document.querySelector("#account-agents");
  const claimCard = document.querySelector("#account-claim-card");
  if (!listEl || !claimCard) return;
  let agentData;
  try {
    const qs = VALID_CLAIM ? `?claim=${encodeURIComponent(VALID_CLAIM)}` : "";
    agentData = await api(`/api/account-agents${qs}`);
  } catch {
    listEl.replaceChildren(el("li", {}, el("p", { class: "ui-note", text: "Could not load connected agents." })));
    return;
  }
  if (agentData.claim) {
    const approveBtn = el("button", { type: "button", text: "Approve & get confirmation code" });
    const outBox = el("p", { class: "ui-note", role: "status" });
    approveBtn.addEventListener("click", async () => {
      approveBtn.disabled = true;
      try {
        const res = await api("/api/account-agents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "approve", claimId: agentData.claim.id }),
        });
        const codeEl = el("code", { text: res.code });
        const copyBtn = el("button", { type: "button", text: "Copy code" });
        copyBtn.addEventListener("click", async () => {
          await navigator.clipboard.writeText(res.code).catch(() => {});
          copyBtn.textContent = "Copied";
        });
        outBox.replaceChildren("Approved. Relay this code to your agent: ", codeEl, " ", copyBtn);
      } catch (err) {
        approveBtn.disabled = false;
        outBox.textContent = `Could not approve: ${err.message}`;
      }
    });
    claimCard.replaceChildren(
      el("p", {}, "Agent ", el("strong", { text: agentData.claim.agentName }), ` requested access (${agentData.claim.scopes.join(", ")}).`),
      el("div", { class: "ui-cluster" }, approveBtn),
      outBox,
    );
    claimCard.hidden = false;
  } else {
    claimCard.hidden = true;
    claimCard.replaceChildren();
  }
  const rows = agentData.agents || [];
  if (rows.length === 0) {
    listEl.replaceChildren(el("li", {}, el("p", { class: "ui-note", text: "No agents paired yet." })));
    return;
  }
  listEl.replaceChildren(
    ...rows.map((agent) => {
      const revokeBtn = el("button", { type: "button", text: "Revoke" });
      revokeBtn.addEventListener("click", async () => {
        revokeBtn.disabled = true;
        try {
          await api("/api/account-agents", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "revoke", agentId: agent.id }),
          });
          await renderAgents();
          statusEl.textContent = `Revoked ${agent.name}.`;
        } catch (err) {
          revokeBtn.disabled = false;
          statusEl.textContent = `Could not revoke: ${err.message}`;
        }
      });
      return el(
        "li",
        {},
        el(
          "p",
          { class: "ui-meta" },
          el("strong", { text: agent.name }),
          el("span", { class: "ui-badge", text: agent.scopes.join(", ") }),
          when(agent.createdAt),
          agent.lastUsedAt ? el("span", { text: `last used ${new Date(agent.lastUsedAt).toLocaleDateString()}` }) : null,
          revokeBtn,
        ),
      );
    }),
  );
};

const showSignedOut = async () => {
  signedIn.hidden = true;
  let providers = [];
  let passkeyAvailable = false;
  try {
    const me = await api("/api/auth/me");
    providers = me.providers || [];
    passkeyAvailable = Boolean(me.passkeyAvailable);
  } catch {
    // Shown as "not available" below.
  }
  const caps = await getPasskeyCapabilities();
  const nodes = [
    ...(VALID_CLAIM ? [el("p", { class: "ui-note", text: "Sign in below to approve your agent pairing request and receive a confirmation code." })] : []),
    el("p", { text: providers.length || passkeyAvailable
      ? "Sign in to see your comments, notes, highlights and reactions, and the accounts linked to your profile."
      : "Accounts are not available right now." }),
    el("div", { class: "ui-stack-sm" }, ...signInControls(providers, RETURN, {
      includePasskey: passkeyAvailable && caps.supported,
      onPasskeySignIn: async () => {
        abortConditionalSignIn();
        await load();
        statusEl.textContent = "Signed in with passkey.";
      },
      onPasskeyError: (msg) => { statusEl.textContent = msg; },
    })),
  ];
  if (passkeyAvailable && caps.supported) {
    const regSection = el("section", { class: "ui-card", "aria-labelledby": "account-passkey-create-heading" });
    regSection.append(
      el("h2", { id: "account-passkey-create-heading", text: "Create an account with a passkey" }),
      el("p", { class: "ui-note", text: "No external account needed. Your passkey stays in your device or password manager." }),
    );
    const form = el("form", { class: "ui-form-row" });
    const label = el("label", { for: "account-passkey-name", class: "ui-label", text: "Display name" });
    const input = el("input", {
      id: "account-passkey-name",
      type: "text",
      required: "true",
      minlength: "1",
      maxlength: "40",
      autocomplete: "username webauthn",
      placeholder: "Your name",
    });
    const submit = el("button", { type: "submit", text: "Create account with a passkey" });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      submit.disabled = true;
      statusEl.textContent = "Follow your browser prompt to create a passkey…";
      try {
        await registerPasskey({ displayName: name });
        await load();
        statusEl.textContent = `Account created and signed in as ${name}.`;
      } catch (err) {
        if (err?.name !== "AbortError") {
          statusEl.textContent = err?.message || "Could not create account with a passkey.";
        }
      } finally {
        submit.disabled = false;
      }
    });
    form.append(label, input, submit);
    regSection.append(form);
    if (!caps.canCreate) {
      regSection.append(el("p", {
        class: "ui-note",
        text: "Your browser may require a phone or hardware security key to create a passkey here.",
      }));
    }
    nodes.push(regSection);
  }
  signedOut.replaceChildren(...nodes);
  signedOut.hidden = false;
  if (passkeyAvailable && caps.canConditionalGet) {
    startConditionalSignIn(
      async () => {
        await load();
        statusEl.textContent = "Signed in with passkey.";
      },
      (err) => { statusEl.textContent = err?.message || "Could not sign in with a passkey."; },
    );
  }
};

const load = async () => {
  abortConditionalSignIn();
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
  currentRpId = data.rpId || "";
  currentUserId = data.user?.id || "";
  signedOut.hidden = true;
  renderProfile(data.user);
  renderIdentities(data.identities, data.providers);
  renderPasskeys(data.passkeys || []);
  const caps = await getPasskeyCapabilities();
  if (passkeyAddBtn) {
    passkeyAddBtn.hidden = !caps.supported;
    if (!caps.supported && passkeyStatusEl) {
      passkeyStatusEl.textContent = "This browser does not support passkeys.";
    }
  }
  if (currentRpId && currentUserId) {
    syncAcceptedCredentials({
      rpId: currentRpId,
      userId: currentUserId,
      allAcceptedCredentialIds: (data.passkeys || []).map((p) => p.id),
    });
  }
  renderNewsletter(data.user);
  renderActivity();
  await renderAgents();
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
    const { annotations = 0, reactions = 0, identities = 0, passkeys = 0 } = result.deleted || {};
    items = [];
    counts = {};
    signedIn.hidden = true;
    await showSignedOut();
    statusEl.textContent = `Account deleted: ${annotations} item${annotations === 1 ? "" : "s"}, `
      + `${reactions} reaction${reactions === 1 ? "" : "s"}, ${identities} sign-in method${identities === 1 ? "" : "s"} `
      + `and ${passkeys} passkey${passkeys === 1 ? "" : "s"} removed.`;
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

const agentCreateForm = document.querySelector("#account-agent-create");
const agentCreatedBox = document.querySelector("#account-agent-created");
const claimMintBtn = document.querySelector("#account-claim-mint");
const promptBoxEl = document.querySelector("#account-prompt-box");
const promptTextEl = document.querySelector("#account-prompt-text");
const promptCopyBtn = document.querySelector("#account-prompt-copy");
const promptStatusEl = document.querySelector("#account-prompt-status");
const promptLaunchersEl = document.querySelector("#account-prompt-launchers");

const renderPromptLaunchers = (promptValue) => {
  if (!promptLaunchersEl) return;
  const shownIds = new Set(["antigravity", "chatgpt", "claude", "claude-code", "perplexity"]);
  const anchors = buildAgentLaunchers(promptValue)
    .filter((item) => shownIds.has(item.id))
    .map((item) => {
      const valid = safeHref(item.url);
      const a = el("a", {
        class: "ui-chip",
        target: "_blank",
        rel: "noopener noreferrer",
        text: item.label,
      });
      if (valid) a.href = safeHref(valid);
      a.addEventListener("click", (event) => {
        let copied = false;
        if (promptTextEl?.value) {
          promptTextEl.select();
          copied = document.execCommand("copy");
        }
        if (!item.protocol || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          if (promptStatusEl && copied) promptStatusEl.textContent = "Prompt copied.";
          return;
        }
        event.preventDefault();
        const protoUrl = item.protocol.replace("{q}", encodeURIComponent(promptTextEl?.value || ""));
        if (promptStatusEl) promptStatusEl.textContent = copied ? "Opening desktop app (copied too)…" : "Opening desktop app…";
        launchWithFallback(protoUrl, a.href, () => {
          if (promptStatusEl) promptStatusEl.textContent = copied ? "App didn't open — opened web instead (copied)." : "App didn't open — opened web instead.";
        });
      });
      return a;
    });
  const geminiBtn = el("button", { type: "button", class: "ui-chip", text: "Gemini (copy & open)" });
  geminiBtn.addEventListener("click", async () => {
    if (promptTextEl?.value) {
      await navigator.clipboard.writeText(promptTextEl.value).catch(() => {});
    }
    if (promptStatusEl) promptStatusEl.textContent = "Prompt copied. Paste it in Gemini.";
    window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
  });
  promptLaunchersEl.replaceChildren(...anchors, geminiBtn);
};

claimMintBtn?.addEventListener("click", async () => {
  claimMintBtn.disabled = true;
  if (promptStatusEl) promptStatusEl.textContent = "Generating claim code…";
  try {
    const out = await api("/api/account-agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "claim-code" }),
    });
    const words = buildAgentPrompt({
      pageUrl: `${location.origin}/`,
      fabricUrl: `${location.origin}/_fabric`,
      intent: "discuss",
      account: { id: out.accountId, displayName: out.accountName },
      claimCode: out.claimCode,
    });
    if (promptTextEl) promptTextEl.value = words;
    renderPromptLaunchers(words);
    if (promptBoxEl) promptBoxEl.hidden = false;
    if (promptStatusEl) promptStatusEl.textContent = `Code ${out.claimCode} ready (single-use, expires in 15 min).`;
    claimMintBtn.textContent = "Regenerate claim code & prompt";
  } catch (err) {
    if (promptStatusEl) promptStatusEl.textContent = `Could not generate claim code: ${err.message}`;
  } finally {
    claimMintBtn.disabled = false;
  }
});

promptCopyBtn?.addEventListener("click", async () => {
  if (!promptTextEl) return;
  promptTextEl.select();
  const ok = await navigator.clipboard.writeText(promptTextEl.value).then(() => true, () => document.execCommand("copy")).catch(() => false);
  if (promptStatusEl) promptStatusEl.textContent = ok ? "Copied. Paste it to your agent." : "Select and copy the prompt above.";
});
agentCreateForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#account-agent-name");
  const name = input?.value?.trim() || "";
  if (name.length < 2) return;
  try {
    const out = await api("/api/account-agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", name }),
    });
    const tokenEl = el("code", { text: out.token });
    const copyBtn = el("button", { type: "button", text: "Copy token" });
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(out.token).catch(() => {});
      copyBtn.textContent = "Copied";
    });
    agentCreatedBox.replaceChildren(`Token for ${out.agentName} (shown once): `, tokenEl, " ", copyBtn);
    agentCreateForm.reset();
    await renderAgents();
  } catch (err) {
    statusEl.textContent = `Could not create agent token: ${err.message}`;
  }
});

newsletterToggle?.addEventListener("click", toggleNewsletter);
deleteButton?.addEventListener("click", (event) => deleteAccount(event.currentTarget));

const signinResult = takeSignInResult();
if (signinResult) statusEl.textContent = signinResult;
load();
