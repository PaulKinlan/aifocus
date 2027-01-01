// Reader responses on essays: reactions, shared highlights, notes on
// passages and comments. Server side: functions/api/reader/*. Notes and
// comments need a signed-in account (functions/api/auth/*); reactions and
// highlights do not.
//
// Highlights are drawn with the CSS Custom Highlight API, so the article text
// is never modified. Browsers without it still get reactions, notes and
// comments; only the shading is missing. Notes are also shown beside the
// block they quote (see renderMarginNotes). Highlights are snapped to whole
// words and neighbouring ones merged into runs (highlight-runs.js); each
// block with highlights gets one count at its end of the people who marked
// text in it (see renderCounts), so a count never sits inside a word. Those
// elements are marked data-reader-ui and skipped by the text index.

import { findFallbackSpan, quotePatternFor } from "./quote-pattern.js";
import { blockQuote, countLabel, mergeRuns, snapToWords } from "./highlight-runs.js";
import { safeHref, safeImgSrc, safePostPath } from "./safe-href.js";
import { signInControls, takeSignInResult } from "./signin.js";
import { loadBlueskyDiscussion, renderWho } from "./bluesky-discussion.js";

const section = document.querySelector("#reader");
const content = document.querySelector(".e-content");
const toolbar = document.querySelector(".reader-toolbar");

const post = section?.dataset.post;
const statusEl = section?.querySelector(".reader-status");
const handoffEl = section?.querySelector("[data-handoff]");
const supportsHighlights = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";

let state = null;
let pendingQuote = null;
let pendingRange = null;
let activeInlineComposer = null;
let commentMentionAssist = null;

const setStatus = (text) => {
  if (statusEl) statusEl.textContent = text;
  if (handoffEl) {
    handoffEl.hidden = true;
    handoffEl.replaceChildren();
  }
};

// --- Agent @mentions -------------------------------------------------------

const getMentionTargets = () => {
  const site = state?.agents?.site || { handle: "aifocus", label: "Site agent (aifoc.us)" };
  const mine = Array.isArray(state?.agents?.mine) ? state.agents.mine : [];
  return [
    { handle: site.handle, label: site.label || "Site agent (aifoc.us)", kind: "site_agent" },
    ...mine.map((a) => ({
      handle: a.handle,
      label: `Your agent (${a.name})`,
      kind: "user_agent",
      agentName: a.name,
    })),
  ];
};

const renderTextWithMentions = (container, text) => {
  const str = String(text || "");
  const re = /(^|[^\w@.])(@[a-z0-9][a-z0-9._-]{0,47})\b/gi;
  let lastIndex = 0;
  let match;
  while ((match = re.exec(str)) !== null) {
    const lead = match[1] || "";
    const mention = match[2];
    const mentionStart = match.index + lead.length;
    if (mentionStart > lastIndex) {
      container.append(document.createTextNode(str.slice(lastIndex, mentionStart)));
    }
    const pill = document.createElement("span");
    pill.className = "reader-mention";
    pill.textContent = mention;
    container.append(pill);
    lastIndex = mentionStart + mention.length;
  }
  if (lastIndex < str.length) {
    container.append(document.createTextNode(str.slice(lastIndex)));
  }
};

const insertAtCursor = (textarea, token) => {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  const needSpace = before.length > 0 && !/[\s(]$/.test(before);
  const insertion = `${needSpace ? " " : ""}${token} `;
  textarea.value = `${before}${insertion}${after}`;
  const cursor = before.length + insertion.length;
  textarea.setSelectionRange(cursor, cursor);
  textarea.focus();
};

const attachMentionAssist = (textarea, barHost = null) => {
  const wrap = textarea.closest(".reader-textarea-wrap") || textarea.parentElement;
  if (wrap && !wrap.classList.contains("reader-textarea-wrap")) {
    wrap.classList.add("reader-textarea-wrap");
  }
  const bar = document.createElement("div");
  bar.className = "reader-mention-bar";
  const menu = document.createElement("ul");
  menu.className = "reader-mention-menu";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Mention an agent");
  menu.hidden = true;
  if (wrap) wrap.append(menu);
  if (barHost) barHost.replaceChildren(bar);
  else textarea.after(bar);

  let activeIndex = 0;
  let matches = [];
  let tokenStart = -1;

  const closeMenu = () => {
    menu.hidden = true;
    menu.replaceChildren();
    matches = [];
    tokenStart = -1;
  };

  const applyMention = (handle) => {
    const cursor = textarea.selectionStart ?? textarea.value.length;
    const before = tokenStart >= 0 ? textarea.value.slice(0, tokenStart) : textarea.value.slice(0, cursor);
    const after = textarea.value.slice(cursor);
    const insertion = `@${handle} `;
    textarea.value = `${before}${insertion}${after}`;
    const nextPos = before.length + insertion.length;
    textarea.setSelectionRange(nextPos, nextPos);
    closeMenu();
    textarea.focus();
  };

  const drawMenu = () => {
    if (!matches.length) {
      closeMenu();
      return;
    }
    menu.replaceChildren(
      ...matches.map((target, idx) => {
        const li = document.createElement("li");
        li.className = "reader-mention-option";
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(idx === activeIndex));
        const code = document.createElement("code");
        code.textContent = `@${target.handle}`;
        const desc = document.createElement("span");
        desc.textContent = target.label;
        li.append(code, desc);
        li.addEventListener("mousedown", (event) => {
          event.preventDefault();
          applyMention(target.handle);
        });
        return li;
      }),
    );
    menu.hidden = false;
  };

  const updateAutocomplete = () => {
    const pos = textarea.selectionStart ?? textarea.value.length;
    const slice = textarea.value.slice(0, pos);
    const m = /(?:^|[\s(])@([a-z0-9._-]*)$/i.exec(slice);
    if (!m) {
      closeMenu();
      return;
    }
    const query = m[1].toLowerCase();
    tokenStart = pos - m[1].length - 1;
    matches = getMentionTargets().filter(
      (t) => !query || t.handle.toLowerCase().includes(query) || t.label.toLowerCase().includes(query),
    );
    activeIndex = 0;
    drawMenu();
  };

  textarea.addEventListener("input", updateAutocomplete);
  textarea.addEventListener("click", updateAutocomplete);
  textarea.addEventListener("blur", () => {
    setTimeout(closeMenu, 120);
  });
  textarea.addEventListener("keydown", (event) => {
    if (menu.hidden || !matches.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % matches.length;
      drawMenu();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex = (activeIndex - 1 + matches.length) % matches.length;
      drawMenu();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      applyMention(matches[activeIndex].handle);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
    }
  });

  const syncBar = () => {
    const label = document.createElement("span");
    label.className = "reader-mention-label";
    label.textContent = "Mention:";
    const chips = getMentionTargets().map((target) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "reader-mention-chip";
      btn.textContent = `@${target.handle}`;
      btn.title = target.label;
      btn.addEventListener("click", () => insertAtCursor(textarea, `@${target.handle}`));
      return btn;
    });
    const parts = [label, ...chips];
    if (state?.viewer && (!state?.agents?.mine || state.agents.mine.length === 0)) {
      const connect = document.createElement("a");
      connect.className = "reader-mention-connect";
      const safeAcct = safePostPath("/account/#account-agents-section");
      if (safeAcct) connect.href = safePostPath(safeAcct);
      connect.textContent = "+ Connect your agent";
      parts.push(connect);
    }
    bar.replaceChildren(...parts);
  };
  syncBar();
  return { syncBar, closeMenu };
};

