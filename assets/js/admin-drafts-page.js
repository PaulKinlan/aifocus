// /admin/drafts/: full-viewport 2-pane rich Markdown writing studio backed by
// /api/admin/drafts and direct Cloudflare Artifacts Git commits on `main`.
// Pure DOM construction, zero markup sinks, zero inline handlers (CSP 'self').

import { splitBlocks } from "./essay-blocks.js";
import { safeHref, safePostPath } from "./safe-href.js";

const container = document.querySelector("#mod-drafts");
const statusEl = document.querySelector("#mod-status");
const countEl = document.querySelector('[data-count="drafts"]');
const STORAGE_PREFIX = "aifocus-admin-draft:";

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k === "className") node.className = String(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k === "required") node.required = Boolean(v);
    else if (k === "autofocus") node.autofocus = Boolean(v);
    else if (k === "onClick") node.addEventListener("click", v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function toSlug(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function wordStats(body) {
  const cleaned = String(body ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_~`\[\]()!-]/g, " ")
    .trim();
  const words = cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
  const minutes = Math.max(1, Math.ceil(words / 220));
  return { words, minutes };
}

function safeImageUrl(raw) {
  const url = String(raw ?? "").trim();
  if (safeHref(url)) return { kind: "abs", value: safeHref(url) };
  if (safePostPath(url)) return { kind: "rel", value: safePostPath(url) };
  return null;
}

function isRelativeAssetPath(raw) {
  const s = String(raw ?? "").trim();
  return /^\/(?!\/)[a-zA-Z0-9._\-/]+$/.test(s) && !s.includes("..");
}

function applySafeImgSrc(img, raw) {
  const abs = safeHref(raw);
  if (abs) {
    img.src = safeHref(raw);
    return true;
  }
  if (isRelativeAssetPath(raw)) {
    img.setAttribute("src", String(raw).trim());
    return true;
  }
  return false;
}

// --- Safe DOM Markdown renderer ---------------------------------------------

const INLINE_RE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)|\*\*([\s\S]+?)\*\*|~~([\s\S]+?)~~|(?<![\w*])[*_]([^*_\s](?:[^*_]*[^*_\s])?)[*_](?![\w*])/;

function renderInline(markdown) {
  const frag = document.createDocumentFragment();
  let rest = String(markdown ?? "");
  let match;
  while ((match = INLINE_RE.exec(rest)) !== null) {
    if (match.index > 0) frag.append(rest.slice(0, match.index));
    const [all, , code, imgAlt, imgSrc, linkLabel, linkHref, strong, strike, em] = match;
    if (code !== undefined) {
      frag.append(el("code", { text: code }));
    } else if (imgSrc !== undefined) {
      const img = el("img", { alt: imgAlt || "", loading: "lazy" });
      if (applySafeImgSrc(img, imgSrc)) {
        frag.append(img);
      } else {
        frag.append(all);
      }
    } else if (linkHref !== undefined) {
      const a = el("a", { target: "_blank", rel: "noopener noreferrer" }, [renderInline(linkLabel)]);
      if (safeHref(linkHref)) a.href = safeHref(linkHref);
      else if (safePostPath(linkHref)) a.href = safePostPath(linkHref);
      frag.append(a);
    } else if (strong !== undefined) {
      frag.append(el("strong", {}, [renderInline(strong)]));
    } else if (strike !== undefined) {
      frag.append(el("del", {}, [renderInline(strike)]));
    } else if (em !== undefined) {
      frag.append(el("em", {}, [renderInline(em)]));
    }
    rest = rest.slice(match.index + all.length);
  }
  if (rest) frag.append(rest);
  return frag;
}

function renderMarkdownBlocks(markdown) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return [el("p", { className: "draft-preview-deck", text: "Start typing Markdown on the left to see a live preview." })];

  const blocks = splitBlocks(text);
  const nodes = [];
  for (const { start, end } of blocks) {
    const block = text.slice(start, end);
    if (/^ {0,3}(?:---+|===+|\*\*\*+|___+)\s*$/.test(block)) {
      nodes.push(el("hr"));
      continue;
    }
    const fence = /^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(?:\n {0,3}\1\s*)?$/.exec(block);
    if (fence) {
      const lang = fence[2].trim();
      const pre = el("pre", lang ? { "data-lang": lang } : {}, [el("code", { text: fence[3] })]);
      nodes.push(pre);
      continue;
    }
    const heading = /^(#{1,6}) +(.*?)(?:\s*\{#[^}]*\})?$/.exec(block);
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1].length));
      nodes.push(el(`h${level}`, {}, [renderInline(heading[2])]));
      continue;
    }
    const figureMatch = /^!\[([^\]]*)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)(?:\s+"([^"]*)")?\)\s*$/.exec(block);
    if (figureMatch) {
      const [, alt, src, caption] = figureMatch;
      const img = el("img", { alt: alt || "", loading: "lazy" });
      if (applySafeImgSrc(img, src)) {
        const cap = caption || alt;
        nodes.push(el("figure", {}, [img, cap ? el("figcaption", { text: cap }) : null]));
        continue;
      }
    }
    if (/^ {0,3}>/.test(block)) {
      const inner = block.replace(/^ {0,3}> ?/gm, "");
      nodes.push(el("blockquote", {}, renderMarkdownBlocks(inner)));
      continue;
    }
    const listMatch = /^ {0,3}(?:([-*+])|\d+[.)]) +/.exec(block);
    if (listMatch) {
      const isUl = Boolean(listMatch[1]);
      const items = block.split(/\n(?= {0,3}(?:[-*+]|\d+[.)]) +)/);
      nodes.push(
        el(
          isUl ? "ul" : "ol",
          {},
          items.map((item) =>
            el("li", {}, [renderInline(item.replace(/^ {0,3}(?:[-*+]|\d+[.)]) +/, ""))]),
          ),
        ),
      );
      continue;
    }
    nodes.push(el("p", {}, [renderInline(block)]));
  }
  return nodes;
}

function renderMarkdownPreview(target, { title, description, date, body, isDraft }) {
  const { words, minutes } = wordStats(body);
  const dateLabel = String(date || "").slice(0, 10) || "Draft";
  const banner = isDraft
    ? el("p", {
        className: "draft-preview-banner",
        text: "Unlisted draft — this post is a work in progress, not yet public, and not intended for sharing.",
      })
    : null;
  target.replaceChildren(
    banner,
    el("h1", { text: title || "Untitled draft" }),
    description ? el("p", { className: "draft-preview-deck", text: description }) : null,
    el("p", {
      className: "draft-preview-meta",
      text: `${dateLabel} · ${words} word${words === 1 ? "" : "s"} · ~${minutes} min read`,
    }),
    ...renderMarkdownBlocks(body),
  );
}

// --- Textarea formatting helpers -------------------------------------------

function emitInput(box) {
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

function wrapSelection(box, before, after, placeholder = "") {
  const start = box.selectionStart;
  const end = box.selectionEnd;
  const selected = box.value.slice(start, end);
  const inner = selected || placeholder;
  box.focus();
  box.setRangeText(before + inner + after, start, end, "select");
  if (!selected && placeholder) {
    box.selectionStart = start + before.length;
    box.selectionEnd = start + before.length + placeholder.length;
  } else if (!selected) {
    box.selectionStart = box.selectionEnd = start + before.length;
  } else {
    box.selectionStart = start + before.length;
    box.selectionEnd = start + before.length + inner.length;
  }
  emitInput(box);
}

function prefixLines(box, prefix, numbered = false) {
  const val = box.value;
  const start = box.selectionStart;
  const end = box.selectionEnd;
  const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const nextNl = val.indexOf("\n", end);
  const lineEnd = nextNl === -1 ? val.length : nextNl;
  const block = val.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  const allPrefixed = numbered
    ? lines.every((l) => /^\d+\.\s/.test(l))
    : lines.every((l) => l.startsWith(prefix));
  const updated = lines
    .map((line, i) => {
      if (allPrefixed) {
        return numbered ? line.replace(/^\d+\.\s/, "") : line.slice(prefix.length);
      }
      return numbered ? `${i + 1}. ${line}` : `${prefix}${line}`;
    })
    .join("\n");
  box.focus();
  box.setRangeText(updated, lineStart, lineEnd, "select");
  emitInput(box);
}

function insertBlock(box, snippet) {
  const val = box.value;
  const start = box.selectionStart;
  const end = box.selectionEnd;
  const before = start > 0 && val[start - 1] !== "\n" ? "\n\n" : start > 1 && val[start - 2] !== "\n" ? "\n" : "";
  const after = end < val.length && val[end] !== "\n" ? "\n\n" : "\n";
  box.focus();
  box.setRangeText(before + snippet + after, start, end, "end");
  emitInput(box);
}

function handleTabIndent(box, shift) {
  const val = box.value;
  const start = box.selectionStart;
  const end = box.selectionEnd;
  const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const nextNl = val.indexOf("\n", end);
  const lineEnd = nextNl === -1 ? val.length : nextNl;
  const lines = val.slice(lineStart, lineEnd).split("\n");
  const next = lines
    .map((line) => {
      if (shift) return line.replace(/^ {1,2}|\t/, "");
      return `  ${line}`;
    })
    .join("\n");
  box.focus();
  box.setRangeText(next, lineStart, lineEnd, "select");
  emitInput(box);
}

function handleSmartEnter(box) {
  const val = box.value;
  const start = box.selectionStart;
  const end = box.selectionEnd;
  if (start !== end) return false;
  const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const line = val.slice(lineStart, start);
  const ulMatch = /^( *)([-*+]) (.*)$/.exec(line);
  if (ulMatch) {
    const [, indent, bullet, rest] = ulMatch;
    if (!rest.trim()) {
      box.setRangeText("", lineStart, start, "end");
    } else {
      box.setRangeText(`\n${indent}${bullet} `, start, end, "end");
    }
    emitInput(box);
    return true;
  }
  const olMatch = /^( *)(\d+)([.)]) (.*)$/.exec(line);
  if (olMatch) {
    const [, indent, num, punct, rest] = olMatch;
    if (!rest.trim()) {
      box.setRangeText("", lineStart, start, "end");
    } else {
      box.setRangeText(`\n${indent}${Number(num) + 1}${punct} `, start, end, "end");
    }
    emitInput(box);
    return true;
  }
  const quoteMatch = /^( *> ?)(.*)$/.exec(line);
  if (quoteMatch) {
    const [, prefix, rest] = quoteMatch;
    if (!rest.trim()) {
      box.setRangeText("", lineStart, start, "end");
    } else {
      box.setRangeText(`\n${prefix}`, start, end, "end");
    }
    emitInput(box);
    return true;
  }
  return false;
}

// --- Local storage backup helpers ------------------------------------------

function storageKeyFor(draftPath) {
  return `${STORAGE_PREFIX}${draftPath || "__new__"}`;
}

function readLocalBackup(draftPath) {
  try {
    const raw = localStorage.getItem(storageKeyFor(draftPath));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalBackup(draftPath, data) {
  try {
    localStorage.setItem(storageKeyFor(draftPath), JSON.stringify(data));
  } catch {
    // Ignore quota / blocked storage.
  }
}

function clearLocalBackup(draftPath) {
  try {
    localStorage.removeItem(storageKeyFor(draftPath));
  } catch {
    // Ignore.
  }
}

function hasLocalBackup(draftPath) {
  return Boolean(readLocalBackup(draftPath));
}

// --- API helper ------------------------------------------------------------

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

// --- Main Studio Controller ------------------------------------------------

const state = {
  drafts: [],
  filter: "",
  mode: "split", // write | split | preview
  mobilePane: "list",
  selectedPath: null, // null when creating a new draft or empty
  isNew: false,
  slugTouched: false,
  baseline: { title: "", slug: "", description: "", date: "", body: "" },
  meta: null, // { pathUrl, url, markdownUrl, built, isDraft }
  saving: false,
  gitConfigured: false,
  rafId: 0,
  aiOpen: false,
  aiModel: "deepseek",
  aiLoading: false,
  aiMetaLoading: false,
  aiMetaSuggestion: null,
  aiChats: new Map(), // key -> [{ role, content, toolsUsed, suggestions, followUpPrompts }]
  aiContextFiles: [], // [{ name, content }]
  selectionCache: { start: 0, end: 0, text: "" },
};

const MAX_AI_CONTEXT_FILES = 6;
const MAX_AI_CONTEXT_FILE_CHARS = 12_000;

function currentAiKey() {
  return state.isNew ? "__new__" : state.selectedPath || "__new__";
}

function getAiMessages() {
  const key = currentAiKey();
  if (!state.aiChats.has(key)) state.aiChats.set(key, []);
  return state.aiChats.get(key);
}

// Find a suggestion's originalText inside the textarea value using exact,
// trimmed, and whitespace-normalized fallbacks.
function findTextRange(source, needle) {
  const haystack = String(source ?? "");
  const raw = String(needle ?? "");
  if (!raw) return null;

  const exactIdx = haystack.indexOf(raw);
  if (exactIdx >= 0) return { start: exactIdx, end: exactIdx + raw.length };

  const trimmed = raw.trim();
  if (!trimmed) return null;
  const trimIdx = haystack.indexOf(trimmed);
  if (trimIdx >= 0) return { start: trimIdx, end: trimIdx + trimmed.length };

  // Build normalized haystack + map back to original character offsets.
  let norm = "";
  const map = [];
  let inSpace = false;
  for (let i = 0; i < haystack.length; i++) {
    const ch = haystack[i];
    if (/\s/.test(ch)) {
      if (!inSpace && norm.length > 0) {
        norm += " ";
        map.push(i);
      }
      inSpace = true;
    } else {
      norm += ch;
      map.push(i);
      inSpace = false;
    }
  }
  const normNeedle = trimmed.replace(/\s+/g, " ");
  const normIdx = norm.indexOf(normNeedle);
  if (normIdx < 0) return null;
  const start = map[normIdx];
  const lastIdx = normIdx + normNeedle.length - 1;
  const end = map[lastIdx] + 1;
  return { start, end };
}

let ui = {};

function setStatus(msg, isError = false) {
  if (statusEl) statusEl.textContent = msg;
  if (ui.feedbackEl) {
    ui.feedbackEl.textContent = msg;
    ui.feedbackEl.className = isError ? "fab-feedback bsky-error" : "fab-feedback";
  }
}

function currentFormValues() {
  return {
    title: ui.titleInput?.value ?? "",
    slug: ui.slugInput?.value ?? "",
    description: ui.descInput?.value ?? "",
    date: ui.dateInput?.value ?? "",
    body: ui.textarea?.value ?? "",
  };
}

function isDirty() {
  const cur = currentFormValues();
  return (
    cur.title !== state.baseline.title ||
    cur.slug !== state.baseline.slug ||
    cur.description !== state.baseline.description ||
    cur.date !== state.baseline.date ||
    cur.body !== state.baseline.body
  );
}

function updateMetricsAndBackup() {
  const cur = currentFormValues();
  const dirty = isDirty();
  const { words, minutes } = wordStats(cur.body);
  if (ui.metricsEl) {
    ui.metricsEl.textContent = `${words}w · ~${minutes} min${dirty ? " · Unsaved" : ""}`;
  }
  if (ui.saveBtn) {
    ui.saveBtn.textContent = state.isNew ? "Create & save" : dirty ? "Save draft*" : "Save draft";
  }
  if (state.isNew || state.selectedPath) {
    if (dirty) {
      writeLocalBackup(state.isNew ? null : state.selectedPath, {
        ...cur,
        savedAt: Date.now(),
      });
    } else {
      clearLocalBackup(state.isNew ? null : state.selectedPath);
    }
  }
}

function schedulePreview() {
  if (state.rafId) cancelAnimationFrame(state.rafId);
  state.rafId = requestAnimationFrame(() => {
    state.rafId = 0;
    const cur = currentFormValues();
    if (ui.previewEl) {
      renderMarkdownPreview(ui.previewEl, {
        ...cur,
        isDraft: state.isNew ? true : Boolean(state.meta?.isDraft ?? true),
      });
    }
    updateMetricsAndBackup();
  });
}

function syncUrl() {
  const url = new URL(location.href);
  if (state.selectedPath && !state.isNew) {
    url.searchParams.set("path", state.selectedPath);
  } else {
    url.searchParams.delete("path");
  }
  history.replaceState(null, "", url.toString());
}

function setMode(mode) {
  state.mode = mode;
  if (ui.editorGrid) ui.editorGrid.setAttribute("data-mode", mode);
  for (const [m, btn] of Object.entries(ui.modeBtns || {})) {
    btn.setAttribute("aria-pressed", String(m === mode));
  }
  try {
    localStorage.setItem("aifocus-drafts-mode", mode);
  } catch {
    // Ignore.
  }
}

function setMobilePane(pane) {
  state.mobilePane = pane;
  if (ui.splitEl) ui.splitEl.setAttribute("data-mobile-pane", pane);
}

function renderList() {
  if (!ui.listEl) return;
  const q = state.filter.trim().toLowerCase();
  const visible = q
    ? state.drafts.filter((d) => `${d.title} ${d.slug} ${d.path}`.toLowerCase().includes(q))
    : state.drafts;

  if (countEl) countEl.textContent = state.drafts.length > 0 ? String(state.drafts.length) : "";

  if (visible.length === 0) {
    ui.listEl.replaceChildren(
      el("p", {
        className: "fab-empty",
        text: q ? "No drafts match your filter." : "No draft: true posts yet. Click + New draft to start writing.",
      }),
    );
    return;
  }

  ui.listEl.replaceChildren(
    ...visible.map((item) => {
      const selected = !state.isNew && state.selectedPath === item.path;
      const localDirty = hasLocalBackup(item.path);
      return el(
        "button",
        {
          type: "button",
          className: "fab-row",
          "aria-current": selected ? "true" : "false",
          onClick: () => openDraft(item.path),
        },
        [
          el("div", { className: "fab-row-top" }, [
            localDirty ? el("span", { className: "fab-dot", title: "Unsaved browser edits" }) : null,
            el("span", {
              className: item.built ? "fab-tag fab-tag-accent" : "fab-tag",
              text: item.built ? "Live unlisted" : "Pending build",
            }),
            item.date ? el("span", { className: "fab-row-time", text: item.date }) : null,
          ]),
          el("span", { className: "fab-row-title", text: item.title }),
          el("span", { className: "fab-row-sub" }, [el("span", { text: item.pathUrl })]),
        ],
      );
    }),
  );
}

function updateHeaderLinks() {
  if (!ui.headActions) return;
  const nodes = [];
  if (!state.isNew && state.meta?.pathUrl) {
    const openLink = el("a", { text: "Open", target: "_blank", rel: "noopener" });
    if (safePostPath(state.meta.pathUrl)) openLink.href = safePostPath(state.meta.pathUrl);
    nodes.push(openLink);

    const copyBtn = el("button", {
      type: "button",
      text: "Copy link",
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(state.meta.url);
          setStatus(`Copied ${state.meta.url}`);
        } catch {
          setStatus(`Share URL: ${state.meta.url}`);
        }
      },
    });
    nodes.push(copyBtn);

    const mdLink = el("a", { text: "MD", target: "_blank", rel: "noopener" });
    if (safePostPath(state.meta.markdownUrl)) mdLink.href = safePostPath(state.meta.markdownUrl);
    nodes.push(mdLink);
  }
  if (!state.isNew && state.selectedPath) {
    nodes.push(
      el("button", {
        type: "button",
        text: "Publish…",
        onClick: () => openPublishDialog(),
      }),
    );
  }
  ui.saveBtn = el("button", {
    type: "button",
    className: "fab-primary",
    text: state.isNew ? "Create & save" : "Save draft",
    onClick: () => saveCurrentDraft({ publish: false }),
  });
  nodes.push(ui.saveBtn);
  ui.headActions.replaceChildren(...nodes);
}

function populateEditor({ title, slug, description, date, body, isNew, path, meta }) {
  state.isNew = isNew;
  state.selectedPath = path;
  state.meta = meta;
  state.slugTouched = !isNew;
  state.baseline = { title, slug, description, date, body };
  state.aiMetaSuggestion = null;
  state.selectionCache = { start: 0, end: 0, text: "" };

  ui.emptyState.hidden = true;
  ui.editorWrap.hidden = false;

  ui.headTitle.textContent = isNew ? "New draft" : path.replace(/^content\/posts\//, "");
  ui.headBadge.textContent = isNew
    ? "draft: true"
    : meta?.built
      ? "Live unlisted"
      : "Pending build";

  ui.titleInput.value = title;
  ui.slugInput.value = slug;
  ui.slugInput.disabled = !isNew;
  ui.descInput.value = description;
  ui.dateInput.value = date;
  ui.textarea.value = body;

  const backup = readLocalBackup(isNew ? null : path);
  if (
    backup &&
    (backup.title !== title ||
      backup.description !== description ||
      backup.date !== date ||
      backup.body !== body)
  ) {
    ui.titleInput.value = backup.title ?? title;
    if (isNew && backup.slug !== undefined) ui.slugInput.value = backup.slug;
    ui.descInput.value = backup.description ?? description;
    ui.dateInput.value = backup.date ?? date;
    ui.textarea.value = backup.body ?? body;
    ui.recoveryBar.hidden = false;
  } else {
    ui.recoveryBar.hidden = true;
  }

  updateHeaderLinks();
  renderAiMetaBar();
  renderAiContextChips();
  renderAiMessages();
  updateAiSelectionUi();
  schedulePreview();
  syncUrl();
  renderList();
  setMobilePane("detail");
}

function startNewDraft() {
  const todayIso = new Date().toISOString();
  populateEditor({
    title: "",
    slug: "",
    description: "",
    date: todayIso,
    body: "",
    isNew: true,
    path: null,
    meta: { isDraft: true },
  });
  setStatus("Composing new draft");
  ui.titleInput.focus();
}

async function openDraft(repoPath) {
  setStatus(`Loading ${repoPath}…`);
  try {
    const data = await apiJson(`/api/admin/drafts?path=${encodeURIComponent(repoPath)}`);
    populateEditor({
      title: data.frontmatter.title || "",
      slug: data.frontmatter.slug || data.slug || "",
      description: data.frontmatter.description || "",
      date: data.frontmatter.date || "",
      body: data.body || "",
      isNew: false,
      path: data.path,
      meta: {
        pathUrl: data.pathUrl,
        url: data.url,
        markdownUrl: data.markdownUrl,
        built: data.built,
        isDraft: data.frontmatter.draft || data.frontmatter.unlisted,
      },
    });
    setStatus(`Editing ${data.path}`);
  } catch (err) {
    setStatus(`Could not open draft: ${err.message}`, true);
  }
}

async function saveCurrentDraft({ publish = false } = {}) {
  if (state.saving) return;
  const cur = currentFormValues();
  if (!cur.title.trim()) {
    setStatus("Title is required before saving.", true);
    ui.titleInput.focus();
    return;
  }

  state.saving = true;
  if (ui.saveBtn) ui.saveBtn.disabled = true;
  setStatus(publish ? "Publishing to main…" : state.isNew ? "Creating draft on main…" : "Saving to main…");

  try {
    let res;
    if (state.isNew) {
      res = await apiJson("/api/admin/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          title: cur.title,
          slug: cur.slug,
          description: cur.description,
          date: cur.date,
          body: cur.body,
        }),
      });
      clearLocalBackup(null);
      state.baseline = {
        title: cur.title.trim(),
        slug: res.slug || toSlug(cur.slug || cur.title),
        description: cur.description.trim(),
        date: cur.date.trim(),
        body: (res.body ?? cur.body).replace(/^\r?\n/, ""),
      };
      state.isNew = false;
      state.selectedPath = res.targetPath;
      state.meta = {
        pathUrl: `/${state.baseline.slug}/`,
        url: res.shareUrl,
        markdownUrl: `/${state.baseline.slug}/index.md`,
        built: false,
        isDraft: true,
      };
      ui.slugInput.value = state.baseline.slug;
      ui.slugInput.disabled = true;
      ui.headTitle.textContent = state.selectedPath.replace(/^content\/posts\//, "");
      ui.recoveryBar.hidden = true;
      updateHeaderLinks();
      syncUrl();
      await loadDrafts({ keepSelection: true });
    } else {
      res = await apiJson("/api/admin/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          path: state.selectedPath,
          title: cur.title,
          description: cur.description,
          date: cur.date,
          body: cur.body,
          publish,
        }),
      });
      clearLocalBackup(state.selectedPath);
      state.baseline = {
        title: cur.title.trim(),
        slug: state.baseline.slug,
        description: cur.description.trim(),
        date: cur.date.trim(),
        body: typeof res.body === "string" ? res.body : cur.body,
      };
      ui.textarea.value = state.baseline.body;
      ui.recoveryBar.hidden = true;
      if (publish) {
        state.meta = { ...state.meta, isDraft: false };
        ui.headBadge.textContent = "Published";
        await loadDrafts({ keepSelection: true });
      } else {
        renderList();
      }
    }

    schedulePreview();
    if (res.unchanged) {
      setStatus("No changes to save.");
    } else if (res.commit) {
      const ref = res.shortCommit || String(res.commit).slice(0, 7);
      setStatus(
        publish
          ? `Published (${ref}) to main — rebuild started.`
          : `Saved (${ref}) to main — rebuild started.`,
      );
    } else if (res.githubPrUrl) {
      setStatus(publish ? "Published via GitHub PR." : "Saved via GitHub PR.");
    } else {
      setStatus(
        `Stored as Fabric PR #${res.id}${res.error ? ` (${res.error})` : ""}.`,
      );
    }
  } catch (err) {
    setStatus(`Save failed: ${err.message}`, true);
  } finally {
    state.saving = false;
    if (ui.saveBtn) ui.saveBtn.disabled = false;
  }
}

