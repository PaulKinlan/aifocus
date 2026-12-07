// Zero-DOM-sink interactive code editor enhancement wrapping <textarea> elements
// with line numbers, syntax highlighting, Tab/Shift+Tab indenting, Expand toggle, and Cmd/Ctrl shortcuts.

const LANG_LABELS = {
  js: "JavaScript",
  javascript: "JavaScript",
  webidl: "WebIDL",
  html: "HTML",
  css: "CSS",
  json: "JSON",
  markdown: "Markdown",
  text: "Prose",
};

const JS_KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "export", "extends", "false",
  "finally", "for", "from", "function", "if", "import", "in", "instanceof",
  "let", "new", "null", "of", "return", "static", "super", "switch", "this",
  "throw", "true", "try", "typeof", "undefined", "var", "void", "while", "yield",
]);

const JS_TYPES = new Set([
  "Array", "AbortController", "AbortSignal", "BigInt", "Boolean", "CustomEvent",
  "DOMException", "Document", "Element", "Error", "Event", "EventTarget",
  "Function", "Highlight", "HTMLElement", "Intl", "JSON", "Map", "Math", "Number",
  "Object", "Promise", "Proxy", "Range", "Reflect", "RegExp", "Set", "ShadowRoot",
  "String", "Symbol", "TypeError", "Uint8Array", "URL", "Window", "console",
  "document", "globalThis", "navigator", "performance", "window",
]);

const WEBIDL_KEYWORDS = new Set([
  "attribute", "callback", "const", "constructor", "deleter", "dictionary",
  "enum", "getter", "includes", "inherit", "interface", "iterable", "maplike",
  "mixin", "namespace", "optional", "partial", "readonly", "required",
  "setlike", "setter", "static", "stringifier", "typedef", "unrestricted",
]);

const WEBIDL_TYPES = new Set([
  "AbortSignal", "BufferSource", "DOMHighResTimeStamp", "DOMString", "EventTarget",
  "Exposed", "FrozenArray", "Promise", "USVString", "Window", "any", "boolean",
  "byte", "double", "float", "long", "object", "octet", "record", "sequence",
  "short", "undefined", "unsigned", "void",
]);

const CSS_KEYWORDS = new Set([
  "@import", "@keyframes", "@layer", "@media", "@property", "@supports",
  "@view-transition", "auto", "block", "flex", "grid", "important", "inherit",
  "initial", "inline", "none", "relative", "absolute", "fixed", "sticky",
  "solid", "transparent", "var",
]);

function normalizeLang(lang) {
  const clean = String(lang || "js").toLowerCase().trim();
  if (clean === "javascript" || clean === "mjs") return "js";
  if (clean === "idl") return "webidl";
  if (clean === "htm" || clean === "xml" || clean === "svg") return "html";
  if (clean === "md" || clean === "spec" || clean === "markdown") return "markdown";
  if (clean === "txt" || clean === "prose" || clean === "plain" || clean === "text") return "text";
  if (clean in LANG_LABELS) return clean;
  return "js";
}

function makeTok(className, text) {
  if (!className) return document.createTextNode(text);
  const span = document.createElement("span");
  span.className = `wb-ce-tok wb-ce-${className}`;
  span.textContent = text;
  return span;
}

