// Edit an essay on its own page. Loaded by reader.js only for the site's
// author; functions/api/editor.js checks that again on every request.
//
// A paragraph turns into its Markdown when it's pressed, and back into text
// when it's done. Changes stay in this browser until they're saved, and saving
// opens a GitHub pull request. Blocks that can't be matched to their Markdown
// (figures, embeds, some lists) are edited in the whole-essay view.

import { matchBlocks, splitBlocks } from "./essay-blocks.js";
import { safeHref, safePostPath } from "./safe-href.js";

const EDITABLE = "p, h2, h3, h4, h5, h6, ul, ol, blockquote";

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "className") node.className = value;
    else if (key === "onClick") node.addEventListener("click", value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  node.append(...children.filter(Boolean));
  return node;
};

// --- Edits ------------------------------------------------------------------

// The essay with `edits` applied.
export function applyEdits(text, edits) {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.new + out.slice(edit.start + edit.old.length);
  }
  return out;
}

// Fit a stored draft to the essay as it is now. An edit whose text has moved is
// followed when that text is there exactly once. Others are returned as `lost`.
export function fitDraft(text, edits) {
  const kept = [];
  const lost = [];
  for (const edit of edits) {
    if (text.startsWith(edit.old, edit.start)) {
      kept.push(edit);
      continue;
    }
    const at = text.indexOf(edit.old);
    if (edit.old && at !== -1 && at === text.lastIndexOf(edit.old)) kept.push({ ...edit, start: at });
    else lost.push(edit);
  }
  kept.sort((a, b) => a.start - b.start);
  return { kept, lost };
}

// --- Preview ----------------------------------------------------------------

const INLINE_RE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*|(?<![\w*])[*_]([^*_\s](?:[^*_]*[^*_\s])?)[*_](?![\w*])|\[([^\]]+)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/;

function inline(markdown) {
  const out = document.createDocumentFragment();
  let rest = markdown;
  for (let match = INLINE_RE.exec(rest); match; match = INLINE_RE.exec(rest)) {
    out.append(rest.slice(0, match.index));
    const [all, , code, strong, em, label, href] = match;
    if (code !== undefined) out.append(el("code", { text: code }));
    else if (strong !== undefined) out.append(el("strong", {}, inline(strong)));
    else if (em !== undefined) out.append(el("em", {}, inline(em)));
    else {
      const link = el("a", {}, inline(label));
      if (safeHref(href)) link.href = safeHref(href);
      else if (safePostPath(href)) link.href = safePostPath(href);
      out.append(link);
    }
    rest = rest.slice(match.index + all.length);
  }
  out.append(rest);
  return out;
}