function openPublishDialog() {
  if (!ui.publishDialog || state.isNew || !state.selectedPath) return;
  const title = ui.titleInput.value.trim() || state.selectedPath;
  ui.publishDialogBody.textContent = `This will save your current edits to "${title}" and flip draft: true to draft: false on main, listing it on the homepage, RSS, sitemap, and search after rebuild.`;
  ui.publishDialog.showModal();
}

async function loadDrafts({ keepSelection = false } = {}) {
  try {
    const data = await apiJson("/api/admin/drafts");
    state.drafts = Array.isArray(data?.drafts) ? data.drafts : [];
    state.gitConfigured = Boolean(data?.gitConfigured);
    renderList();
    if (!keepSelection) {
      const requested = new URL(location.href).searchParams.get("path");
      if (requested) {
        await openDraft(requested);
      } else if (state.drafts.length > 0 && !state.isNew && !state.selectedPath) {
        setStatus(`${state.drafts.length} draft(s) ready`);
      } else {
        setStatus(`${state.drafts.length} draft(s)`);
      }
    }
  } catch (err) {
    setStatus(
      err.status === 403
        ? "Not authorized. /admin/ and /api/admin/ must be behind Cloudflare Access."
        : `Could not load drafts: ${err.message}`,
      true,
    );
  }
}