function appendHighlightedTokens(frag, code, lang) {
  const text = String(code || "");
  if (!text) return;
  if (lang === "text" || lang === "markdown" || text.length > 35000) {
    frag.append(document.createTextNode(text));
    return;
  }

  let pattern;
  if (lang === "html") {
    pattern = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\s+[A-Za-z_:][A-Za-z0-9_.:-]*)(?==)|("[^"]*"|'[^']*')|(\/?>)/g;
  } else if (lang === "css") {
    pattern = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[a-z-]+|--[A-Za-z0-9_-]+)|(\b[a-z-]+(?=\s*:))|(#(?:[0-9a-fA-F]{3,8})\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|deg|ms|s)?\b)|([{}();:])/g;
  } else if (lang === "json") {
    pattern = /("(?:\\.|[^"\\])*")(?=\s*:)|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([{}[\],:])/g;
  } else {
    pattern = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b([A-Za-z_$][A-Za-z0-9_$]*)\b|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|([{}()[\];.,:])/g;
  }

  let lastIdx = 0;
  let m;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > lastIdx) {
      frag.append(document.createTextNode(text.slice(lastIdx, m.index)));
    }
    const raw = m[0];
    let cls = "";
    if (lang === "html") {
      if (m[1]) cls = "cmt";
      else if (m[2] || m[5]) cls = "kw";
      else if (m[3]) cls = "prop";
      else if (m[4]) cls = "str";
    } else if (lang === "css") {
      if (m[1]) cls = "cmt";
      else if (m[2]) cls = "str";
      else if (m[3]) cls = CSS_KEYWORDS.has(raw) ? "kw" : "type";
      else if (m[4]) cls = "prop";
      else if (m[5]) cls = "num";
      else if (m[6]) cls = "punc";
    } else if (lang === "json") {
      if (m[1]) cls = "prop";
      else if (m[2]) cls = "str";
      else if (m[3]) cls = "kw";
      else if (m[4]) cls = "num";
      else if (m[5]) cls = "punc";
    } else {
      const kwSet = lang === "webidl" ? WEBIDL_KEYWORDS : JS_KEYWORDS;
      const typeSet = lang === "webidl" ? WEBIDL_TYPES : JS_TYPES;
      if (m[1]) cls = "cmt";
      else if (m[2]) cls = "str";
      else if (m[3]) {
        if (kwSet.has(raw)) cls = "kw";
        else if (typeSet.has(raw)) cls = "type";
      } else if (m[4]) cls = "num";
      else if (m[5]) cls = "punc";
    }
    frag.append(makeTok(cls, raw));
    lastIdx = pattern.lastIndex;
  }

  if (lastIdx < text.length) {
    frag.append(document.createTextNode(text.slice(lastIdx)));
  }
}

