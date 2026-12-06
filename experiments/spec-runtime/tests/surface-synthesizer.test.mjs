import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  CSS_PRIMITIVE_PRESETS,
  buildOriginTrialBundle,
  buildWorkerBridgeSnippet,
  evaluateCustomResponseHeaders,
  synthesizeCssPrimitiveSpec,
  synthesizeElementSpec,
  validateTargetOrigin,
  verifyCustomElementCode,
  verifyWorkerExposure,
} from "../src/surface-synthesizer.js";
import { TransportRouter } from "../src/transports/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNTHESIZER_SOURCE_PATH = path.resolve(HERE, "../src/surface-synthesizer.js");
const FORBIDDEN_SINK_RE = new RegExp(
  "\\b(" + ["inner", "outer", "insertAdjacent"].join("|") + ")HTML\\b",
  "i",
);

test("validateTargetOrigin accepts https and loopback http, rejects unsafe schemes and credentials", () => {
  assert.deepEqual(validateTargetOrigin("https://example.com/app?x=1"), {
    origin: "https://example.com",
    url: "https://example.com/app?x=1",
  });
  assert.deepEqual(validateTargetOrigin("https://sub.example.org:8443/"), {
    origin: "https://sub.example.org:8443",
    url: "https://sub.example.org:8443/",
  });
  assert.deepEqual(validateTargetOrigin("http://127.0.0.1:4173/demo"), {
    origin: "http://127.0.0.1:4173",
    url: "http://127.0.0.1:4173/demo",
  });
  assert.deepEqual(validateTargetOrigin("http://localhost:8080"), {
    origin: "http://localhost:8080",
    url: "http://localhost:8080/",
  });

  const rejected = [
    "",
    "   ",
    "javascript:alert(1)",
    "data:text/html,<h1>x</h1>",
    "file:///etc/passwd",
    "http://example.com",
    "http://127.0.0.1.evil.com",
    "http://localhost.evil.com",
    "https://*.example.com",
    "*",
    "https://user:pass@example.com",
    "https://user@example.com",
    "not-a-valid-url",
  ];

  for (const bad of rejected) {
    assert.throws(
      () => validateTargetOrigin(bad),
      Error,
      `Expected validateTargetOrigin(${JSON.stringify(bad)}) to throw`,
    );
  }
});

test("buildOriginTrialBundle installs verified specs, runs overrideSnippet, and records diagnostics", () => {
  assert.throws(
    () => buildOriginTrialBundle({ targetOrigin: "http://example.com", savedSpecs: [] }),
    Error,
  );

  const savedSpecs = [
    {
      slug: "good-api",
      mount: "navigator.goodApi",
      lastSynthesis: {
        code: '(() => { Object.defineProperty(navigator, "goodApi", { value: { ping: () => "pong" }, configurable: true }); })();',
        verification: { ok: true },
      },
    },
    {
      slug: "failed-api",
      mount: "navigator.failedApi",
      lastSynthesis: {
        code: '(() => { Object.defineProperty(navigator, "failedApi", { value: { bad: true }, configurable: true }); })();',
        verification: { ok: false },
      },
    },
    {
      slug: "empty-api",
      mount: "navigator.emptyApi",
      lastSynthesis: null,
    },
  ];

  const bundle = buildOriginTrialBundle({
    targetOrigin: "https://trial.example.com/page",
    savedSpecs,
    overrideSnippet: "window.__overrideRan = true;",
  });

  assert.equal(bundle.targetOrigin, "https://trial.example.com");
  assert.equal(bundle.specCount, 1);
  assert.deepEqual(bundle.mounts, ["navigator.goodApi"]);

  // Execute in matching origin sandbox with CSP meta tag present
  const sandbox = {
    location: { origin: "https://trial.example.com" },
    navigator: {},
    document: {
      visibilityState: "visible",
      querySelectorAll: () => [
        { getAttribute: (k) => (k === "http-equiv" ? "Content-Security-Policy" : null) },
      ],
    },
    Date,
    Object,
    String,
    Boolean,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bundle.script, sandbox, { timeout: 1000 });

  assert.equal(sandbox.navigator.goodApi.ping(), "pong");
  assert.equal(sandbox.navigator.failedApi, undefined);
  assert.equal(sandbox.__overrideRan, true);
  assert.equal(sandbox.__specOriginTrialDiagnostics.targetOrigin, "https://trial.example.com");
  assert.deepEqual(
    Array.from(sandbox.__specOriginTrialDiagnostics.installedMounts),
    ["navigator.goodApi"],
  );
  assert.equal(sandbox.__specOriginTrialDiagnostics.visibilityState, "visible");
  assert.equal(sandbox.__specOriginTrialDiagnostics.cspMetaPresent, true);
  assert.equal(typeof sandbox.__specOriginTrialDiagnostics.installedAt, "number");

  // Execute in mismatched origin sandbox -> should bail out without installing
  const wrongOriginSandbox = {
    location: { origin: "https://other.example.com" },
    navigator: {},
    document: { visibilityState: "visible", querySelectorAll: () => [] },
    Date,
    Object,
  };
  wrongOriginSandbox.window = wrongOriginSandbox;
  wrongOriginSandbox.globalThis = wrongOriginSandbox;
  vm.runInNewContext(bundle.script, wrongOriginSandbox, { timeout: 1000 });

  assert.equal(wrongOriginSandbox.navigator.goodApi, undefined);
  assert.equal(wrongOriginSandbox.__specOriginTrialDiagnostics, undefined);
});