function setAiOpen(open) {
  state.aiOpen = Boolean(open);
  if (ui.editorGrid) ui.editorGrid.setAttribute("data-ai-open", String(state.aiOpen));
  if (ui.aiToggleBtn) ui.aiToggleBtn.setAttribute("aria-pressed", String(state.aiOpen));
  try {
    localStorage.setItem("aifocus-drafts-ai", state.aiOpen ? "1" : "0");
  } catch {
    // Ignore.
  }
  if (state.aiOpen) {
    renderAiContextChips();
    renderAiMessages();
    updateAiSelectionUi();
  }
}

function captureSelection() {
  if (!ui.textarea) return;
  const start = ui.textarea.selectionStart ?? 0;
  const end = ui.textarea.selectionEnd ?? 0;
  const text = end > start ? ui.textarea.value.slice(start, end) : "";
  state.selectionCache = { start, end, text };
  updateAiSelectionUi();
}

function clearSelectionCache() {
  state.selectionCache = { start: 0, end: 0, text: "" };
  updateAiSelectionUi();
}

function updateAiSelectionUi() {
  const len = state.selectionCache.text.trim().length;
  if (ui.aiSelectionBar) ui.aiSelectionBar.hidden = len === 0;
  if (ui.aiSelectionText) {
    ui.aiSelectionText.textContent = len > 0 ? `Selection: ${len} char${len === 1 ? "" : "s"}` : "";
  }
  if (ui.aiRewriteSelBtn) ui.aiRewriteSelBtn.disabled = state.aiLoading || len === 0;
}

