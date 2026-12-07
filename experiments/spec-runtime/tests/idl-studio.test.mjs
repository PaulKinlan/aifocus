import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { createActivityBus } from "../src/activity-bus.js";
import { planApiBindingMock, synthesizeDiscoveredApiMock } from "../src/api-discovery.js";
import { startDemoServer } from "../src/demo-server.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  STARTER_IDL_TEMPLATES,
  deleteSavedIdlSpec,
  exportSpecHtmlSnippet,
  getSavedIdlSpec,
  listEnabledSavedIdlInjections,
  listSavedIdlSpecs,
  parseWebIdlContract,
  resolveCustomIdlTransports,
  saveIdlSpec,
  synthesizeCustomIdl,
  synthesizeMockCustomIdl,
  validateIdlSpecInput,
} from "../src/idl-studio.js";
import { synthesizeMock } from "../src/llm-bridge.js";
import { extractCapabilitySpecs, injectSynthesizedShims } from "../src/spec-parser.js";
import { TransportRouter } from "../src/transports/index.js";
import {
  mockRuntimeCall,
  mockRuntimeSubscribe,
  verifyCustomIdlShim,
  verifyDiscoveredApi,
  verifySynthesizedShim,
} from "../src/verifier.js";

function makeTempDir(prefix = "idl-studio-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

test("STARTER_IDL_TEMPLATES exposes 24 valid Chrome-engineer templates and DEFAULT_SAVED_IDL_DIR points inside .cache", () => {
  assert.ok(DEFAULT_SAVED_IDL_DIR.endsWith(path.join(".cache", "saved-idl")));
  assert.equal(STARTER_IDL_TEMPLATES.length, 24);
  assert.deepEqual(
    STARTER_IDL_TEMPLATES.map((t) => ({ slug: t.slug, mount: t.mount, transport: t.transport })),
    [
      { slug: "power-guard", mount: "navigator.powerGuard", transport: "macos-thermal" },
      { slug: "tactile-detent", mount: "navigator.tactile", transport: "macos-haptics" },
      { slug: "room-light", mount: "navigator.roomLight", transport: "macos-ambient-light" },
      { slug: "hr-sensor", mount: "navigator.hrSensor", transport: "ble-gatt" },
      { slug: "focus-timer", mount: "navigator.focusTimer", transport: "pure-js" },
      { slug: "accelerator-budget", mount: "navigator.accelerator", transport: "os-accelerator" },
      { slug: "user-presence", mount: "navigator.userPresence", transport: "os-presence" },
      { slug: "local-discovery", mount: "navigator.localDiscovery", transport: "os-mdns" },
      { slug: "app-intents", mount: "navigator.appIntents", transport: "os-app-intents" },
      { slug: "display-geometry", mount: "navigator.displayGeometry", transport: "os-display-geometry" },
      { slug: "audio-state", mount: "navigator.audioState", transport: "os-audio-state" },
      { slug: "biometrics-attest", mount: "navigator.biometricsAttest", transport: "os-biometrics-attest" },
      { slug: "desktop-shell", mount: "navigator.desktopShell", transport: "os-desktop-shell" },
      { slug: "local-ai-vision", mount: "navigator.localVision", transport: "os-local-ai-vision" },
      { slug: "file-workspace", mount: "navigator.fileWorkspace", transport: "os-file-workspace" },
      { slug: "continuity-network", mount: "navigator.continuity", transport: "os-continuity-network" },
      { slug: "security-devices", mount: "navigator.securityDevices", transport: "os-security-devices" },
      { slug: "win-shell-npu", mount: "navigator.winShellNpu", transport: "win-shell-npu" },
      { slug: "linux-portal-pipewire", mount: "navigator.linuxPortal", transport: "linux-portal-pipewire" },
      { slug: "tc39-signals", mount: "navigator.signals", transport: "pure-js" },
      { slug: "task-scheduler-pool", mount: "navigator.taskPool", transport: "pure-js" },
      { slug: "dom-parts-template", mount: "navigator.domParts", transport: "pure-js" },
      { slug: "local-dp-telemetry", mount: "navigator.privateTelemetry", transport: "pure-js" },
      { slug: "webmcp-tool-context", mount: "navigator.modelContext", transport: "pure-js" },
    ],
  );

  const router = new TransportRouter({ autoConsent: true });
  const available = router.listTransports();
  for (const tpl of STARTER_IDL_TEMPLATES) {
    assert.ok(tpl.title && typeof tpl.title === "string");
    assert.ok(tpl.idl && typeof tpl.idl === "string");
    assert.ok(tpl.notes && typeof tpl.notes === "string");
    assert.ok(tpl.sampleTest && typeof tpl.sampleTest === "string");
    const validated = validateIdlSpecInput(tpl, available);
    assert.equal(validated.slug, tpl.slug);
    assert.equal(validated.mount, tpl.mount);
    assert.equal(validated.transport, tpl.transport);
  }
});

test("parseWebIdlContract strips comments and extracts interfaces, enums, dictionaries, methods, attributes, EventTarget, and constructors", () => {
  const idl = `
    // Leading single-line comment: interface FakeIgnored { void nope(); };
    /* Multi-line comment
       attribute DOMString ignoredAttr;
    */
    enum ModeKind { "idle", "active", "https://example.com/spec" };

    dictionary WatcherOptions {
      required DOMString source;
      unsigned long intervalMs = 1000;
      AbortSignal signal;
    };

    partial interface Navigator {
      readonly attribute PowerWatcher powerWatcher;
    };

    interface mixin DiagnosticsMixin {
      readonly attribute DOMString diagnosticsVersion;
      DOMString getDiagnostics();
    };

    [Exposed=Window]
    interface PowerWatcher : EventTarget {
      constructor(optional WatcherOptions options = {});
      static Promise<boolean> isSupported();
      readonly attribute ModeKind mode;
      attribute boolean verbose;
      Promise<undefined> observe(DOMString source, optional WatcherOptions options = {});
      undefined disconnect();
    };

    PowerWatcher includes DiagnosticsMixin;
  `;

  const contract = parseWebIdlContract(idl, { mount: "window.PowerWatcher" });
  assert.equal(contract.enums.length, 1);
  assert.deepEqual(contract.enums[0], {
    name: "ModeKind",
    values: ["idle", "active", "https://example.com/spec"],
  });

  assert.equal(contract.dictionaries.length, 1);
  assert.equal(contract.dictionaries[0].name, "WatcherOptions");
  assert.deepEqual(
    contract.dictionaries[0].fields.map((f) => ({ name: f.name, required: f.required })),
    [
      { name: "source", required: true },
      { name: "intervalMs", required: false },
      { name: "signal", required: false },
    ],
  );

  assert.equal(contract.interfaces.length, 3);
  assert.deepEqual(contract.interfaces, [
    { name: "Navigator", inherits: null, isPartial: true, isMixin: false },
    { name: "DiagnosticsMixin", inherits: null, isPartial: false, isMixin: true },
    { name: "PowerWatcher", inherits: "EventTarget", isPartial: false, isMixin: false },
  ]);

  assert.equal(contract.inheritsEventTarget, true);
  assert.equal(contract.hasConstructor, true);
  assert.equal(contract.isConstructor, true);

  assert.deepEqual(contract.attributes, [
    { name: "diagnosticsVersion", readonly: true, type: "DOMString" },
    { name: "mode", readonly: true, type: "ModeKind" },
    { name: "verbose", readonly: false, type: "boolean" },
  ]);

  assert.deepEqual(contract.methods, [
    { name: "getDiagnostics", isStatic: false, requiredArgs: 0, returnsPromise: false },
    { name: "isSupported", isStatic: true, requiredArgs: 0, returnsPromise: true },
    { name: "observe", isStatic: false, requiredArgs: 1, returnsPromise: true },
    { name: "disconnect", isStatic: false, requiredArgs: 0, returnsPromise: false },
  ]);

  // PascalCase mount on window marks isConstructor even without explicit constructor(...)
  const implicitCtor = parseWebIdlContract(
    "interface CustomGuard { readonly attribute boolean ok; Promise<boolean> check(); };",
    { mount: "window.CustomGuard" },
  );
  assert.equal(implicitCtor.hasConstructor, false);
  assert.equal(implicitCtor.isConstructor, true);

  // Lowercase navigator mount without constructor(...) is a singleton
  const singleton = parseWebIdlContract(
    "interface CustomGuard { readonly attribute boolean ok; Promise<boolean> check(); };",
    { mount: "navigator.customGuard" },
  );
  assert.equal(singleton.hasConstructor, false);
  assert.equal(singleton.isConstructor, false);
});

test("validateIdlSpecInput enforces slug, mount, transport, and IDL size invariants", () => {
  const available = ["macos-thermal", "macos-haptics", "macos-ambient-light", "ble-gatt"];
  const base = {
    slug: "my-spec-1",
    title: "My Spec",
    mount: "navigator.mySpec",
    transport: "auto",
    idl: "interface MySpec { Promise<boolean> check(); };",
    notes: "Test note",
    sampleTest: "return navigator.mySpec.check();",
    enabled: true,
  };

  const ok = validateIdlSpecInput(base, available);
  assert.deepEqual(ok, base);

  // Comma-separated and array transports normalize cleanly
  assert.equal(
    validateIdlSpecInput({ ...base, transport: "macos-thermal, macos-ambient-light" }, available).transport,
    "macos-thermal,macos-ambient-light",
  );
  assert.equal(
    validateIdlSpecInput({ ...base, transport: ["ble-gatt", "macos-haptics", "ble-gatt"] }, available).transport,
    "ble-gatt,macos-haptics",
  );
  assert.equal(validateIdlSpecInput({ ...base, transport: "pure-js" }, available).transport, "pure-js");

  // Invalid slugs & path traversal
  for (const badSlug of ["", "../etc", "a/b", "UpperCase", "-leading", "bad_underscore", "a".repeat(65)]) {
    assert.throws(() => validateIdlSpecInput({ ...base, slug: badSlug }, available), /Invalid spec slug/);
  }

  // Invalid or forbidden mounts
  for (const badMount of [
    "document.foo",
    "globalThis.foo",
    "navigator",
    "navigator.a.b.c.d.e",
    "navigator.__proto__",
    "navigator.constructor",
    "window.prototype",
    "window.location",
    "window.document",
    "window.eval",
    "window.Function",
    "window.fetch",
    "window.localStorage",
    "window.sessionStorage",
    "window.cookie",
    "window.open",
    "window.top",
    "window.parent",
    "window.frames",
    "window.self",
    "window.window",
    "window.globalThis",
    "window.__specRuntimeCall",
    "navigator.__specInstalledApis",
  ]) {
    assert.throws(() => validateIdlSpecInput({ ...base, mount: badMount }, available));
  }

  // Invalid transports
  assert.throws(() => validateIdlSpecInput({ ...base, transport: "host-usb" }, available), /Unknown transport/);
  assert.throws(
    () => validateIdlSpecInput({ ...base, transport: "auto,macos-thermal" }, available),
    /cannot be combined/,
  );
  assert.throws(
    () => validateIdlSpecInput({ ...base, transport: "pure-js,ble-gatt" }, available),
    /cannot be combined/,
  );

  // Invalid IDL
  assert.throws(() => validateIdlSpecInput({ ...base, idl: "   " }, available), /non-empty/);
  assert.throws(
    () => validateIdlSpecInput({ ...base, idl: "a".repeat(48 * 1024 + 1) }, available),
    /exceeds maximum size/,
  );
});

test("disk CRUD helpers persist, sort newest-first, preserve or invalidate lastSynthesis, and guard traversal", async (t) => {
  const dir = makeTempDir("idl-crud-");
  t.after(() => rmDirSafe(dir));

  assert.deepEqual(listSavedIdlSpecs(dir), []);
  assert.equal(getSavedIdlSpec("non-existent", dir), null);
  assert.equal(deleteSavedIdlSpec("non-existent", dir), false);

  // Traversal protection on CRUD helpers
  assert.throws(() => getSavedIdlSpec("../secret", dir), /Invalid spec slug/);
  assert.throws(() => deleteSavedIdlSpec("../secret", dir), /Invalid spec slug/);
  assert.throws(() => saveIdlSpec({ slug: "../secret", mount: "navigator.x", idl: "interface X {};" }, dir), /Invalid spec slug/);

  const first = saveIdlSpec(
    {
      slug: "alpha-api",
      title: "Alpha",
      mount: "navigator.alpha",
      transport: "pure-js",
      idl: "interface Alpha { boolean ping(); };",
      enabled: true,
      lastSynthesis: { artifactKey: "art-1", specHash: "hash-1", code: "(() => {})();" },
    },
    dir,
  );
  assert.equal(first.slug, "alpha-api");
  assert.ok(first.createdAt > 0);
  assert.equal(first.lastSynthesis.code, "(() => {})();");

  // Re-saving without changing idl/mount/transport preserves lastSynthesis & createdAt
  const updatedSame = saveIdlSpec(
    {
      slug: "alpha-api",
      title: "Alpha Renamed",
      mount: "navigator.alpha",
      transport: "pure-js",
      idl: "interface Alpha { boolean ping(); };",
      enabled: true,
    },
    dir,
  );
  assert.equal(updatedSame.createdAt, first.createdAt);
  assert.equal(updatedSame.title, "Alpha Renamed");
  assert.equal(updatedSame.lastSynthesis.code, "(() => {})();");

  // Changing IDL clears stale lastSynthesis when not explicitly provided
  const updatedChanged = saveIdlSpec(
    {
      slug: "alpha-api",
      mount: "navigator.alpha",
      transport: "pure-js",
      idl: "interface Alpha { boolean ping(); boolean pong(); };",
      enabled: true,
    },
    dir,
  );
  assert.equal(updatedChanged.lastSynthesis, null);

  // Wait briefly so timestamps differ reliably
  await new Promise((r) => setTimeout(r, 10));
  const second = saveIdlSpec(
    {
      slug: "beta-api",
      title: "Beta",
      mount: "navigator.beta",
      transport: "macos-thermal",
      idl: "interface Beta { Promise<object> read(); };",
      enabled: true,
      lastSynthesis: {
        artifactKey: "art-beta",
        specHash: "hash-beta",
        code: '(() => { navigator.beta = { read: async () => ({}) }; })();',
      },
    },
    dir,
  );

  const list = listSavedIdlSpecs(dir);
  assert.equal(list.length, 2);
  assert.equal(list[0].slug, "beta-api");
  assert.equal(list[1].slug, "alpha-api");
  assert.equal(getSavedIdlSpec("beta-api", dir).title, second.title);

  // listEnabledSavedIdlInjections returns only enabled specs with synthesized code
  saveIdlSpec(
    {
      slug: "disabled-api",
      mount: "navigator.disabledApi",
      transport: "pure-js",
      idl: "interface DisabledApi { boolean ok(); };",
      enabled: false,
      lastSynthesis: { artifactKey: "art-dis", specHash: "hash-dis", code: "(() => {})();" },
    },
    dir,
  );
  const injections = listEnabledSavedIdlInjections(dir);
  assert.equal(injections.length, 1);
  assert.equal(injections[0].artifactKey, "art-beta");
  assert.equal(injections[0].spec.mount, "navigator.beta");
  assert.equal(injections[0].spec.insertAt, null);

  // Compatible with injectSynthesizedShims
  const html = injectSynthesizedShims("<!doctype html><html><head></head><body></body></html>", injections);
  assert.ok(html.includes('data-spec-mount="navigator.beta"'));
  assert.ok(html.includes('data-spec-provenance="art-beta"'));

  assert.equal(deleteSavedIdlSpec("beta-api", dir), true);
  assert.equal(getSavedIdlSpec("beta-api", dir), null);
});

test("exportSpecHtmlSnippet formats valid <script type=\"text/spec\"> extractable by spec-parser", async () => {
  const tpl = STARTER_IDL_TEMPLATES[0];
  const snippet = exportSpecHtmlSnippet(tpl);
  assert.ok(
    snippet.startsWith(
      '<script type="text/spec" data-mount="navigator.powerGuard" data-transport="macos-thermal" data-format="webidl">',
    ),
  );
  assert.ok(snippet.endsWith("</script>"));

  const extracted = await extractCapabilitySpecs(`<!doctype html><html><head>${snippet}</head><body></body></html>`, {
    baseUrl: "http://127.0.0.1/",
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].mount, tpl.mount);
  assert.equal(extracted[0].transport, tpl.transport);
  assert.equal(extracted[0].format, "webidl");
  assert.ok(extracted[0].text.includes("interface PowerGuard"));
});

test("resolveCustomIdlTransports handles explicit, pure-js, and auto fallback without refusing browser-only WebIDL", () => {
  const router = new TransportRouter({ autoConsent: true });

  const pure = resolveCustomIdlTransports(
    { mount: "navigator.focusTimer", transport: "pure-js", idl: "interface FocusTimer { undefined reset(); };" },
    router,
  );
  assert.deepEqual(pure, {
    matchedTransports: [],
    mode: "pure-js",
    rationale: "Explicit pure-js binding",
  });

  const explicit = resolveCustomIdlTransports(
    { mount: "navigator.env", transport: "macos-thermal,macos-ambient-light", idl: "interface Env {};" },
    router,
  );
  assert.equal(explicit.mode, "explicit");
  assert.deepEqual(explicit.matchedTransports, ["macos-thermal", "macos-ambient-light"]);

  assert.throws(
    () => resolveCustomIdlTransports({ mount: "navigator.x", transport: "nonexistent", idl: "interface X {};" }, router),
    /Unknown transport/,
  );

  const autoThermal = resolveCustomIdlTransports(
    {
      mount: "navigator.powerGuard",
      transport: "auto",
      idl: "interface PowerGuard { Promise<object> getThermalBatteryStatus(); };",
    },
    router,
  );
  assert.equal(autoThermal.mode, "auto");
  assert.deepEqual(autoThermal.matchedTransports, ["macos-thermal"]);

  // Auto mode falls back to pure-js for browser-only WebIDL even if notes mention non-bridged terms
  const autoBrowserOnly = resolveCustomIdlTransports(
    {
      mount: "navigator.focusTimer",
      transport: "auto",
      idl: "interface FocusTimer { FocusState getState(); FocusState start(); };",
      notes: "Pure browser timer; does not use filesystem or clipboard.",
    },
    router,
  );
  assert.equal(autoBrowserOnly.mode, "pure-js");
  assert.deepEqual(autoBrowserOnly.matchedTransports, []);
});

test("synthesizeCustomIdl synthesizes, verifies, caches, persists, and emits lifecycle events for all 5 starter templates", async (t) => {
  const cacheDir = makeTempDir("idl-cache-");
  const savedIdlDir = makeTempDir("idl-saved-");
  t.after(() => {
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
  });

  const router = new TransportRouter({ autoConsent: true });

  for (const tpl of STARTER_IDL_TEMPLATES) {
    const bus = createActivityBus();
    const stages = [];
    bus.subscribe((evt) => {
      if (evt.type === "job:start") stages.push(evt.job.stage);
      if (evt.type === "job:stage") stages.push(evt.stage);
      if (evt.type === "job:complete") stages.push(evt.status);
    });

    const res = await synthesizeCustomIdl(
      { ...tpl, enabled: true },
      {
        router,
        llmOptions: { mock: true },
        useCache: true,
        cacheDir,
        savedIdlDir,
        activityBus: bus,
      },
    );

    assert.equal(res.cached, false, `First synthesis of ${tpl.slug} should miss cache`);
    assert.equal(res.verification.ok, true, `Verification failed for ${tpl.slug}: ${res.verification.error}`);
    assert.ok(res.code.includes("Object.defineProperty"));
    assert.equal(res.provenance.mount, tpl.mount);
    assert.equal(res.provenance.format, "webidl");
    assert.equal(res.spec.lastSynthesis.code, res.code);

    assert.ok(stages.includes("parse"), `${tpl.slug} missing parse stage`);
    assert.ok(stages.includes("plan"), `${tpl.slug} missing plan stage`);
    assert.ok(stages.includes("cache-check"), `${tpl.slug} missing cache-check stage`);
    assert.ok(stages.includes("llm-connect"), `${tpl.slug} missing llm-connect stage`);
    assert.ok(stages.includes("streaming"), `${tpl.slug} missing streaming stage`);
    assert.ok(stages.includes("verify"), `${tpl.slug} missing verify stage`);
    assert.ok(stages.includes("install"), `${tpl.slug} missing install stage`);
    assert.ok(stages.includes("complete"), `${tpl.slug} missing complete stage`);

    const onDisk = getSavedIdlSpec(tpl.slug, savedIdlDir);
    assert.ok(onDisk && onDisk.lastSynthesis?.code === res.code);
  }

  // Second run hits cache and emits cache-hit
  const hitBus = createActivityBus();
  const hitStages = [];
  hitBus.subscribe((evt) => {
    if (evt.type === "job:stage") hitStages.push(evt.stage);
  });

  const cachedRes = await synthesizeCustomIdl(STARTER_IDL_TEMPLATES[0], {
    router,
    llmOptions: { mock: true },
    useCache: true,
    cacheDir,
    savedIdlDir,
    activityBus: hitBus,
  });
  assert.equal(cachedRes.cached, true);
  assert.equal(cachedRes.verification.ok, true);
  assert.ok(hitStages.includes("cache-hit"));
  assert.equal(hitStages.includes("llm-connect"), false);

  // All 24 saved & enabled templates appear in listEnabledSavedIdlInjections
  const injections = listEnabledSavedIdlInjections(savedIdlDir);
  assert.equal(injections.length, 24);
});

test("synthesizeCustomIdl supports pure-js FocusTimer behavior and constructor classes on window.*", async (t) => {
  const cacheDir = makeTempDir("idl-ctor-cache-");
  const savedIdlDir = makeTempDir("idl-ctor-saved-");
  t.after(() => {
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
  });

  const router = new TransportRouter({ autoConsent: true });

  // 1. FocusTimer stateful behavior in isolated VM
  const focusTpl = STARTER_IDL_TEMPLATES.find((x) => x.slug === "focus-timer");
  const focusRes = await synthesizeCustomIdl(focusTpl, {
    router,
    llmOptions: { mock: true },
    cacheDir,
    savedIdlDir,
  });
  assert.equal(focusRes.resolvedTransports.length, 0);
  assert.equal(focusRes.verification.ok, true);

  class MockCustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }
  const focusSandbox = {
    navigator: {},
    EventTarget,
    Event,
    CustomEvent: MockCustomEvent,
    Date,
    Math,
    Number,
    Object,
  };
  focusSandbox.window = focusSandbox;
  vm.runInNewContext(focusRes.code, focusSandbox);

  const events = [];
  focusSandbox.navigator.focusTimer.addEventListener("statechange", (e) => events.push(e.detail));
  const started = focusSandbox.navigator.focusTimer.start({ durationMs: 60000, label: "review" });
  assert.equal(started.status, "running");
  assert.equal(started.durationMs, 60000);
  assert.equal(started.label, "review");
  const paused = focusSandbox.navigator.focusTimer.pause();
  assert.equal(paused.status, "paused");
  const reset = focusSandbox.navigator.focusTimer.reset();
  assert.equal(reset.status, "idle");
  assert.equal(reset.elapsedMs, 0);
  assert.equal(events.length, 3);

  // 2. Constructor class WebIDL on window.ThermalWatch (ad-hoc without slug)
  const ctorSpec = {
    mount: "window.ThermalWatch",
    transport: "macos-thermal",
    idl: `
      [Exposed=Window]
      interface ThermalWatch : EventTarget {
        constructor(optional object options = {});
        static Promise<boolean> isAvailable();
        readonly attribute DOMString state;
        Promise<object> read();
        Promise<undefined> observe(optional object options = {});
        undefined disconnect();
      };
    `,
  };
  const ctorRes = await synthesizeCustomIdl(ctorSpec, {
    router,
    llmOptions: { mock: true },
    cacheDir,
    savedIdlDir,
  });
  assert.equal(ctorRes.idlContract.isConstructor, true);
  assert.equal(ctorRes.verification.ok, true, ctorRes.verification.error || "");
  assert.equal(listSavedIdlSpecs(savedIdlDir).some((s) => s.mount === "window.ThermalWatch"), false);

  // Verify instantiation works
  const ctorSandbox = {
    navigator: {},
    EventTarget,
    Event,
    CustomEvent: MockCustomEvent,
    DOMException,
    Date,
    Math,
    Number,
    Object,
    __specRuntimeCall: async () => ({
      thermalState: "fair",
      thermalLevel: 1,
      lowPowerMode: false,
      powerSource: "battery",
      batteryPercent: 72,
      charging: false,
      measuredAt: Date.now(),
    }),
    __specRuntimeSubscribe: () => () => {},
  };
  ctorSandbox.window = ctorSandbox;
  vm.runInNewContext(ctorRes.code, ctorSandbox);

  assert.equal(typeof ctorSandbox.window.ThermalWatch, "function");
  assert.equal(typeof ctorSandbox.window.ThermalWatch.isAvailable, "function");
  const instance = new ctorSandbox.window.ThermalWatch();
  assert.ok(instance instanceof EventTarget);
  const snap = await instance.read();
  assert.equal(snap.thermalState, "fair");
  assert.equal(instance.state, "fair");
});

