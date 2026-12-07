import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createActivityBus } from "../src/activity-bus.js";
import { startDemoServer } from "../src/demo-server.js";
import { getSavedIdlSpec } from "../src/idl-studio.js";
import { TransportRouter } from "../src/transports/index.js";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function createMockRuntimeConfig() {
  const state = { provider: "mock", model: undefined, googleApi: undefined, mock: true, useCache: true };
  return {
    get: () => ({ ...state }),
    update: (patch) => Object.assign(state, patch),
  };
}

test("GET/POST /api/permissions supports live pending consent resolution, auto-grant, grant, and revoke across all 18 transports", async (t) => {
  const cacheDir = makeTempDir("labs-perm-cache-");
  const savedIdlDir = makeTempDir("labs-perm-idl-");
  const tracesDir = makeTempDir("labs-perm-traces-");
  const activityBus = createActivityBus();
  const seenKinds = [];
  activityBus.subscribe((evt) => {
    if (evt.type === "transport:event") seenKinds.push(evt.kind);
  });

  let signalAborted = false;
  const router = new TransportRouter({
    autoConsent: false,
    tracesDir,
    onActivity: (evt) => activityBus.recordTransportEvent(evt),
    confirmConsent: ({ signal }) =>
      new Promise((resolve) => {
        signal?.addEventListener(
          "abort",
          () => {
            signalAborted = true;
            resolve(false);
          },
          { once: true },
        );
      }),
  });

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    tracesDir,
    port: 0,
    diagnosticsLogPath: null,
    router,
    activityBus,
    runtimeConfig: createMockRuntimeConfig(),
  });
  router.allowedOrigins = new Set([origin]);

  t.after(async () => {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
    rmDirSafe(tracesDir);
  });

  // 1. Initial permissions snapshot lists all 18 registered transports
  const snap1Res = await fetch(`${origin}/api/permissions`);
  assert.equal(snap1Res.status, 200);
  assert.equal(snap1Res.headers.get("cache-control"), "no-store");
  const snap1 = await snap1Res.json();
  assert.equal(snap1.ok, true);
  assert.equal(snap1.autoConsent, false);
  assert.equal(snap1.transports.length, 18);
  for (const name of [
    "ble-gatt",
    "macos-haptics",
    "macos-thermal",
    "macos-ambient-light",
    "os-accelerator",
    "os-presence",
    "os-mdns",
    "os-app-intents",
    "os-display-geometry",
    "os-audio-state",
    "os-biometrics-attest",
    "os-desktop-shell",
    "os-local-ai-vision",
    "os-file-workspace",
    "os-continuity-network",
    "os-security-devices",
    "win-shell-npu",
    "linux-portal-pipewire",
  ]) {
    assert.ok(snap1.transports.some((tr) => tr.name === name), `Missing transport ${name}`);
  }

  // 2. Trigger a pending consent prompt and resolve it via POST /api/permissions
  const callPromise = router.call(origin, "macos-thermal", "readSnapshot", {});
  await new Promise((r) => setTimeout(r, 20));

  const pendingRes = await fetch(`${origin}/api/permissions`);
  const pendingBody = await pendingRes.json();
  assert.equal(pendingBody.pending.length, 1);
  assert.equal(pendingBody.pending[0].transport, "macos-thermal");

  const approveRes = await fetch(`${origin}/api/permissions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "resolve-consent", origin, transport: "macos-thermal", allowed: true }),
  });
  assert.equal(approveRes.status, 200);
  const approveBody = await approveRes.json();
  assert.equal(approveBody.ok, true);
  assert.equal(approveBody.resolved, true);

  const thermalSnap = await callPromise;
  assert.ok(thermalSnap.thermalState);
  assert.equal(signalAborted, true);

  // 3. Revoke blocks subsequent calls and emits consent-revoked
  const revokeRes = await fetch(`${origin}/api/permissions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "revoke", origin, transport: "macos-thermal" }),
  });
  assert.equal(revokeRes.status, 200);
  await assert.rejects(
    () => router.call(origin, "macos-thermal", "readSnapshot", {}),
    (err) => err.code === "ConsentRevoked",
  );
  assert.ok(seenKinds.includes("consent-revoked"));

  // 4. Explicit grant restores access cleanly
  const grantRes = await fetch(`${origin}/api/permissions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "grant", origin, transport: "macos-thermal" }),
  });
  assert.equal(grantRes.status, 200);
  const restoredSnap = await router.call(origin, "macos-thermal", "readSnapshot", {});
  assert.ok(restoredSnap.thermalState);

  // 5. set-auto-grant resolves pending prompts and enables auto-consent
  const pendingAccCall = router.call(origin, "os-accelerator", "readBudget", {});
  await new Promise((r) => setTimeout(r, 20));
  const autoRes = await fetch(`${origin}/api/permissions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "set-auto-grant", enabled: true }),
  });
  assert.equal(autoRes.status, 200);
  const autoBody = await autoRes.json();
  assert.equal(autoBody.autoConsent, true);
  const accBudget = await pendingAccCall;
  assert.equal(accBudget.quantized, true);
  assert.ok(seenKinds.includes("auto-consent-changed"));

  // New transport call auto-grants without prompting
  const presenceSnap = await router.call(origin, "os-presence", "readState", {});
  assert.equal(presenceSnap.quantized, true);
  assert.ok(seenKinds.includes("consent-auto-granted"));
});

