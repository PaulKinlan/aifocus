// Regression tests for the palette's document-level Ctrl/Cmd+K handler (gh#188).
// Production reports: synthetic and extension-dispatched keydown events can
// arrive with no `key` property at all (external automation evaluates scripts
// that dispatch bare events), and `event.key.toLowerCase()` threw an uncaught
// TypeError on every route that loads main.js. The handler must ignore those
// events and must still open the palette for a real Ctrl/Cmd+K.
import test from "node:test";
import assert from "node:assert/strict";

let moduleNumber = 0;

// The palette builds its DOM through a tiny element helper (createElement,
// append, setAttribute, class/text shortcuts) and reads back only ids, roles
// and open state, so a minimal fake covers build(), openPalette() and render().
class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.attrs = {};
    this.children = [];
    this.dataset = {};
    this.listeners = new Map();
    this.parent = null;
    this.hidden = false;
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.open = false;
  }

  get id() {
    return this.attrs.id ?? "";
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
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

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  dispatch(type, event) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  replaceChildren(...nodes) {
    for (const node of this.children) node.parent = null;
    this.children = [];
    this.append(...nodes);
  }

  matches(selector) {
    const attribute = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attribute) {
      const [, name, value] = attribute;
      return value === undefined ? name in this.attrs : this.attrs[name] === value;
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  focus() {}
  scrollIntoView() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatch("close", new Event("close"));
  }
}

class FakeDocument extends FakeElement {
  constructor() {
    super("#document");
    this.body = new FakeElement("body");
  }
  createElement(tag) {
    return new FakeElement(tag);
  }
  // The test page has no essay content (.e-content), no #reader and no header
  // shortcut markup — the shape of a plain route like /labs/ — so class and id
  // selectors resolve to nothing; only bare tag lookups find built elements.
  querySelector(selector) {
    if (!/^[a-z][\w-]*$/i.test(selector)) return null;
    return this.body.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }
}

// Import a fresh module per test (module-level state holds the built dialog)
// with the browser globals the module expects, and run initPalette() so the
// document-level keydown listener is registered on the fake document.
// Run boot(t) at most once per test: cleanup restores whatever descriptor each
// global had when boot ran, so a second boot in the same test would record the
// first boot's mocks as the originals and reinstall them after cleanup.
const boot = async (t) => {
  const document = new FakeDocument();
  const globals = {
    document,
    navigator: { platform: "" },
    window: { getSelection: () => null },
    // build() feature-detects both: without commandForElement it wires a
    // fallback close listener, with closedBy it skips the light-dismiss path.
    HTMLButtonElement: { prototype: {} },
    HTMLDialogElement: { prototype: { closedBy: "any" } },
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
  const palette = await import(`../assets/js/command-palette.js?boot=${++moduleNumber}`);
  palette.initPalette();
  return { document, keydown: (event) => document.dispatch("keydown", event), opened: () => document.querySelector("dialog") };
};

const keydownWithoutKey = { type: "keydown", metaKey: true };

test("a document keydown with no key property must not throw", async (t) => {
  const { keydown, opened } = await boot(t);
  // Automation dispatches bare Event instances (no key, no modifiers) and
  // KeyboardEvent-shaped objects that omit `key`; neither may throw.
  assert.doesNotThrow(() => keydown(new Event("keydown")));
  assert.doesNotThrow(() => keydown({ type: "keydown", metaKey: true }));
  assert.doesNotThrow(() => keydown({ type: "keydown", ctrlKey: true }));
  assert.equal(keydownWithoutKey.metaKey, true, "fixture sanity: modifier set, key absent");
  assert.equal(opened(), null, "a keyless event must not open the palette");
});

test("a keyless keydown leaves the palette closed", async (t) => {
  const { keydown, opened } = await boot(t);
  keydown(keydownWithoutKey);
  assert.equal(opened()?.open ?? false, false, "no dialog may be built or shown");
});

test("Ctrl/Cmd+K still opens the palette and keeps preventDefault", async (t) => {
  const { keydown, opened } = await boot(t);
  // Both modifier cases share one palette session; reopening an open palette
  // hits the early-return focus path, which is the shipped behavior too.
  for (const extra of [{ metaKey: true }, { ctrlKey: true }]) {
    let prevented = false;
    keydown({ type: "keydown", key: "k", preventDefault: () => { prevented = true; }, ...extra });
    assert.equal(prevented, true, `${JSON.stringify(extra)}: shortcut consumed`);
    assert.equal(opened()?.open, true, `${JSON.stringify(extra)}: palette shown`);
  }
});

test("unmodified keys and Shift/Alt-modified shortcuts still do nothing", async (t) => {
  const { keydown, opened } = await boot(t);
  keydown({ type: "keydown", key: "k" });
  keydown({ type: "keydown", key: "k", metaKey: true, shiftKey: true });
  keydown({ type: "keydown", key: "k", metaKey: true, altKey: true });
  keydown({ type: "keydown", key: "a", metaKey: true });
  assert.equal(opened()?.open ?? false, false, "palette stays closed for non-shortcut events");
});