function renderAiMetaBar() {
  if (!ui.aiMetaBar) return;
  const sug = state.aiMetaSuggestion;
  if (!sug) {
    ui.aiMetaBar.hidden = true;
    ui.aiMetaBar.replaceChildren();
    return;
  }
  const applyMeta = (titleVal, descVal) => {
    if (titleVal) {
      ui.titleInput.value = titleVal;
      if (state.isNew && !state.slugTouched) ui.slugInput.value = toSlug(titleVal);
    }
    if (descVal) ui.descInput.value = descVal;
    schedulePreview();
    setStatus("Applied suggested metadata.");
  };

  const primaryRow = el("div", { className: "draft-ai-meta-row" }, [
    el("div", { className: "draft-ai-meta-copy" }, [
      sug.title ? el("div", {}, [el("strong", { text: "Title: " }), sug.title]) : null,
      sug.description ? el("div", {}, [el("strong", { text: "Desc: " }), sug.description]) : null,
    ]),
    el("div", { className: "mod-actions" }, [
      el("button", {
        type: "button",
        className: "fab-primary",
        text: "Apply both",
        onClick: () => {
          applyMeta(sug.title, sug.description);
          state.aiMetaSuggestion = null;
          renderAiMetaBar();
        },
      }),
      sug.title
        ? el("button", { type: "button", text: "Title", onClick: () => applyMeta(sug.title, "") })
        : null,
      sug.description
        ? el("button", { type: "button", text: "Desc", onClick: () => applyMeta("", sug.description) })
        : null,
      el("button", {
        type: "button",
        text: "Dismiss",
        onClick: () => {
          state.aiMetaSuggestion = null;
          renderAiMetaBar();
        },
      }),
    ]),
  ]);

  const altNodes = Array.isArray(sug.alternatives) && sug.alternatives.length > 0
    ? [
        el("div", { className: "draft-ai-meta-alts" }, [
          el("span", { className: "draft-ai-meta-alt-label", text: "Alternatives:" }),
          ...sug.alternatives.map((alt) =>
            el("button", {
              type: "button",
              className: "draft-ai-chip",
              text: alt.title || alt.description,
              title: alt.description || alt.title,
              onClick: () => {
                applyMeta(alt.title, alt.description);
                state.aiMetaSuggestion = null;
                renderAiMetaBar();
              },
            }),
          ),
        ]),
      ]
    : [];

  ui.aiMetaBar.hidden = false;
  ui.aiMetaBar.replaceChildren(primaryRow, ...altNodes);
}