const reportSubmissionOutcome = (res, { baseMessage, quote = null, body = "" } = {}) => {
  const saved = res?.annotation || res;
  const mentions = Array.isArray(res?.mentions) ? res.mentions : [];
  const parts = [baseMessage];
  const siteMentioned = mentions.some((m) => m.kind === "site_agent");
  const userMentions = mentions.filter((m) => m.kind === "user_agent");
  if (siteMentioned) {
    parts.push(
      saved?.status === "approved"
        ? "@aifocus notified via Fabric inbox."
        : "@aifocus will be notified once approved.",
    );
  }
  setStatus(parts.join(" "));
  if (userMentions.length && handoffEl) {
    const nodes = userMentions.map((m) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "reader-mention-chip";
      btn.textContent = `Copy prompt for @${m.handle}`;
      btn.addEventListener("click", async () => {
        const pageUrl = `${window.location.origin}${post}`;
        const lines = [
          `I mentioned @${m.handle} on ${pageUrl} (comment id: ${saved?.id || "pending"}).`,
          ...(quote?.exact ? [`Passage: "${quote.exact}"`] : []),
          ...(body ? [`My comment: ${body}`] : []),
          `Poll GET ${window.location.origin}/_fabric/agents/mentions?post=${encodeURIComponent(post)} with Authorization: Bearer <your-token>, then reply via POST ${window.location.origin}/api/reader/annotations with {"post": "${post}", "type": "comment", "parentId": "${saved?.id || ""}", "body": "..."} (comments scope).`,
        ];
        await navigator.clipboard?.writeText(lines.join("\n")).catch(() => {});
        btn.textContent = `Copied for @${m.handle}`;
        setTimeout(() => {
          btn.textContent = `Copy prompt for @${m.handle}`;
        }, 1800);
      });
      return btn;
    });
    handoffEl.replaceChildren(...nodes);
    handoffEl.hidden = false;
  }
};

const api = async (path, options = {}) => {
  const res = await fetch(path, {
    ...options,
    headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}) },
    credentials: "same-origin",
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON error body.
  }
  if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
  return body;
};

// --- Text index over the article -------------------------------------------

const BLOCKS = "p, li, blockquote, pre, figure, h2, h3, h4, h5, h6, table";

// Concatenated text of every text node in the article, with the node and
// offset where each one starts, so offsets in the string map back to a Range.
// `block` is the paragraph-level element a node sits in, and `breaks` holds
// the offsets where the block changes from one node to the next: the text
// has no separator there, so word snapping needs to be told.
const buildTextIndex = () => {
  const nodes = [];
  const breaks = new Set();
  let text = "";
  let lastBlock;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("[data-reader-ui], .subscribe-strip, .subscribe-callout")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const block = node.parentElement?.closest(BLOCKS) ?? null;
    if (nodes.length && block !== lastBlock) breaks.add(text.length);
    lastBlock = block;
    nodes.push({ node, start: text.length, end: text.length + node.data.length, block });
    text += node.data;
  }
  return { nodes, text, breaks, isBreak: (i) => breaks.has(i) };
};

const locate = (index, offset) => {
  let lo = 0;
  let hi = index.nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index.nodes[mid].start <= offset) lo = mid;
    else hi = mid - 1;
  }
  const entry = index.nodes[lo];
  return { node: entry.node, offset: Math.min(offset - entry.start, entry.node.data.length) };
};

// Offset in the index text of a (node, offset) boundary point: the start of
// the first indexed text node at or after it.
const offsetOf = (index, node, offset) => {
  if (node.nodeType === Node.TEXT_NODE) {
    const entry = index.nodes.find((e) => e.node === node);
    if (entry) return entry.start + offset;
  }
  const point = document.createRange();
  point.setStart(node, offset);
  const entry = index.nodes.find((e) => point.comparePoint(e.node, 0) >= 0);
  return entry ? entry.start : index.text.length;
};

const similarity = (a, b) => {
  const x = a.replace(/\s+/g, " ").trim();
  const y = b.replace(/\s+/g, " ").trim();
  let n = 0;
  while (n < x.length && n < y.length && x[x.length - 1 - n] === y[y.length - 1 - n]) n += 1;
  return n;
};

// Find the offsets in the index text of a stored quote. Whitespace is
// matched loosely; when the quote occurs more than once, the occurrence whose
// surrounding text best matches the stored prefix and suffix wins.
const findSpan = (index, quote) => {
  const pattern = quotePatternFor(quote.exact);
  if (!pattern) return null;
  // matchAll works from a copy, but reset anyway so the shared pattern cannot
  // carry a stale position into the next note.
  pattern.lastIndex = 0;
  let best = null;
  for (const match of index.text.matchAll(pattern)) {
    const before = index.text.slice(Math.max(0, match.index - 64), match.index);
    const after = index.text.slice(match.index + match[0].length, match.index + match[0].length + 64);
    const score =
      similarity(before, quote.prefix || "") +
      similarity([...after].reverse().join(""), [...(quote.suffix || "")].reverse().join(""));
    if (!best || score > best.score) best = { start: match.index, end: match.index + match[0].length, score };
  }
  return best;
};

const rangeFor = (index, span) => {
  const start = locate(index, span.start);
  const end = locate(index, span.end);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
};

const findRange = (index, quote) => {
  const span = findSpan(index, quote);
  return span ? rangeFor(index, span) : null;
};