// Close to how the published page will look, but not the same renderer.
export function preview(markdown) {
  return splitBlocks(markdown).map(({ start, end }) => {
    const block = markdown.slice(start, end);
    const heading = /^(#{1,6}) +(.*?)(?:\s*\{#[^}]*\})?$/.exec(block);
    if (heading) return el(`h${heading[1].length}`, {}, inline(heading[2]));
    if (/^ {0,3}(`{3,}|~{3,})/.test(block)) {
      return el("pre", {}, el("code", { text: block.split("\n").slice(1, -1).join("\n") }));
    }
    if (/^ {0,3}>/.test(block)) {
      return el("blockquote", {}, el("p", {}, inline(block.replace(/^ {0,3}> ?/gm, ""))));
    }
    const list = /^(?:([-*+])|\d+[.)]) +/.exec(block);
    if (list) {
      const items = block.split(/\n(?=(?:[-*+]|\d+[.)]) +)/);
      return el(
        list[1] ? "ul" : "ol",
        {},
        ...items.map((item) => el("li", {}, inline(item.replace(/^(?:[-*+]|\d+[.)]) +/, "")))),
      );
    }
    return el("p", {}, inline(block));
  });
}

// --- Editor -----------------------------------------------------------------

export function mountEssayEditor({ content, post, api }) {
  const key = `aifocus-essay-edit:${post}`;
  let essay = null; // { text, source }
  let edits = [];
  let blocks = []; // { node, start, old, shown: [nodes] }
  let whole = null; // The textarea of the whole-essay view.
  let closeOpen = null; // Finishes the block that's open.

  const status = el("span", { className: "essay-editor-status", role: "status" });
  const setStatus = (text) => {
    status.textContent = text;
  };

  const startButton = el("button", {
    type: "button",
    className: "essay-editor-start",
    text: "Edit this essay",
    onClick: () => start(),
  });
  const wholeButton = el("button", { type: "button", text: "Edit as Markdown", onClick: () => openWhole() });
  const saveButton = el("button", {
    type: "button",
    className: "essay-editor-primary",
    text: "Save…",
    onClick: () => review(),
  });
  const bar = el(
    "div",
    { className: "essay-editor-bar", role: "region", "aria-label": "Essay editor", hidden: true },
    status,
    wholeButton,
    el("button", { type: "button", text: "Stop editing", onClick: () => stop() }),
    saveButton,
  );

  const note = el("input", { type: "text", maxlength: 500, id: "essay-editor-note", name: "note", autocomplete: "off" });
  const summary = el("div", { className: "essay-editor-summary" });
  const result = el("p", { role: "status" });
  const sendButton = el("button", {
    type: "submit",
    className: "essay-editor-primary",
    text: "Open pull request",
  });
  const form = el(
    "form",
    {},
    summary,
    el("label", { for: "essay-editor-note", text: "What changed (optional)" }),
    note,
    result,
    el(
      "div",
      { className: "essay-editor-actions" },
      el("button", { type: "button", text: "Close", onClick: () => dialog.close() }),
      sendButton,
    ),
  );
  const dialog = el(
    "dialog",
    { className: "essay-editor-dialog", "aria-labelledby": "essay-editor-title" },
    el("h2", { id: "essay-editor-title", text: "Save your changes" }),
    form,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    save();
  });

  const remember = () => {
    try {
      if (edits.length) localStorage.setItem(key, JSON.stringify(edits));
      else localStorage.removeItem(key);
    } catch {
      setStatus("This browser can't keep a draft, so save before you leave.");
      return;
    }
    const count = edits.length;
    setStatus(
      count
        ? whole
          ? "Changed. Kept in this browser."
          : `${count} ${count === 1 ? "change" : "changes"}, kept in this browser.`
        : whole
          ? "Edit the Markdown below."
          : "Press a paragraph to edit it.",
    );
    saveButton.disabled = count === 0;
  };

  const setEdit = (start, old, text) => {
    edits = edits.filter((edit) => edit.start !== start);
    if (text !== old) edits.push({ start, old, new: text });
    edits.sort((a, b) => a.start - b.start);
    remember();
  };

  const textOf = (node) => {
    const copy = node.cloneNode(true);
    for (const extra of copy.querySelectorAll("[data-reader-ui]")) extra.remove();
    return copy.textContent;
  };

  const editKey = (node) => {
    const button = el("button", {
      type: "button",
      className: "essay-editor-key",
      "data-reader-ui": true,
      text: "Edit",
    });
    // A list may only hold list items.
    (node.matches("ul, ol") ? (node.lastElementChild ?? node) : node).append(button);
    return button;
  };

  const show = (block) => {
    const edit = edits.find((e) => e.start === block.start);
    for (const node of block.shown) node.remove();
    block.shown = [];
    block.node.hidden = Boolean(edit);
    if (!edit) return;
    const nodes = preview(edit.new);
    if (!nodes.length) nodes.push(el("p", { className: "essay-editor-removed", text: "(removed)" }));
    for (const node of nodes) {
      node.classList.add("essay-editable", "essay-editor-changed");
      node.dataset.readerUi = "";
      node.addEventListener("click", (event) => press(event, block));
    }
    editKey(nodes[0]);
    block.shown = nodes;
    block.node.after(...nodes);
  };

  const press = (event, block) => {
    event.preventDefault(); // Links in the text don't open while editing.
    open(block);
  };

  const wrap = (box, before, after) => {
    const { selectionStart: from, selectionEnd: to } = box;
    const chosen = box.value.slice(from, to);
    box.focus();
    box.setRangeText(before + chosen + after, from, to, "end");
    if (!chosen) box.selectionStart = box.selectionEnd = from + before.length;
    box.dispatchEvent(new Event("input"));
  };

  const open = (block) => {
    closeOpen?.();
    const edit = edits.find((e) => e.start === block.start);
    const box = el("textarea", { name: "markdown", className: "essay-editor-box", "aria-label": "Markdown of this paragraph" });
    box.value = edit ? edit.new : block.old;
    const holder = el("div", { className: "essay-editor-block", "data-reader-ui": true }, box);
    const done = () => {
      closeOpen = null;
      holder.remove();
      show(block);
    };
    const finish = () => {
      done();
      (block.shown[0] ?? block.node).querySelector(".essay-editor-key")?.focus();
    };
    holder.append(
      el(
        "div",
        { className: "essay-editor-actions" },
        el("button", { type: "button", text: "Bold", onClick: () => wrap(box, "**", "**") }),
        el("button", { type: "button", text: "Italic", onClick: () => wrap(box, "_", "_") }),
        el("button", { type: "button", text: "Link", onClick: () => wrap(box, "[", "](https://)") }),
        el("button", {
          type: "button",
          text: "Undo changes",
          onClick: () => {
            setEdit(block.start, block.old, block.old);
            finish();
          },
        }),
        el("button", { type: "button", className: "essay-editor-primary", text: "Done", onClick: finish }),
      ),
    );
    // Each keystroke is kept, so a closed tab loses nothing.
    box.addEventListener("input", () => setEdit(block.start, block.old, box.value));
    box.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        finish();
      }
    });
    for (const node of block.shown) node.remove();
    block.shown = [];
    block.node.hidden = true;
    block.node.after(holder);
    closeOpen = done;
    box.focus();
  };

  const openWhole = () => {
    closeOpen?.();
    const box = el("textarea", {
      name: "markdown",
      className: "essay-editor-box essay-editor-whole",
      "aria-label": "Markdown of the whole essay",
    });
    box.value = applyEdits(essay.text, edits);
    edits = box.value === essay.text ? [] : [{ start: 0, old: essay.text, new: box.value }];
    leaveBlocks();
    whole = box;
    content.hidden = true;
    content.after(box);
    wholeButton.hidden = true;
    box.addEventListener("input", () => setEdit(0, essay.text, box.value));
    remember();
    box.focus({ preventScroll: true });
  };

  const enterBlocks = () => {
    const nodes = [...content.children].filter((node) => node.matches(EDITABLE));
    const found = matchBlocks(nodes.map(textOf), essay.text);
    nodes.forEach((node, i) => {
      if (!found[i]) return;
      const { start, end } = found[i];
      const block = { node, start, old: essay.text.slice(start, end), shown: [] };
      block.press = (event) => press(event, block);
      node.classList.add("essay-editable");
      node.addEventListener("click", block.press);
      block.key = editKey(node);
      blocks.push(block);
      show(block);
    });
  };

  const leaveBlocks = () => {
    for (const block of blocks) {
      for (const node of block.shown) node.remove();
      block.node.hidden = false;
      block.node.classList.remove("essay-editable");
      block.node.removeEventListener("click", block.press);
      block.key.remove();
    }
    blocks = [];
  };

  const start = async () => {
    startButton.disabled = true;
    startButton.textContent = "Loading…";
    try {
      essay = await api(`/api/editor?page=${encodeURIComponent(post)}`);
    } catch (err) {
      startButton.textContent = `Couldn't open the editor: ${err.message}`;
      startButton.disabled = false;
      return;
    }
    let stored = [];
    try {
      stored = JSON.parse(localStorage.getItem(key)) ?? [];
    } catch {
      // No draft, or one that can't be read.
    }
    const { kept, lost } = fitDraft(essay.text, Array.isArray(stored) ? stored : []);
    edits = kept;
    startButton.hidden = true;
    bar.hidden = false;
    enterBlocks();
    // An edit made in the whole-essay view, or on a block that no longer matches.
    if (edits.some((edit) => !blocks.some((b) => b.start === edit.start && b.old === edit.old))) openWhole();
    if (lost.length) {
      const box = el("textarea", { name: "markdown", className: "essay-editor-box", readonly: true, "aria-label": "Changes that no longer fit" });
      box.value = lost.map((edit) => edit.new).join("\n\n");
      startButton.after(
        el(
          "div",
          { className: "essay-editor-lost", "data-reader-ui": true },
          el("p", { text: "The essay changed since these edits, so they no longer fit. Copy what you need." }),
          box,
        ),
      );
    }
    remember();
  };

  const stop = () => {
    closeOpen?.();
    leaveBlocks();
    whole?.remove();
    whole = null;
    content.hidden = false;
    wholeButton.hidden = false;
    bar.hidden = true;
    document.querySelector(".essay-editor-lost")?.remove();
    startButton.hidden = false;
    startButton.disabled = false;
    startButton.textContent = edits.length ? "Continue editing" : "Edit this essay";
    startButton.focus();
  };

  const review = () => {
    closeOpen?.();
    result.replaceChildren();
    sendButton.hidden = false;
    summary.replaceChildren(
      ...(whole
        ? [el("p", { text: "You edited the Markdown of the whole essay." })]
        : edits.map((edit) =>
            el(
              "div",
              { className: "essay-editor-change" },
              el("del", { text: edit.old }),
              el("ins", { text: edit.new || "(removed)" }),
            ),
          )),
    );
    dialog.showModal();
    note.focus();
  };

  const save = async () => {
    sendButton.disabled = true;
    result.textContent = "Saving to Git…";
    try {
      const saved = await api("/api/editor", {
        method: "POST",
        body: JSON.stringify({ page: post, edits, note: note.value }),
      });
      edits = [];
      remember();
      stop();
      sendButton.hidden = true;
      note.value = "";
      const url = safeHref(saved.githubPrUrl);
      if (saved.commit) {
        const ref = saved.shortCommit || String(saved.commit).slice(0, 7);
        result.textContent = `Saved (${ref}) to ${saved.branch || "main"}. The site will rebuild and deploy shortly.`;
      } else if (url) {
        const link = el("a", { text: "Open it on GitHub", target: "_blank", rel: "noopener" });
        link.href = safeHref(url);
        result.replaceChildren("Saved. The essay changes when you merge the pull request. ", link);
      } else {
        result.textContent = `Saved as Fabric pull request #${saved.id}, but Git didn't accept it yet: ${saved.error} You can merge it from /admin/#fabric.`;
      }
    } catch (err) {
      result.textContent = `Not saved: ${err.message}`;
    } finally {
      sendButton.disabled = false;
    }
  };

  content.before(startButton);
  document.body.append(bar, dialog);
  try {
    if (localStorage.getItem(key)) startButton.textContent = "Continue editing";
  } catch {
    // Storage is blocked; there's no draft to continue.
  }
}