test("GET/POST /api/transport-sim controls fault presets, trace record/replay/delete, and telemetry", async (t) => {
  const cacheDir = makeTempDir("labs-sim-cache-");
  const savedIdlDir = makeTempDir("labs-sim-idl-");
  const tracesDir = makeTempDir("labs-sim-traces-");
  const router = new TransportRouter({ autoConsent: true, tracesDir });

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    tracesDir,
    port: 0,
    diagnosticsLogPath: null,
    router,
    runtimeConfig: createMockRuntimeConfig(),
  });
  router.allowedOrigins = new Set([origin]);

  t.after(async () => {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
    rmDirSafe(tracesDir);
  });

  const statusRes = await fetch(`${origin}/api/transport-sim`);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get("cache-control"), "no-store");
  const status1 = await statusRes.json();
  assert.equal(status1.ok, true);
  assert.ok(status1.presets.includes("thermal-ramp"));

  // Enable thermal-ramp fault preset
  const faultRes = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "set-faults", preset: "thermal-ramp" }),
  });
  assert.equal(faultRes.status, 200);
  const faultBody = await faultRes.json();
  assert.equal(faultBody.faults.preset, "thermal-ramp");

  // Record a trace while calling thermal transport
  const recStart = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "start-record", slug: "http-thermal-trace" }),
  });
  assert.equal(recStart.status, 200);

  const s1 = await router.call(origin, "macos-thermal", "readSnapshot", {});
  const s2 = await router.call(origin, "macos-thermal", "readSnapshot", {});
  assert.equal(s1.thermalState, "nominal");
  assert.equal(s2.thermalState, "fair");

  const recStop = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "stop-record" }),
  });
  assert.equal(recStop.status, 200);
  const recStopBody = await recStop.json();
  assert.equal(recStopBody.trace.slug, "http-thermal-trace");
  assert.ok(recStopBody.traces.some((tr) => tr.slug === "http-thermal-trace"));

  // Clear faults, replay trace, stop replay, delete trace, reset telemetry
  const clearRes = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "clear-faults" }),
  });
  assert.equal(clearRes.status, 200);

  const repStart = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "start-replay", slug: "http-thermal-trace", speed: 2, loop: false }),
  });
  assert.equal(repStart.status, 200);
  const repSnap = await router.call(origin, "macos-thermal", "readSnapshot", {});
  assert.equal(repSnap.thermalState, "nominal");

  const repStop = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "stop-replay" }),
  });
  assert.equal(repStop.status, 200);

  const delRes = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "delete-trace", slug: "http-thermal-trace" }),
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deleted, true);

  const resetTel = await fetch(`${origin}/api/transport-sim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "reset-telemetry" }),
  });
  assert.equal(resetTel.status, 200);
  const resetBody = await resetTel.json();
  assert.equal(resetBody.telemetry.totals.totalCalls, 0);
});

test("Spec Labs HTTP endpoints: interop, bakeoff, audit, crystallize, graduate, worker-check, custom-element, and origin-trial", async (t) => {
  const cacheDir = makeTempDir("labs-api-cache-");
  const savedIdlDir = makeTempDir("labs-api-idl-");
  const tracesDir = makeTempDir("labs-api-traces-");
  const router = new TransportRouter({ autoConsent: true, tracesDir });

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    tracesDir,
    port: 0,
    diagnosticsLogPath: null,
    router,
    runtimeConfig: createMockRuntimeConfig(),
  });
  router.allowedOrigins = new Set([origin]);

  t.after(async () => {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
    rmDirSafe(tracesDir);
  });

  // 1. POST /api/idl-interop
  const interopRes = await fetch(`${origin}/api/idl-interop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "power-guard" }),
  });
  assert.equal(interopRes.status, 200);
  const interop = await interopRes.json();
  assert.equal(interop.ok, true);
  assert.ok(interop.summary && interop.summary.totalTests >= 1);
  assert.ok(interop.engineA && interop.engineB);
  assert.ok(Array.isArray(interop.divergences));
  assert.ok(typeof interop.wptJs === "string" && interop.wptJs.length > 20);

  // 2. GET /api/idl-bakeoff/presets & POST /api/idl-bakeoff
  const presetsRes = await fetch(`${origin}/api/idl-bakeoff/presets`);
  assert.equal(presetsRes.status, 200);
  const presets = await presetsRes.json();
  assert.equal(presets.ok, true);
  assert.ok(presets.presets.length >= 2);

  const bakeoffRes = await fetch(`${origin}/api/idl-bakeoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ presetId: presets.presets[0].id }),
  });
  assert.equal(bakeoffRes.status, 200);
  const bakeoff = await bakeoffRes.json();
  assert.equal(bakeoff.ok, true);
  assert.ok(bakeoff.variantA && bakeoff.variantB && bakeoff.comparison);

  // 3. POST /api/idl-audit
  const auditRes = await fetch(`${origin}/api/idl-audit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "power-guard" }),
  });
  assert.equal(auditRes.status, 200);
  const audit = await auditRes.json();
  assert.equal(audit.ok, true);
  assert.equal(audit.matrixResults.length, 5);
  assert.ok(typeof audit.riskScore === "number");
  assert.ok(Array.isArray(audit.suggestedWebIdlHints));

  // 4. POST /api/idl-crystallize (with save: true)
  const crystRes = await fetch(`${origin}/api/idl-crystallize`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: "crystallized-thermal",
      save: true,
      discoveredCalls: [
        {
          path: "system.getThermalSummary",
          argShapes: [],
          transports: ["macos-thermal"],
          callerContext: "const s = await window.api.system.getThermalSummary();",
        },
      ],
    }),
  });
  assert.equal(crystRes.status, 200);
  const cryst = await crystRes.json();
  assert.equal(cryst.ok, true);
  assert.equal(cryst.slug, "crystallized-thermal");
  assert.ok(cryst.idl.includes("interface"));
  assert.ok(cryst.savedSpec && getSavedIdlSpec("crystallized-thermal", savedIdlDir));

  // 5. POST /api/idl-graduate
  const gradRes = await fetch(`${origin}/api/idl-graduate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "power-guard" }),
  });
  assert.equal(gradRes.status, 200);
  const grad = await gradRes.json();
  assert.equal(grad.ok, true);
  assert.equal(grad.files.length, 8);
  assert.ok(grad.files.some((f) => f.target === "blink"));
  assert.ok(grad.files.some((f) => f.target === "wpt"));
  assert.ok(grad.files.some((f) => f.target === "ladybird"));
  assert.ok(grad.files.some((f) => f.target === "tinybrowser"));

  // 6. POST /api/surface-worker-check
  const workerRes = await fetch(`${origin}/api/surface-worker-check`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "focus-timer" }),
  });
  assert.equal(workerRes.status, 200);
  const workerCheck = await workerRes.json();
  assert.equal(workerCheck.ok, true);
  assert.equal(typeof workerCheck.workerCompatible, "boolean");
  assert.ok(typeof workerCheck.bridgeSnippet === "string" && workerCheck.bridgeSnippet.length > 10);

  // 7. POST /api/surface-element (+ invalid tagName 400)
  const elemRes = await fetch(`${origin}/api/surface-element`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tagName: "x-power-badge",
      attributes: ["level", "label"],
      specText: "Render thermal badge in Shadow DOM.",
      transport: "pure-js",
    }),
  });
  assert.equal(elemRes.status, 200);
  const elem = await elemRes.json();
  assert.equal(elem.ok, true);
  assert.equal(elem.tagName, "x-power-badge");
  assert.equal(elem.verification.ok, true);

  const badElemRes = await fetch(`${origin}/api/surface-element`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tagName: "div" }),
  });
  assert.equal(badElemRes.status, 400);

  // 8. GET/POST /api/origin-trial (valid origin + unsafe origin 400)
  const otGet1 = await fetch(`${origin}/api/origin-trial`);
  assert.equal(otGet1.status, 200);
  const otBody1 = await otGet1.json();
  assert.equal(otBody1.ok, true);
  assert.equal(otBody1.config.targetOrigin, null);

  const otBad1 = await fetch(`${origin}/api/origin-trial`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetOrigin: "http://evil.example.com" }),
  });
  assert.equal(otBad1.status, 400);

  const otBad2 = await fetch(`${origin}/api/origin-trial`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetOrigin: "javascript:alert(1)" }),
  });
  assert.equal(otBad2.status, 400);

  const otSet = await fetch(`${origin}/api/origin-trial`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      targetOrigin: "https://example.com/app",
      headerRules: [{ name: "Permissions-Policy", directive: "thermal", action: "allow" }],
      overrideSnippet: "window.__otProbe = true;",
    }),
  });
  assert.equal(otSet.status, 200);
  const otSetBody = await otSet.json();
  assert.equal(otSetBody.ok, true);
  assert.equal(otSetBody.config.targetOrigin, "https://example.com");
  assert.equal(otSetBody.bundlePreview.targetOrigin, "https://example.com");
  assert.ok(router.allowedOrigins.has("https://example.com"));
});

test("DevRel packets CRUD, friction SSE emission, DX check + review rehearsal, and 4 real-world app pages", async (t) => {
  const cacheDir = makeTempDir("labs-devrel-cache-");
  const savedIdlDir = makeTempDir("labs-devrel-idl-");
  const tracesDir = makeTempDir("labs-devrel-traces-");
  const devrelPacketsDir = makeTempDir("labs-devrel-packets-");
  const activityBus = createActivityBus();
  const frictionEvents = [];
  activityBus.subscribe((evt) => {
    if (evt.type === "devrel:friction") frictionEvents.push(evt);
  });

  const router = new TransportRouter({ autoConsent: true, tracesDir });
  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    tracesDir,
    devrelPacketsDir,
    port: 0,
    diagnosticsLogPath: null,
    router,
    activityBus,
    runtimeConfig: createMockRuntimeConfig(),
  });
  router.allowedOrigins = new Set([origin]);

  t.after(async () => {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
    rmDirSafe(tracesDir);
    rmDirSafe(devrelPacketsDir);
  });

  // 1. Initial GET /api/devrel-packets is empty
  const list1Res = await fetch(`${origin}/api/devrel-packets`);
  assert.equal(list1Res.status, 200);
  assert.equal(list1Res.headers.get("cache-control"), "no-store");
  const list1 = await list1Res.json();
  assert.equal(list1.ok, true);
  assert.deepEqual(list1.packets, []);

  // 2. Missing packet -> 404; invalid/traversal slug -> 400
  const missRes = await fetch(`${origin}/api/devrel-packets/power-guard`);
  assert.equal(missRes.status, 404);
  const badSlugRes = await fetch(`${origin}/api/devrel-packets/..%2Fescape`);
  assert.equal(badSlugRes.status, 400);

  // 3. POST /api/devrel-packets creates & persists a packet
  const createRes = await fetch(`${origin}/api/devrel-packets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: "power-guard",
      feature: {
        slug: "power-guard",
        name: "Power & Thermal Guard",
        mount: "navigator.powerGuard",
        stage: "02-prototype",
      },
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.packet.slug, "power-guard");

  // 4. POST /api/devrel-packets/:slug/friction records friction, enforces denominators, emits SSE event
  const fricRes = await fetch(`${origin}/api/devrel-packets/power-guard/friction`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sourceClass: "discovered-during-run",
      step: "cross-api-user-activation",
      summary: "Haptics call from thermal callback rejected with UserActivationRequired.",
      testResult: "fail",
      ownerLayer: "spec",
    }),
  });
  assert.equal(fricRes.status, 200);
  const fricBody = await fricRes.json();
  assert.equal(fricBody.ok, true);
  assert.equal(fricBody.item.id, "FRIC-001");
  assert.equal(fricBody.denominators.inventoryTested, 1);
  assert.equal(fricBody.denominators.fail, 1);
  assert.equal(fricBody.denominators.resolved, 0);
  assert.equal(frictionEvents.length, 1);
  assert.equal(frictionEvents[0].slug, "power-guard");

  // Hypothesis stays strictly outside inventoryTested / resolved denominators
  const hypRes = await fetch(`${origin}/api/devrel-packets/power-guard/friction`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sourceClass: "hypothesis/question",
      summary: "Does background throttling pause watch() on battery?",
    }),
  });
  assert.equal(hypRes.status, 200);
  const hypBody = await hypRes.json();
  assert.equal(hypBody.denominators.hypothesesCount, 1);
  assert.equal(hypBody.denominators.inventoryTested, 1);

  // GET /api/devrel-packets/:slug returns persisted packet + denominators
  const getRes = await fetch(`${origin}/api/devrel-packets/power-guard`);
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.ok, true);
  assert.equal(getBody.packet.friction.length, 2);

  // 5. POST /api/devrel-dx-check runs 9-step DX check + review rehearsal + merges into saved packet
  const dxRes = await fetch(`${origin}/api/devrel-dx-check`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "power-guard" }),
  });
  assert.equal(dxRes.status, 200);
  const dxBody = await dxRes.json();
  assert.equal(dxBody.ok, true);
  assert.equal(dxBody.dxResult.checks.length, 9);
  assert.equal(dxBody.rehearsal.status, "pre-review-hypothesis");
  assert.equal(dxBody.rehearsal.isFormalApproval, false);
  assert.ok(dxBody.packet && dxBody.packet.slug === "power-guard");
  assert.ok(dxBody.packet.history.some((h) => h.kind === "dx-check"));

  // 6. All 4 real-world multi-API app testbed pages + primitive-lab.html serve at HTTP 200
  for (const page of [
    "/app-workout.html",
    "/app-reader.html",
    "/app-ai-studio.html",
    "/app-desk-control.html",
    "/primitive-lab.html",
  ]) {
    const res = await fetch(`${origin}${page}`);
    assert.equal(res.status, 200, `Expected 200 OK for ${page}`);
    assert.match(res.headers.get("content-type") || "", /text\/html/i);
  }

  // 7. GET /api/surface-css-presets & POST /api/surface-css-primitive (valid + rejection)
  const cssPresetsRes = await fetch(`${origin}/api/surface-css-presets`);
  assert.equal(cssPresetsRes.status, 200);
  assert.equal(cssPresetsRes.headers.get("cache-control"), "no-store");
  const cssPresetsBody = await cssPresetsRes.json();
  assert.equal(cssPresetsBody.ok, true);
  assert.equal(cssPresetsBody.presets.length, 5);

  const cssSynthRes = await fetch(`${origin}/api/surface-css-primitive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      presetId: "dom-lens",
      tagName: "dom-lens-test",
      cssProperties: [{ name: "--lens-zoom", syntax: "<number>", initialValue: "1.6", inherits: true }],
    }),
  });
  assert.equal(cssSynthRes.status, 200);
  const cssSynth = await cssSynthRes.json();
  assert.equal(cssSynth.ok, true);
  assert.equal(cssSynth.presetId, "dom-lens");
  assert.equal(cssSynth.mode, "html-in-canvas");
  assert.equal(cssSynth.tagName, "dom-lens-test");
  assert.equal(cssSynth.previewHtmlFree, true);
  assert.equal(cssSynth.verification.ok, true);

  const cssPaintRes = await fetch(`${origin}/api/surface-css-primitive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ presetId: "paint-worklet-bevel" }),
  });
  assert.equal(cssPaintRes.status, 200);
  const cssPaint = await cssPaintRes.json();
  assert.equal(cssPaint.ok, true);
  assert.equal(cssPaint.mode, "paint-worklet");
  assert.equal(cssPaint.verification.ok, true);

  const badCssTagRes = await fetch(`${origin}/api/surface-css-primitive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ presetId: "canvas-slot", tagName: "script" }),
  });
  assert.equal(badCssTagRes.status, 400);

  const badCssPropRes = await fetch(`${origin}/api/surface-css-primitive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      presetId: "canvas-slot",
      cssProperties: [{ name: "color", syntax: "*", initialValue: "red; } body { display: none" }],
    }),
  });
  assert.equal(badCssPropRes.status, 400);
});