const findNoteAnchor = (index, quote) => {
  const exact = findSpan(index, quote);
  if (exact) return { span: exact, edited: false };
  const fallback = findFallbackSpan(index.text, quote);
  return fallback ? { span: fallback, edited: true } : null;
};

// A Text Fragment link (#:~:text=) that opens the post scrolled to the quote.
const fragmentLink = (quote) => {
  const enc = (s) => encodeURIComponent(s).replace(/-/g, "%2D").replace(/,/g, "%2C");
  const words = quote.exact.trim().split(/\s+/);
  const text = words.length > 12
    ? `${enc(words.slice(0, 5).join(" "))},${enc(words.slice(-5).join(" "))}`
    : enc(words.join(" "));
  return `${post}#:~:text=${text}`;
};

// --- Rendering --------------------------------------------------------------

// Passages are snapped to whole words and merged into runs (see
// highlight-runs.js): readers seldom select exactly the same words, and on a
// phone a selection often ends part way through a word.
const runsFor = (index, highlights) => {
  const spans = [];
  for (const h of highlights) {
    const span = findSpan(index, h);
    if (span) spans.push({ start: span.start, end: span.end, people: h.people ?? [], mine: h.mine });
  }
  return mergeRuns(index.text, spans, index.isBreak);
};

// The blocks a run of text touches, ignoring whitespace-only nodes between
// blocks.
const blocksOf = (index, run) => {
  const blocks = new Set();
  for (const entry of index.nodes) {
    if (entry.start >= run.end) break;
    if (entry.start + entry.node.data.length <= run.start || !entry.block) continue;
    if (!entry.node.data.trim()) continue;
    blocks.add(entry.block);
  }
  return blocks;
};

const removeCounts = () => {
  for (const old of content.querySelectorAll(".reader-hl-count")) old.remove();
};

// One count per block with highlighted text in it: the number of distinct
// people who marked any part of the block. It goes at the end of the block,
// after its last word, so it never splits a word or a phrase, however many
// separate passages the block holds. It is a real element (the Custom
// Highlight API cannot draw text), marked data-reader-ui so the text index,
// quote capture and margin notes skip it.
const renderCounts = (index, runs) => {
  const perBlock = new Map();
  for (const run of runs) {
    if (run.people.size === 0) continue;
    for (const block of blocksOf(index, run)) {
      const entry = perBlock.get(block) ?? { people: new Set(), mine: false };
      for (const p of run.people) entry.people.add(p);
      entry.mine ||= run.mine;
      perBlock.set(block, entry);
    }
  }
  for (const [block, { people, mine }] of perBlock) {
    const count = people.size;
    const badge = document.createElement("span");
    badge.className = "reader-hl-count";
    badge.dataset.readerUi = "";
    badge.title = countLabel(count, mine);
    const visible = document.createElement("span");
    visible.setAttribute("aria-hidden", "true");
    visible.textContent = String(count);
    const label = document.createElement("span");
    label.className = "visually-hidden";
    label.textContent = ` (${badge.title})`;
    badge.append(visible, label);
    if (block.matches("pre, table, figure")) {
      // Text added inside these would change what they show; put the count
      // on its own line after the block instead.
      const line = document.createElement("p");
      line.className = "reader-hl-count-line";
      line.dataset.readerUi = "";
      line.append(badge);
      block.after(line);
    } else {
      // In a list item, before any nested list, so the count stays with the
      // item's own text.
      const nested = block.matches("li") ? block.querySelector(":scope > ul, :scope > ol") : null;
      if (nested) nested.before(badge);
      else block.append(badge);
    }
  }
};

const snappedRange = (index, quote) => {
  const span = findSpan(index, quote);
  return span ? rangeFor(index, snapToWords(index.text, span.start, span.end, index.isBreak)) : null;
};

const applyHighlights = () => {
  if (!state) return;
  removeCounts();
  for (const old of content.querySelectorAll(".reader-hl-count-line")) old.remove();
  // Counts are only ever appended between elements, never inside a text
  // node, so the index built here stays valid after renderCounts.
  const index = buildTextIndex();
  const runs = runsFor(index, state.highlights);
  renderCounts(index, runs);
  if (!supportsHighlights) return;
  const tiers = { "reader-shared-1": [], "reader-shared-2": [], "reader-shared-3": [], "reader-mine": [], "reader-note": [] };
  // Your own passages keep their own shading inside a merged run.
  for (const h of state.highlights) {
    if (!h.mine) continue;
    const range = snappedRange(index, h);
    if (range) tiers["reader-mine"].push(range);
  }
  for (const run of runs) {
    const count = run.people.size;
    const range = rangeFor(index, run);
    if (count >= 5) tiers["reader-shared-3"].push(range);
    else if (count >= 2) tiers["reader-shared-2"].push(range);
    else if (count >= 1 && !run.mine) tiers["reader-shared-1"].push(range);
  }
  for (const note of state.notes) {
    if (note.resolved) continue;
    const range = note.quote && findRange(index, note.quote);
    if (range) tiers["reader-note"].push(range);
  }
  for (const [name, ranges] of Object.entries(tiers)) {
    CSS.highlights.set(name, new Highlight(...ranges));
  }
};

const STATUS_LABELS = {
  pending: "Awaiting approval, only you can see this",
  rejected: "Not published",
  spam: "Not published",
};

const blueskyShareIntentUrl = ({ body, quote } = {}) => {
  const pageUrl = new URL(post || "/", window.location.origin).href;
  const cleanBody = String(body || "").trim();
  const maxContentLen = Math.max(40, 290 - pageUrl.length - 4);
  let draft = cleanBody;
  if (quote?.exact) {
    const q = shorten(String(quote.exact).trim(), 90);
    draft = cleanBody ? `"${q}"\n\n${cleanBody}` : `"${q}"`;
  }
  const trimmed = draft.length > maxContentLen ? shorten(draft, maxContentLen) : draft;
  const full = trimmed ? `${trimmed}\n\n${pageUrl}` : pageUrl;
  return safeHref(`https://bsky.app/intent/compose?text=${encodeURIComponent(full)}`);
};

// Sign-in options link back to this essay.
const signInOptions = (providers) =>
  signInControls(providers, post, {
    includePasskey: state.passkeyAvailable !== false,
    onPasskeySignIn: () => location.reload(),
    onPasskeyError: (msg) => setStatus(msg),
  });