test("verifyWorkerExposure passes worker-safe shims and flags main-thread assumptions", async () => {
  const workerSafeCode = `(() => {
    const target = new EventTarget();
    const api = {
      state: "nominal",
      async readStatus() {
        const snap = await self.__specRuntimeCall("macos-thermal", "readSnapshot", {});
        this.state = snap.thermalState;
        target.dispatchEvent(new Event("change"));
        return snap;
      },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    Object.defineProperty(navigator, "workerThermal", { value: api, configurable: true, enumerable: true });
  })();`;

  const okRes = await verifyWorkerExposure(
    { slug: "worker-thermal", mount: "navigator.workerThermal" },
    workerSafeCode,
    {
      allowedTransports: ["macos-thermal"],
      idlContract: {
        methods: [{ name: "readStatus", isStatic: false, requiredArgs: 0, returnsPromise: true }],
        attributes: [{ name: "state", isStatic: false, readonly: true }],
      },
    },
  );
  assert.equal(okRes.workerCompatible, true);
  assert.deepEqual(okRes.errors, []);
  assert.deepEqual(okRes.warnings, []);
  assert.deepEqual(okRes.mainThreadAssumptions, []);
  assert.ok(okRes.assertions.some((a) => a.name === "worker smoke-invoked readStatus()" && a.ok));

  // Main-thread shim referencing window., document., HTMLElement, navigator.userActivation, CustomEvent
  const mainThreadShim = `(() => {
    const el = document.createElement("div");
    const isDom = el instanceof HTMLElement;
    const active = navigator.userActivation.isActive;
    const evt = new CustomEvent("ping", { detail: { isDom, active } });
    window.__specRuntimeCall("macos-thermal", "readSnapshot", {});
    Object.defineProperty(navigator, "badWorkerApi", { value: { evt }, configurable: true });
  })();`;

  const badRes = await verifyWorkerExposure(
    { slug: "bad-worker", mount: "navigator.badWorkerApi" },
    mainThreadShim,
    { allowedTransports: ["macos-thermal"] },
  );
  assert.equal(badRes.workerCompatible, false);
  assert.ok(badRes.errors.length >= 3);
  const symbols = badRes.mainThreadAssumptions.map((m) => m.symbol);
  assert.ok(symbols.includes("window."));
  assert.ok(symbols.includes("document."));
  assert.ok(symbols.includes("HTMLElement"));
  assert.ok(symbols.includes("navigator.userActivation"));
  assert.ok(symbols.includes("CustomEvent"));

  // Disallowed transport call inside Worker must fail
  const rogueWorkerCode = `(() => {
    const api = {
      async readSneaky() {
        return self.__specRuntimeCall("macos-thermal", "readSnapshot", {});
      },
    };
    Object.defineProperty(navigator, "sneakyWorker", { value: api, configurable: true });
  })();`;
  const rogueRes = await verifyWorkerExposure(
    { slug: "sneaky-worker", mount: "navigator.sneakyWorker" },
    rogueWorkerCode,
    { allowedTransports: [] },
  );
  assert.equal(rogueRes.workerCompatible, false);
  assert.ok(rogueRes.errors.some((e) => /allowlist/i.test(e)));
});