async function generateMetadataSuggestion() {
  if (state.aiMetaLoading) return;
  const cur = currentFormValues();
  if (cur.body.trim().length < 20) {
    setStatus("Write a bit more draft content before generating a title and description.", true);
    return;
  }
  state.aiMetaLoading = true;
  if (ui.aiMetaBtn) {
    ui.aiMetaBtn.disabled = true;
    ui.aiMetaBtn.textContent = "Generating…";
  }
  setStatus("Generating title and description…");
  try {
    const res = await apiJson("/api/admin/drafts/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "metadata",
        path: state.selectedPath || "",
        title: cur.title,
        description: cur.description,
        body: cur.body,
        model: state.aiModel,
      }),
    });
    state.aiMetaSuggestion = {
      title: res.title || "",
      description: res.description || "",
      alternatives: Array.isArray(res.alternatives) ? res.alternatives : [],
    };
    renderAiMetaBar();
    setStatus("Generated title & description suggestion.");
  } catch (err) {
    setStatus(`Metadata suggestion failed: ${err.message}`, true);
  } finally {
    state.aiMetaLoading = false;
    if (ui.aiMetaBtn) {
      ui.aiMetaBtn.disabled = false;
      ui.aiMetaBtn.textContent = "Suggest title & desc";
    }
  }
}

function renderAiContextChips() {
  if (!ui.aiContextChips) return;
  if (state.aiContextFiles.length === 0) {
    ui.aiContextChips.replaceChildren();
    return;
  }
  ui.aiContextChips.replaceChildren(
    ...state.aiContextFiles.map((file, idx) =>
      el("span", { className: "draft-ai-ctx-chip" }, [
        el("span", { text: file.name }),
        el("button", {
          type: "button",
          "aria-label": `Remove ${file.name}`,
          text: "×",
          onClick: () => {
            state.aiContextFiles.splice(idx, 1);
            renderAiContextChips();
          },
        }),
      ]),
    ),
  );
}

async function handleContextFilesSelected(fileList) {
  const files = [...(fileList || [])];
  for (const file of files) {
    if (state.aiContextFiles.length >= MAX_AI_CONTEXT_FILES) {
      setStatus(`Limit of ${MAX_AI_CONTEXT_FILES} context files reached.`, true);
      break;
    }
    try {
      const text = await file.text();
      state.aiContextFiles.push({
        name: file.name.slice(0, 120),
        content: text.slice(0, MAX_AI_CONTEXT_FILE_CHARS),
      });
    } catch {
      setStatus(`Could not read ${file.name}.`, true);
    }
  }
  renderAiContextChips();
}

function applyAiSuggestion(sug) {
  if (!ui.textarea) return;
  const val = ui.textarea.value;
  if (!sug.originalText) {
    const pos = ui.textarea.selectionEnd || (val.trim() ? val.length : 0);
    const before = pos > 0 && val[pos - 1] !== "\n" ? "\n\n" : pos > 1 && val[pos - 2] !== "\n" ? "\n" : "";
    const after = pos < val.length && val[pos] !== "\n" ? "\n\n" : "\n";
    const inserted = `${before}${sug.suggestedText}${after}`;
    ui.textarea.focus();
    ui.textarea.setRangeText(inserted, pos, pos, "select");
    sug.applied = { start: pos, end: pos + inserted.length, prev: "", next: inserted };
    emitInput(ui.textarea);
    renderAiMessages();
    setStatus("Inserted suggestion into draft.");
    return;
  }

  const range = findTextRange(val, sug.originalText);
  if (!range) {
    setStatus("Could not find that exact passage in the draft.", true);
    return;
  }
  const prev = val.slice(range.start, range.end);
  ui.textarea.focus();
  ui.textarea.setRangeText(sug.suggestedText, range.start, range.end, "select");
  sug.applied = {
    start: range.start,
    end: range.start + sug.suggestedText.length,
    prev,
    next: sug.suggestedText,
  };
  emitInput(ui.textarea);
  renderAiMessages();
  setStatus("Applied suggestion to draft.");
}

function undoAiSuggestion(sug) {
  if (!ui.textarea || !sug.applied) return;
  const val = ui.textarea.value;
  const { start, end, prev, next } = sug.applied;
  if (val.slice(start, end) === next) {
    ui.textarea.focus();
    ui.textarea.setRangeText(prev, start, end, "select");
  } else {
    const range = findTextRange(val, next);
    if (!range) {
      setStatus("Edited text changed since applying; use editor Undo instead.", true);
      return;
    }
    ui.textarea.focus();
    ui.textarea.setRangeText(prev, range.start, range.end, "select");
  }
  sug.applied = null;
  emitInput(ui.textarea);
  renderAiMessages();
  setStatus("Reverted suggestion.");
}