const renderAccount = () => {
  const box = section.querySelector("[data-account]");
  const form = section.querySelector('[data-form="comment"]');
  if (item.canResolve && !item.resolved) {
    const resolveBtn = document.createElement("button");
    resolveBtn.type = "button";
    resolveBtn.dataset.marginResolve = "";
    resolveBtn.textContent = "Resolve";
    resolveBtn.addEventListener("click", () => toggleResolved(item.id, true));
    meta.append(resolveBtn);
  }
  if (state.viewer) {
    if (state.viewer.newsletterSubscribed) {
      try {
        localStorage.setItem("aifocus_subscribed", "1");
      } catch {}
      document.documentElement.dataset.subscribed = "1";
    }
    const signedIn = document.createElement("span");
    signedIn.append("Signed in as ", renderWho(state.viewer, "you"));
    const out = document.createElement("button");
    out.type = "button";
    out.textContent = "Sign out";
    out.addEventListener("click", signOut);
    const account = document.createElement("a");
    account.href = "/account/";
    account.textContent = "Your account";
    box.replaceChildren(signedIn, account, out);
    form.hidden = false;
    commentMentionAssist?.syncBar();
  } else {
    const intro = document.createElement("p");
    intro.textContent = state.providers.length || state.passkeyAvailable
      ? "Sign in to comment or add notes. Your name and avatar from that account are shown with what you write."
      : "Comments are not available right now.";
    box.replaceChildren(intro, ...signInOptions(state.providers));
    form.hidden = true;
  }
};

// One inline reply form at a time, opened under the comment being answered.
let openReplyForm = null;

const closeReplyForm = () => {
  openReplyForm?.remove();
  openReplyForm = null;
};

const renderReplyForm = (item, li) => {
  const form = document.createElement("form");
  form.className = "reader-form reader-reply-form";
  const replyId = `reader-reply-${item.id.slice(0, 8)}`;
  const label = document.createElement("label");
  label.setAttribute("for", replyId);
  label.textContent = `Reply to ${item.name || "this comment"}`;
  const wrap = document.createElement("div");
  wrap.className = "reader-textarea-wrap";
  const textarea = document.createElement("textarea");
  textarea.id = replyId;
  textarea.name = "body";
  textarea.rows = 3;
  textarea.maxLength = 2000;
  textarea.required = true;
  textarea.placeholder = "Write a reply… type @aifocus or @your-agent";
  wrap.append(textarea);
  const mentionSlot = document.createElement("div");
  const actions = document.createElement("div");
  actions.className = "ui-cluster";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => {
    closeReplyForm();
    li.querySelector(":scope > .reader-meta [data-reply]")?.focus();
  });
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = "Post reply";
  actions.append(cancel, submit);
  form.append(label, wrap, mentionSlot, actions);
  attachMentionAssist(textarea, mentionSlot);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const replyBody = textarea.value;
      const res = await createAnnotation({ type: "comment", parentId: item.id, body: replyBody });
      closeReplyForm();
      reportSubmissionOutcome(res, {
        baseMessage: res?.annotation?.status === "approved"
          ? "Reply posted."
          : "Reply saved. Other readers will see it once it is approved.",
        body: replyBody,
      });
    } catch (err) {
      submit.disabled = false;
      setStatus(err.message);
    }
  });
  return form;
};

const renderItem = (item, depth = 0, textIndex = null) => {
  const li = document.createElement("li");
  li.className = "reader-item";
  li.dataset.id = item.id;
  const isEditedNote = Boolean(item.type === "note" && item.quote && textIndex && !findSpan(textIndex, item.quote));
  if (item.quote) {
    const quote = document.createElement("blockquote");
    if (isEditedNote) {
      quote.textContent = item.quote.exact;
    } else {
      const link = document.createElement("a");
      link.href = fragmentLink(item.quote);
      link.textContent = item.quote.exact;
      quote.append(link);
    }
    li.append(quote);
  }
  if (item.body) {
    const body = document.createElement("p");
    renderTextWithMentions(body, item.body);
    li.append(body);
  }
  const meta = document.createElement("p");
  meta.className = "reader-meta";
  const who = renderWho(item, "Anonymous reader");
  const when = document.createElement("time");
  when.dateTime = new Date(item.createdAt).toISOString();
  when.textContent = new Date(item.createdAt).toLocaleDateString();
  meta.append(who);
  if (item.isAuthor) {
    const author = document.createElement("span");
    author.className = "reader-badge reader-badge-author";
    author.textContent = "Author";
    meta.append(author);
  }
  if (item.isAgent) {
    const agentBadge = document.createElement("span");
    agentBadge.className = "reader-badge";
    agentBadge.textContent = "Agent";
    meta.append(agentBadge);
  }
  meta.append(when);
  if (isEditedNote) {
    const edited = document.createElement("span");
    edited.className = "reader-badge";
    edited.textContent = "Passage edited";
    meta.append(edited);
  }
  if (item.resolved) {
    const resolvedBadge = document.createElement("span");
    resolvedBadge.className = "reader-badge reader-badge-resolved";
    resolvedBadge.textContent = item.resolvedBy ? `Resolved by ${item.resolvedBy}` : "Resolved";
    meta.append(resolvedBadge);
  }
  if (item.mine && STATUS_LABELS[item.status]) {
    const badge = document.createElement("span");
    badge.className = "reader-badge";
    badge.textContent = STATUS_LABELS[item.status];
    meta.append(badge);
  }
  // Comments and inline notes can be replied to by any signed-in reader, at
  // any depth. Replies are moderated like comments.
  if ((item.type === "comment" || item.type === "note") && state.viewer) {
    const reply = document.createElement("button");
    reply.type = "button";
    reply.dataset.reply = "";
    reply.textContent = "Reply";
    reply.addEventListener("click", () => {
      const existing = openReplyForm?.parentElement === li;
      closeReplyForm();
      if (existing) return;
      openReplyForm = renderReplyForm(item, li);
      meta.after(openReplyForm);
      openReplyForm.querySelector("textarea").focus();
    });
    meta.append(reply);
  }
  if (item.canResolve) {
    const resolveBtn = document.createElement("button");
    resolveBtn.type = "button";
    resolveBtn.dataset.resolve = "";
    resolveBtn.textContent = item.resolved ? "Reopen" : "Resolve";
    resolveBtn.addEventListener("click", () => toggleResolved(item.id, !item.resolved));
    meta.append(resolveBtn);
  }
  if (item.mine) {
    const shareHref = safeHref(blueskyShareIntentUrl(item));
    if (shareHref) {
      const share = document.createElement("a");
      share.className = "reader-bsky-share";
      share.href = shareHref;
      share.target = "_blank";
      share.rel = "noopener noreferrer";
      share.textContent = "Share on Bluesky";
      meta.append(share);
    }
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "Delete";
    del.addEventListener("click", () => removeAnnotation(item.id));
    meta.append(del);
  }
  li.append(meta);
  if (item.replies?.length) {
    const list = document.createElement("ol");
    list.className = "reader-list reader-replies";
    // Indent stops growing after a few levels so deep threads stay readable
    // on narrow screens; the tree itself has no depth limit.
    if (depth >= 3) list.classList.add("reader-replies-flat");
    list.setAttribute("aria-label", item.replies.length === 1 ? "1 reply" : `${item.replies.length} replies`);
    list.append(...item.replies.map((reply) => renderItem(reply, depth + 1, textIndex)));
    li.append(list);
  }
  return li;
};

