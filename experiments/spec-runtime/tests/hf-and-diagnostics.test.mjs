import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { createActivityBus } from "../src/activity-bus.js";
import { startDemoServer } from "../src/demo-server.js";
import {
  createDiagnosticsStore,
  diagnoseDiagnosticEvent,
  executeSelfHeal,
} from "../src/diagnostics-advisor.js";
import {
  CURATED_HF_MODELS,
  designWebApiForHfModel,
  inspectHfModel,
  normalizeHfModelId,
  searchHfCatalog,
} from "../src/hf-api-studio.js";
import { FORBIDDEN_DOM_SINK_RE } from "../src/ide-builder.js";
import {
  parseWebIdlContract,
  saveIdlSpec,
  validateIdlSpecInput,
} from "../src/idl-studio.js";
import { saveRuntimeTransportManifest, synthesizeHostTransport } from "../src/host-synthesizer.js";
import { TransportRouter } from "../src/transports/index.js";
import { verifyCustomIdlShim } from "../src/verifier.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");
const DEMOS_DIR = path.join(ROOT_DIR, "demos");

function assertValidJs(code, label) {
  const res = spawnSync(process.execPath, ["--check", "--input-type=module"], {
    input: code,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `${label} syntax error:\n${res.stderr || res.stdout}`);
}

test("hf-api-studio normalizes HF repo IDs, filters catalog, and inspects both offline & mocked HF Hub models", async () => {
  assert.equal(normalizeHfModelId("Xenova/all-MiniLM-L6-v2"), "Xenova/all-MiniLM-L6-v2");
  assert.equal(
    normalizeHfModelId("https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/tree/main"),
    "onnx-community/Qwen2.5-0.5B-Instruct",
  );

  for (const bad of ["", "single-segment", "../escape/repo", "https://evil.com/a/b", "owner/repo?bad=1"]) {
    assert.throws(() => normalizeHfModelId(bad), (err) => err.code === "InvalidHfModelId");
  }

  assert.equal(CURATED_HF_MODELS.length, 10);
  const catalogRes = searchHfCatalog({ query: "whisper" });
  assert.ok(catalogRes.results.some((m) => m.hfId === "onnx-community/whisper-base_timestamped"));

  const offlineMeta = await inspectHfModel("Xenova/all-MiniLM-L6-v2", { offline: true });
  assert.equal(offlineMeta.task, "feature-extraction");
  assert.equal(offlineMeta.suggestedMount, "navigator.ai.embedder");

  const mockedHubMeta = await inspectHfModel("acme/custom-whisper-tiny", {
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return {
          pipeline_tag: "automatic-speech-recognition",
          library_name: "transformers.js",
          tags: ["onnx", "whisper"],
          siblings: [{ rfilename: "onnx/model_quantized.onnx" }],
          downloads: 12345,
          likes: 99,
          gated: false,
        };
      },
    }),
  });
  assert.equal(mockedHubMeta.hubFetched, true);
  assert.equal(mockedHubMeta.onnxReady, true);
  assert.equal(mockedHubMeta.task, "automatic-speech-recognition");
  assert.equal(mockedHubMeta.downloads, 12345);
});

