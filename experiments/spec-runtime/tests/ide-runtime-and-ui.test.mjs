import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { buildIdePreviewSrcdoc } from "../demos/ide-runtime.js";
import { startDemoServer } from "../src/demo-server.js";
import { buildIdlSpecDemo, FORBIDDEN_DOM_SINK_RE, generateIdeDemo, validateIdeDemoInput } from "../src/ide-builder.js";
import { STARTER_IDL_TEMPLATES } from "../src/idl-studio.js";
import { buildWindowApiProxyScript } from "../src/proxy-shells.js";
import { TransportRouter } from "../src/transports/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");
const DEMOS_DIR = path.join(ROOT_DIR, "demos");

function extractBridgeScriptFromSrcdoc(htmlStr) {
  const m = /<script>([\s\S]*?)<\/script>/i.exec(htmlStr);
  assert.ok(m && m[1], "srcdoc must contain inline bridge <script>");
  return m[1];
}

function assertValidModuleJs(jsSource, label) {
  const res = spawnSync(process.execPath, ["--check", "--input-type=module"], {
    input: jsSource,
    encoding: "utf8",
  });
  assert.equal(
    res.status,
    0,
    `${label} failed syntax check:\n${res.stderr || res.stdout}`,
  );
}

test("buildIdePreviewSrcdoc preserves window.api.* Proxy, constructors, getters, and parent-mounted WebIDL APIs", async () => {
  // 1. Create a parent realm hosting the real buildWindowApiProxyScript() + parent navigator/window mounts
  const parentWin = {
    location: { origin: "http://127.0.0.1:54187" },
    Signal: {
      State: class MockSignalState {
        constructor(v) { this.val = v; }
        get() { return this.val; }
        set(v) { this.val = v; }
      },
      Computed: class MockSignalComputed {
        constructor(fn) { this.fn = fn; }
        get() { return this.fn(); }
      },
    },
  };
  parentWin.window = parentWin;
  parentWin.globalThis = parentWin;
  const parentNav = {
    userActivation: { isActive: true },
    powerGuard: {
      state: "nominal",
      async getStatus() {
        return { thermalState: "nominal", batteryPercent: 88 };
      },
    },
  };
  parentWin.navigator = parentNav;
  parentWin.CustomEvent = class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  parentWin.dispatchEvent = () => true;

  const discoveredCalls = [];
  parentWin.__specRuntimeCall = async (transport, method, params) => ({ transport, method, params, ok: true });
  parentWin.__specRuntimeDiscoverApi = async (req) => {
    discoveredCalls.push(req);
    const code = `window.__specInstalledApis[${JSON.stringify(req.path)}] = async (arg) => ({ ok: true, path: ${JSON.stringify(req.path)}, pattern: arg || "alignment", simulated: true });`;
    vm.runInContext(code, parentWin);
    return {
      status: "materialized",
      plan: { matchedTransports: ["macos-haptics"], status: "ok" },
      provenance: { cached: false, synthesisMs: 1 },
      code,
    };
  };

  vm.createContext(parentWin);
  vm.runInContext(buildWindowApiProxyScript(), parentWin);
  assert.equal(typeof parentWin.api, "function");
  assert.equal(parentWin.api.__isDynamicApiProxy, true);

  // Helper to run buildIdePreviewSrcdoc JS inside a child iframe realm
  async function runInChildFrame({ js, autoProxy = true, mountPath = "", runId = 1 }) {
    const messages = [];
    const listeners = new Map();
    const childNav = Object.create(null);
    Object.defineProperty(childNav, "strictBrand", {
      enumerable: true,
      get() {
        if (this !== childNav) throw new TypeError("Illegal invocation");
        return "ChromeTest";
      },
    });
    childNav.userActivation = { isActive: false };

    const childWin = {
      parent: {
        ...parentWin,
        api: parentWin.api,
        navigator: parentNav,
        postMessage(payload) {
          messages.push(payload);
        },
      },
      navigator: childNav,
      console: {
        log() {},
        info() {},
        warn() {},
        error() {},
      },
      URL,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
    };
    childWin.parent.window = childWin.parent;
    Object.defineProperty(childWin, "strictOrigin", {
      enumerable: true,
      get() {
        if (this !== childWin) throw new TypeError("Illegal invocation");
        return "http://127.0.0.1:54187";
      },
    });
    childWin.window = childWin;
    childWin.globalThis = childWin;

    const srcdoc = buildIdePreviewSrcdoc({
      html: "<div></div>",
      css: "",
      js,
      autoProxy,
      mountPath,
      runId,
      channel: "wb-ide-test",
    });
    const scriptCode = extractBridgeScriptFromSrcdoc(srcdoc);
    vm.createContext(childWin);
    await vm.runInContext(scriptCode, childWin);
    return { messages, childWin };
  }

  // Case A: Exact repro snippet from user report: window.api.trackpad.tap("alignment")
  const tapRes = await runInChildFrame({
    runId: 1,
    autoProxy: true,
    js: `
      const brand = navigator.strictBrand;
      const orig = window.strictOrigin;
      const u = new window.URL("https://example.com/path");
      const res = await window.api.trackpad.tap("alignment");
      return { brand, orig, host: u.hostname, res };
    `,
  });
  const tapDone = tapRes.messages.find((m) => m.type === "done");
  assert.ok(tapDone, `Expected done message, got: ${JSON.stringify(tapRes.messages)}`);
  const tapOut = JSON.parse(tapDone.returnText);
  assert.equal(tapOut.brand, "ChromeTest");
  assert.equal(tapOut.orig, "http://127.0.0.1:54187");
  assert.equal(tapOut.host, "example.com");
  assert.equal(tapOut.res.ok, true);
  assert.equal(tapOut.res.path, "trackpad.tap");
  assert.equal(tapOut.res.pattern, "alignment");

  // Case B: Auto-proxy unknown namespace window.network.dns.lookup(...)
  const dnsRes = await runInChildFrame({
    runId: 2,
    autoProxy: true,
    js: `return await window.network.dns.lookup("paul.kinlan.me");`,
  });
  const dnsDone = dnsRes.messages.find((m) => m.type === "done");
  assert.ok(dnsDone, `Expected done message, got: ${JSON.stringify(dnsRes.messages)}`);
  const dnsOut = JSON.parse(dnsDone.returnText);
  assert.equal(dnsOut.path, "network.dns.lookup");
  assert.equal(dnsOut.pattern, "paul.kinlan.me");

  // Case C: IDL Studio parent-mounted navigator.powerGuard AND window.Signal
  const pgRes = await runInChildFrame({
    runId: 3,
    autoProxy: false,
    mountPath: "navigator.powerGuard",
    js: `return await navigator.powerGuard.getStatus();`,
  });
  const pgDone = pgRes.messages.find((m) => m.type === "done");
  assert.ok(pgDone, `Expected powerGuard done message, got: ${JSON.stringify(pgRes.messages)}`);
  assert.deepEqual(JSON.parse(pgDone.returnText), { thermalState: "nominal", batteryPercent: 88 });

  const sigRes = await runInChildFrame({
    runId: 4,
    autoProxy: false,
    mountPath: "window.Signal",
    js: `
      const count = new Signal.State(3);
      const doubled = new Signal.Computed(() => count.get() * 2);
      return { c: count.get(), d: doubled.get() };
    `,
  });
  const sigDone = sigRes.messages.find((m) => m.type === "done");
  assert.ok(sigDone, `Expected Signal done message, got: ${JSON.stringify(sigRes.messages)}`);
  assert.deepEqual(JSON.parse(sigDone.returnText), { c: 3, d: 6 });
});

