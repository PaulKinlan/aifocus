// Regression tests for the drafts editor's textarea keydown handler (gh#195).
// Same failure class as gh#188 (PR #194): synthetic or extension-dispatched
// keydown events can arrive with no `key` property at all, and
// `event.key.toLowerCase()` threw an uncaught TypeError inside the handler.
// The handler must ignore those events and must still run the real shortcuts
// (Ctrl/Cmd+Shift+A, Ctrl/Cmd+S/B/I/E/K).
import test from "node:test";
import assert from "node:assert/strict";

let moduleNumber = 0;

// admin-drafts-page.js builds its whole UI through a tiny element helper
// (createElement, append, setAttribute, class/text/disabled shortcuts) and
// reads back ids, classes, attrs and open state, so a minimal fake covers
// mountStudio() and the textarea handler under test.
class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.attrs = {};
    this.children = [];
    this.listeners = new Map();
    this.parent = null;
    this.hidden = false;
    this.disabled = false;
    this.required = false;
    this.autofocus = false;
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.open = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.scrollTop = 0;
    this.scrollHeight = 0;
  }

  get id() {
    return this.attrs.id ?? "";
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      const child =
        typeof node === "string"
          ? { nodeType: 3, text: node, get textContent() { return this.text; } }
          : node;
      child.parent = this;
      this.children.push(child);
    }
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  getAttribute(name) {
    return this.attrs[name] ?? null;
  }

  removeAttribute(name) {
    delete this.attrs[name];
  }

  hasAttribute(name) {
    return name in this.attrs;
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  // Listener exceptions propagate to the caller, which is what makes the
  // production TypeError observable here.
  dispatchEvent(event) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return true;
  }

  replaceChildren(...nodes) {
    for (const node of this.children) node.parent = null;
    this.children = [];
    this.append(...nodes);
  }

  focus() {}
  blur() {}
  select() {}
  scrollIntoView() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }

  setRangeText(text, start, end, mode = "end") {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    if (mode === "select") {
      this.selectionStart = start;
      this.selectionEnd = start + text.length;
    } else {
      this.selectionStart = this.selectionEnd = start + text.length;
    }
  }
}

class FakeDocument extends FakeElement {
  constructor(targets) {
    super("#document");
    this.targets = targets;
  }

  createElement(tag) {
    return new FakeElement(tag);
  }

  createTextNode(text) {
    return { nodeType: 3, text, get textContent() { return this.text; } };
  }

  createDocumentFragment() {
    return new FakeElement("#document-fragment");
  }

  querySelector(selector) {
    return this.targets.get(selector) ?? null;
  }
}

class FakeStorage {
  constructor() {
    this.map = new Map();
  }

  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }

  setItem(key, value) {
    this.map.set(key, String(value));
  }

  removeItem(key) {
    this.map.delete(key);
  }
}

// Import a fresh module per test (module-level state holds the whole studio
// UI) with the browser globals the module expects. The import itself runs
// mountStudio() and loadDrafts(), so the globals must be installed first.
const boot = async (t) => {
  const container = new FakeElement("div");
  const document = new FakeDocument(
    new Map([
      ["#mod-drafts", container],
      ["#mod-status", new FakeElement("p")],
      ['[data-count="drafts"]', new FakeElement("span")],
    ]),
  );
  const fetchCalls = [];
  const globals = {
    document,
    localStorage: new FakeStorage(),
    location: { href: "https://aifoc.us/admin/drafts/" },
    history: { replaceState() {} },
    // Synchronous frame: an emitted input event renders the preview before
    // dispatchEvent returns, keeping every test deterministic.
    requestAnimationFrame: (cb) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    navigator: { clipboard: { writeText: async () => {} } },
    window: { addEventListener() {} },
    fetch: async (url, options = {}) => {
      fetchCalls.push({ url: String(url), options });
      const data =
        options.method === "POST"
          ? { commit: "abcdef1234567", shortCommit: "abcdef1" }
          : { drafts: [], gitConfigured: true };
      return { ok: true, json: async () => data };
    },
  };
  const saved = new Map();
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const page = await import(`../assets/js/admin-drafts-page.js?boot=${++moduleNumber}`);
  // Let the import-time loadDrafts() fetch settle.
  await new Promise((resolve) => setImmediate(resolve));

  const find = (predicate, node = container) => {
    if (node !== container && predicate(node)) return node;
    for (const child of node.children ?? []) {
      const hit = find(predicate, child);
      if (hit) return hit;
    }
    return null;
  };
  const textarea = find((n) => n.attrs?.id === "draft-body-editor");
  const editorGrid = find((n) => n.className === "draft-editor-grid");
  const titleInput = find((n) => n.attrs?.id === "draft-meta-title");
  assert.ok(textarea, "the drafts editor textarea must exist after mount");
  assert.ok(editorGrid, "the editor grid must exist after mount");
  assert.ok(titleInput, "the title input must exist after mount");
  return { container, textarea, editorGrid, titleInput, fetchCalls, page };
};