// --- Notes beside the passage they quote ---------------------------------------

// Switch to the right-hand gutter on laptops/desktops so notes stay visible
// alongside the essay instead of collapsing below paragraphs.
const wideEnough = () => document.documentElement.clientWidth >= 1040;

const blockFor = (range) => {
  const start = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
  const block = start?.closest(BLOCKS);
  return block && content.contains(block) ? block : null;
};

const shorten = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

let openMarginReplyForm = null;
let marginRelayout = () => {};

const closeMarginReplyForm = () => {
  if (!openMarginReplyForm) return;
  openMarginReplyForm.remove();
  openMarginReplyForm = null;
  marginRelayout();
};

const renderMarginReplyForm = (targetItem, hostMeta, relayout) => {
  const form = document.createElement("form");
  form.className = "reader-margin-reply-form";
  const replyId = `reader-margin-reply-${targetItem.id.slice(0, 8)}`;
  const label = document.createElement("label");
  label.className = "visually-hidden";
  label.setAttribute("for", replyId);
  label.textContent = `Reply to ${targetItem.name || "this note"}`;
  const textarea = document.createElement("textarea");
  textarea.id = replyId;
  textarea.name = "body";
  textarea.rows = 2;
  textarea.maxLength = 2000;
  textarea.required = true;
  textarea.placeholder = "Write a reply…";
  const actions = document.createElement("div");
  actions.className = "reader-margin-reply-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => {
    closeMarginReplyForm();
    hostMeta.querySelector("[data-margin-reply]")?.focus();
  });
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = "Post";
  actions.append(cancel, submit);
  form.append(label, textarea, actions);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const replyBody = textarea.value;
      const res = await createAnnotation({ type: "comment", parentId: targetItem.id, body: replyBody });
      closeMarginReplyForm();
      reportSubmissionOutcome(res, {
        baseMessage: res?.annotation?.status === "approved"
          ? "Reply posted."
          : "Reply saved. Other readers will see it once it is approved.",
        body: replyBody,
      });
    } catch (err) {
      submit.disabled = false;
      setStatus(err.message);
    }
  });
  textarea.addEventListener("input", () => relayout());
  return form;
};

const renderMarginMeta = (item, relayout, edited = false) => {
  const meta = document.createElement("p");
  meta.className = "reader-meta";
  meta.append(renderWho(item, "Anonymous reader"));
  if (item.isAuthor) {
    const author = document.createElement("span");
    author.className = "reader-badge reader-badge-author";
    author.textContent = "Author";
    meta.append(author);
  }
  if (item.isAgent) {
    const agentBadge = document.createElement("span");
    agentBadge.className = "reader-badge";
    agentBadge.textContent = "Agent";
    meta.append(agentBadge);
  }
  if (edited) {
    const editedBadge = document.createElement("span");
    editedBadge.className = "reader-badge";
    editedBadge.textContent = "Passage edited";
    meta.append(editedBadge);
  }
  if (item.mine && STATUS_LABELS[item.status]) {
    const badge = document.createElement("span");
    badge.className = "reader-badge";
    badge.textContent = STATUS_LABELS[item.status];
    meta.append(badge);
  }
  if (item.canResolve && !item.resolved) {
    const resolveBtn = document.createElement("button");
    resolveBtn.type = "button";
    resolveBtn.dataset.marginResolve = "";
    resolveBtn.textContent = "Resolve";
    resolveBtn.addEventListener("click", () => toggleResolved(item.id, true));
    meta.append(resolveBtn);
  }
  if (state.viewer) {
    const reply = document.createElement("button");
    reply.type = "button";
    reply.dataset.marginReply = "";
    reply.textContent = "Reply";
    reply.addEventListener("click", () => {
      const existing = openMarginReplyForm?.previousElementSibling === meta;
      closeMarginReplyForm();
      if (existing) return;
      openMarginReplyForm = renderMarginReplyForm(item, meta, relayout);
      meta.after(openMarginReplyForm);
      relayout();
      openMarginReplyForm.querySelector("textarea").focus();
    });
    meta.append(reply);
  }
  return meta;
};

const renderMarginReply = (reply, relayout) => {
  const li = document.createElement("li");
  li.className = "reader-margin-reply";
  const body = document.createElement("p");
  renderTextWithMentions(body, reply.body);
  li.append(body, renderMarginMeta(reply, relayout));
  if (reply.replies?.length) {
    const nested = document.createElement("ol");
    nested.className = "reader-margin-replies";
    nested.append(...reply.replies.map((r) => renderMarginReply(r, relayout)));
    li.append(nested);
  }
  return li;
};

const renderMarginNote = (note, relayout, edited = false) => {
  const item = document.createElement("li");
  item.className = "reader-margin-note-item";
  const quote = document.createElement("blockquote");
  quote.textContent = shorten(note.quote.exact, 90);
  const body = document.createElement("p");
  renderTextWithMentions(body, note.body);
  item.append(quote, body, renderMarginMeta(note, relayout, edited));
  if (note.replies?.length) {
    const replies = document.createElement("ol");
    replies.className = "reader-margin-replies";
    replies.append(...note.replies.map((r) => renderMarginReply(r, relayout)));
    item.append(replies);
  }
  return item;
};