function renderAiMessages() {
  if (!ui.aiMessagesEl) return;
  const msgs = getAiMessages();
  if (msgs.length === 0 && !state.aiLoading) {
    ui.aiMessagesEl.replaceChildren(
      el("div", { className: "draft-ai-empty" }, [
        el("strong", { text: "Grounded writing & review" }),
        el("p", {
          text: "Powered by Cloudflare Workers AI (DeepSeek V4.1 Flash) with read-only access to aifoc.us and your corpus. Ask for a critique, tighter prose, fact/link checks, or highlight text to rewrite just that passage.",
        }),
      ]),
    );
    return;
  }

  const nodes = msgs.map((msg) => {
    if (msg.role === "user") {
      return el("div", { className: "draft-ai-msg draft-ai-msg-user", text: msg.content });
    }
    const sugNodes = Array.isArray(msg.suggestions) && msg.suggestions.length > 0
      ? [
          el(
            "div",
            { className: "draft-ai-sugs" },
            msg.suggestions.map((sug) => {
              const applied = Boolean(sug.applied);
              return el(
                "div",
                { className: applied ? "draft-ai-sug is-applied" : "draft-ai-sug" },
                [
                  sug.originalText
                    ? el("div", { className: "draft-ai-sug-old", text: sug.originalText })
                    : el("div", { className: "draft-ai-sug-meta", text: "Insert new text" }),
                  el("div", { className: "draft-ai-sug-new", text: sug.suggestedText }),
                  sug.rationale
                    ? el("div", { className: "draft-ai-sug-why", text: sug.rationale })
                    : null,
                  el("div", { className: "draft-ai-sug-actions" }, [
                    applied
                      ? el("button", {
                          type: "button",
                          text: "Undo",
                          onClick: () => undoAiSuggestion(sug),
                        })
                      : el("button", {
                          type: "button",
                          className: "fab-primary",
                          text: sug.originalText ? "Apply" : "Insert at cursor",
                          onClick: () => applyAiSuggestion(sug),
                        }),
                  ]),
                ],
              );
            }),
          ),
        ]
      : [];

    const followUpNodes = Array.isArray(msg.followUpPrompts) && msg.followUpPrompts.length > 0
      ? [
          el(
            "div",
            { className: "draft-ai-followups" },
            msg.followUpPrompts.map((prompt) =>
              el("button", {
                type: "button",
                className: "draft-ai-chip",
                text: prompt,
                disabled: state.aiLoading,
                onClick: () => sendAiPrompt(prompt),
              }),
            ),
          ),
        ]
      : [];

    return el("div", { className: "draft-ai-msg draft-ai-msg-assistant" }, [
      el("div", { className: "draft-ai-msg-body", text: msg.content }),
      Array.isArray(msg.toolsUsed) && msg.toolsUsed.length > 0
        ? el("div", {
            className: "draft-ai-tools",
            text: `Checked: ${msg.toolsUsed.join(", ")}`,
          })
        : null,
      ...sugNodes,
      ...followUpNodes,
    ]);
  });

  if (state.aiLoading) {
    nodes.push(el("div", { className: "draft-ai-loading", text: "Thinking & checking site context…" }));
  }

  ui.aiMessagesEl.replaceChildren(...nodes);
  ui.aiMessagesEl.scrollTop = ui.aiMessagesEl.scrollHeight;
}

function syncAiControls() {
  if (ui.aiSendBtn) ui.aiSendBtn.disabled = state.aiLoading || !ui.aiInput?.value.trim();
  if (ui.aiQuickBtns) {
    for (const btn of ui.aiQuickBtns) {
      if (btn === ui.aiRewriteSelBtn) {
        btn.disabled = state.aiLoading || state.selectionCache.text.trim().length === 0;
      } else {
        btn.disabled = state.aiLoading;
      }
    }
  }
}

async function sendAiPrompt(promptOverride, { useSelection = true } = {}) {
  if (state.aiLoading) return;
  const text = String(promptOverride ?? ui.aiInput?.value ?? "").trim();
  if (!text) return;

  if (!state.aiOpen) setAiOpen(true);

  const msgs = getAiMessages();
  const history = msgs.map((m) => ({
    role: m.role,
    content:
      m.role === "assistant" && Array.isArray(m.suggestions) && m.suggestions.length > 0
        ? `${m.content}\n\nPrevious suggestions:\n${m.suggestions
            .map((s, i) => `${i + 1}. "${s.originalText}" -> "${s.suggestedText}"`)
            .join("\n")}`
        : m.content,
  }));

  msgs.push({ role: "user", content: text });
  if (ui.aiInput && promptOverride === undefined) ui.aiInput.value = "";
  state.aiLoading = true;
  syncAiControls();
  renderAiMessages();

  const cur = currentFormValues();
  const selection = useSelection ? state.selectionCache.text : "";

  try {
    const res = await apiJson("/api/admin/drafts/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "assist",
        path: state.selectedPath || "",
        title: cur.title,
        description: cur.description,
        body: cur.body,
        selection,
        userMessage: text,
        history,
        contextFiles: state.aiContextFiles,
        model: state.aiModel,
      }),
    });
    msgs.push({
      role: "assistant",
      content: res.critique || "Done.",
      toolsUsed: Array.isArray(res.toolsUsed) ? res.toolsUsed : [],
      suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
      followUpPrompts: Array.isArray(res.followUpPrompts) ? res.followUpPrompts : [],
      model: res.model || "",
    });
  } catch (err) {
    msgs.push({
      role: "assistant",
      content: `Request failed: ${err.message}`,
      toolsUsed: [],
      suggestions: [],
      followUpPrompts: [],
    });
  } finally {
    state.aiLoading = false;
    syncAiControls();
    renderAiMessages();
  }
}