test("designWebApiForHfModel generates valid WebIDL + verified executable browser shims across tasks and modes", async () => {
  const router = new TransportRouter({ autoConsent: true });
  const tasksToVerify = [
    ["onnx-community/Qwen2.5-0.5B-Instruct", "simulated", "prompt"],
    ["Xenova/all-MiniLM-L6-v2", "simulated", "embed"],
    ["onnx-community/whisper-base_timestamped", "transformers-js", "transcribe"],
    ["Xenova/detr-resnet-50", "simulated", "detect"],
    ["onnx-community/Kokoro-82M-v1.0-ONNX", "simulated", "synthesize"],
  ];

  for (const [modelId, runtimeMode, expectedMethod] of tasksToVerify) {
    const modelMeta = await inspectHfModel(modelId, { offline: true });
    const { design } = await designWebApiForHfModel({ modelMeta, runtimeMode });

    assert.equal(FORBIDDEN_DOM_SINK_RE.test(design.shimCode), false);
    assertValidJs(design.shimCode, `hf-shim:${modelId}:${runtimeMode}`);

    const validatedSpec = validateIdlSpecInput(
      {
        slug: design.slug,
        title: design.title,
        mount: design.mount,
        transport: "pure-js",
        idl: design.idl,
        notes: design.notes,
        sampleTest: design.sampleTest,
      },
      router.listTransports(),
    );
    const contract = parseWebIdlContract(validatedSpec.idl, validatedSpec.mount);
    const verification = await verifyCustomIdlShim(validatedSpec, design.shimCode, {
      allowedTransports: [],
      idlContract: contract,
      router,
    });
    assert.equal(verification.ok, true, `${modelId} (${runtimeMode}) failed verifyCustomIdlShim: ${verification.error}`);
    assert.match(design.idl, new RegExp(`\\b${expectedMethod}\\b`));
  }

  // Exercise all-MiniLM-L6-v2 shim directly in node:vm
  const embedMeta = await inspectHfModel("Xenova/all-MiniLM-L6-v2", { offline: true });
  const { design: embedDesign } = await designWebApiForHfModel({ modelMeta: embedMeta, runtimeMode: "simulated" });
  const sandbox = {
    navigator: {},
    EventTarget,
    CustomEvent: class MockCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    performance,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(embedDesign.shimCode, sandbox);
  const res1 = await sandbox.navigator.ai.embedder.embed("Hello Web AI");
  const res2 = await sandbox.navigator.ai.embedder.embed("Hello Web AI");
  assert.equal(res1.dimensions, 16);
  assert.equal(sandbox.navigator.ai.embedder.cosineSimilarity(res1.vector, res2.vector), 1);
});

test("diagnostics-advisor diagnoses observer/error events, persists JSONL, ingests activityBus failures, and executes self-heal", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "diag-test-"));
  const logPath = path.join(tmpDir, "events.jsonl");
  const idlDir = path.join(tmpDir, "saved-idl");
  const rtDir = path.join(tmpDir, "runtime-transports");

  try {
    const clsDiag = diagnoseDiagnosticEvent({
      source: "PerformanceObserver",
      category: "layout-shift",
      code: "CLS",
      message: "Unexpected layout shift value=0.0410",
      metric: { value: 0.041 },
      details: { sources: ["button.wb-insp-btn"] },
    });
    assert.match(clsDiag.diagnosis, /CLS=0\.0410/);
    assert.ok(clsDiag.suggestedFixes.some((f) => /tabular-nums/i.test(f)));

    const actDiag = diagnoseDiagnosticEvent({
      code: "UserActivationRequired",
      message: "macos-haptics requires transient user activation",
      transport: "macos-haptics",
    });
    assert.match(actDiag.diagnosis, /user activation/i);

    const slowApiDiag = diagnoseDiagnosticEvent({
      source: "resource",
      category: "network",
      code: "SlowApiCall",
      message: "API /api/other returned status=200 in 2400ms",
      metric: { durationMs: 2400 },
      details: { url: "/api/other", status: 200 },
    });
    assert.match(slowApiDiag.diagnosis, /completed slowly/i);
    assert.ok(slowApiDiag.suggestedFixes.some((f) => /disk caching/i.test(f)));

    const errApiDiag = diagnoseDiagnosticEvent({
      source: "resource",
      category: "network",
      code: "HTTP_500",
      message: "API /api/config returned status=500 in 45ms",
      details: { url: "/api/config", status: 500 },
    });
    assert.match(errApiDiag.diagnosis, /failed/i);

    const bus = createActivityBus();
    const router = new TransportRouter({ autoConsent: false });
    const store = createDiagnosticsStore({ logPath, router, activityBus: bus });

    // Record duplicate burst -> count increments instead of duplicating rows
    const d1 = store.record({ source: "window.onerror", code: "TypeError", message: "Cannot read properties of undefined", mount: "navigator.powerGuard" });
    const d2 = store.record({ source: "window.onerror", code: "TypeError", message: "Cannot read properties of undefined", mount: "navigator.powerGuard" });
    assert.equal(d1.id, d2.id);
    assert.equal(d2.count, 2);

    // Emit transport denial on activityBus -> automatically captured into diagnostics store
    bus.recordTransportEvent({
      kind: "consent-denied",
      origin: "http://127.0.0.1:5000",
      transport: "os-mdns",
      error: "ConsentDenied: user refused os-mdns",
    });

    const snap = store.getSnapshot();
    assert.equal(snap.summary.total, 2);
    assert.ok(fs.existsSync(logPath));
    const md = store.formatMarkdownReport();
    assert.match(md, /Spec Runtime Diagnostics/);
    assert.match(md, /os-mdns/);

    // Test self-heal: grant-consent
    const grantRes = await executeSelfHeal({
      actionKind: "grant-consent",
      origin: "http://127.0.0.1:5000",
      transport: "os-mdns",
      router,
    });
    assert.equal(grantRes.ok, true);
    assert.ok(router.getPermissionsSnapshot().grants.some((g) => g.transport === "os-mdns" && g.granted));

    // Test self-heal: repair-idl-shim
    saveIdlSpec(
      {
        slug: "test-clock",
        title: "Test Clock",
        mount: "navigator.testClock",
        transport: "pure-js",
        idl: `[Exposed=Window]\ninterface TestClock { Promise<object> read(); };`,
      },
      idlDir,
    );
    const shimHeal = await executeSelfHeal({
      diagnostic: { code: "RuntimeError", message: "Missing timezone field", mount: "navigator.testClock" },
      actionKind: "repair-idl-shim",
      mount: "navigator.testClock",
      router: new TransportRouter({ autoConsent: true }),
      savedIdlDir: idlDir,
      llmOptions: { mock: true },
      env: {},
    });
    assert.equal(shimHeal.ok, true);
    assert.equal(shimHeal.action, "repair-idl-shim");
    assert.equal(shimHeal.verification.ok, true);

    // Test self-heal: repair-host-transport respects allowHostSynthesis flag and leaves repaired manifest unapproved until review
    const drafted = await synthesizeHostTransport({ templateId: "host-dns-lookup", llmOptions: { mock: true }, env: {} });
    saveRuntimeTransportManifest({ ...drafted.manifest, approved: true }, rtDir);

    await assert.rejects(
      () => executeSelfHeal({ actionKind: "repair-host-transport", transport: "host-dns-lookup", runtimeTransportsDir: rtDir, allowHostSynthesis: false }),
      (err) => err.code === "HostSynthesisDisabled",
    );

    const hostHeal = await executeSelfHeal({
      diagnostic: { code: "CliNotAllowed", message: "Invalid record type", transport: "host-dns-lookup" },
      actionKind: "repair-host-transport",
      transport: "host-dns-lookup",
      runtimeTransportsDir: rtDir,
      allowHostSynthesis: true,
      llmOptions: { mock: true },
      env: {},
    });
    assert.equal(hostHeal.ok, true);
    assert.equal(hostHeal.requiresApproval, true);
    assert.equal(hostHeal.manifest.approved, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HTTP integration: /hf-api-studio.html, /api/hf-models/*, and /api/diagnostics* work end-to-end", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-diag-http-"));
  const cacheDir = path.join(tmpDir, "artifacts");
  const savedIdlDir = path.join(tmpDir, "saved-idl");
  const diagLog = path.join(tmpDir, "diag.jsonl");
  const router = new TransportRouter({ autoConsent: false });
  let cfg = { mock: true, useCache: false };
  const runtimeConfig = {
    get: () => ({ ...cfg }),
    update: (patch) => {
      cfg = { ...cfg, ...patch };
      return cfg;
    },
  };

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    diagnosticsLogPath: diagLog,
    router,
    runtimeConfig,
  });

  try {
    const pageRes = await fetch(`${origin}/hf-api-studio.html`);
    assert.equal(pageRes.status, 200);
    const pageHtml = await pageRes.text();
    assert.match(pageHtml, /Hugging Face Model/);

    const listRes = await fetch(`${origin}/api/hf-models?q=minilm`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.ok, true);
    assert.ok(listData.results.some((m) => m.hfId === "Xenova/all-MiniLM-L6-v2"));

    const inspRes = await fetch(`${origin}/api/hf-models/inspect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modelId: "Xenova/all-MiniLM-L6-v2", offline: true }),
    });
    assert.equal(inspRes.status, 200);
    const inspData = await inspRes.json();
    assert.equal(inspData.model.task, "feature-extraction");

    const designRes = await fetch(`${origin}/api/hf-models/design-api`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        modelId: "Xenova/all-MiniLM-L6-v2",
        runtimeMode: "simulated",
        offline: true,
        saveAndSynthesize: true,
      }),
    });
    assert.equal(designRes.status, 200);
    const designData = await designRes.json();
    assert.equal(designData.ok, true);
    assert.equal(designData.verification.ok, true);
    assert.equal(designData.design.mount, "navigator.ai.embedder");

    const postDiag = await fetch(`${origin}/api/diagnostics`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            source: "ReportingObserver",
            category: "deprecation",
            code: "DeprecatedFeature",
            message: "SharedArrayBuffer warning in test",
          },
        ],
      }),
    });
    assert.equal(postDiag.status, 200);

    const getDiag = await fetch(`${origin}/api/diagnostics`);
    assert.equal(getDiag.status, 200);
    const diagBody = await getDiag.json();
    assert.equal(diagBody.ok, true);
    assert.equal(diagBody.summary.total, 1);
    const diagId = diagBody.events[0].id;

    const healRes = await fetch(`${origin}/api/diagnostics/heal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diagnosticId: diagId, actionKind: "advise-fix" }),
    });
    assert.equal(healRes.status, 200);
    const healData = await healRes.json();
    assert.equal(healData.ok, true);
    assert.ok(Array.isArray(healData.suggestedFixes) && healData.suggestedFixes.length > 0);

    const delRes = await fetch(`${origin}/api/diagnostics`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
  } finally {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("telemetry-observer, hf-api-studio, and workbench UI files contain zero HTML sinks and valid JS syntax", () => {
  for (const fname of ["telemetry-observer.js", "workbench.js", "ide-runtime.js", "hf-api-studio.html", "os-capabilities.html", "idl-studio.html", "window-api.html"]) {
    const content = fs.readFileSync(path.join(DEMOS_DIR, fname), "utf8");
    assert.equal(FORBIDDEN_DOM_SINK_RE.test(content), false, `${fname} must contain zero forbidden DOM sinks`);
  }
  const hfHtml = fs.readFileSync(path.join(DEMOS_DIR, "hf-api-studio.html"), "utf8");
  assert.match(hfHtml, /id="hf-workspace-anchor"/);
  assert.match(hfHtml, /id="hf-build-progress"/);
  assert.match(hfHtml, /id="hf-preview-overlay"/);
  assert.match(hfHtml, /scrollIntoView/);

  const ideRuntime = fs.readFileSync(path.join(DEMOS_DIR, "ide-runtime.js"), "utf8");
  assert.match(ideRuntime, /preferParentWinProp/);
  assert.match(ideRuntime, /preferParentNavProp/);

  const modMatch = /<script type="module">([\s\S]*?)<\/script>/i.exec(hfHtml);
  assert.ok(modMatch && modMatch[1], "hf-api-studio.html must contain module script");
  assertValidJs(modMatch[1], "hf-api-studio.html inline module");
});