// Each block with notes gets one <aside>. On a wide window (>= 1040px) the
// asides are appended as direct children of .e-content and absolutely
// positioned in the right-hand gutter level with their anchor block (never
// inserted before <li> inside lists, keeping HTML valid). On narrow windows
// each follows its block as a collapsed <details> disclosure.
const renderMarginNotes = () => {
  for (const old of content.querySelectorAll(".reader-margin-notes, .reader-gutter-bar")) old.remove();
  openMarginReplyForm = null;
  marginRelayout = () => {};
  const activeNotes = state?.notes?.filter((n) => !n.resolved) ?? [];
  if (!activeNotes.length) {
    content.classList.remove("reader-has-margin-notes");
    return;
  }
  const index = buildTextIndex();
  const groups = new Map();
  for (const note of activeNotes) {
    const anchor = note.quote && findNoteAnchor(index, note.quote);
    const range = anchor && rangeFor(index, anchor.span);
    const block = range && blockFor(range);
    if (!block) continue;
    if (!groups.has(block)) groups.set(block, []);
    groups.get(block).push({ note, edited: Boolean(anchor.edited) });
  }
  if (groups.size === 0) {
    content.classList.remove("reader-has-margin-notes");
    return;
  }
  const wide = wideEnough();
  content.classList.toggle("reader-has-margin-notes", wide);
  const ordered = [...groups].sort(([a], [b]) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

  const entries = [];
  const allDetails = [];
  const totalNotes = ordered.reduce((n, [, list]) => n + list.length, 0);
  let gutterBar = null;
  let toggleAllBtn = null;

  const syncToggleAll = () => {
    if (!toggleAllBtn) return;
    const anyOpen = allDetails.some((d) => d.open);
    toggleAllBtn.setAttribute("aria-expanded", String(anyOpen));
    toggleAllBtn.textContent = anyOpen
      ? `Collapse notes (${totalNotes})`
      : `Expand notes (${totalNotes})`;
  };

  const relayout = () => {
    if (!wide) return;
    const contentTop = content.getBoundingClientRect().top;
    const boxes = entries.map(({ aside, block }) => ({
      aside,
      top: Math.max(0, block.getBoundingClientRect().top - contentTop),
      height: aside.offsetHeight,
    }));
    let lastBottom = gutterBar ? gutterBar.offsetHeight + 8 : -Infinity;
    for (const { aside, top, height } of boxes) {
      const start = Math.max(top, lastBottom + 10);
      aside.style.top = `${start}px`;
      lastBottom = start + height;
    }
  };
  marginRelayout = relayout;

  if (wide) {
    gutterBar = document.createElement("div");
    gutterBar.className = "reader-gutter-bar";
    gutterBar.dataset.readerUi = "";
    toggleAllBtn = document.createElement("button");
    toggleAllBtn.type = "button";
    toggleAllBtn.className = "reader-gutter-toggle";
    toggleAllBtn.addEventListener("click", () => {
      const nextOpen = !allDetails.some((d) => d.open);
      for (const d of allDetails) d.open = nextOpen;
      syncToggleAll();
      relayout();
    });
    gutterBar.append(toggleAllBtn);
    content.append(gutterBar);
  }

  for (const [block, noteEntries] of ordered) {
    const aside = document.createElement("aside");
    aside.className = "reader-margin-notes";
    aside.dataset.readerUi = "";
    aside.setAttribute("aria-label", noteEntries.length === 1 ? "Note on this passage" : `${noteEntries.length} notes on this passage`);
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    const replyCount = noteEntries.reduce((n, entry) => n + (entry.note.replies?.length || 0), 0);
    const replyLabel = replyCount ? ` · ${replyCount} ${replyCount === 1 ? "reply" : "replies"}` : "";
    summary.textContent =
      noteEntries.length === 1
        ? `1 note${replyLabel}`
        : `${noteEntries.length} notes${replyLabel}`;
    const list = document.createElement("ul");
    list.append(...noteEntries.map((entry) => renderMarginNote(entry.note, relayout, entry.edited)));
    details.append(summary, list);
    details.addEventListener("toggle", () => {
      syncToggleAll();
      relayout();
    });
    allDetails.push(details);
    aside.append(details);
    if (wide) {
      details.open = true;
      content.append(aside);
      entries.push({ aside, block });
    } else if (block.matches("li")) {
      block.append(aside);
    } else {
      block.after(aside);
    }
  }
  if (wide) {
    syncToggleAll();
    relayout();
  }
};

const renderResolvedGroup = (items, textIndex) => {
  if (!items.length) return null;
  const details = document.createElement("details");
  details.className = "reader-resolved-group";
  const summary = document.createElement("summary");
  summary.textContent = `Resolved (${items.length})`;
  const list = document.createElement("ol");
  list.className = "reader-list";
  list.append(...items.map((item) => renderItem(item, 0, textIndex)));
  details.append(summary, list);
  return details;
};

const render = () => {
  for (const button of section.querySelectorAll(".reader-reaction")) {
    const kind = button.dataset.kind;
    button.querySelector(".reader-count").textContent = String(state.reactions[kind] ?? 0);
    button.setAttribute("aria-pressed", String(state.myReactions.includes(kind)));
  }
  const textIndex = buildTextIndex();
  for (const old of section.querySelectorAll(".reader-resolved-group")) old.remove();
  const openNotes = state.notes.filter((n) => !n.resolved);
  const resolvedNotes = state.notes.filter((n) => n.resolved);
  const notesWrap = section.querySelector(".reader-notes");
  notesWrap.hidden = state.notes.length === 0;
  section.querySelector('[data-list="notes"]').replaceChildren(...openNotes.map((n) => renderItem(n, 0, textIndex)));
  const resolvedNotesEl = renderResolvedGroup(resolvedNotes, textIndex);
  if (resolvedNotesEl) notesWrap.append(resolvedNotesEl);
  // A refresh rebuilds the list; an open reply form is dropped with it.
  openReplyForm = null;
  const openComments = state.comments.filter((c) => !c.resolved);
  const resolvedComments = state.comments.filter((c) => c.resolved);
  const commentsList = section.querySelector('[data-list="comments"]');
  commentsList.replaceChildren(...openComments.map((c) => renderItem(c, 0, textIndex)));
  const resolvedCommentsEl = renderResolvedGroup(resolvedComments, textIndex);
  if (resolvedCommentsEl) commentsList.after(resolvedCommentsEl);
  renderAccount();
  applyHighlights();
  renderMarginNotes();
};

const loadBluesky = async () => {
  const box = section.querySelector("[data-bluesky]");
  if (!box) return;
  await loadBlueskyDiscussion(box, post, { shareUrl: blueskyShareIntentUrl({}) });
};

// The editor is a separate script, so only the site's author downloads it.
let editorAsked = false;
const loadEditor = async () => {
  if (!state.canEdit || editorAsked || !section.dataset.editor) return;
  editorAsked = true;
  try {
    const { mountEssayEditor } = await import(section.dataset.editor);
    mountEssayEditor({ content, post, api });
  } catch (err) {
    console.error("essay editor failed to load", err);
  }
};

const refresh = async () => {
  state = await api(`/api/reader/state?post=${encodeURIComponent(post)}`);
  render();
  loadEditor();
};

// --- Actions ----------------------------------------------------------------

const toggleReaction = async (button) => {
  const kind = button.dataset.kind;
  const on = button.getAttribute("aria-pressed") !== "true";
  button.disabled = true;
  try {
    const res = await api("/api/reader/reactions", {
      method: "POST",
      body: JSON.stringify({ post, kind, on }),
    });
    state.reactions[kind] = res.count;
    state.myReactions = on
      ? [...new Set([...state.myReactions, kind])]
      : state.myReactions.filter((k) => k !== kind);
    render();
  } catch (err) {
    setStatus(err.message);
  } finally {
    button.disabled = false;
  }
};

const signOut = async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    await refresh();
    setStatus("Signed out.");
  } catch (err) {
    setStatus(err.message);
  }
};