test("verifyCustomIdlShim rejects missing WebIDL methods/attributes, missing EventTarget, and disallowed transport calls", async () => {
  const idl = `
    interface PowerCheck : EventTarget {
      readonly attribute DOMString state;
      Promise<object> getStatus();
      undefined stop();
    };
  `;
  const spec = { slug: "power-check", mount: "navigator.powerCheck", idl };
  const idlContract = parseWebIdlContract(idl, { mount: spec.mount });

  // 1. Missing method fails
  const missingMethodCode = `(() => {
    const t = new EventTarget();
    navigator.powerCheck = {
      state: "nominal",
      getStatus: async () => ({ state: "nominal" }),
      addEventListener: t.addEventListener.bind(t),
      removeEventListener: t.removeEventListener.bind(t),
    };
  })();`;
  const r1 = await verifyCustomIdlShim(spec, missingMethodCode, {
    allowedTransports: ["macos-thermal"],
    idlContract,
  });
  assert.equal(r1.ok, false);
  assert.match(r1.error, /Method stop\(\) must be defined/);

  // 2. Missing attribute fails
  const missingAttrCode = `(() => {
    const t = new EventTarget();
    navigator.powerCheck = {
      getStatus: async () => ({}),
      stop: () => {},
      addEventListener: t.addEventListener.bind(t),
      removeEventListener: t.removeEventListener.bind(t),
    };
  })();`;
  const r2 = await verifyCustomIdlShim(spec, missingAttrCode, {
    allowedTransports: ["macos-thermal"],
    idlContract,
  });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /Attribute 'state' must exist/);

  // 3. Missing EventTarget methods fails
  const missingEventTargetCode = `(() => {
    navigator.powerCheck = {
      state: "nominal",
      getStatus: async () => ({}),
      stop: () => {},
    };
  })();`;
  const r3 = await verifyCustomIdlShim(spec, missingEventTargetCode, {
    allowedTransports: ["macos-thermal"],
    idlContract,
  });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /EventTarget\.addEventListener/);

  // 4. Disallowed transport call inside smoke-invoked getStatus() fails with Security invariant violation
  const disallowedTransportCode = `(() => {
    const t = new EventTarget();
    navigator.powerCheck = {
      state: "nominal",
      getStatus: async () => window.__specRuntimeCall("macos-ambient-light", "readQuantized", {}),
      stop: () => {},
      addEventListener: t.addEventListener.bind(t),
      removeEventListener: t.removeEventListener.bind(t),
    };
  })();`;
  const r4 = await verifyCustomIdlShim(spec, disallowedTransportCode, {
    allowedTransports: ["macos-thermal"],
    idlContract,
  });
  assert.equal(r4.ok, false);
  assert.match(r4.error, /Security invariant violation/);

  // 5. Pure-js spec calling any host transport fails with Security invariant violation
  const pureJsViolationCode = `(() => {
    const t = new EventTarget();
    navigator.powerCheck = {
      state: "nominal",
      getStatus: async () => window.__specRuntimeCall("macos-thermal", "readSnapshot", {}),
      stop: () => {},
      addEventListener: t.addEventListener.bind(t),
      removeEventListener: t.removeEventListener.bind(t),
    };
  })();`;
  const r5 = await verifyCustomIdlShim(spec, pureJsViolationCode, {
    allowedTransports: [],
    idlContract,
  });
  assert.equal(r5.ok, false);
  assert.match(r5.error, /Security invariant violation/);

  // 6. Calling unknown transport inside smoke-invoked method still fails with Security invariant violation
  const unknownTransportCode = `(() => {
    const t = new EventTarget();
    navigator.powerCheck = {
      state: "nominal",
      getStatus: async () => window.__specRuntimeCall("host-usb", "open", {}),
      stop: () => {},
      addEventListener: t.addEventListener.bind(t),
      removeEventListener: t.removeEventListener.bind(t),
    };
  })();`;
  const r6 = await verifyCustomIdlShim(spec, unknownTransportCode, {
    allowedTransports: ["macos-thermal"],
    idlContract,
  });
  assert.equal(r6.ok, false);
  assert.match(r6.error, /Security invariant violation/);

  // 7. Valid mock synthesis passes verifyCustomIdlShim
  const validCode = synthesizeMockCustomIdl(spec, {
    resolvedTransports: ["macos-thermal"],
    idlContract,
  });
  const r7 = await verifyCustomIdlShim(spec, validCode, {
    allowedTransports: ["macos-thermal"],
    idlContract,
  });
  assert.equal(r7.ok, true, r7.error || "");
});