test("GET /api/transports and POST /api/transport-call expose all 18 schemas and preserve consent & boundary error codes", async (t) => {
  const cacheDir = makeTempDir("labs-tcall-cache-");
  const savedIdlDir = makeTempDir("labs-tcall-idl-");
  const tracesDir = makeTempDir("labs-tcall-traces-");
  let allowConsent = true;
  const router = new TransportRouter({
    autoConsent: false,
    tracesDir,
    confirmConsent: async () => allowConsent,
  });

  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    tracesDir,
    port: 0,
    diagnosticsLogPath: null,
    router,
    runtimeConfig: createMockRuntimeConfig(),
  });
  router.allowedOrigins = new Set([origin]);

  t.after(async () => {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
    rmDirSafe(tracesDir);
  });

  // 1. GET /api/transports returns all 18 schemas with cache-control: no-store
  const listRes = await fetch(`${origin}/api/transports`);
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get("cache-control"), "no-store");
  const listBody = await listRes.json();
  assert.equal(listBody.ok, true);
  assert.equal(listBody.count, 18);
  assert.equal(listBody.transports.length, 18);
  assert.ok(listBody.transports.every((tr) => typeof tr.name === "string" && typeof tr.schemaText === "string"));

  // 2. Invalid request -> 400
  const badReq = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transport: "", method: "readBudget" }),
  });
  assert.equal(badReq.status, 400);

  // 3. ConsentDenied -> 403 preserving code
  allowConsent = false;
  const deniedRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transport: "os-accelerator", method: "readBudget", params: {} }),
  });
  assert.equal(deniedRes.status, 403);
  const deniedBody = await deniedRes.json();
  assert.equal(deniedBody.ok, false);
  assert.equal(deniedBody.code, "ConsentDenied");

  // 4. OriginNotAllowed -> 403 preserving code
  allowConsent = true;
  const evilOriginRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ transport: "os-accelerator", method: "readBudget", params: {} }),
  });
  assert.equal(evilOriginRes.status, 403);
  const evilBody = await evilOriginRes.json();
  assert.equal(evilBody.ok, false);
  assert.equal(evilBody.code, "OriginNotAllowed");

  // 5. Valid call succeeds with 200 and durationMs
  const okRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transport: "os-accelerator", method: "readBudget", params: {} }),
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.transport, "os-accelerator");
  assert.equal(okBody.method, "readBudget");
  assert.equal(okBody.result.quantized, true);
  assert.equal(typeof okBody.durationMs, "number");

  // 6. ReservedHotkeyError preserved with 400
  const hotkeyRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      transport: "os-desktop-shell",
      method: "registerGlobalHotkey",
      params: { id: "bad-key", accelerator: "Cmd+Q" },
    }),
  });
  assert.equal(hotkeyRes.status, 400);
  const hotkeyBody = await hotkeyRes.json();
  assert.equal(hotkeyBody.ok, false);
  assert.equal(hotkeyBody.code, "ReservedHotkeyError");

  // 7. OperationRefused preserved with 400
  const secRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      transport: "os-security-devices",
      method: "requestSafeOperation",
      params: { deviceId: "fido2-usb-01", operation: "flashFirmware", userActivation: true },
    }),
  });
  assert.equal(secRes.status, 400);
  const secBody = await secRes.json();
  assert.equal(secBody.ok, false);
  assert.equal(secBody.code, "OperationRefused");
});