const createAnnotation = async (payload) => {
  const res = await api("/api/reader/annotations", {
    method: "POST",
    body: JSON.stringify({ post, ...payload }),
  });
  await refresh();
  return res;
};

// --- Inline paragraph triggers & composer ----------------------------------

const closeInlineComposer = () => {
  if (activeInlineComposer) {
    activeInlineComposer.remove();
    activeInlineComposer = null;
  }
};

const quoteFromBlock = (block) => blockQuote(buildTextIndex(), (node) => block.contains(node));

const openInlineComposer = ({ block, quote }) => {
  if (!block || !quote?.exact) return;
  closeInlineComposer();
  const composer = document.createElement("div");
  composer.className = "reader-inline-composer ui-card";
  composer.dataset.readerUi = "";

  const head = document.createElement("div");
  head.className = "reader-inline-composer-head";
  const title = document.createElement("strong");
  title.textContent = "Comment inline";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "Close";
  closeBtn.addEventListener("click", closeInlineComposer);
  head.append(title, closeBtn);

  const bq = document.createElement("blockquote");
  bq.className = "reader-inline-quote";
  bq.textContent = quote.exact;

  composer.append(head, bq);

  if (!state?.viewer) {
    const signin = document.createElement("div");
    signin.className = "ui-stack-sm";
    const intro = document.createElement("p");
    intro.className = "ui-note";
    intro.textContent = "Sign in to post an inline comment or mention an agent.";
    signin.append(intro, ...signInOptions(state?.providers || []));
    composer.append(signin);
  } else {
    const form = document.createElement("form");
    form.className = "reader-form";
    const textareaId = "reader-inline-body";
    const label = document.createElement("label");
    label.setAttribute("for", textareaId);
    label.textContent = "Comment or note";
    const wrap = document.createElement("div");
    wrap.className = "reader-textarea-wrap";
    const textarea = document.createElement("textarea");
    textarea.id = textareaId;
    textarea.name = "body";
    textarea.rows = 3;
    textarea.maxLength = 2000;
    textarea.required = true;
    textarea.placeholder = "Add an inline comment… type @aifocus or @your-agent";
    wrap.append(textarea);
    const mentionSlot = document.createElement("div");
    const shareLabel = document.createElement("label");
    shareLabel.className = "reader-checkbox";
    const shareBox = document.createElement("input");
    shareBox.type = "checkbox";
    shareBox.name = "shareOnBluesky";
    shareBox.value = "1";
    const shareText = document.createElement("span");
    shareText.textContent = "Open Bluesky composer to share this after posting";
    shareLabel.append(shareBox, shareText);

    const actions = document.createElement("div");
    actions.className = "ui-cluster";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", closeInlineComposer);
    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.textContent = "Post inline comment";
    actions.append(submitBtn, cancelBtn);

    const small = document.createElement("p");
    small.className = "reader-small";
    small.textContent = "Notes are reviewed before other readers see them.";

    form.append(label, wrap, mentionSlot, shareLabel, actions, small);
    attachMentionAssist(textarea, mentionSlot);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      submitBtn.disabled = true;
      const bodyText = textarea.value;
      const shareOnBluesky = shareBox.checked;
      try {
        const res = await createAnnotation({ type: "note", quote, body: bodyText });
        closeInlineComposer();
        window.getSelection()?.removeAllRanges();
        if (shareOnBluesky) {
          const intentUrl = safeHref(blueskyShareIntentUrl({ body: bodyText, quote }));
          if (intentUrl) window.open(intentUrl, "_blank", "noopener,noreferrer");
        }
        reportSubmissionOutcome(res, {
          baseMessage: res?.annotation?.status === "approved"
            ? "Inline comment posted."
            : "Inline comment saved. Other readers will see it once it is approved.",
          quote,
          body: bodyText,
        });
      } catch (err) {
        submitBtn.disabled = false;
        setStatus(err.message);
      }
    });

    composer.append(form);
    setTimeout(() => textarea.focus(), 0);
  }

  block.after(composer);
  activeInlineComposer = composer;
  composer.scrollIntoView({ block: "nearest", behavior: "smooth" });
};

let triggersMounted = false;
const mountParagraphTriggers = () => {
  if (triggersMounted || !content) return;
  triggersMounted = true;
  const blocks = content.querySelectorAll(":scope > p, :scope > blockquote");
  for (const block of blocks) {
    if (block.closest(".subscribe-callout, .subscribe-strip, .ewa-demo, .warning-banner, figure, details, aside")) {
      continue;
    }
    const text = (block.textContent || "").replace(/\s+/g, " ").trim();
    if (text.length < 24) continue;
    block.classList.add("reader-block-host");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "reader-inline-trigger";
    trigger.dataset.readerUi = "";
    trigger.setAttribute("aria-label", "Comment inline on this passage");
    trigger.title = "Comment inline";
    trigger.textContent = "+";
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      const quote = quoteFromBlock(block);
      if (quote) openInlineComposer({ block, quote });
    });
    block.append(trigger);
  }
};