test("demo-server /api/idl-specs CRUD, synthesis, enabled toggle, validation/traversal errors, and /idl-studio.html", async (t) => {
  const cacheDir = makeTempDir("idl-http-cache-");
  const savedIdlDir = makeTempDir("idl-http-saved-");
  const router = new TransportRouter({ autoConsent: true });
  const state = { provider: "mock", model: undefined, googleApi: undefined, mock: true, useCache: true };
  const runtimeConfig = {
    get: () => ({ ...state }),
    update: (patch) => Object.assign(state, patch),
  };
  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    port: 0,
    router,
    runtimeConfig,
    diagnosticsLogPath: null,
  });
  t.after(async () => {
    router.closeAll();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
  });

  // 1. Initial GET /api/idl-specs returns empty specs, 24 templates, and transport schemas
  const listRes1 = await fetch(`${origin}/api/idl-specs`);
  assert.equal(listRes1.status, 200);
  assert.equal(listRes1.headers.get("cache-control"), "no-store");
  const list1 = await listRes1.json();
  assert.equal(list1.ok, true);
  assert.deepEqual(list1.specs, []);
  assert.equal(list1.templates.length, 24);
  assert.ok(Array.isArray(list1.transports) && list1.transports.length >= 4);

  // 2. POST /api/idl-specs saves a draft without synthesis
  const tpl = STARTER_IDL_TEMPLATES[0];
  const draftRes = await fetch(`${origin}/api/idl-specs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...tpl, enabled: false, synthesize: false }),
  });
  assert.equal(draftRes.status, 200);
  const draftBody = await draftRes.json();
  assert.equal(draftBody.ok, true);
  assert.equal(draftBody.spec.slug, tpl.slug);
  assert.equal(draftBody.spec.enabled, false);
  assert.equal(draftBody.spec.lastSynthesis, null);

  // GET /api/idl-specs/<slug> returns saved draft
  const getDraftRes = await fetch(`${origin}/api/idl-specs/${tpl.slug}`);
  assert.equal(getDraftRes.status, 200);
  assert.equal(getDraftRes.headers.get("cache-control"), "no-store");
  const getDraft = await getDraftRes.json();
  assert.equal(getDraft.ok, true);
  assert.equal(getDraft.spec.slug, tpl.slug);

  // 3. POST /api/idl-specs with synthesize: true synthesizes, verifies, and persists
  const synthRes = await fetch(`${origin}/api/idl-specs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...tpl, enabled: true, synthesize: true }),
  });
  assert.equal(synthRes.status, 200);
  const synthBody = await synthRes.json();
  assert.equal(synthBody.ok, true);
  assert.equal(synthBody.spec.slug, tpl.slug);
  assert.equal(synthBody.spec.enabled, true);
  assert.equal(synthBody.verification.ok, true);
  assert.ok(typeof synthBody.code === "string" && synthBody.code.includes("Object.defineProperty"));
  assert.equal(synthBody.provenance.mount, tpl.mount);
  assert.deepEqual(synthBody.resolvedTransports, ["macos-thermal"]);
  assert.equal(synthBody.cached, false);
  assert.equal(synthBody.spec.lastSynthesis.code, synthBody.code);
  assert.equal(listEnabledSavedIdlInjections(savedIdlDir).length, 1);

  // 4. Toggling enabled preserves lastSynthesis when IDL/mount/transport unchanged
  const disableRes = await fetch(`${origin}/api/idl-specs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...tpl, enabled: false }),
  });
  assert.equal(disableRes.status, 200);
  const disableBody = await disableRes.json();
  assert.equal(disableBody.spec.enabled, false);
  assert.equal(disableBody.spec.lastSynthesis.code, synthBody.code);
  assert.equal(listEnabledSavedIdlInjections(savedIdlDir).length, 0);

  const enableRes = await fetch(`${origin}/api/idl-specs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...tpl, enabled: true }),
  });
  assert.equal(enableRes.status, 200);
  assert.equal(listEnabledSavedIdlInjections(savedIdlDir).length, 1);

  // 5. Validation & traversal errors return HTTP 400 (or 404 for missing)
  for (const badPayload of [
    { ...tpl, slug: "../escape" },
    { ...tpl, slug: "InvalidUpper" },
    { ...tpl, mount: "window.location" },
    { ...tpl, mount: "window.__specRuntimeCall" },
    { ...tpl, transport: "host-usb" },
    { ...tpl, idl: "   " },
  ]) {
    const badRes = await fetch(`${origin}/api/idl-specs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(badPayload),
    });
    assert.equal(badRes.status, 400, `Expected 400 for payload ${JSON.stringify(badPayload)}`);
    const badBody = await badRes.json();
    assert.equal(badBody.ok, false);
  }

  const getTravRes = await fetch(`${origin}/api/idl-specs/..%2Fpackage.json`);
  assert.equal(getTravRes.status, 400);
  const delTravRes = await fetch(`${origin}/api/idl-specs/..%2Fpackage.json`, { method: "DELETE" });
  assert.equal(delTravRes.status, 400);

  const missingRes = await fetch(`${origin}/api/idl-specs/does-not-exist`);
  assert.equal(missingRes.status, 404);

  // 6. DELETE /api/idl-specs/<slug> removes spec cleanly
  const delRes1 = await fetch(`${origin}/api/idl-specs/${tpl.slug}`, { method: "DELETE" });
  assert.equal(delRes1.status, 200);
  const delBody1 = await delRes1.json();
  assert.deepEqual(delBody1, { ok: true, deleted: true });

  const afterDelRes = await fetch(`${origin}/api/idl-specs/${tpl.slug}`);
  assert.equal(afterDelRes.status, 404);

  const delRes2 = await fetch(`${origin}/api/idl-specs/${tpl.slug}`, { method: "DELETE" });
  assert.equal(delRes2.status, 200);
  const delBody2 = await delRes2.json();
  assert.deepEqual(delBody2, { ok: true, deleted: false });

  // 7. GET /idl-studio.html serves at HTTP 200
  const studioRes = await fetch(`${origin}/idl-studio.html`);
  assert.equal(studioRes.status, 200);
  assert.match(studioRes.headers.get("content-type") || "", /text\/html/i);
});

test("shared mockRuntimeCall/mockRuntimeSubscribe, llm-bridge synthesizeMock, and api-discovery support all 16 transports and enforce safety boundaries", async () => {
  // 1. Direct shared mock safety invariants
  await assert.rejects(
    () => mockRuntimeCall("os-audio-state", "syncMicMute", { muted: true, userActivation: false }),
    /UserActivationRequired/,
  );
  await assert.rejects(
    () => mockRuntimeCall("os-biometrics-attest", "verifyAndSign", { challenge: "abc", userActivation: false }),
    /UserActivationRequired/,
  );
  await assert.rejects(
    () => mockRuntimeCall("os-desktop-shell", "registerGlobalHotkey", { accelerator: "Cmd+Q" }),
    /ReservedHotkeyError/,
  );
  await assert.rejects(
    () => mockRuntimeCall("os-local-ai-vision", "analyzeText", { text: "a".repeat(9000) }),
    /InputTooLarge/,
  );
  await assert.rejects(
    () => mockRuntimeCall("os-file-workspace", "writeSampleFile", { path: "../escape.txt", content: "x" }),
    /PathEscapeError/,
  );
  await assert.rejects(
    () => mockRuntimeCall("os-continuity-network", "copyConcealedClipboard", { text: "otp", userActivation: false }),
    /UserActivationRequired/,
  );
  await assert.rejects(
    () => mockRuntimeCall("os-security-devices", "requestSafeOperation", { deviceId: "sec-1", operation: "flashFirmware", userActivation: true }),
    /OperationRefused/,
  );

  let seenSubEvent = null;
  const unsub = mockRuntimeSubscribe("os-display-geometry", "change", (evt) => {
    seenSubEvent = evt;
  });
  await new Promise((r) => setTimeout(r, 10));
  unsub();
  assert.ok(seenSubEvent && seenSubEvent.screenCount === 1);

  // 2. synthesizeMock + verifySynthesizedShim across all 12 OS transports (#5-#16)
  for (const [mount, transport] of [
    ["navigator.accelerator", "os-accelerator"],
    ["navigator.userPresence", "os-presence"],
    ["navigator.localDiscovery", "os-mdns"],
    ["navigator.appIntents", "os-app-intents"],
    ["navigator.displayGeometry", "os-display-geometry"],
    ["navigator.audioState", "os-audio-state"],
    ["navigator.biometricsAttest", "os-biometrics-attest"],
    ["navigator.desktopShell", "os-desktop-shell"],
    ["navigator.localVision", "os-local-ai-vision"],
    ["navigator.fileWorkspace", "os-file-workspace"],
    ["navigator.continuity", "os-continuity-network"],
    ["navigator.securityDevices", "os-security-devices"],
  ]) {
    const spec = { mount, transport, format: "webidl", text: "" };
    const code = synthesizeMock(spec);
    const v = await verifySynthesizedShim(spec, code);
    assert.equal(v.ok, true, `verifySynthesizedShim failed for ${transport}: ${v.error}`);
  }

  // 3. Binding Planner + synthesizeDiscoveredApiMock + verifyDiscoveredApi across all Wave 4A+ domains
  const router = new TransportRouter({ autoConsent: true });
  const schemas = router.listTransportSchemas();
  const noisyContext =
    'btn.onclick = () => { window.api.securityDevices.requestSafeOperation("sec-1", "flashFirmware"); window.api.desktopShell.registerGlobalHotkey("Cmd+Q"); window.api.appIntents.invokeAction("shell.exec"); }';
  for (const [callPath, expectedTransport, argShapes] of [
    ["displayGeometry.readDisplays", "os-display-geometry", []],
    ["audioState.readAudioState", "os-audio-state", []],
    ["audioState.syncMicMute", "os-audio-state", [{ kind: "boolean", sample: true }]],
    ["biometrics.getCapabilities", "os-biometrics-attest", []],
    ["biometrics.verifyAndSign", "os-biometrics-attest", [{ kind: "string", sample: "chal-1" }]],
    ["desktopShell.getShellState", "os-desktop-shell", []],
    ["desktopShell.registerGlobalHotkey", "os-desktop-shell", [{ kind: "string", sample: "Cmd+Q" }]],
    ["localVision.analyzeText", "os-local-ai-vision", [{ kind: "string", sample: "Hello world" }]],
    ["fileWorkspace.listWorkspace", "os-file-workspace", []],
    ["fileWorkspace.writeSampleFile", "os-file-workspace", [{ kind: "string", sample: "../escape.txt" }]],
    ["continuity.readNetworkPath", "os-continuity-network", []],
    ["continuity.copyConcealedClipboard", "os-continuity-network", [{ kind: "string", sample: "otp-99" }]],
    ["securityDevices.listSecurityDevices", "os-security-devices", []],
    ["securityDevices.requestSafeOperation", "os-security-devices", [{ kind: "string", sample: "sec-1" }, { kind: "string", sample: "flashFirmware" }]],
  ]) {
    const req = { path: callPath, argShapes, callerContext: noisyContext };
    const plan = planApiBindingMock(req, schemas);
    assert.equal(plan.status, "matched", `Expected matched for ${callPath}, got ${plan.status}: ${plan.rationale}`);
    assert.deepEqual(plan.matchedTransports, [expectedTransport]);
    const code = synthesizeDiscoveredApiMock(req, plan);
    const v = await verifyDiscoveredApi(req, plan, code);
    assert.equal(v.ok, true, `verifyDiscoveredApi failed for ${callPath}: ${v.error}`);
  }

  // 4. Out-of-scope / unsafe paths remain strictly refused
  for (const unsafePath of [
    "usb.flashRawFirmware",
    "device.flashFirmware",
    "clipboard.readText",
    "shell.exec",
    "fs.readFile",
    "hid.openDevice",
    "socket.connect",
    "keychain.readPassword",
    "screencapture.takeFrame",
    "powershell.exec",
    "cmd.exe",
    "dbus.rawCall",
    "portal.escape",
  ]) {
    const plan = planApiBindingMock({ path: unsafePath, argShapes: [], callerContext: "" }, schemas);
    assert.equal(plan.status, "unsupported", `Expected unsupported for ${unsafePath}, got ${plan.status}`);
  }
});

test("Wave 5B Windows/Linux specialist transports and 5 pure-software browser primitives verify cleanly end-to-end", async () => {
  // 1. Shared mock invariants for win-shell-npu & linux-portal-pipewire
  await assert.rejects(
    () => mockRuntimeCall("win-shell-npu", "invokeAppAction", { actionId: "powershell.exec", userActivation: true }),
    /ActionNotAllowed/,
  );
  await assert.rejects(
    () => mockRuntimeCall("win-shell-npu", "invokeAppAction", { actionId: "summarize.selection", userActivation: false }),
    /UserActivationRequired/,
  );
  await assert.rejects(
    () => mockRuntimeCall("win-shell-npu", "setJumpList", { tasks: [{ title: "Bad", actionId: "cmd.exe" }] }),
    /ActionNotAllowed/,
  );
  await assert.rejects(
    () => mockRuntimeCall("win-shell-npu", "writeRecallExcludedClipboard", { text: "secret", userActivation: false }),
    /UserActivationRequired/,
  );
  await assert.rejects(
    () => mockRuntimeCall("linux-portal-pipewire", "publishMprisMetadata", { title: "X", playbackStatus: "Rewind" }),
    TypeError,
  );

  let winEvt = null;
  const unsubWin = mockRuntimeSubscribe("win-shell-npu", "action", (e) => {
    winEvt = e;
  });
  let linuxEvt = null;
  const unsubLinux = mockRuntimeSubscribe("linux-portal-pipewire", "graphChange", (e) => {
    linuxEvt = e;
  });
  await new Promise((r) => setTimeout(r, 10));
  unsubWin();
  unsubLinux();
  assert.equal(winEvt?.actionId, "summarize.selection");
  assert.ok(Array.isArray(linuxEvt?.nodes) && linuxEvt.nodes.length >= 1);

  // 2. synthesizeMock + verifySynthesizedShim for both specialists AND all 5 pure-software primitives
  for (const [mount, transport] of [
    ["navigator.winShellNpu", "win-shell-npu"],
    ["navigator.linuxPortal", "linux-portal-pipewire"],
    ["navigator.signals", "none"],
    ["navigator.taskPool", "none"],
    ["navigator.domParts", "none"],
    ["navigator.privateTelemetry", "none"],
    ["navigator.modelContext", "none"],
  ]) {
    const spec = { mount, transport, format: "webidl", text: "" };
    const code = synthesizeMock(spec);
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/.test(code), false, `Forbidden HTML sink in ${mount}`);
    const v = await verifySynthesizedShim(spec, code);
    assert.equal(v.ok, true, `verifySynthesizedShim failed for ${mount} (${transport}): ${v.error}`);
  }

  // 3. Binding Planner + discovery verification for win-shell-npu & linux-portal-pipewire
  const router = new TransportRouter({ autoConsent: true });
  const schemas = router.listTransportSchemas();
  for (const [callPath, expectedTransport, argShapes] of [
    ["winShellNpu.getCapabilities", "win-shell-npu", []],
    ["winShellNpu.readNpuBudget", "win-shell-npu", []],
    ["winShellNpu.invokeAppAction", "win-shell-npu", [{ kind: "string", sample: "powershell.exec" }]],
    ["winShellNpu.writeRecallExcludedClipboard", "win-shell-npu", [{ kind: "string", sample: "otp-123" }]],
    ["linuxPortal.getPortalCapabilities", "linux-portal-pipewire", []],
    ["linuxPortal.listPipeWireNodes", "linux-portal-pipewire", []],
    ["linuxPortal.readWaylandSession", "linux-portal-pipewire", []],
    ["linuxPortal.publishMprisMetadata", "linux-portal-pipewire", [{ kind: "object", sample: { title: "Demo", playbackStatus: "Playing" } }]],
  ]) {
    const req = { path: callPath, argShapes, callerContext: "" };
    const plan = planApiBindingMock(req, schemas);
    assert.equal(plan.status, "matched", `Expected matched for ${callPath}, got ${plan.status}: ${plan.rationale}`);
    assert.deepEqual(plan.matchedTransports, [expectedTransport]);
    const code = synthesizeDiscoveredApiMock(req, plan);
    const v = await verifyDiscoveredApi(req, plan, code);
    assert.equal(v.ok, true, `verifyDiscoveredApi failed for ${callPath}: ${v.error}`);
  }

  // 4. validateIdlSpecInput accepts transport: "none" and normalizes to "pure-js"
  const normNone = validateIdlSpecInput(
    {
      slug: "custom-signals",
      mount: "navigator.signals",
      transport: "none",
      idl: "interface SignalGraph { object getStats(); };",
    },
    router.listTransports(),
  );
  assert.equal(normNone.transport, "pure-js");
});

test("Wave 7B dynamic runtime host-* transports work end-to-end across idl-studio, verifier, and api-discovery", async (t) => {
  const tmpDir = makeTempDir();
  const cacheDir = path.join(tmpDir, "artifacts");
  const savedIdlDir = path.join(tmpDir, "saved-idl");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const router = new TransportRouter({ autoConsent: true });

  // Hot-register a custom runtime host transport: host-custom-sensor
  router.registerTransport(
    {
      name: "host-custom-sensor",
      schemaVersion: 1,
      description: "Reads calibrated custom barometric sensor telemetry.",
      schemaText: [
        'call("host-custom-sensor", "readReading", { unit?: string })',
        "  -> Promise<{ ok: boolean, pressureHpa: number, unit: string, measuredAt: number }>",
        'subscribe("host-custom-sensor", "watch", { intervalMs?: number }, (evt) => void) -> () => void',
      ].join("\n"),
      async call(method, params = {}) {
        if (method === "readReading") {
          return { ok: true, pressureHpa: 1013.25, unit: params.unit || "hPa", measuredAt: Date.now() };
        }
        throw new TypeError(`Unsupported method: ${method}`);
      },
    },
    { runtimeSynthesized: true },
  );

  // Hot-register host-dns-lookup
  router.registerTransport(
    {
      name: "host-dns-lookup",
      schemaVersion: 1,
      description: "Cross-platform bounded DNS record lookup (A, AAAA, TXT, MX) with strict hostname validation.",
      schemaText:
        'call("host-dns-lookup", "lookup", { hostname: string, recordType?: "A"|"AAAA"|"TXT"|"MX" })\n  -> Promise<{ hostname: string, recordType: string, records: Array<string | object>, platform: string, source: string, measuredAt: number }>',
      async call(method, params = {}) {
        if (method === "lookup") {
          return {
            hostname: params.hostname || "example.com",
            recordType: params.recordType || "A",
            records: ["93.184.216.34"],
            platform: process.platform,
            source: "host-dns",
            measuredAt: Date.now(),
          };
        }
        throw new TypeError(`Unsupported method: ${method}`);
      },
    },
    { runtimeSynthesized: true },
  );

  // (a) host-custom-sensor end-to-end with validateIdlSpecInput, resolveCustomIdlTransports, and synthesizeCustomIdl
  const customSensorIdl = [
    "[Exposed=Window]",
    "interface CustomSensor : EventTarget {",
    "  readonly attribute boolean available;",
    "  Promise<object> readReading(optional object options = {});",
    "  Promise<undefined> watchReadings(optional object options = {});",
    "  undefined stop();",
    "};",
  ].join("\n");

  const validated = validateIdlSpecInput(
    {
      slug: "custom-barometer",
      title: "Custom Barometer Sensor",
      mount: "navigator.customSensor",
      transport: "host-custom-sensor",
      idl: customSensorIdl,
      notes: "Forwards barometric reads directly to host-custom-sensor.",
      enabled: true,
    },
    router.listTransports(),
  );
  assert.equal(validated.transport, "host-custom-sensor");

  const resolvedExplicit = resolveCustomIdlTransports(validated, router);
  assert.deepEqual(resolvedExplicit.matchedTransports, ["host-custom-sensor"]);
  assert.equal(resolvedExplicit.transportSchemas.length, 1);
  assert.equal(resolvedExplicit.transportSchemas[0].name, "host-custom-sensor");

  const resolvedAuto = resolveCustomIdlTransports(
    { ...validated, transport: "auto" },
    router,
  );
  assert.deepEqual(resolvedAuto.matchedTransports, ["host-custom-sensor"]);
  assert.equal(resolvedAuto.mode, "auto");

  const synth = await synthesizeCustomIdl(validated, {
    router,
    llmOptions: { mock: true },
    cacheDir,
    savedIdlDir,
  });
  assert.equal(synth.verification.ok, true, `host-custom-sensor verification failed: ${synth.verification.error}`);
  assert.deepEqual(synth.resolvedTransports, ["host-custom-sensor"]);
  assert.match(synth.code, /__specRuntimeCall\("host-custom-sensor",\s*"readReading"/);

  // Execute synthesized shim in node:vm and verify RPC forwarding
  const capturedCalls = [];
  const vmSandbox = {
    navigator: {},
    EventTarget,
    Event,
    CustomEvent: class extends Event {
      constructor(type, init = {}) {
        super(type, init);
        this.detail = init?.detail ?? null;
      }
    },
    DOMException,
    __specRuntimeCall: async (transport, method, params) => {
      capturedCalls.push({ transport, method, params });
      return mockRuntimeCall(transport, method, params, { router });
    },
    __specRuntimeSubscribe: (transport, method, params, cb) => {
      capturedCalls.push({ kind: "subscribe", transport, method, params });
      return mockRuntimeSubscribe(transport, method, params, cb, { router });
    },
  };
  vmSandbox.window = vmSandbox;
  vm.runInNewContext(synth.code, vmSandbox);
  const reading = await vmSandbox.navigator.customSensor.readReading({ unit: "kPa" });
  assert.equal(reading.ok, true);
  assert.equal(reading.transport, "host-custom-sensor");
  assert.equal(reading.method, "readReading");
  assert.deepEqual(JSON.parse(JSON.stringify(capturedCalls[0])), {
    transport: "host-custom-sensor",
    method: "readReading",
    params: { unit: "kPa" },
  });

  // Disallowed host-* transport call must still be rejected by verifyCustomIdlShim
  const rogueCode = `(() => {
    navigator.customSensor = {
      available: true,
      async readReading() { return window.__specRuntimeCall("host-unauthorized-sensor", "readReading", {}); },
      async watchReadings() {},
      stop() {},
      addEventListener() {},
      removeEventListener() {},
    };
  })();`;
  const rogueCheck = await verifyCustomIdlShim(validated, rogueCode, {
    allowedTransports: ["host-custom-sensor"],
    idlContract: synth.idlContract,
    router,
  });
  assert.equal(rogueCheck.ok, false);
  assert.match(rogueCheck.error || "", /Security invariant violation/i);

  // (b) host-dns-lookup matches window.api.network.dns.lookup("paul.kinlan.me") in api-discovery + verifier
  const schemas = router.listTransportSchemas();
  const dnsReq = {
    path: "network.dns.lookup",
    argShapes: [{ kind: "string", sample: "paul.kinlan.me" }],
    callerContext: 'const res = await window.api.network.dns.lookup("paul.kinlan.me"); const net = await window.api.continuity.readNetworkPath();',
  };
  const dnsPlan = planApiBindingMock(dnsReq, schemas);
  assert.equal(dnsPlan.status, "matched", `Expected matched for network.dns.lookup, got ${dnsPlan.status}: ${dnsPlan.rationale}`);
  assert.deepEqual(dnsPlan.matchedTransports, ["host-dns-lookup"]);
  assert.ok(typeof dnsPlan.inferredWebIdl === "string" && dnsPlan.inferredWebIdl.includes("lookup"));

  const dnsCode = synthesizeDiscoveredApiMock(dnsReq, dnsPlan);
  assert.match(dnsCode, /__specRuntimeCall\("host-dns-lookup",\s*"lookup"/);

  const dnsVerif = await verifyDiscoveredApi(dnsReq, dnsPlan, dnsCode, { router });
  assert.equal(dnsVerif.ok, true, `verifyDiscoveredApi failed for host-dns-lookup: ${dnsVerif.error}`);

  // Also verify dns.lookup and dns.resolve aliases + string/object arg normalization
  for (const aliasPath of ["dns.lookup", "dns.resolve"]) {
    const aliasPlan = planApiBindingMock(
      { path: aliasPath, argShapes: [{ kind: "string", sample: "paul.kinlan.me" }], callerContext: "" },
      schemas,
    );
    assert.equal(aliasPlan.status, "matched");
    assert.deepEqual(aliasPlan.matchedTransports, ["host-dns-lookup"]);
  }

  const dnsVmCalls = [];
  const dnsSandbox = {
    __specInstalledApis: Object.create(null),
    __specRuntimeCall: async (transport, method, params) => {
      dnsVmCalls.push({ transport, method, params });
      return mockRuntimeCall(transport, method, params);
    },
  };
  dnsSandbox.window = dnsSandbox;
  vm.runInNewContext(dnsCode, dnsSandbox);
  const dnsOut1 = await dnsSandbox.__specInstalledApis["network.dns.lookup"]("paul.kinlan.me");
  assert.equal(dnsOut1.hostname, "paul.kinlan.me");
  assert.equal(dnsOut1.recordType, "A");
  assert.ok(Array.isArray(dnsOut1.records) && dnsOut1.records.length > 0);
  const dnsOut2 = await dnsSandbox.__specInstalledApis["network.dns.lookup"]("paul.kinlan.me", { recordType: "TXT" });
  assert.equal(dnsOut2.recordType, "TXT");
  assert.deepEqual(JSON.parse(JSON.stringify(dnsVmCalls)), [
    { transport: "host-dns-lookup", method: "lookup", params: { hostname: "paul.kinlan.me" } },
    { transport: "host-dns-lookup", method: "lookup", params: { hostname: "paul.kinlan.me", recordType: "TXT" } },
  ]);

  // Explicit unsafe capabilities remain strictly refused even with host-* transports registered
  for (const unsafePath of [
    "usb.flashRawFirmware",
    "shell.exec",
    "fs.readFile",
    "clipboard.readText",
    "powershell.exec",
  ]) {
    const refused = planApiBindingMock(
      { path: unsafePath, argShapes: [], callerContext: "" },
      schemas,
    );
    assert.equal(refused.status, "unsupported", `Expected unsupported for ${unsafePath}, got ${refused.status}`);
  }
});