export function enhanceCodeEditor(
  textarea,
  {
    language = "js",
    minHeight = "14rem",
    label = "",
    readOnly = false,
    onRun = null,
    onSave = null,
  } = {},
) {
  if (!textarea || textarea.dataset?.wbCodeEnhanced === "true") {
    return null;
  }
  textarea.dataset.wbCodeEnhanced = "true";
  if (!textarea.hasAttribute("spellcheck")) {
    textarea.spellcheck = false;
  }
  if (readOnly) {
    textarea.readOnly = true;
  }

  let currentLang = normalizeLang(language);
  let expanded = false;

  const wrap = document.createElement("div");
  wrap.className = "wb-ce-wrap";
  wrap.style.setProperty("--wb-ce-min-h", minHeight);
  wrap.hidden = Boolean(textarea.hidden);

  const langBadge = document.createElement("span");
  langBadge.className = "wb-ce-lang";
  langBadge.textContent = label || LANG_LABELS[currentLang] || currentLang.toUpperCase();

  const cursorBadge = document.createElement("span");
  cursorBadge.className = "wb-ce-cursor";
  cursorBadge.textContent = "Ln 1, Col 1 · 1 line";

  const btnCopy = document.createElement("button");
  btnCopy.type = "button";
  btnCopy.className = "wb-btn-sm wb-ce-btn";
  btnCopy.textContent = "Copy";

  const btnExpand = document.createElement("button");
  btnExpand.type = "button";
  btnExpand.className = "wb-btn-sm wb-ce-btn";
  btnExpand.textContent = "Expand";
  btnExpand.setAttribute("aria-pressed", "false");

  const toolbarLeft = document.createElement("div");
  toolbarLeft.className = "wb-ce-tb-left";
  toolbarLeft.append(langBadge, cursorBadge);

  const toolbarRight = document.createElement("div");
  toolbarRight.className = "wb-ce-tb-right";
  if (typeof onRun === "function") {
    const btnRun = document.createElement("button");
    btnRun.type = "button";
    btnRun.className = "wb-btn-sm wb-ce-btn";
    btnRun.textContent = "Run";
    btnRun.title = "Run (Cmd/Ctrl+Enter)";
    btnRun.addEventListener("click", () => onRun());
    toolbarRight.append(btnRun);
  }
  toolbarRight.append(btnCopy, btnExpand);

  const toolbar = document.createElement("div");
  toolbar.className = "wb-ce-toolbar";
  toolbar.append(toolbarLeft, toolbarRight);

  const gutter = document.createElement("div");
  gutter.className = "wb-ce-gutter";
  gutter.setAttribute("aria-hidden", "true");

  const highlightPre = document.createElement("pre");
  highlightPre.className = "wb-ce-highlight";
  highlightPre.setAttribute("aria-hidden", "true");

  const stage = document.createElement("div");
  stage.className = "wb-ce-stage";

  const editorBody = document.createElement("div");
  editorBody.className = "wb-ce-body";

  const parent = textarea.parentNode;
  if (parent) {
    parent.insertBefore(wrap, textarea);
  }

  textarea.classList.add("wb-ce-input");
  stage.append(highlightPre, textarea);
  editorBody.append(gutter, stage);
  wrap.append(toolbar, editorBody);
  wrap.hidden = Boolean(textarea.hidden);

  let renderedText = "";
  let renderedLang = "";
  let renderedLineCount = 0;
  let pendingSync = false;

  function updateCursor() {
    const val = textarea.value || "";
    const pos = typeof textarea.selectionStart === "number" ? textarea.selectionStart : 0;
    const before = val.slice(0, pos);
    const linesBefore = before.split("\n");
    const ln = linesBefore.length;
    const col = linesBefore[linesBefore.length - 1].length + 1;
    const totalLines = Math.max(1, val.split("\n").length);
    cursorBadge.textContent = `Ln ${ln}, Col ${col} · ${totalLines} ${totalLines === 1 ? "line" : "lines"}`;
  }

  function syncScroll() {
    highlightPre.scrollTop = textarea.scrollTop;
    highlightPre.scrollLeft = textarea.scrollLeft;
    gutter.scrollTop = textarea.scrollTop;
  }

  function sync() {
    const val = textarea.value || "";
    const lineCount = Math.max(1, val.split("\n").length);
    if (lineCount !== renderedLineCount) {
      renderedLineCount = lineCount;
      const nums = [];
      for (let i = 1; i <= lineCount; i += 1) nums.push(String(i));
      gutter.textContent = nums.join("\n");
    }
    if (val !== renderedText || currentLang !== renderedLang) {
      renderedText = val;
      renderedLang = currentLang;
      const frag = document.createDocumentFragment();
      appendHighlightedTokens(frag, val, currentLang);
      frag.append(document.createTextNode(val.endsWith("\n") || val.length === 0 ? " \n" : "\n"));
      highlightPre.replaceChildren(frag);
    }
    updateCursor();
    syncScroll();
  }

  // Intercept programmatic textarea.value = ... assignments so existing scripts re-sync automatically
  const protoDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (protoDesc && protoDesc.configurable && typeof protoDesc.set === "function") {
    Object.defineProperty(textarea, "value", {
      configurable: true,
      enumerable: true,
      get() {
        return protoDesc.get.call(this);
      },
      set(next) {
        protoDesc.set.call(this, next);
        if (wrap.hidden || textarea.hidden) {
          pendingSync = true;
        } else {
          pendingSync = false;
          sync();
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(syncScroll);
          }
        }
      },
    });
  }

  // Mirror textarea.hidden toggling onto the wrapper so tabbed editors stay consistent
  const hiddenObserver = new MutationObserver(() => {
    const nextHidden = Boolean(textarea.hidden);
    if (wrap.hidden !== nextHidden) {
      wrap.hidden = nextHidden;
    }
    if (!nextHidden && (pendingSync || renderedText !== (textarea.value || "") || currentLang !== renderedLang)) {
      pendingSync = false;
      sync();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(syncScroll);
      }
    }
  });
  hiddenObserver.observe(textarea, { attributes: true, attributeFilter: ["hidden"] });

  function replaceRangeText(start, end, replacement, newSelStart, newSelEnd = newSelStart) {
    const current = textarea.value || "";
    textarea.value = current.slice(0, start) + replacement + current.slice(end);
    textarea.selectionStart = newSelStart;
    textarea.selectionEnd = newSelEnd;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    sync();
  }

  textarea.addEventListener("input", sync);
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("click", updateCursor);
  textarea.addEventListener("keyup", updateCursor);
  textarea.addEventListener("select", updateCursor);

  textarea.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter" && typeof onRun === "function") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      onRun();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s" && typeof onSave === "function") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      onSave();
      return;
    }
    if (textarea.readOnly) return;
    if (ev.key === "Tab") {
      ev.preventDefault();
      const val = textarea.value || "";
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (start === end && !ev.shiftKey) {
        replaceRangeText(start, end, "  ", start + 2);
      } else {
        const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const lineEndRaw = val.indexOf("\n", end);
        const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
        const block = val.slice(lineStart, lineEnd);
        const lines = block.split("\n");
        let deltaFirst = 0;
        let deltaTotal = 0;
        const updatedLines = lines.map((ln, idx) => {
          if (ev.shiftKey) {
            const removed = ln.startsWith("  ") ? 2 : ln.startsWith(" ") || ln.startsWith("\t") ? 1 : 0;
            if (idx === 0) deltaFirst = -removed;
            deltaTotal -= removed;
            return ln.slice(removed);
          }
          if (idx === 0) deltaFirst = 2;
          deltaTotal += 2;
          return `  ${ln}`;
        });
        const nextSelStart = Math.max(lineStart, start + deltaFirst);
        const nextSelEnd = Math.max(nextSelStart, end + deltaTotal);
        replaceRangeText(lineStart, lineEnd, updatedLines.join("\n"), nextSelStart, nextSelEnd);
      }
      return;
    }
    if (ev.key === "Enter") {
      const val = textarea.value || "";
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const currentLine = val.slice(lineStart, start);
      const indentMatch = /^(\s*)/.exec(currentLine);
      let indent = indentMatch ? indentMatch[1] : "";
      if (/\{\s*$/.test(currentLine)) {
        indent += "  ";
      }
      if (indent) {
        ev.preventDefault();
        replaceRangeText(start, end, `\n${indent}`, start + 1 + indent.length);
      }
    }
  });

  btnCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard?.writeText(textarea.value || "");
      btnCopy.textContent = "Copied";
      setTimeout(() => { btnCopy.textContent = "Copy"; }, 1200);
    } catch {}
  });

  btnExpand.addEventListener("click", () => {
    expanded = !expanded;
    wrap.classList.toggle("is-expanded", expanded);
    btnExpand.textContent = expanded ? "Compact" : "Expand";
    btnExpand.setAttribute("aria-pressed", String(expanded));
  });

  if (wrap.hidden || textarea.hidden) {
    pendingSync = true;
  } else {
    sync();
  }

  return {
    wrap,
    sync,
    setLanguage(nextLang) {
      currentLang = normalizeLang(nextLang);
      langBadge.textContent = LANG_LABELS[currentLang] || currentLang.toUpperCase();
      if (wrap.hidden || textarea.hidden) {
        pendingSync = true;
      } else {
        pendingSync = false;
        sync();
      }
    },
    focus() {
      textarea.focus();
    },
  };
}