// KeyboardEvent-shaped fixture: the handler calls preventDefault() when it
// consumes a shortcut, so every key event the tests dispatch carries it.
const keyEvent = (props) => ({ preventDefault() {}, ...props });
const keydownWithoutKey = keyEvent({ type: "keydown", metaKey: true, ctrlKey: true, shiftKey: true });

test("a textarea keydown with no key property must not throw", async (t) => {
  const { textarea } = await boot(t);
  assert.equal(keydownWithoutKey.key, undefined, "fixture sanity: modifiers set, key absent");
  // Automation dispatches bare Event instances (no key, no modifiers) and
  // KeyboardEvent-shaped objects that omit `key`; the modified variants are
  // the ones that reach the shortcut guard that read .key unguarded (gh#195).
  assert.doesNotThrow(() => textarea.dispatchEvent(new Event("keydown")));
  assert.doesNotThrow(() => textarea.dispatchEvent(keyEvent({ type: "keydown", metaKey: true })));
  assert.doesNotThrow(() => textarea.dispatchEvent(keyEvent({ type: "keydown", ctrlKey: true })));
  assert.doesNotThrow(() => textarea.dispatchEvent({ ...keydownWithoutKey }));
});

test("a keyless keydown must not toggle the AI panel or fire a save", async (t) => {
  const { textarea, editorGrid, fetchCalls } = await boot(t);
  textarea.dispatchEvent({ ...keydownWithoutKey });
  assert.equal(
    editorGrid.getAttribute("data-ai-open"),
    "false",
    "the AI panel must stay closed for a keyless shortcut",
  );
  textarea.dispatchEvent(keyEvent({ type: "keydown", ctrlKey: true }));
  await new Promise((resolve) => setImmediate(resolve));
  const posts = fetchCalls.filter((c) => c.options.method === "POST");
  assert.equal(posts.length, 0, "no save request may fire for a keyless shortcut");
});

test("Ctrl/Cmd+Shift+A still toggles the AI assistant", async (t) => {
  const { textarea, editorGrid } = await boot(t);
  textarea.dispatchEvent(keyEvent({ type: "keydown", key: "A", ctrlKey: true, shiftKey: true }));
  assert.equal(editorGrid.getAttribute("data-ai-open"), "true", "Ctrl+Shift+A opens the panel");
  textarea.dispatchEvent(keyEvent({ type: "keydown", key: "A", metaKey: true, shiftKey: true }));
  assert.equal(editorGrid.getAttribute("data-ai-open"), "false", "Cmd+Shift+A closes it again");
});

test("Ctrl/Cmd+B still wraps the selection and Ctrl/Cmd+S still saves", async (t) => {
  const { textarea, titleInput, fetchCalls } = await boot(t);
  textarea.dispatchEvent(keyEvent({ type: "keydown", key: "b", ctrlKey: true }));
  assert.equal(textarea.value, "**bold text**", "Ctrl+B wraps with the placeholder");
  titleInput.value = "Regression check";
  textarea.dispatchEvent(keyEvent({ type: "keydown", key: "s", metaKey: true }));
  await new Promise((resolve) => setImmediate(resolve));
  const save = fetchCalls.find((c) => c.options.method === "POST");
  assert.ok(save, "Cmd+S must fire the save request");
  assert.equal(save.url, "/api/admin/drafts");
  assert.equal(JSON.parse(save.options.body).action, "save");
});