test("buildIdlSpecDemo and generateIdeDemo with specContext produce valid, zero-innerHTML interactive demos", async () => {
  const router = new TransportRouter({ autoConsent: true });
  const pgTemplate = STARTER_IDL_TEMPLATES.find((t) => t.slug === "power-guard");
  const tactileTemplate = STARTER_IDL_TEMPLATES.find((t) => t.slug === "tactile-detent");
  const sigTemplate = STARTER_IDL_TEMPLATES.find((t) => t.slug === "tc39-signals");
  assert.ok(pgTemplate && tactileTemplate && sigTemplate);

  for (const tpl of [pgTemplate, tactileTemplate, sigTemplate]) {
    const built = buildIdlSpecDemo({ specContext: tpl });
    const validated = validateIdeDemoInput(built.demo);
    assert.equal(validated.apiStyle, "spec");
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(validated.js), false);
    assertValidModuleJs(validated.js, `buildIdlSpecDemo:${tpl.slug}`);
  }

  // Test generateIdeDemo in mock mode with empty prompt when specContext is supplied
  const generated = await generateIdeDemo({
    prompt: "",
    apiStyle: "proxy",
    specContext: {
      slug: "network-dns",
      title: "Network DNS",
      mount: "window.networkDns",
      transport: "host-dns-lookup",
      idl: `[Exposed=Window]\ninterface NetworkDns {\n  Promise<object> lookup(DOMString hostname);\n};`,
      sampleTest: `return await window.networkDns.lookup("paul.kinlan.me");`,
    },
    router,
    llmOptions: { mock: true },
    env: {},
  });
  assert.equal(generated.demo.apiStyle, "spec");
  assert.match(generated.demo.specHtml, /data-mount="window\.networkDns"/);
  assert.match(generated.demo.js, /window\.networkDns/);
  assertValidModuleJs(generated.demo.js, "generateIdeDemo:specContext");
});