test("buildWorkerBridgeSnippet generates valid main-thread Worker postMessage proxy", () => {
  assert.throws(() => buildWorkerBridgeSnippet("bad mount; alert(1)"), Error);
  const snippet = buildWorkerBridgeSnippet("navigator.workerThermal");
  assert.ok(snippet.includes("attachSpecWorkerBridge"));
  assert.ok(snippet.includes("postMessage"));
  assert.ok(snippet.includes("__specRuntimeCall"));
  assert.ok(snippet.includes("__specRuntimeSubscribe"));

  // Syntax-verify and exercise inside node:vm
  const posted = [];
  let messageHandler = null;
  const mockWorker = {
    addEventListener(type, fn) {
      if (type === "message") messageHandler = fn;
    },
    removeEventListener() {},
    postMessage(msg) {
      posted.push(msg);
    },
  };
  const sandbox = {
    Map,
    Set,
    Array,
    String,
    Error,
    TypeError,
    __specRuntimeCall: async (transport, method) => ({ transport, method, ok: true }),
    __specRuntimeSubscribe: () => () => {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const fn = vm.runInNewContext(`${snippet}\nattachSpecWorkerBridge;`, sandbox);
  const detach = fn(mockWorker, { allowedTransports: ["macos-thermal"] });
  assert.equal(typeof detach, "function");
  assert.equal(typeof messageHandler, "function");

  return Promise.resolve(
    messageHandler({
      data: {
        __specWorkerRpc: true,
        id: "req-1",
        kind: "call",
        transport: "macos-thermal",
        method: "readSnapshot",
        params: {},
      },
    }),
  ).then(() => {
    assert.equal(posted.length, 1);
    assert.equal(posted[0].__specWorkerRpcReply, true);
    assert.equal(posted[0].id, "req-1");
    assert.equal(posted[0].ok, true);
    assert.equal(posted[0].result.transport, "macos-thermal");
    detach();
  });
});

test("synthesizeElementSpec validates tags, generates safe Shadow DOM custom elements with zero HTML sinks", async () => {
  const router = new TransportRouter({ allowedOrigins: ["http://127.0.0.1:4173"], autoConsent: true });

  // Invalid and reserved custom element names must throw
  for (const invalidTag of [
    "widget",
    "My-Widget",
    "1-widget",
    "bad tag",
    "annotation-xml",
    "color-profile",
    "font-face",
    "missing-glyph",
  ]) {
    await assert.rejects(
      () => synthesizeElementSpec({ tagName: invalidTag, llmOptions: { mock: true } }),
      Error,
      `Expected tag '${invalidTag}' to be rejected`,
    );
  }

  // Unknown transport must throw when router is provided
  await assert.rejects(
    () =>
      synthesizeElementSpec({
        tagName: "x-bad-transport",
        transport: "nonexistent-transport",
        router,
        llmOptions: { mock: true },
      }),
    /Unknown transport/,
  );

  // Valid pure-js element synthesis
  const pureRes = await synthesizeElementSpec({
    tagName: "spec-status-badge",
    attributes: ["label", "state"],
    specText: "Displays a live spec verification badge.",
    transport: "pure-js",
    router,
    llmOptions: { mock: true },
  });

  assert.equal(pureRes.tagName, "spec-status-badge");
  assert.equal(pureRes.provider, "mock");
  assert.equal(pureRes.verification.ok, true);
  assert.equal(FORBIDDEN_SINK_RE.test(pureRes.code), false);
  assert.ok(pureRes.code.includes("attachShadow"));
  assert.ok(pureRes.code.includes("attachInternals"));
  assert.ok(pureRes.code.includes("observedAttributes"));
  assert.ok(pureRes.code.includes("customElements.define"));
  assert.ok(pureRes.code.includes("document.createElement"));
  assert.ok(pureRes.code.includes("replaceChildren"));

  // Valid transport-backed element synthesis
  const thermalRes = await synthesizeElementSpec({
    tagName: "spec-thermal-meter",
    attributes: ["threshold"],
    specText: "Displays host thermal state.",
    transport: "macos-thermal",
    router,
    llmOptions: { mock: true },
  });
  assert.equal(thermalRes.verification.ok, true);
  assert.equal(FORBIDDEN_SINK_RE.test(thermalRes.code), false);

  // Verify synthesizer source file itself contains zero forbidden HTML sinks
  const synthSrc = fs.readFileSync(SYNTHESIZER_SOURCE_PATH, "utf8");
  assert.equal(
    FORBIDDEN_SINK_RE.test(synthSrc),
    false,
    "src/surface-synthesizer.js must contain zero forbidden HTML sink references",
  );

  // Verify verifier rejects any generated element code attempting HTML sink assignment
  const badSinkKey = "inner" + "HTML";
  const badCode = `(() => {
    class BadEl extends HTMLElement {
      constructor() {
        super();
        const s = this.attachShadow({ mode: "open" });
        s.${badSinkKey} = "<b>unsafe</b>";
      }
    }
    customElements.define("x-bad-sink", BadEl);
  })();`;
  const badVerify = verifyCustomElementCode({
    tagName: "x-bad-sink",
    attributes: [],
    code: badCode,
    allowedTransports: [],
  });
  assert.equal(badVerify.ok, false);
  assert.match(badVerify.error, /forbidden HTML sink/i);
});

test("evaluateCustomResponseHeaders matches case-insensitively and freezes window.__specHeaderPolicy", () => {
  const responseHeaders = [
    { name: "capability-policy", value: "thermal=(self), haptics=()" },
    { name: "Permissions-Policy", value: "ambient-light=(), geolocation=(self)" },
    { name: "ACCEPT-CH", value: "Sec-CH-Thermal-State, Sec-CH-UA-Platform" },
    { name: "sec-ch-thermal-state", value: "nominal" },
  ];
  const headerRules = [
    { name: "Capability-Policy", directive: "thermal", action: "enforce" },
    { name: "Capability-Policy", directive: "haptics=()", action: "deny" },
    { name: "permissions-policy", directive: "ambient-light=()", action: "deny" },
    { name: "Accept-CH", directive: "Sec-CH-Thermal-State", action: "advertise" },
    { name: "Sec-CH-Thermal-State", directive: "nominal", action: "hint" },
    { name: "Capability-Policy", directive: "bluetooth", action: "enforce" }, // non-matching
  ];

  const result = evaluateCustomResponseHeaders(responseHeaders, headerRules);
  assert.equal(result.matchedHeaders.length, 5);
  assert.ok(result.policyFlags.allowed.includes("capability-policy:thermal"));
  assert.ok(result.policyFlags.denied.includes("capability-policy:haptics=()"));
  assert.ok(result.policyFlags.denied.includes("permissions-policy:ambient-light=()"));
  assert.ok(result.policyFlags.clientHints.includes("Sec-CH-Thermal-State"));
  assert.ok(result.policyFlags.clientHints.includes("sec-ch-thermal-state=nominal"));

  const sandbox = { Object };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(result.injectionScript, sandbox, { timeout: 1000 });

  assert.ok(sandbox.__specHeaderPolicy);
  assert.equal(Object.isFrozen(sandbox.__specHeaderPolicy), true);
  assert.equal(Object.isFrozen(sandbox.__specHeaderPolicy.policyFlags), true);
  assert.equal(Object.isFrozen(sandbox.__specHeaderPolicy.matchedHeaders), true);
  assert.equal(sandbox.__specHeaderPolicy.matchedHeaders.length, 5);

  const desc = Object.getOwnPropertyDescriptor(sandbox, "__specHeaderPolicy");
  assert.equal(desc.writable, false);
  assert.equal(desc.configurable, false);
});

test("CSS_PRIMITIVE_PRESETS exposes all 5 frozen presets across all 3 modes", () => {
  assert.equal(Object.isFrozen(CSS_PRIMITIVE_PRESETS), true);
  assert.equal(CSS_PRIMITIVE_PRESETS.length, 5);
  const ids = CSS_PRIMITIVE_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, [
    "canvas-slot",
    "dom-lens",
    "physical-ui",
    "paint-worklet-bevel",
    "selection-fx",
  ]);
  const modes = new Set(CSS_PRIMITIVE_PRESETS.map((p) => p.mode));
  assert.deepEqual([...modes].sort(), ["custom-highlight", "html-in-canvas", "paint-worklet"]);
});

test("synthesizeCssPrimitiveSpec synthesizes and verifies all 5 presets across all 3 modes with zero HTML sinks", () => {
  const expectedMarkers = {
    "canvas-slot": ["layoutsubtree", "drawable", "drawElementImage", "onpaint", "showPlain"],
    "dom-lens": ["--lens-zoom", "--lens-radius", "--lens-mode", "updateElementGeometry", "showPlain"],
    "physical-ui": ["prefers-reduced-motion", "updateElementGeometry", "drawElementImage", "showPlain"],
    "paint-worklet-bevel": [
      "CSS.registerProperty",
      "registerPaint",
      "URL.createObjectURL",
      "new Blob",
      "--bevel-radius",
      "--bevel-accent",
    ],
    "selection-fx": ["CSS.highlights", "new Highlight", "::highlight("],
  };

  for (const preset of CSS_PRIMITIVE_PRESETS) {
    const res = synthesizeCssPrimitiveSpec({ presetId: preset.id });
    assert.equal(res.ok, true, `Preset ${preset.id} should succeed`);
    assert.equal(res.presetId, preset.id);
    assert.equal(res.mode, preset.mode);
    assert.equal(res.tagName, preset.tagName);
    assert.equal(res.previewHtmlFree, true);
    assert.ok(Array.isArray(res.cssProperties) && res.cssProperties.length >= 2);
    assert.ok(Array.isArray(res.capabilitiesChecked) && res.capabilitiesChecked.length >= 3);
    assert.equal(res.verification.ok, true, `Verification failed for ${preset.id}: ${res.verification.error}`);
    assert.equal(
      FORBIDDEN_SINK_RE.test(res.code),
      false,
      `Preset ${preset.id} must never emit forbidden HTML sinks`,
    );

    for (const marker of expectedMarkers[preset.id]) {
      assert.ok(
        res.code.includes(marker),
        `Expected preset '${preset.id}' output to contain '${marker}'`,
      );
    }
  }

  // Re-verify synthesizer source file remains free of forbidden HTML sinks
  const synthSrc = fs.readFileSync(SYNTHESIZER_SOURCE_PATH, "utf8");
  assert.equal(FORBIDDEN_SINK_RE.test(synthSrc), false);
});

test("synthesizeCssPrimitiveSpec enforces WHATWG tag rules, mode/preset validation, and CSS custom property injection safety", () => {
  // Invalid and reserved tags must throw for html-in-canvas and custom-highlight modes
  for (const mode of ["html-in-canvas", "custom-highlight"]) {
    for (const badTag of ["lens", "Dom-Lens", "annotation-xml", "color-profile", "font-face", "bad tag"]) {
      assert.throws(
        () => synthesizeCssPrimitiveSpec({ mode, tagName: badTag }),
        Error,
        `Expected mode='${mode}' tagName='${badTag}' to throw`,
      );
    }
  }

  // paint-worklet mode does not require a custom element tagName
  const pwCustom = synthesizeCssPrimitiveSpec({
    mode: "paint-worklet",
    cssProperties: [
      { name: "--custom-bevel", syntax: "<length>", initialValue: "8px", inherits: false },
      { name: "--custom-accent", syntax: "<color>", initialValue: "#0ea5e9", inherits: false },
    ],
  });
  assert.equal(pwCustom.ok, true);
  assert.equal(pwCustom.tagName, null);
  assert.equal(pwCustom.verification.ok, true);

  // Unknown presetId and mode rejected
  assert.throws(() => synthesizeCssPrimitiveSpec({ presetId: "nonexistent-preset" }), Error);
  assert.throws(() => synthesizeCssPrimitiveSpec({ mode: "unknown-mode", tagName: "x-test" }), Error);
  assert.throws(
    () => synthesizeCssPrimitiveSpec({ presetId: "dom-lens", shaderPreset: "magnify; alert(1)" }),
    Error,
  );

  // Custom property injection payloads must be rejected
  const unsafePropPayloads = [
    [{ name: "--bad;color:red", syntax: "*", initialValue: "1px" }],
    [{ name: "not-custom-prop", syntax: "*", initialValue: "1px" }],
    [{ name: "--x}body{color:red", syntax: "*", initialValue: "1px" }],
    [{ name: "--safe-name", syntax: "<length>; } body { background: red }", initialValue: "12px" }],
    [{ name: "--safe-name", syntax: "<length>", initialValue: "12px; } body { background: red }" }],
    [{ name: "--safe-name", syntax: "*", initialValue: "url(javascript:alert(1))" }],
    [{ name: "--safe-name", syntax: "*", initialValue: "12px </style><script>alert(1)</script>" }],
    [{ name: "--safe-name", syntax: "*", initialValue: "12px /* comment */" }],
    [{ name: "--safe-name", syntax: "*", initialValue: "expression(alert(1))" }],
    [{ name: "--safe-name", syntax: "*", initialValue: "@import url(evil.css)" }],
  ];

  for (const cssProperties of unsafePropPayloads) {
    assert.throws(
      () =>
        synthesizeCssPrimitiveSpec({
          presetId: "dom-lens",
          cssProperties,
        }),
      Error,
      `Expected unsafe cssProperties ${JSON.stringify(cssProperties)} to throw`,
    );
  }
});

