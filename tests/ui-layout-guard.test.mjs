// Permanent layout & spacing regression guards for aifoc.us.
// Protects against the recurring failure modes that caused broken utility-page
// layouts: unstyled narrow <textarea>, missing ui.css include, flex containers
// on prose paragraphs containing inline <code>/<a>/<strong>, hidden flex
// elements staying visible, and unlabelled <textarea> controls.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseFragment } from "parse5";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p) => readFileSync(root(p), "utf8");

function htmlFiles(dir) {
  const out = [];
  for (const entry of readdirSync(root(dir), { withFileTypes: true })) {
    const p = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...htmlFiles(p));
    else if (entry.name.endsWith(".html")) out.push(p);
  }
  return out;
}

function getAttr(node, name) {
  const found = (node.attrs || []).find((a) => a.name === name);
  return found ? found.value : null;
}

function walk(node, visit, parent = null) {
  visit(node, parent);
  for (const child of node.childNodes || []) walk(child, visit, node);
}

function blockAfter(source, selector) {
  const idx = source.indexOf(selector);
  assert.ok(idx >= 0, `selector not found: ${selector}`);
  const open = source.indexOf("{", idx + selector.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced block after ${selector}`);
}

const mainCss = read("themes/aifocustheme/assets/css/main.css");
const uiCss = read("themes/aifocustheme/assets/css/ui.css");
const tokensCss = read("themes/aifocustheme/assets/css/design-tokens.css");
const cssPartial = read("themes/aifocustheme/layouts/_partials/head/css.html");

test("global base CSS keeps textareas full-width block elements and styles inline code", () => {
  const blocks = [...mainCss.matchAll(/^textarea\s*\{([^}]*)\}/gm)].map((m) => m[1]);
  assert.ok(
    blocks.some((body) => /display:\s*block/.test(body) && /width:\s*100%/.test(body)),
    "expected a top-level textarea rule with display: block and width: 100%",
  );
  assert.match(mainCss, /:not\(pre\)\s*>\s*code\s*\{/);
});

test("design-tokens.css defines the 4px spacing scale and head/css.html loads ui.css", () => {
  for (const step of ["--space-1", "--space-2", "--space-3", "--space-4", "--space-5", "--space-6", "--space-8"]) {
    assert.match(tokensCss, new RegExp(`${step}:`), `missing ${step}`);
  }
  assert.match(cssPartial, /resources\.Get\s+"css\/ui\.css"/);
});

test("ui.css defines required primitives, protects [hidden], and keeps .ui-note block-flow", () => {
  for (const cls of [
    ".ui-page",
    ".ui-section",
    ".ui-stack",
    ".ui-cluster",
    ".ui-form-row",
    ".ui-card",
    ".ui-note",
    ".ui-status",
    ".ui-meta",
    ".ui-label",
    ".ui-textarea-mono",
    ".ui-list",
    ".ui-badge",
    ".ui-chip",
  ]) {
    assert.ok(uiCss.includes(cls), `ui.css missing ${cls}`);
  }
  assert.match(uiCss, /\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/);
  const noteBlock = blockAfter(uiCss, ".ui-note {");
  assert.doesNotMatch(noteBlock, /display:\s*(?:inline-)?flex/);
  assert.match(noteBlock, /display:\s*block/);
});

const FLEX_ROW_CLASSES = new Set(["ui-meta", "ui-cluster", "ui-form-row", "account-meta", "account-confirm"]);
const INLINE_PROSE_TAGS = new Set(["code", "a", "strong", "em"]);
const LAYOUT_FILES = [...htmlFiles("layouts"), ...htmlFiles("themes/aifocustheme/layouts")];

test("no template puts flex-row classes on prose paragraphs with inline markup", () => {
  const offenders = [];
  for (const file of LAYOUT_FILES) {
    const src = read(file);
    const frag = parseFragment(src);
    walk(frag, (node) => {
      if (node.tagName !== "p") return;
      const classes = (getAttr(node, "class") || "").split(/\s+/).filter(Boolean);
      const flexClass = classes.find((c) => FLEX_ROW_CLASSES.has(c));
      if (!flexClass) return;
      const children = node.childNodes || [];
      const hasInlineTag = children.some((c) => INLINE_PROSE_TAGS.has(c.tagName));
      const hasText = children.some((c) => c.nodeName === "#text" && c.value.trim().length > 0);
      if (hasInlineTag && hasText) {
        offenders.push(`${file}: <p class="${flexClass}"> mixes prose text with inline markup; use .ui-note`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test("every <textarea> in layouts/ has a programmatic label", () => {
  const offenders = [];
  for (const file of LAYOUT_FILES) {
    const src = read(file);
    const frag = parseFragment(src);
    const labelFors = new Set();
    walk(frag, (node) => {
      if (node.tagName === "label") {
        const f = getAttr(node, "for");
        if (f) labelFors.add(f);
      }
    });
    walk(frag, (node, parent) => {
      if (node.tagName !== "textarea") return;
      const id = getAttr(node, "id");
      const byAria = Boolean(getAttr(node, "aria-label")?.trim() || getAttr(node, "aria-labelledby")?.trim());
      const byFor = Boolean(id && labelFors.has(id));
      const byWrap = parent?.tagName === "label";
      if (!byAria && !byFor && !byWrap) {
        offenders.push(`${file}: unlabelled <textarea${id ? ` id="${id}"` : ""}>`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});