test("Wave 7B HTTP integration: /about.html, /api/host-transports/* lifecycle, and /api/ide-* builder lifecycle", async (t) => {
  const cacheDir = makeTempDir("labs-w7-cache-");
  const savedIdlDir = makeTempDir("labs-w7-idl-");
  const tracesDir = makeTempDir("labs-w7-traces-");
  const runtimeTransportsDir = makeTempDir("labs-w7-runtime-tr-");
  const ideDemosDir = makeTempDir("labs-w7-ide-");

  const router = new TransportRouter({ autoConsent: true, tracesDir });
  const { server, origin } = await startDemoServer({
    cacheDir,
    savedIdlDir,
    tracesDir,
    runtimeTransportsDir,
    ideDemosDir,
    allowHostSynthesis: false,
    port: 0,
    diagnosticsLogPath: null,
    router,
    runtimeConfig: createMockRuntimeConfig(),
  });
  router.allowedOrigins = new Set([origin]);

  t.after(async () => {
    router.closeAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmDirSafe(cacheDir);
    rmDirSafe(savedIdlDir);
    rmDirSafe(tracesDir);
    rmDirSafe(runtimeTransportsDir);
    rmDirSafe(ideDemosDir);
  });

  // 1. GET /about.html returns 200 OK
  const aboutRes = await fetch(`${origin}/about.html`);
  assert.equal(aboutRes.status, 200);
  assert.match(aboutRes.headers.get("content-type") || "", /text\/html/i);

  // 2. GET /api/host-transports lists 4 templates and empty installed/drafts
  const htList1Res = await fetch(`${origin}/api/host-transports`);
  assert.equal(htList1Res.status, 200);
  assert.equal(htList1Res.headers.get("cache-control"), "no-store");
  const htList1 = await htList1Res.json();
  assert.equal(htList1.ok, true);
  assert.equal(htList1.allowHostSynthesis, false);
  assert.equal(htList1.templates.length, 4);
  assert.deepEqual(htList1.installed, []);
  assert.deepEqual(htList1.drafts, []);

  // 3. POST /api/host-transports/draft for host-dns-lookup + custom host transport
  const dnsDraftRes = await fetch(`${origin}/api/host-transports/draft`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ templateId: "host-dns-lookup" }),
  });
  assert.equal(dnsDraftRes.status, 200);
  const dnsDraft = await dnsDraftRes.json();
  assert.equal(dnsDraft.ok, true);
  assert.equal(dnsDraft.manifest.name, "host-dns-lookup");
  assert.equal(dnsDraft.manifest.approved, false);
  assert.equal(dnsDraft.audit.ok, true);
  assert.equal(dnsDraft.verification.ok, true);

  const customDraftRes = await fetch(`${origin}/api/host-transports/draft`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "host-custom-ping",
      description: "Read-only custom host status ping",
    }),
  });
  assert.equal(customDraftRes.status, 200);
  const customDraft = await customDraftRes.json();
  assert.equal(customDraft.ok, true);
  assert.equal(customDraft.manifest.name, "host-custom-ping");

  // 4. POST /api/host-transports/install without userApproved when allowHostSynthesis=false -> 403
  const blockedInstallRes = await fetch(`${origin}/api/host-transports/install`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "host-dns-lookup" }),
  });
  assert.equal(blockedInstallRes.status, 403);
  const blockedInstall = await blockedInstallRes.json();
  assert.equal(blockedInstall.code, "HostSynthesisDisabled");

  // Install with explicit userApproved: true -> hot-mounts into router (19 transports)
  const installRes = await fetch(`${origin}/api/host-transports/install`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "host-dns-lookup", userApproved: true }),
  });
  assert.equal(installRes.status, 200);
  const installed = await installRes.json();
  assert.equal(installed.ok, true);
  assert.equal(installed.name, "host-dns-lookup");
  assert.equal(installed.transportSchema.runtimeSynthesized, true);
  assert.equal(installed.totalTransports, 19);

  // Also install host-custom-ping and call it live over POST /api/transport-call (deterministic offline)
  const installCustomRes = await fetch(`${origin}/api/host-transports/install`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "host-custom-ping", userApproved: true }),
  });
  assert.equal(installCustomRes.status, 200);

  const liveMethod = customDraft.manifest.methods[0];
  const liveCallRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transport: "host-custom-ping", method: liveMethod, params: {} }),
  });
  assert.equal(liveCallRes.status, 200);
  const liveCall = await liveCallRes.json();
  assert.equal(liveCall.ok, true);
  assert.equal(liveCall.transport, "host-custom-ping");

  // Calling host-dns-lookup with invalid hostname cleanly returns InvalidHostname error code (offline, no network)
  const dnsInvalidRes = await fetch(`${origin}/api/transport-call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transport: "host-dns-lookup", method: "lookup", params: { hostname: "127.0.0.1" } }),
  });
  assert.equal(dnsInvalidRes.status, 400);
  const dnsInvalid = await dnsInvalidRes.json();
  assert.equal(dnsInvalid.code, "InvalidHostname");

  // 5. GET /api/host-transports/:name/export returns standalone ES module
  const expRes = await fetch(`${origin}/api/host-transports/host-dns-lookup/export`);
  assert.equal(expRes.status, 200);
  const expBody = await expRes.json();
  assert.equal(expBody.ok, true);
  assert.equal(expBody.filename, "src/transports/host-dns-lookup.js");
  assert.match(expBody.code, /export /);

  // 6. DELETE /api/host-transports/:name unregisters and deletes cleanly (and built-ins remain protected)
  const delBuiltinRes = await fetch(`${origin}/api/host-transports/macos-thermal`, { method: "DELETE" });
  assert.equal(delBuiltinRes.status, 400);
  const delBuiltin = await delBuiltinRes.json();
  assert.equal(delBuiltin.code, "BuiltInTransportProtected");

  const delDnsRes = await fetch(`${origin}/api/host-transports/host-dns-lookup`, { method: "DELETE" });
  assert.equal(delDnsRes.status, 200);
  const delDns = await delDnsRes.json();
  assert.equal(delDns.ok, true);
  assert.equal(delDns.unregistered, true);
  assert.equal(delDns.deleted, true);

  const delCustomRes = await fetch(`${origin}/api/host-transports/host-custom-ping`, { method: "DELETE" });
  assert.equal(delCustomRes.status, 200);
  const delCustom = await delCustomRes.json();
  assert.equal(delCustom.totalTransports, 18);

  // 7. Live App IDE Builder routes: GET /api/ide-demos -> POST /api/ide-generate -> POST /api/ide-demos -> POST /api/ide-export -> DELETE
  const ideList1Res = await fetch(`${origin}/api/ide-demos`);
  assert.equal(ideList1Res.status, 200);
  assert.equal(ideList1Res.headers.get("cache-control"), "no-store");
  const ideList1 = await ideList1Res.json();
  assert.equal(ideList1.ok, true);
  assert.equal(ideList1.starters.length, 5);
  assert.deepEqual(ideList1.saved, []);

  const genProxyRes = await fetch(`${origin}/api/ide-generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "Build a DNS domain lookup card for paul.kinlan.me",
      apiStyle: "proxy",
    }),
  });
  assert.equal(genProxyRes.status, 200);
  const genProxy = await genProxyRes.json();
  assert.equal(genProxy.ok, true);
  assert.equal(genProxy.demo.apiStyle, "proxy");

  const genSpecRes = await fetch(`${origin}/api/ide-generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "Build a thermal monitor card",
      apiStyle: "spec",
    }),
  });
  assert.equal(genSpecRes.status, 200);
  const genSpec = await genSpecRes.json();
  assert.equal(genSpec.ok, true);
  assert.equal(genSpec.demo.apiStyle, "spec");

  const saveDemoRes = await fetch(`${origin}/api/ide-demos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...genProxy.demo, id: "my-dns-card" }),
  });
  assert.equal(saveDemoRes.status, 200);
  const saveDemo = await saveDemoRes.json();
  assert.equal(saveDemo.ok, true);
  assert.equal(saveDemo.demo.id, "my-dns-card");
  assert.equal(saveDemo.saved.length, 1);

  const exportRes = await fetch(`${origin}/api/ide-export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(saveDemo.demo),
  });
  assert.equal(exportRes.status, 200);
  const exportBody = await exportRes.json();
  assert.equal(exportBody.ok, true);
  assert.equal(exportBody.filename, "my-dns-card.html");
  assert.match(exportBody.html, /<!doctype html>/i);

  const delDemoRes = await fetch(`${origin}/api/ide-demos/my-dns-card`, { method: "DELETE" });
  assert.equal(delDemoRes.status, 200);
  const delDemo = await delDemoRes.json();
  assert.deepEqual(delDemo, { ok: true, deleted: true });
});