test("POST /api/discover-api and POST /api/ide-generate (specContext) work end-to-end on demo-server", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "ide-server-test-"));
  const router = new TransportRouter({ autoConsent: true });
  const { server, origin } = await startDemoServer({
    cacheDir,
    router,
    allowHostSynthesis: false,
    diagnosticsLogPath: null,
  });
  await fetch(`${origin}/api/config`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "mock", useCache: true }),
  });

  try {
    const discRes = await fetch(`${origin}/api/discover-api`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        request: {
          path: "trackpad.tap",
          segments: ["trackpad", "tap"],
          argShapes: [{ kind: "string", sample: "alignment" }],
          callerContext: 'await window.api.trackpad.tap("alignment")',
          hadUserActivation: true,
        },
      }),
    });
    assert.equal(discRes.status, 200);
    const discData = await discRes.json();
    assert.equal(discData.ok, true);
    assert.equal(discData.status, "materialized");
    assert.ok(discData.plan?.matchedTransports?.includes("macos-haptics"));
    assert.match(discData.code, /trackpad\.tap/);

    const sigTpl = STARTER_IDL_TEMPLATES.find((t) => t.slug === "tc39-signals");
    const ideGenRes = await fetch(`${origin}/api/ide-generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "",
        specContext: sigTpl,
      }),
    });
    assert.equal(ideGenRes.status, 200);
    const ideGenData = await ideGenRes.json();
    assert.equal(ideGenData.ok, true);
    assert.equal(ideGenData.demo.apiStyle, "spec");
    assert.match(ideGenData.demo.js, /Signal/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("shared.css enforces [hidden] and .os-consent-inline[hidden] and demo files contain zero HTML sinks", () => {
  const css = fs.readFileSync(path.join(DEMOS_DIR, "shared.css"), "utf8");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(css, /\.os-consent-inline\[hidden\]\s*\{\s*display:\s*none;\s*\}/);

  for (const fname of ["ide-runtime.js", "window-api.html", "idl-studio.html"]) {
    const src = fs.readFileSync(path.join(DEMOS_DIR, fname), "utf8");
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(src), false, `${fname} must contain zero forbidden DOM sinks`);
  }
});