const removeAnnotation = async (id) => {
  try {
    await api(`/api/reader/annotations?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await refresh();
    setStatus("Deleted.");
  } catch (err) {
    setStatus(err.message);
  }
};

const toggleResolved = async (id, resolved) => {
  try {
    await api("/api/reader/annotations", {
      method: "PATCH",
      body: JSON.stringify({ id, resolved }),
    });
    await refresh();
    setStatus(resolved ? "Resolved." : "Reopened.");
  } catch (err) {
    setStatus(err.message);
  }
};

// Capture a Range as { exact, prefix, suffix } if it lies inside the article.
const captureRange = (range) => {
  if (!range || range.collapsed || !content.contains(range.commonAncestorContainer)) return null;
  // The quote comes from the text index, not range.toString(), so note text
  // inside a selection (see renderMarginNotes) is left out of it.
  const index = buildTextIndex();
  const { text } = index;
  const rawStart = offsetOf(index, range.startContainer, range.startOffset);
  const rawEnd = Math.max(rawStart, offsetOf(index, range.endContainer, range.endOffset));
  const raw = text.slice(rawStart, rawEnd);
  const trimmedStart = rawStart + raw.length - raw.trimStart().length;
  const trimmedEnd = rawStart + raw.trimEnd().length;
  if (trimmedEnd <= trimmedStart) return null;
  // Store whole words: a selection that stops part way through a word (common
  // on touch screens) is widened to the word's edges.
  const { start, end } = snapToWords(text, trimmedStart, trimmedEnd, index.isBreak);
  const exact = text.slice(start, end);
  if (exact.length < 3) return null;
  return {
    range,
    quote: {
      exact,
      prefix: text.slice(Math.max(0, start - 32), start),
      suffix: text.slice(start + exact.length, start + exact.length + 32),
    },
  };
};

// Capture the current selection, if it lies inside the article.
const captureSelection = () => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  return captureRange(selection.getRangeAt(0));
};

const hideToolbar = () => {
  toolbar.hidden = true;
};

const showToolbar = () => {
  const captured = captureSelection();
  if (!captured) {
    hideToolbar();
    return;
  }
  pendingQuote = captured.quote;
  pendingRange = captured.range;
  const rect = captured.range.getBoundingClientRect();
  toolbar.hidden = false;
  const width = toolbar.offsetWidth;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - width / 2),
    document.documentElement.clientWidth - width - 8,
  );
  toolbar.style.left = `${left + window.scrollX}px`;
  toolbar.style.top = `${rect.bottom + window.scrollY + 8}px`;
};

// Margin notes are laid out for the window width; lay them out again when it
// changes.
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state) renderMarginNotes();
  }, 150);
});

const init = async () => {
  if (!section || !content || !post) return;
  try {
    await refresh();
  } catch {
    // Reader features unavailable (no D1 binding, network error): leave the
    // section hidden so the essay renders exactly as before.
    return;
  }
  section.hidden = false;
  mountParagraphTriggers();
  loadBluesky();

  // Back from a sign-in attempt: report the outcome once, then drop the
  // parameter so a reload does not repeat it.
  const signinResult = takeSignInResult();
  if (signinResult) setStatus(signinResult);

  for (const button of section.querySelectorAll(".reader-reaction")) {
    button.addEventListener("click", () => toggleReaction(button));
  }

  const commentForm = section.querySelector('[data-form="comment"]');
  const commentTextarea = commentForm?.querySelector("textarea");
  const commentMentionSlot = commentForm?.querySelector("[data-mention-slot]");
  if (commentTextarea) {
    commentMentionAssist = attachMentionAssist(commentTextarea, commentMentionSlot);
  }

  commentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const bodyText = data.get("body");
    const shareOnBluesky = data.get("shareOnBluesky") === "1";
    try {
      const res = await createAnnotation({ type: "comment", body: bodyText });
      form.reset();
      if (shareOnBluesky) {
        const intentUrl = safeHref(blueskyShareIntentUrl({ body: bodyText }));
        if (intentUrl) window.open(intentUrl, "_blank", "noopener,noreferrer");
      }
      reportSubmissionOutcome(res, {
        baseMessage: res?.annotation?.status === "approved"
          ? "Comment posted."
          : "Comment saved. Other readers will see it once it is approved.",
        body: bodyText,
      });
    } catch (err) {
      setStatus(err.message);
    }
  });

  // selectionchange covers mouse, keyboard and touch selection alike. It is
  // debounced so the toolbar appears once the selection settles.
  let timer = 0;
  document.addEventListener("selectionchange", () => {
    clearTimeout(timer);
    if (activeInlineComposer?.contains(document.activeElement)) return;
    timer = setTimeout(showToolbar, 200);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hideToolbar();
      closeInlineComposer();
    }
  });

  const runPassageAction = async (action) => {
    if (action === "highlight") {
      try {
        await createAnnotation({ type: "highlight", quote: pendingQuote });
        window.getSelection()?.removeAllRanges();
        setStatus("Highlighted.");
      } catch (err) {
        setStatus(err.message);
      }
    } else if (action === "note") {
      const block = (pendingRange && blockFor(pendingRange)) || content.querySelector(":scope > p");
      if (block && pendingQuote) {
        openInlineComposer({ block, quote: pendingQuote });
      }
    }
  };

  toolbar.addEventListener("click", (event) => {
    const action = event.target.closest("button")?.dataset.action;
    if (!action || !pendingQuote) return;
    hideToolbar();
    runPassageAction(action);
  });

  // Commands from the command palette (command-palette.js). detail is
  // { action: "highlight" | "note" | "comment" | "react", range?, kind? }.
  document.addEventListener("aifocus:reader-command", (event) => {
    const { action, range, kind } = event.detail || {};
    if (action === "highlight" || action === "note") {
      const captured = captureRange(range);
      if (!captured) {
        setStatus("Select a passage in the essay first.");
        return;
      }
      pendingQuote = captured.quote;
      pendingRange = captured.range;
      runPassageAction(action);
    } else if (action === "comment") {
      // Signed out, the comment form is replaced by the sign-in options.
      const target = state.viewer
        ? section.querySelector('[data-form="comment"] textarea')
        : section.querySelector("[data-account] a, [data-account] button, [data-account] input:not([type=hidden])");
      if (!target) return;
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
    } else if (action === "react") {
      const button = section.querySelector(`.reader-reaction[data-kind="${CSS.escape(kind || "")}"]`);
      if (button) {
        button.scrollIntoView({ block: "center" });
        toggleReaction(button);
      }
    }
  });
};

init();
