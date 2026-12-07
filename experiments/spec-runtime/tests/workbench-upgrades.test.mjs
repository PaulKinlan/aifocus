import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { buildIdePreviewSrcdoc } from "../demos/ide-runtime.js";
import { fetchSpecForCdp, patchCspHeadersForInjectedScripts } from "../src/cdp-harness.js";
import { DEMOS_DIR, startDemoServer } from "../src/demo-server.js";
import { FORBIDDEN_DOM_SINK_RE } from "../src/ide-builder.js";
import { materializeLazySpec, processHtmlDocument } from "../src/pipeline.js";
import { buildWindowApiProxyScript } from "../src/proxy-shells.js";
import { STANDALONE_APPS_DIR, startStandaloneServer } from "../src/standalone-server.js";
import { TransportRouter } from "../src/transports/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");

function makeMockRuntimeConfig(initial = { mock: true, useCache: false }) {
  let cfg = { ...initial };
  return {
    get: () => ({ ...cfg }),
    update: (patch) => {
      cfg = { ...cfg, ...patch };
      return { ...cfg };
    },
  };
}

function collectFilesRecursive(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

test("HTTP endpoints & SSR integration: /api/surface-blueprints, /api/surface-design, /api/ai-assist, /api/build-suite, and upgraded SSR chrome", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-upgrades-"));
  const cacheDir = path.join(tmpDir, "artifacts");
  const savedIdlDir = path.join(tmpDir, "saved-idl");
  const runtimeTransportsDir = path.join(tmpDir, "runtime-transports");
  const diagLog = path.join(tmpDir, "diag.jsonl");
  const router = new TransportRouter({ autoConsent: true });

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    runtimeTransportsDir,
    diagnosticsLogPath: diagLog,
    router,
    runtimeConfig: makeMockRuntimeConfig(),
    allowHostSynthesis: true,
  });

  try {
    // 1. /api/surface-blueprints
    const bpRes = await fetch(`${origin}/api/surface-blueprints`);
    assert.equal(bpRes.status, 200);
    const bpJson = await bpRes.json();
    assert.equal(bpJson.ok, true);
    assert.ok(Array.isArray(bpJson.blueprints) && bpJson.blueprints.length >= 4);

    // 2. /api/surface-design
    const sdRes = await fetch(`${origin}/api/surface-design`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Build a masonry grid layout primitive using HTML-in-Canvas and PaintWorklet",
        track: "auto",
      }),
    });
    assert.equal(sdRes.status, 200);
    const sdJson = await sdRes.json();
    assert.equal(sdJson.ok, true);
    assert.ok(sdJson.primitive?.title || sdJson.primitive?.id);

    // 3. /api/ai-assist (diagnose-fix & spec-idl)
    const diagAiRes = await fetch(`${origin}/api/ai-assist`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "diagnose-fix",
        prompt: "Why does div.wb-stage shift on /haptics-proxy.html?",
        page: "/haptics-proxy.html",
      }),
    });
    assert.equal(diagAiRes.status, 200);
    const diagAiJson = await diagAiRes.json();
    assert.equal(diagAiJson.ok, true);
    assert.equal(diagAiJson.task, "diagnose-fix");
    assert.ok(diagAiJson.summary && diagAiJson.summary.length > 10);

    const idlAiRes = await fetch(`${origin}/api/ai-assist`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "spec-idl",
        prompt: "Create a navigator.batterySaver WebIDL interface with thermal hints",
      }),
    });
    assert.equal(idlAiRes.status, 200);
    const idlAiJson = await idlAiRes.json();
    assert.equal(idlAiJson.ok, true);
    assert.equal(idlAiJson.task, "spec-idl");

    // 4. /api/build-suite
    const suiteRes = await fetch(`${origin}/api/build-suite`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Expose Mac thermal throttling and battery discharge rate on navigator.powerGuard",
        preferredTransport: "auto",
        includeHostTransport: true,
        saveToStudio: false,
      }),
    });
    assert.equal(suiteRes.status, 200);
    const suite = await suiteRes.json();
    assert.equal(suite.ok, true);
    assert.ok(suite.meta?.mount?.startsWith("navigator."));
    for (const key of ["webidl", "prose", "sriLink", "lazySpec", "proxy"]) {
      assert.ok(suite.variants?.[key], `Missing suite variant '${key}'`);
      assert.ok(suite.variants[key].specText?.length > 10, `Variant '${key}' specText is empty`);
      assert.ok(suite.variants[key].fullHtml?.includes("<!doctype html"), `Variant '${key}' fullHtml missing doctype`);
    }
    assert.match(suite.variants.sriLink.integrity, /^sha384-[A-Za-z0-9+/=]+$/);
    const expectedSri = `sha384-${crypto.createHash("sha384").update(suite.variants.sriLink.specText, "utf8").digest("base64")}`;
    assert.equal(suite.variants.sriLink.integrity, expectedSri);
    assert.equal(suite.shim?.verification?.ok, true);
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(suite.demo?.js || ""), false);
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(suite.demo?.html || ""), false);

    // 5. SSR HTML checks for /build.html, /docs.html, /transports.html, /haptics.html, /haptics-proxy.html, /thermal-proxy.html
    for (const p of ["/build.html", "/docs.html", "/transports.html", "/haptics.html", "/haptics-proxy.html", "/thermal-proxy.html"]) {
      const pageRes = await fetch(`${origin}${p}`);
      assert.equal(pageRes.status, 200, `${p} returned HTTP ${pageRes.status}`);
      const html = await pageRes.text();
      assert.match(html, /Perms:/, `${p} missing compact Perms trigger`);
      assert.match(html, /wb-perm-trigger-text/, `${p} missing wb-perm-trigger-text`);
      assert.match(html, />Stream</, `${p} missing compact Stream trigger`);
      assert.match(html, />Code</, `${p} missing Code trigger`);
      assert.match(html, />Prov<span class="wb-insp-count/, `${p} missing inline Prov count pill`);
      assert.match(html, />Diag<span class="wb-insp-count/, `${p} missing inline Diag count pill`);
      assert.match(html, />AI</, `${p} missing AI trigger`);

      if (["/haptics.html", "/haptics-proxy.html", "/thermal-proxy.html"].includes(p)) {
        assert.match(html, /id="api-playground-mount"\s+class="api-pg-slot"/, `${p} must reserve SSR api-pg-slot`);
      }
      if (p === "/build.html") {
        assert.equal(/id="api-playground-mount"/.test(html), false, "/build.html must skip #api-playground-mount");
      }
      if (p === "/build.html" || p === "/docs.html") {
        for (const grpKey of ["build-new-apis", "reference-capabilities", "real-world-apps"]) {
          assert.match(
            html,
            new RegExp(`<details class="wb-nav-details" data-nav-group="${grpKey}"[^>]*\\bopen\\b`),
            `${p} must render collapsible nav group '${grpKey}' open by default`,
          );
        }
      }
    }
  } finally {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("/haptics.html declares WebIDL spec, api-playground.js exposes Declared Spec tab & studio import, and idl-studio.html uses IDE-first layout", () => {
  const hapticsHtml = fs.readFileSync(path.join(DEMOS_DIR, "haptics.html"), "utf8");
  assert.match(hapticsHtml, /<script type="text\/spec"[^>]*data-format="webidl"/);
  assert.match(hapticsHtml, /interface MacOSHaptics/);

  const playgroundJs = fs.readFileSync(path.join(DEMOS_DIR, "api-playground.js"), "utf8");
  assert.match(playgroundJs, /Declared Spec/);
  assert.match(playgroundJs, /wb-studio-import/);
  assert.match(playgroundJs, /Edit in Studio/);

  const studioHtml = fs.readFileSync(path.join(DEMOS_DIR, "idl-studio.html"), "utf8");
  for (const marker of [
    "wb-main-ide",
    "studio-ide-bar",
    "studio-menu-file",
    "studio-menu-ai",
    "studio-menu-meta",
    "studio-menu-status",
    "studio-ide-workspace",
  ]) {
    assert.ok(studioHtml.includes(marker), `idl-studio.html missing IDE marker '${marker}'`);
  }

  const sharedCss = fs.readFileSync(path.join(DEMOS_DIR, "shared.css"), "utf8");
  for (const cssMarker of [
    "scrollbar-gutter: stable",
    "100dvh",
    "aspect-ratio:",
    ":user-invalid",
    "accent-color:",
    "position-area: block-end",
    ".wb-main.wb-main-ide",
    "appearance: base-select",
    "::picker(select)",
    "::picker-icon",
    "option::checkmark",
    "@starting-style",
    "prefers-reduced-motion",
    "--picker-bg",
    "selectedcontent",
  ]) {
    assert.ok(sharedCss.includes(cssMarker), `shared.css missing marker '${cssMarker}'`);
  }

  for (const richSelectFile of ["idl-studio.html", "build.html", "workbench.js", "hf-api-studio.html"]) {
    const content = fs.readFileSync(path.join(DEMOS_DIR, richSelectFile), "utf8");
    assert.ok(content.includes("selectedcontent"), `${richSelectFile} must include selectedcontent rich trigger`);
  }

  for (const standaloneSelectApp of ["pulse-cadence/index.html", "quiet-breath/index.html"]) {
    const content = fs.readFileSync(path.join(STANDALONE_APPS_DIR, standaloneSelectApp), "utf8");
    assert.ok(content.includes("appearance: base-select"), `${standaloneSelectApp} missing appearance: base-select`);
    assert.ok(content.includes("::picker(select)"), `${standaloneSelectApp} missing ::picker(select)`);
  }
});

test("Zero forbidden DOM sinks across all demos/ and standalone-apps/ files", () => {
  const demoFiles = collectFilesRecursive(DEMOS_DIR, [".html", ".js"]);
  const standaloneFiles = collectFilesRecursive(STANDALONE_APPS_DIR, [".html", ".js"]);
  assert.ok(demoFiles.length >= 27);
  assert.ok(standaloneFiles.length >= 6);

  for (const file of [...demoFiles, ...standaloneFiles]) {
    const content = fs.readFileSync(file, "utf8");
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(content), false, `Forbidden DOM sink found in ${file}`);
  }
});

test("patchCspHeadersForInjectedScripts and fetchSpecForCdp handle strict external CSP and same-origin specs", async () => {
  const injectedCode = "window.__demoInjected = 1;";
  const html = `<!doctype html><html><head><script data-spec-mount="window.demo" data-spec-hash="abc">${injectedCode}</script></head><body></body></html>`;
  const expectedHash = `'sha256-${crypto.createHash("sha256").update(injectedCode, "utf8").digest("base64")}'`;

  const strictScriptSrc = patchCspHeadersForInjectedScripts(
    [{ name: "Content-Security-Policy", value: "default-src 'none'; script-src 'self'" }],
    html,
  );
  assert.ok(strictScriptSrc[0].value.includes(`script-src 'self' ${expectedHash}`));

  const defaultSrcOnly = patchCspHeadersForInjectedScripts(
    [{ name: "Content-Security-Policy", value: "default-src 'self'" }],
    html,
  );
  assert.ok(defaultSrcOnly[0].value.includes("default-src 'self'"));
  assert.ok(defaultSrcOnly[0].value.includes(`script-src 'self' ${expectedHash}`));

  const unsafeInlineKept = patchCspHeadersForInjectedScripts(
    [{ name: "Content-Security-Policy", value: "script-src 'self' 'unsafe-inline'" }],
    html,
  );
  assert.equal(unsafeInlineKept[0].value, "script-src 'self' 'unsafe-inline'");

  // Reject non-allowlisted plain http remote spec URL
  await assert.rejects(
    () =>
      fetchSpecForCdp("http://untrusted.example/foo.spec", {
        workbenchOrigin: "http://127.0.0.1:49999",
        pageOrigin: "https://allowed.example",
        allowedOrigins: ["https://allowed.example"],
        allowRemoteSpecs: false,
      }),
    /Blocked non-HTTPS remote spec URL/,
  );

  // Allow same-origin ./specs/* on an allowlisted external origin over HTTP server test
  const started = await startStandaloneServer({ port: 0 });
  try {
    const fetched = await fetchSpecForCdp(`${started.origin}/lumen-folio/specs/ambient-light.spec`, {
      workbenchOrigin: "http://127.0.0.1:49999",
      pageOrigin: started.origin,
      allowedOrigins: [started.origin],
      allowRemoteSpecs: false,
    });
    assert.match(fetched, /QuantizedAmbientLight/);
  } finally {
    await started.close();
  }
});

test("Standalone Apps static origin serves all 5 decoupled apps, verifies SRI, and synthesizes via processHtmlDocument", async () => {
  const started = await startStandaloneServer({ port: 0 });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "standalone-synth-"));
  const router = new TransportRouter({ autoConsent: true });

  try {
    // Path traversal guard
    const travRes = await fetch(`${started.origin}/../package.json`);
    assert.equal(travRes.status, 404);

    // Zero workbench/API leakage across all standalone web app files
    for (const file of collectFilesRecursive(STANDALONE_APPS_DIR, [".html", ".js", ".spec"])) {
      const txt = fs.readFileSync(file, "utf8");
      assert.equal(/workbench\.js|shared\.css|provenance-panel\.js|\/api\//.test(txt), false, `Workbench/API leakage in ${file}`);
    }

    // Verify SRI hash on lumen-folio/specs/ambient-light.spec (trimmed as extractCapabilitySpecs does) matches standalone lumen-folio/index.html
    const specText = fs.readFileSync(path.join(STANDALONE_APPS_DIR, "lumen-folio/specs/ambient-light.spec"), "utf8");
    const realIntegrity = `sha384-${crypto.createHash("sha384").update(specText.trim(), "utf8").digest("base64")}`;
    const lumenHtml = fs.readFileSync(path.join(STANDALONE_APPS_DIR, "lumen-folio/index.html"), "utf8");
    assert.ok(lumenHtml.includes(`integrity="${realIntegrity}"`), `lumen-folio/index.html missing exact integrity ${realIntegrity}`);

    // Studio Deck must declare zero spec/link capability tags
    const studioDeckRes = await fetch(`${started.origin}/studio-deck/`);
    assert.equal(studioDeckRes.status, 200);
    const studioDeckHtml = await studioDeckRes.text();
    assert.equal(/<script[^>]*type=["']text\/spec["']|<link[^>]*rel=["'](?:capability-spec|spec)["']/i.test(studioDeckHtml), false);

    // Portal serves cleanly
    const portalRes = await fetch(`${started.origin}/`);
    assert.equal(portalRes.status, 200);
    assert.match(await portalRes.text(), /pulse-cadence/);

    const fetchSpec = (specUrl) =>
      fetchSpecForCdp(specUrl, {
        workbenchOrigin: "http://127.0.0.1:49999",
        pageOrigin: started.origin,
        allowedOrigins: [started.origin],
      });

    // 1. Pulse Cadence (Inline WebIDL: 3 specs)
    const pulseHtml = await (await fetch(`${started.origin}/pulse-cadence/`)).text();
    const pulseOut = await processHtmlDocument({
      html: pulseHtml,
      url: `${started.origin}/pulse-cadence/`,
      fetchSpec,
      router,
      llmOptions: { mock: true },
      useCache: false,
      cacheDir: tmpDir,
    });
    assert.equal(pulseOut.artifacts.length, 3);
    assert.match(pulseOut.html, /data-spec-mount="navigator\.heartRate"/);

    // 2. Quiet Breath (Inline Prose: 2 specs)
    const breathHtml = await (await fetch(`${started.origin}/quiet-breath/`)).text();
    const breathOut = await processHtmlDocument({
      html: breathHtml,
      url: `${started.origin}/quiet-breath/`,
      fetchSpec,
      router,
      llmOptions: { mock: true },
      useCache: false,
      cacheDir: tmpDir,
    });
    assert.equal(breathOut.artifacts.length, 2);
    assert.match(breathOut.html, /data-spec-mount="navigator\.haptics"/);

    // 3. Lumen Folio (External SRI <link>)
    const lumenFetchedHtml = await (await fetch(`${started.origin}/lumen-folio/`)).text();
    const lumenOut = await processHtmlDocument({
      html: lumenFetchedHtml,
      url: `${started.origin}/lumen-folio/`,
      fetchSpec,
      router,
      llmOptions: { mock: true },
      useCache: false,
      cacheDir: tmpDir,
    });
    assert.equal(lumenOut.artifacts.length, 1);
    assert.equal(lumenOut.artifacts[0].mount, "navigator.ambientLight");

    // 4. Frame Governor (Lazy <link rel="spec"> + materializeLazySpec)
    const frameHtml = await (await fetch(`${started.origin}/frame-governor/`)).text();
    const frameOut = await processHtmlDocument({
      html: frameHtml,
      url: `${started.origin}/frame-governor/`,
      fetchSpec,
      router,
      llmOptions: { mock: true },
      useCache: false,
      cacheDir: tmpDir,
    });
    assert.match(frameOut.html, /window\.PressureObserver|PressureObserver/);
    const lazyRes = await materializeLazySpec({
      specMeta: {
        href: `${started.origin}/frame-governor/specs/compute-pressure.spec.md`,
        mount: "window.PressureObserver",
        transport: "macos-thermal",
        format: "spec-doc",
      },
      trigger: { prop: "observe" },
      fetchSpec,
      router,
      llmOptions: { mock: true },
      useCache: false,
      cacheDir: tmpDir,
    });
    assert.equal(lazyRes.provenance.mount, "window.PressureObserver");
    assert.equal(lazyRes.provenance.verification.ok, true);
  } finally {
    router.closeAll();
    await started.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Preview srcdoc iframe shares parent window.api proxy across runs without re-discovering, and UI perf/selection fixes hold", async () => {
  const parentEvents = [];
  const postedMessages = [];
  let discoverCalls = 0;

  const parentWin = {
    location: { href: "http://127.0.0.1:50000/window-api.html" },
    navigator: {},
    dispatchEvent(ev) {
      parentEvents.push({ type: ev.type, detail: ev.detail });
    },
    addEventListener() {},
    postMessage(msg) {
      postedMessages.push(msg);
    },
    CustomEvent: class CustomEvent {
      constructor(type, opts) {
        this.type = type;
        this.detail = opts?.detail;
      }
    },
  };
  parentWin.window = parentWin;
  parentWin.parent = parentWin;
  parentWin.top = parentWin;
  parentWin.__specRuntimeCall = async () => ({ thermalState: "nominal", batteryPercent: 80 });
  parentWin.__specRuntimeDiscoverApi = async (req) => {
    discoverCalls += 1;
    parentWin.__specInstalledApis[req.path] = async () => parentWin.__specRuntimeCall("macos-thermal", "readSnapshot", {});
    return {
      status: "materialized",
      plan: { status: "matched", matchedTransports: ["macos-thermal"] },
      provenance: { cached: false, synthesisMs: 1 },
      code: "",
    };
  };

  const proxyBootstrap = buildWindowApiProxyScript();
  vm.runInNewContext(proxyBootstrap, parentWin);

  async function runSrcdocIframe(runId) {
    const iframeWin = {
      location: { href: "about:srcdoc" },
      navigator: {},
      console: { log() {}, info() {}, warn() {}, error() {} },
      performance: { now: () => 500 },
      setTimeout,
      clearTimeout,
      dispatchEvent() {},
      addEventListener() {},
      CustomEvent: parentWin.CustomEvent,
    };
    iframeWin.window = iframeWin;
    iframeWin.parent = parentWin;
    iframeWin.top = parentWin;

    // Simulate CDP Page.addScriptToEvaluateOnNewDocument running in the srcdoc iframe
    vm.runInNewContext(proxyBootstrap, iframeWin);
    assert.equal(iframeWin.api, parentWin.api, "srcdoc iframe must reuse parentWin.api");

    const srcdoc = buildIdePreviewSrcdoc({
      html: '<div id="app"></div>',
      css: "",
      js: 'const summary = await window.api.system.getThermalSummary();\nconsole.log("Thermal:", summary.thermalState);\nreturn summary;',
      autoProxy: true,
      runId,
      channel: "wb-ide",
    });
    const scriptMatches = [...srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length >= 1);
    await vm.runInNewContext(scriptMatches[scriptMatches.length - 1][1], iframeWin);
    await new Promise((r) => setTimeout(r, 25));
  }

  await runSrcdocIframe(1);
  await runSrcdocIframe(2);

  assert.equal(discoverCalls, 1, "discover-api must execute once across repeated srcdoc runs");
  assert.equal(parentEvents.filter((e) => e.type === "api-discovered").length, 1);
  assert.equal(parentEvents.filter((e) => e.type === "api-called").length, 2);

  for (const runId of [1, 2]) {
    const forRun = postedMessages.filter((m) => m.channel === "wb-ide" && m.runId === runId);
    assert.ok(forRun.some((m) => m.type === "started"), `run ${runId} missing started`);
    assert.ok(forRun.some((m) => m.type === "console" && /Thermal: nominal/.test(m.text)), `run ${runId} missing console`);
    const doneMsg = forRun.find((m) => m.type === "done");
    assert.ok(doneMsg && doneMsg.hasReturn && doneMsg.returnText.includes('"thermalState": "nominal"'), `run ${runId} missing done return`);
  }

  const sharedCss = fs.readFileSync(path.join(DEMOS_DIR, "shared.css"), "utf8");
  assert.match(sharedCss, /\.wb-ce-stage\s*>\s*pre\.wb-ce-highlight\s*\{[^}]*user-select:\s*none/s);
  assert.match(sharedCss, /\.wb-timer-badge\s*\{[^}]*flex-shrink:\s*0/s);
  assert.match(sharedCss, /\.prim-bp-grid\s*\{[^}]*min-height:\s*11\.5rem/s);

  const synthSrc = fs.readFileSync(path.join(ROOT_DIR, "src/surface-synthesizer.js"), "utf8");
  assert.ok(synthSrc.includes("scheduleRelayout()"));
  assert.ok(synthSrc.includes("requestAnimationFrame(() => { this._raf = 0; this.relayout(); })"));

  const codeEditorJs = fs.readFileSync(path.join(DEMOS_DIR, "code-editor.js"), "utf8");
  assert.ok(codeEditorJs.includes("pendingSync"));

  const cdpHarnessJs = fs.readFileSync(path.join(ROOT_DIR, "src/cdp-harness.js"), "utf8");
  assert.ok(cdpHarnessJs.includes("isMainDefault"));
  assert.ok(cdpHarnessJs.includes("about:srcdoc"));

  // Collapsible desktop sidebar + .window-api-frame-wrapper containment
  assert.match(sharedCss, /:root\[data-sidebar="collapsed"\]\s*\.wb-sidebar/);
  assert.match(sharedCss, /\.window-api-frame-wrapper\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9[^}]*min-height:\s*480px[^}]*contain:\s*layout size/s);
  assert.match(sharedCss, /\.window-api-frame-wrapper\s*>\s*iframe/);

  const windowApiHtml = fs.readFileSync(path.join(DEMOS_DIR, "window-api.html"), "utf8");
  assert.match(windowApiHtml, /<div class="window-api-frame-wrapper">\s*<iframe id="ide-preview-frame"/s);

  const ssrJs = fs.readFileSync(path.join(ROOT_DIR, "src/workbench-ssr.js"), "utf8");
  assert.ok(ssrJs.includes("wb-sidebar-collapsed"));
  assert.ok(ssrJs.includes('dataset.sidebar="collapsed"'));
  assert.ok(ssrJs.includes('aria-controls="wb-sidebar"'));
  assert.ok(ssrJs.includes("wb-nav-groups"));
  assert.ok(ssrJs.includes("data-nav-group"));
  assert.ok(ssrJs.includes("wb-perm-trigger-text"));
  assert.match(ssrJs, />Prov<span class="wb-insp-count is-zero">0<\/span>/);
  assert.equal(/<span class="wb-insp-count"[^>]*\bhidden\b/.test(ssrJs), false);

  const workbenchJs = fs.readFileSync(path.join(DEMOS_DIR, "workbench.js"), "utf8");
  assert.ok(workbenchJs.includes("wb-sidebar-collapsed"));
  assert.ok(workbenchJs.includes("setSidebarCollapsed"));
  assert.ok(workbenchJs.includes("wb-nav-groups"));
  assert.ok(workbenchJs.includes("data-nav-group"));
  assert.ok(workbenchJs.includes("readStoredNavGroups"));
  assert.ok(workbenchJs.includes("writeStoredNavGroup"));
  assert.equal(workbenchJs.includes('effectivePath === "/" || effectivePath === "/about.html"'), false);
  assert.ok(workbenchJs.includes("SUPPORTS_POPOVER"));
  assert.ok(workbenchJs.includes("popovertarget"));
  assert.ok(workbenchJs.includes("wb-model-popover"));
  assert.ok(workbenchJs.includes("wb-perm-popover"));
  assert.ok(workbenchJs.includes("wb-perm-trigger-text"));
  assert.ok(workbenchJs.includes("wb-insp-count is-zero"));

  // Top-layer popovers, anchor positioning, non-overlapping header pills & help popover class
  assert.match(sharedCss, /\.wb-model-popover\[popover\],\s*\.wb-perm-popover\[popover\]/s);
  assert.match(sharedCss, /\.wb-model-popover\[popover\]:is\(:popover-open,\s*\.\\\:popover-open\)/);
  assert.match(sharedCss, /position-anchor:\s*--wb-model-anchor/);
  assert.match(sharedCss, /position-anchor:\s*--wb-perm-anchor/);
  assert.match(sharedCss, /position-area:\s*block-end span-inline-start/);
  assert.match(sharedCss, /\.wb-popover-head\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(sharedCss, /\.wb-popover-head\s*>\s*\.badge\s*\{[^}]*text-overflow:\s*ellipsis/s);
  assert.match(sharedCss, /\.wb-insp-count\s*\{[^}]*display:\s*inline-flex/s);
  assert.equal(/\.wb-insp-count\s*\{[^}]*position:\s*absolute/s.test(sharedCss), false);
  assert.ok(sharedCss.includes(".wb-insp-count.is-zero"));
  assert.match(sharedCss, /\.wb-inspector\s*\{[^}]*z-index:\s*15/s);

  const buildHtml = fs.readFileSync(path.join(DEMOS_DIR, "build.html"), "utf8");
  assert.match(buildHtml, /class="wb-help-popover"\s+id="help-build-suite"/);
  assert.equal(buildHtml.includes("studio-popover"), false);
  assert.match(buildHtml, /class="build-decl-bar"\s+id="build-decl-bar">/);
  assert.ok(buildHtml.includes("build-seg-group"));
  assert.ok(buildHtml.includes("btnCopyDecl.disabled"));

  // Code editor overflow/scroll fix, missing studio/build classes, and diagnostics spacing
  assert.match(sharedCss, /\.wb-ce-stage\s*>\s*pre\.wb-ce-highlight\s*\{[^}]*height:\s*100%[^}]*max-height:\s*none/s);
  assert.match(sharedCss, /\.studio-tab\s*\{/);
  assert.match(sharedCss, /\.row-between\s*\{/);
  assert.match(sharedCss, /\.inline\s*\{/);
  assert.match(sharedCss, /\.studio-progress-strip\s*\{/);
  assert.match(sharedCss, /\.build-decl-bar\s*\{/);
  assert.match(sharedCss, /\.wb-panel\s*\{[^}]*display:\s*flex[^}]*gap:\s*12px/s);
  assert.match(sharedCss, /\.diag-list\s*\{[^}]*gap:\s*12px/s);
  assert.match(sharedCss, /\.wb-ce-body\s*\{[^}]*overflow:\s*hidden/s);

  assert.ok(codeEditorJs.includes("readOnly = false"));
  assert.ok(codeEditorJs.includes('lang === "text" || lang === "markdown"'));
  assert.ok(codeEditorJs.includes("requestAnimationFrame(syncScroll)"));

  const telemetryJs = fs.readFileSync(path.join(DEMOS_DIR, "telemetry-observer.js"), "utf8");
  assert.ok(telemetryJs.includes("LONG_RUNNING_LLM_API_RE"));
  assert.ok(telemetryJs.includes("!isLongRunningLlmRoute && dur >= 2000"));
  assert.ok(telemetryJs.includes("blockingDur < 50"));

  const ideRuntimeJs = fs.readFileSync(path.join(DEMOS_DIR, "ide-runtime.js"), "utf8");
  assert.ok(ideRuntimeJs.includes("initialRunSettledAt"));
  assert.ok(ideRuntimeJs.includes("e.startTime > initialRunSettledAt + 600"));

  // Topbar streamToggleDot non-hidden CLS fix & per-page CLS containment
  assert.equal(ssrJs.includes('<span class="wb-dot" hidden>'), false);
  assert.equal(workbenchJs.includes("streamToggleDot.hidden"), false);
  assert.ok(sharedCss.includes("#prim-detect-bar"));
  assert.ok(sharedCss.includes("#prim-proposed-syntax"));
  assert.ok(sharedCss.includes(".compare-table-wrap"));
  assert.ok(sharedCss.includes(".compare-table"));
  assert.ok(sharedCss.includes("#hf-catalog-badge"));
  assert.match(sharedCss, /\.hf-model-grid\s*\{[^}]*max-height:\s*22rem/s);

  const compareFormatsHtml = fs.readFileSync(path.join(DEMOS_DIR, "compare-formats.html"), "utf8");
  assert.ok(compareFormatsHtml.includes("compare-table-wrap"));
  assert.ok(compareFormatsHtml.includes('class="compare-table"'));
  assert.ok(compareFormatsHtml.includes("<colgroup>"));
});