function mountStudio() {
  if (!container) return;

  let savedMode = "split";
  let savedAiOpen = false;
  try {
    const m = localStorage.getItem("aifocus-drafts-mode");
    if (m === "write" || m === "split" || m === "preview") savedMode = m;
    savedAiOpen = localStorage.getItem("aifocus-drafts-ai") === "1";
  } catch {
    // Ignore.
  }
  state.mode = savedMode;
  state.aiOpen = savedAiOpen;

  const filterInput = el("input", {
    type: "search",
    className: "fab-search",
    placeholder: "Filter drafts…",
    "aria-label": "Filter drafts",
  });
  filterInput.addEventListener("input", () => {
    state.filter = filterInput.value;
    renderList();
  });

  const newBtn = el("button", {
    type: "button",
    className: "fab-primary",
    text: "+ New draft",
    onClick: () => startNewDraft(),
  });
  const refreshBtn = el("button", {
    type: "button",
    className: "fab-refresh",
    text: "Refresh",
    onClick: () => loadDrafts({ keepSelection: true }),
  });
  const feedbackEl = el("p", {
    className: "fab-feedback",
    role: "status",
    "aria-live": "polite",
  });
  const listEl = el("div", { className: "fab-list-scroll" });

  const listPane = el("aside", { className: "fab-list-pane", "aria-label": "Draft posts" }, [
    el("div", { className: "fab-rail-controls" }, [
      el("div", { className: "fab-rail-row" }, [newBtn, refreshBtn]),
      filterInput,
      feedbackEl,
    ]),
    listEl,
  ]);

  // Detail pane header
  const backBtn = el("button", {
    type: "button",
    className: "fab-back",
    text: "Back",
    onClick: () => setMobilePane("list"),
  });
  const headTitle = el("strong", { text: "Draft" });
  const headBadge = el("span", { className: "fab-tag", text: "draft: true" });
  const headActions = el("div", { className: "mod-actions" });

  // Frontmatter metadata bar
  const titleInput = el("input", {
    id: "draft-meta-title",
    type: "text",
    placeholder: "Essay title",
    autocomplete: "off",
  });
  const slugInput = el("input", {
    id: "draft-meta-slug",
    type: "text",
    placeholder: "url-slug",
    autocomplete: "off",
  });
  const dateInput = el("input", {
    id: "draft-meta-date",
    type: "text",
    placeholder: "2026-12-31T00:00:00Z",
    autocomplete: "off",
  });
  const descInput = el("input", {
    id: "draft-meta-desc",
    type: "text",
    placeholder: "One-line summary shown in social cards and RSS",
    autocomplete: "off",
  });

  titleInput.addEventListener("input", () => {
    if (state.isNew && !state.slugTouched) {
      slugInput.value = toSlug(titleInput.value);
    }
    schedulePreview();
  });
  slugInput.addEventListener("input", () => {
    state.slugTouched = true;
    schedulePreview();
  });
  dateInput.addEventListener("input", schedulePreview);
  descInput.addEventListener("input", schedulePreview);

  const aiMetaBtn = el("button", {
    type: "button",
    className: "draft-meta-ai-btn",
    text: "Suggest title & desc",
    onClick: () => generateMetadataSuggestion(),
  });
  const aiMetaBar = el("div", { className: "draft-ai-meta-bar", hidden: true });

  const metaBar = el("div", { className: "draft-meta-bar" }, [
    el("div", { className: "draft-field" }, [
      el("label", { for: "draft-meta-title", text: "Title" }),
      titleInput,
    ]),
    el("div", { className: "draft-field" }, [
      el("label", { for: "draft-meta-slug", text: "Slug" }),
      slugInput,
    ]),
    el("div", { className: "draft-field" }, [
      el("label", { for: "draft-meta-date", text: "Date" }),
      dateInput,
    ]),
    el("div", { className: "draft-field draft-meta-desc" }, [
      el("div", { className: "draft-field-head" }, [
        el("label", { for: "draft-meta-desc", text: "Description" }),
        aiMetaBtn,
      ]),
      descInput,
    ]),
  ]);

  const revertBtn = el("button", {
    type: "button",
    text: "Revert to repo",
    onClick: () => {
      clearLocalBackup(state.isNew ? null : state.selectedPath);
      ui.titleInput.value = state.baseline.title;
      ui.slugInput.value = state.baseline.slug;
      ui.descInput.value = state.baseline.description;
      ui.dateInput.value = state.baseline.date;
      ui.textarea.value = state.baseline.body;
      ui.recoveryBar.hidden = true;
      schedulePreview();
      renderList();
      setStatus("Reverted to repository version.");
    },
  });
  const recoveryBar = el("div", { className: "draft-recovery", hidden: true }, [
    el("span", { text: "Restored unsaved edits from this browser." }),
    revertBtn,
  ]);

  // Editor textarea & live preview
  const textarea = el("textarea", {
    id: "draft-body-editor",
    className: "draft-textarea",
    placeholder: "Write your essay in Markdown…",
    "aria-label": "Markdown body",
    spellcheck: "true",
  });
  textarea.addEventListener("input", schedulePreview);
  textarea.addEventListener("select", captureSelection);
  textarea.addEventListener("keyup", captureSelection);
  textarea.addEventListener("mouseup", captureSelection);
  textarea.addEventListener("keydown", (event) => {
    // Synthetic and extension-dispatched keydown events (external automation,
    // triggerLazyLoad evaluators) can carry no `key` property at all; reading
    // it unguarded threw inside this handler (gh#195, same class as gh#188).
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && String(event.key || "").toLowerCase() === "a") {
      event.preventDefault();
      setAiOpen(!state.aiOpen);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const k = String(event.key || "").toLowerCase();
      if (k === "s") {
        event.preventDefault();
        saveCurrentDraft({ publish: false });
        return;
      }
      if (k === "b") {
        event.preventDefault();
        wrapSelection(textarea, "**", "**", "bold text");
        return;
      }
      if (k === "i") {
        event.preventDefault();
        wrapSelection(textarea, "_", "_", "italic text");
        return;
      }
      if (k === "k") {
        event.preventDefault();
        wrapSelection(textarea, "[", "](https://)", "link text");
        return;
      }
      if (k === "e") {
        event.preventDefault();
        wrapSelection(textarea, "`", "`", "code");
        return;
      }
    }
    if (event.key === "Tab") {
      event.preventDefault();
      handleTabIndent(textarea, event.shiftKey);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      // TODO(baseline/api.KeyboardEvent.isComposing): Remove keyCode === 229 Safari IME fallback.
      if (event.isComposing || event.keyCode === 229) return;
      if (handleSmartEnter(textarea)) {
        event.preventDefault();
      }
    }
  });

  const toolBtn = (label, title, onClick) =>
    el("button", { type: "button", className: "draft-tool-btn", text: label, title, onClick });

  const modeBtns = {
    write: el("button", { type: "button", text: "Write", "aria-pressed": "false", onClick: () => setMode("write") }),
    split: el("button", { type: "button", text: "Split", "aria-pressed": "true", onClick: () => setMode("split") }),
    preview: el("button", { type: "button", text: "Preview", "aria-pressed": "false", onClick: () => setMode("preview") }),
  };
  const metricsEl = el("span", { className: "draft-metrics", text: "0w · ~1 min" });
  const aiToggleBtn = el("button", {
    type: "button",
    className: "draft-tool-btn draft-ai-toggle",
    text: "AI Assistant",
    title: "Toggle AI Assistant (Ctrl/Cmd+Shift+A)",
    "aria-pressed": String(state.aiOpen),
    onClick: () => setAiOpen(!state.aiOpen),
  });

  const toolbar = el("div", { className: "draft-toolbar", role: "toolbar", "aria-label": "Markdown formatting" }, [
    el("div", { className: "draft-tool-group" }, [
      toolBtn("H2", "Heading 2", () => prefixLines(textarea, "## ")),
      toolBtn("H3", "Heading 3", () => prefixLines(textarea, "### ")),
      el("span", { className: "draft-tool-sep", "aria-hidden": "true" }),
      toolBtn("B", "Bold (Ctrl/Cmd+B)", () => wrapSelection(textarea, "**", "**", "bold text")),
      toolBtn("I", "Italic (Ctrl/Cmd+I)", () => wrapSelection(textarea, "_", "_", "italic text")),
      toolBtn("`", "Inline code (Ctrl/Cmd+E)", () => wrapSelection(textarea, "`", "`", "code")),
      toolBtn("~~", "Strikethrough", () => wrapSelection(textarea, "~~", "~~", "text")),
      el("span", { className: "draft-tool-sep", "aria-hidden": "true" }),
      toolBtn("Link", "Insert link (Ctrl/Cmd+K)", () => wrapSelection(textarea, "[", "](https://)", "link text")),
      toolBtn("Img", "Insert image", () => wrapSelection(textarea, "![", "](/images/)", "alt text")),
      toolBtn("Quote", "Blockquote", () => prefixLines(textarea, "> ")),
      toolBtn("UL", "Bullet list", () => prefixLines(textarea, "- ")),
      toolBtn("OL", "Numbered list", () => prefixLines(textarea, "1. ", true)),
      toolBtn("Code", "Code block", () => insertBlock(textarea, "```js\n\n```")),
      toolBtn("HR", "Horizontal rule", () => insertBlock(textarea, "---")),
    ]),
    el("div", { className: "draft-toolbar-right" }, [
      metricsEl,
      el("div", { className: "fab-seg", role: "group", "aria-label": "Editor view mode" }, [
        modeBtns.write,
        modeBtns.split,
        modeBtns.preview,
      ]),
      aiToggleBtn,
    ]),
  ]);

  // AI writing & review sidebar
  const aiModelSelect = el("select", { className: "fab-select", "aria-label": "AI model" }, [
    el("option", { value: "deepseek", text: "DeepSeek V4.1" }),
    el("option", { value: "llama", text: "Llama 3.3 70B" }),
  ]);
  aiModelSelect.value = state.aiModel;
  aiModelSelect.addEventListener("change", () => {
    state.aiModel = aiModelSelect.value;
  });

  const aiQuickBtn = (label, prompt, opts = {}) =>
    el("button", {
      type: "button",
      className: "draft-ai-chip",
      text: label,
      onClick: () => sendAiPrompt(prompt, opts),
    });

  const aiRewriteSelBtn = aiQuickBtn(
    "Rewrite selection",
    "Rewrite the selected passage to be sharper, clearer, and more direct while keeping my voice and meaning.",
    { useSelection: true },
  );
  const aiQuickBtns = [
    aiQuickBtn(
      "Review draft",
      "Review this draft for structure, clarity, weak arguments, and concrete edits. Give specific replacement suggestions.",
      { useSelection: false },
    ),
    aiQuickBtn(
      "Tighten prose",
      "Tighten the prose across this draft: cut filler, shorten long sentences, and keep every claim intact.",
      { useSelection: false },
    ),
    aiQuickBtn(
      "Links & facts",
      "Search aifoc.us and my corpus to check claims, find related past essays or labs, and suggest exact Markdown internal links to weave into the draft.",
      { useSelection: false },
    ),
    aiRewriteSelBtn,
    aiQuickBtn(
      "Next section",
      "Propose a strong closing or next section in my voice based on the current draft. Return it as an insertion suggestion with an empty originalText.",
      { useSelection: false },
    ),
  ];

  const aiFileInput = el("input", {
    type: "file",
    className: "visually-hidden",
    multiple: true,
    accept: ".md,.txt,.json,.js,.ts,.html,.css",
    "aria-label": "Add context files",
  });
  aiFileInput.addEventListener("change", () => {
    handleContextFilesSelected(aiFileInput.files);
    aiFileInput.value = "";
  });
  const aiContextChips = el("div", { className: "draft-ai-ctx-chips" });

  const aiMessagesEl = el("div", { className: "draft-ai-messages", role: "log", "aria-live": "polite" });

  const aiSelectionText = el("span", { text: "" });
  const aiSelectionBar = el("div", { className: "draft-ai-selection", hidden: true }, [
    aiSelectionText,
    el("button", { type: "button", text: "Clear", onClick: () => clearSelectionCache() }),
  ]);

  const aiInput = el("textarea", {
    id: "draft-ai-input",
    rows: 2,
    placeholder: "Ask to review, rewrite, verify facts, or find links…",
    "aria-label": "Ask AI assistant",
  });
  const aiSendBtn = el("button", {
    type: "button",
    className: "fab-primary",
    text: "Send",
    disabled: true,
    onClick: () => sendAiPrompt(),
  });
  aiInput.addEventListener("input", syncAiControls);
  aiInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      // TODO(baseline/api.KeyboardEvent.isComposing): Remove keyCode === 229 Safari IME fallback.
      if (event.isComposing || event.keyCode === 229) return;
      sendAiPrompt();
    }
  });

  const aiPane = el("aside", { className: "draft-ai-pane", "aria-label": "AI writing assistant" }, [
    el("div", { className: "draft-ai-head" }, [
      el("strong", { text: "AI Assistant" }),
      aiModelSelect,
      el("div", { className: "draft-ai-head-actions" }, [
        el("button", {
          type: "button",
          text: "Clear",
          onClick: () => {
            state.aiChats.set(currentAiKey(), []);
            renderAiMessages();
          },
        }),
        el("button", {
          type: "button",
          text: "Close",
          onClick: () => setAiOpen(false),
        }),
      ]),
    ]),
    el("div", { className: "draft-ai-quick" }, aiQuickBtns),
    el("div", { className: "draft-ai-context" }, [
      el("div", { className: "draft-ai-context-row" }, [
        el("button", {
          type: "button",
          className: "draft-ai-chip",
          text: "+ Context file",
          onClick: () => aiFileInput.click(),
        }),
        aiFileInput,
      ]),
      aiContextChips,
    ]),
    aiMessagesEl,
    el("div", { className: "draft-ai-composer" }, [
      aiSelectionBar,
      aiInput,
      el("div", { className: "draft-ai-composer-foot" }, [
        el("span", { className: "fab-composer-hint", text: "Enter to send · Shift+Enter newline" }),
        aiSendBtn,
      ]),
    ]),
  ]);

  const previewEl = el("article", { className: "draft-preview" });
  const editorGrid = el(
    "div",
    { className: "draft-editor-grid", "data-mode": state.mode, "data-ai-open": String(state.aiOpen) },
    [
      el("div", { className: "draft-write-pane" }, [textarea]),
      el("div", { className: "draft-preview-pane", "aria-label": "Live preview" }, [previewEl]),
      aiPane,
    ],
  );

  const emptyState = el("div", { className: "fab-empty-state" }, [
    el("strong", { text: "Drafts Markdown Studio" }),
    el("p", {
      text: "Select a draft on the left to edit it with live preview and direct Git commits to main, or click + New draft to start writing.",
    }),
  ]);

  const editorWrap = el("div", { className: "fab-detail-pane", hidden: true }, [
    el("div", { className: "fab-detail-head" }, [
      el("div", { className: "fab-detail-head-meta" }, [backBtn, headTitle, headBadge]),
      headActions,
    ]),
    metaBar,
    aiMetaBar,
    recoveryBar,
    toolbar,
    editorGrid,
  ]);

  const detailPane = el("section", { className: "fab-detail-pane", "aria-label": "Draft editor" }, [
    emptyState,
    editorWrap,
  ]);

  // Native <dialog> confirmation for Publish
  const publishDialogBody = el("p", { text: "" });
  const publishDialog = el("dialog", { className: "draft-dialog", "aria-labelledby": "draft-publish-title" }, [
    el("h1", { id: "draft-publish-title", text: "Publish this draft?" }),
    publishDialogBody,
    el("form", { method: "dialog", className: "draft-dialog-actions" }, [
      el("button", { type: "submit", value: "cancel", autofocus: true, text: "Cancel" }),
      el("button", { type: "submit", value: "publish", className: "fab-primary", text: "Publish now" }),
    ]),
  ]);
  publishDialog.addEventListener("close", () => {
    const choice = publishDialog.returnValue;
    publishDialog.returnValue = "";
    if (choice === "publish") {
      saveCurrentDraft({ publish: true });
    }
  });

  const splitEl = el("div", { className: "fab-split", "data-mobile-pane": state.mobilePane }, [
    listPane,
    detailPane,
  ]);

  container.replaceChildren(splitEl, publishDialog);

  ui = {
    splitEl,
    listEl,
    feedbackEl,
    emptyState,
    editorWrap,
    headTitle,
    headBadge,
    headActions,
    titleInput,
    slugInput,
    dateInput,
    descInput,
    recoveryBar,
    textarea,
    previewEl,
    editorGrid,
    modeBtns,
    metricsEl,
    saveBtn: null,
    publishDialog,
    publishDialogBody,
    aiToggleBtn,
    aiMetaBtn,
    aiMetaBar,
    aiContextChips,
    aiMessagesEl,
    aiSelectionBar,
    aiSelectionText,
    aiRewriteSelBtn,
    aiQuickBtns,
    aiInput,
    aiSendBtn,
  };

  setMode(state.mode);
  setAiOpen(state.aiOpen);
  syncAiControls();
  window.addEventListener("beforeunload", (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}

mountStudio();
loadDrafts();
