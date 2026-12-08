import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { PassThrough } from "node:stream";
import test from "node:test";
import { promisify } from "node:util";
import vm from "node:vm";

import { createActivityBus } from "../src/activity-bus.js";
import { planApiBindingMock } from "../src/api-discovery.js";
import { buildAllHelpers } from "../src/build-helpers.js";
import { clearCachedArtifacts, getCachedArtifact, listCachedArtifacts, putCachedArtifact } from "../src/cache.js";
import { attachCliReporter } from "../src/cli-reporter.js";
import { DEMOS_DIR, startDemoServer } from "../src/demo-server.js";
import { createModelInstance, MODEL_CATALOG, resolveProvider, synthesizeAndVerify, synthesizeMock } from "../src/llm-bridge.js";
import { discoverAndMaterializeApi, materializeLazySpec, processHtmlDocument } from "../src/pipeline.js";
import { buildWindowApiProxyScript } from "../src/proxy-shells.js";
import { extractCapabilitySpecs, extractSpecDigestFromHtml, injectSynthesizedShims, sha256Hex, verifySriIntegrity } from "../src/spec-parser.js";
import { assertHexUuid, bleGattTransport, buildSimulatedHeartRatePacket } from "../src/transports/ble-gatt.js";
import { TransportRouter } from "../src/transports/index.js";
import {
  createMacosAmbientLightTransport,
  macosAmbientLightTransport,
  parseIoregAmbient,
  quantizeBrightness,
  quantizeLux,
} from "../src/transports/macos-ambient-light.js";
import { createMacosHapticsTransport, HAPTICS_COOLDOWN_MS } from "../src/transports/macos-haptics.js";
import { createMacosThermalTransport, macosThermalTransport, parsePmsetBattery } from "../src/transports/macos-thermal.js";
import { verifyDiscoveredApi, verifySynthesizedShim } from "../src/verifier.js";

function makeTempCacheDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spec-runtime-test-"));
}

async function readDemoSpecFromDisk(resolvedUrl) {
  const u = new URL(resolvedUrl);
  const rel = u.pathname.replace(/^\/+/, "");
  return fs.readFileSync(path.join(DEMOS_DIR, rel), "utf8");
}

test("Swift native helpers compile cleanly on darwin", () => {
  const results = buildAllHelpers();
  assert.equal(Array.isArray(results), true);
  assert.equal(results.length, 6);
  if (process.platform === "darwin") {
    for (const r of results) {
      assert.equal(r.ok, true, `Helper ${r.name} failed: ${r.reason}`);
      assert.equal(fs.existsSync(r.path), true);
    }
  }
});

test("spec-parser extracts inline webidl, inline prose, and SRI-verified external specs", async () => {
  const hrHtml = fs.readFileSync(path.join(DEMOS_DIR, "heart-rate.html"), "utf8");
  const hrSpecs = await extractCapabilitySpecs(hrHtml, { baseUrl: "http://127.0.0.1/" });
  assert.equal(hrSpecs.length, 1);
  assert.equal(hrSpecs[0].sourceKind, "inline-script");
  assert.equal(hrSpecs[0].mount, "navigator.heartRate");
  assert.equal(hrSpecs[0].transport, "ble-gatt");
  assert.equal(hrSpecs[0].format, "webidl");

  const proseHtml = fs.readFileSync(path.join(DEMOS_DIR, "heart-rate-prose.html"), "utf8");
  const proseSpecs = await extractCapabilitySpecs(proseHtml, { baseUrl: "http://127.0.0.1/" });
  assert.equal(proseSpecs.length, 1);
  assert.equal(proseSpecs[0].format, "prose");
  assert.equal(proseSpecs[0].mount, "navigator.heartRate");

  const compareHtml = fs.readFileSync(path.join(DEMOS_DIR, "compare-formats.html"), "utf8");
  const compareSpecs = await extractCapabilitySpecs(compareHtml, { baseUrl: "http://127.0.0.1/" });
  assert.equal(compareSpecs.length, 0);

  const multiHtml = `<!doctype html><html><head>
    <script type="text/spec" data-mount="navigator.thermal" data-transport="macos-thermal" data-format="webidl">interface T {}</script>
    <script type="text/spec" data-mount="navigator.haptics" data-transport="macos-haptics" data-format="prose">Tactile feedback</script>
  </head><body></body></html>`;
  const multiSpecs = await extractCapabilitySpecs(multiHtml, { baseUrl: "http://127.0.0.1/" });
  assert.equal(multiSpecs.length, 2);
  assert.deepEqual(
    multiSpecs.map((s) => s.format),
    ["webidl", "prose"],
  );

  const ambientHtml = fs.readFileSync(path.join(DEMOS_DIR, "ambient-light.html"), "utf8");
  const ambientSpecs = await extractCapabilitySpecs(ambientHtml, {
    baseUrl: "http://127.0.0.1/",
    fetchSpec: readDemoSpecFromDisk,
  });
  assert.equal(ambientSpecs.length, 1);
  assert.equal(ambientSpecs[0].sourceKind, "external-link");
  assert.equal(ambientSpecs[0].mount, "navigator.ambientLight");
  assert.equal(ambientSpecs[0].transport, "macos-ambient-light");
  assert.ok(ambientSpecs[0].integrity.startsWith("sha384-"));

  // Tampered external spec content must fail SRI verification.
  await assert.rejects(
    () =>
      extractCapabilitySpecs(ambientHtml, {
        baseUrl: "http://127.0.0.1/",
        fetchSpec: async () => `${fs.readFileSync(path.join(DEMOS_DIR, "specs/ambient-light.spec"), "utf8")}\n// tampered`,
      }),
    /Subresource Integrity check failed/,
  );

  // Direct verifySriIntegrity check
  assert.throws(
    () => verifySriIntegrity("hello", "sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
    /Subresource Integrity check failed/,
  );
});

test("processHtmlDocument synthesizes, verifies, caches, and injects all 5 demo pages in mock mode", async () => {
  const cacheDir = makeTempCacheDir();
  const router = new TransportRouter({ autoConsent: true });
  const demoFiles = [
    "heart-rate.html",
    "heart-rate-prose.html",
    "haptics.html",
    "thermal.html",
    "ambient-light.html",
  ];

  try {
    for (const file of demoFiles) {
      const html = fs.readFileSync(path.join(DEMOS_DIR, file), "utf8");
      const first = await processHtmlDocument({
        html,
        url: `http://127.0.0.1/${file}`,
        fetchSpec: readDemoSpecFromDisk,
        router,
        llmOptions: { mock: true },
        cacheDir,
      });

      assert.equal(first.specs.length, 1, `${file} expected 1 spec`);
      assert.equal(first.artifacts.length, 1);
      assert.equal(first.artifacts[0].cached, false);
      assert.equal(first.artifacts[0].provider, "mock");
      assert.equal(first.artifacts[0].verification.ok, true, `${file} verifier failed: ${first.artifacts[0].verification.error}`);
      assert.match(first.html, /data-spec-mount=/);
      assert.match(first.html, /navigator\.__specProvenance\.push/);

      // Second pass must hit the disk artifact cache.
      const second = await processHtmlDocument({
        html,
        url: `http://127.0.0.1/${file}`,
        fetchSpec: readDemoSpecFromDisk,
        router,
        llmOptions: { mock: true },
        cacheDir,
      });
      assert.equal(second.artifacts[0].cached, true);
      assert.equal(second.artifacts[0].artifactKey, first.artifacts[0].artifactKey);
    }

    const listed = listCachedArtifacts(cacheDir);
    assert.ok(listed.length >= 4);
    assert.ok(getCachedArtifact(listed[0].artifactKey, cacheDir));
    const cleared = clearCachedArtifacts(cacheDir);
    assert.equal(cleared, listed.length);
  } finally {
    router.closeAll();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("cache rejects invalid keys safely", () => {
  const cacheDir = makeTempCacheDir();
  try {
    assert.throws(() => getCachedArtifact("../etc/passwd", cacheDir), /Invalid cache key/);
    assert.throws(() => putCachedArtifact("bad/key", { code: "1" }, cacheDir), /Invalid cache key/);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("ble-gatt transport validates UUIDs and emits valid 8-bit and 16-bit SIG 0x2A37 packets", async () => {
  assert.equal(assertHexUuid("0x180d"), "180D");
  assert.equal(assertHexUuid("2a37"), "2A37");
  assert.equal(assertHexUuid("0000180d-0000-1000-8000-00805f9b34fb"), "0000180D-0000-1000-8000-00805F9B34FB");
  assert.throws(() => assertHexUuid("not-a-uuid"), TypeError);

  const p8 = buildSimulatedHeartRatePacket(0);
  assert.equal(p8[0] & 0x01, 0); // uint8 format
  assert.equal(p8.length, 4);

  const p16 = buildSimulatedHeartRatePacket(6);
  assert.equal(p16[0] & 0x01, 1); // uint16 format
  assert.equal(p16.length, 5);

  const listed = await bleGattTransport.call("listDevices", { mode: "simulator" });
  assert.equal(listed.mode, "simulator");
  assert.ok(listed.devices.length >= 1);

  const packets = [];
  const stop = bleGattTransport.subscribe("subscribeCharacteristic", { serviceUuid: "180D", charUuid: "2A37", mode: "simulator" }, (pkt) => {
    packets.push(pkt);
  });
  await new Promise((r) => setTimeout(r, 80));
  stop();
  assert.ok(packets.some((p) => p.event === "reading" && Array.isArray(p.bytes)));
});

test("macos-haptics enforces userActivation, pattern allowlist, and cooldown rate limit", async () => {
  let fakeNow = 1000;
  let execCalls = 0;
  const haptics = createMacosHapticsTransport({
    execImpl: async () => {
      execCalls += 1;
      return { stdout: "", stderr: "" };
    },
    nowFn: () => fakeNow,
  });

  await assert.rejects(
    () => haptics.call("perform", { pattern: "generic", userActivation: false }, { origin: "http://127.0.0.1:8765" }),
    (err) => err.code === "UserActivationRequired",
  );
  await assert.rejects(
    () => haptics.call("perform", { pattern: "explode", userActivation: true }, { origin: "http://127.0.0.1:8765" }),
    TypeError,
  );

  const first = await haptics.call("perform", { pattern: "alignment", userActivation: true }, { origin: "http://127.0.0.1:8765" });
  assert.equal(first.ok, true);
  assert.equal(first.pattern, "alignment");
  if (process.platform === "darwin") {
    assert.equal(execCalls, 1);
  }

  fakeNow += HAPTICS_COOLDOWN_MS - 10;
  await assert.rejects(
    () => haptics.call("perform", { pattern: "generic", userActivation: true }, { origin: "http://127.0.0.1:8765" }),
    (err) => err.code === "RateLimited",
  );

  fakeNow += HAPTICS_COOLDOWN_MS;
  const second = await haptics.call("perform", { pattern: "levelChange", userActivation: true }, { origin: "http://127.0.0.1:8765" });
  assert.equal(second.ok, true);
  assert.equal(second.pattern, "levelChange");
});

test("macos-thermal parses pmset output and reads live darwin telemetry", async () => {
  const batt = parsePmsetBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t78%; discharging; 5:42 remaining present: true");
  assert.deepEqual(batt, { powerSource: "battery", batteryPercent: 78, charging: false, remaining: "5:42" });

  const ac = parsePmsetBattery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=123)\t92%; charging; 0:30 remaining present: true");
  assert.deepEqual(ac, { powerSource: "ac", batteryPercent: 92, charging: true, remaining: "0:30" });

  const snap = await macosThermalTransport.call("readSnapshot", {});
  assert.ok(["nominal", "fair", "serious", "critical"].includes(snap.thermalState));
  assert.equal(typeof snap.thermalLevel, "number");
  assert.equal(typeof snap.measuredAt, "number");
  if (process.platform === "darwin") {
    assert.ok(["ac", "battery", "unknown"].includes(snap.powerSource));
  }
});

test("macos-ambient-light quantizes lux into 5 coarse buckets and reads host ioreg safely", async () => {
  assert.deepEqual(quantizeLux(0), { luxBucket: 5, level: "dark" });
  assert.deepEqual(quantizeLux(40), { luxBucket: 30, level: "dim" });
  assert.deepEqual(quantizeLux(210), { luxBucket: 180, level: "indoor" });
  assert.deepEqual(quantizeLux(800), { luxBucket: 650, level: "bright" });
  assert.deepEqual(quantizeLux(5000), { luxBucket: 2500, level: "sunlight" });
  assert.equal(quantizeBrightness(0.74), 0.7);
  assert.equal(quantizeBrightness(1.4), 1);

  const parsed = parseIoregAmbient('"CurrentLux" = 420\n"IOMFBBrightnessLevel" = 4194304');
  assert.equal(parsed.luxBucket, 650);
  assert.equal(parsed.level, "bright");
  assert.equal(parsed.quantized, true);
  assert.equal(parsed.source, "ioreg-CurrentLux");

  const live = await macosAmbientLightTransport.call("readQuantized", {});
  assert.equal(live.quantized, true);
  assert.ok([5, 30, 180, 650, 2500].includes(live.luxBucket));
});

test("TransportRouter enforces origin allowlist, interactive consent, revocation, and audit logging", async () => {
  let promptCalls = 0;
  const router = new TransportRouter({
    allowedOrigins: ["http://127.0.0.1:9000"],
    autoConsent: false,
    confirmConsent: async () => {
      promptCalls += 1;
      return promptCalls === 2;
    },
  });

  // Unlisted origin blocked before consent.
  await assert.rejects(
    () => router.call("https://evil.example", "macos-thermal", "readSnapshot", {}),
    (err) => err.code === "OriginNotAllowed",
  );
  assert.equal(promptCalls, 0);

  // First consent refusal returns ConsentDenied.
  await assert.rejects(
    () => router.call("http://127.0.0.1:9000", "macos-thermal", "readSnapshot", {}),
    (err) => err.code === "ConsentDenied",
  );
  assert.equal(promptCalls, 1);

  // Second prompt approves and caches grant for the origin+transport pair.
  const okSnap = await router.call("http://127.0.0.1:9000", "macos-thermal", "readSnapshot", {});
  assert.ok(okSnap.thermalState);
  assert.equal(promptCalls, 2);

  await router.call("http://127.0.0.1:9000", "macos-thermal", "readSnapshot", {});
  assert.equal(promptCalls, 2); // Grant cached

  // Revocation blocks immediately.
  router.revoke("http://127.0.0.1:9000", "macos-thermal");
  await assert.rejects(
    () => router.call("http://127.0.0.1:9000", "macos-thermal", "readSnapshot", {}),
    (err) => err.code === "ConsentRevoked",
  );

  assert.ok(router.auditLog.length >= 4);
  assert.equal(router.auditLog[0].ok, false);
  router.closeAll();
});

const execFileAsync = promisify(execFile);

test("resolveProvider selects frontier 2026 defaults, aliases, prefixes, googleApi, and mock fallback", () => {
  assert.deepEqual(resolveProvider({}, {}), { provider: "mock", model: "deterministic-mock-v1", googleApi: null });
  assert.deepEqual(resolveProvider({ GEMINI_API_KEY: "k", OPENAI_API_KEY: "o" }, {}), {
    provider: "google",
    model: "gemini-4-hydrogen",
    googleApi: "interactions",
  });
  assert.deepEqual(resolveProvider({ ANTHROPIC_API_KEY: "a" }, {}), {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    googleApi: null,
  });
  assert.deepEqual(resolveProvider({ OPENAI_API_KEY: "o" }, {}), {
    provider: "openai",
    model: "gpt-6.1-sol",
    googleApi: null,
  });
  assert.deepEqual(resolveProvider({ GROQ_API_KEY: "g" }, {}), {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    googleApi: null,
  });
  assert.deepEqual(resolveProvider({ OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1" }, {}), {
    provider: "ollama",
    model: "qwen3-coder:latest",
    googleApi: null,
  });

  // Short model aliases infer provider and canonical model ID
  assert.deepEqual(resolveProvider({}, { model: "carbon" }), {
    provider: "google",
    model: "gemini-4-carbon",
    googleApi: "interactions",
  });
  assert.deepEqual(resolveProvider({}, { model: "opus" }), {
    provider: "anthropic",
    model: "claude-opus-5-5",
    googleApi: null,
  });
  assert.deepEqual(resolveProvider({}, { model: "astra" }), {
    provider: "openai",
    model: "gpt-6-astra",
    googleApi: null,
  });

  // Prefix inference & custom arbitrary model strings + generateContent override
  assert.deepEqual(resolveProvider({}, { model: "gemini-4-neon", googleApi: "generateContent" }), {
    provider: "google",
    model: "gemini-4-neon",
    googleApi: "generateContent",
  });
  assert.deepEqual(resolveProvider({}, { model: "claude-fable-5-2" }), {
    provider: "anthropic",
    model: "claude-fable-5-2",
    googleApi: null,
  });
  assert.deepEqual(resolveProvider({}, { provider: "google", model: "gemini-custom-preview" }), {
    provider: "google",
    model: "gemini-custom-preview",
    googleApi: "interactions",
  });

  assert.deepEqual(resolveProvider({ GEMINI_API_KEY: "k" }, { mock: true }), {
    provider: "mock",
    model: "deterministic-mock-v1",
    googleApi: null,
  });
});

test("createModelInstance builds AI SDK 7 / provider v4 models cleanly across all providers", () => {
  const fakeEnv = {
    GEMINI_API_KEY: "test-gemini",
    ANTHROPIC_API_KEY: "test-anthropic",
    OPENAI_API_KEY: "test-openai",
    GROQ_API_KEY: "test-groq",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
  };
  const googleInter = createModelInstance({ provider: "google", model: "gemini-4-hydrogen", googleApi: "interactions" }, fakeEnv);
  assert.equal(googleInter.modelId, "gemini-4-hydrogen");

  const googleGen = createModelInstance({ provider: "google", model: "gemini-3.5-flash-lite", googleApi: "generateContent" }, fakeEnv);
  assert.equal(googleGen.modelId, "gemini-3.5-flash-lite");

  assert.equal(createModelInstance({ provider: "anthropic", model: "claude-sonnet-5-5" }, fakeEnv).modelId, "claude-sonnet-5-5");
  assert.equal(createModelInstance({ provider: "openai", model: "gpt-6.1-sol" }, fakeEnv).modelId, "gpt-6.1-sol");
  assert.equal(createModelInstance({ provider: "groq", model: "openai/gpt-oss-120b" }, fakeEnv).modelId, "openai/gpt-oss-120b");
  assert.equal(createModelInstance({ provider: "ollama", model: "qwen3-coder:latest" }, fakeEnv).modelId, "qwen3-coder:latest");
  assert.ok(MODEL_CATALOG.google.models.some((m) => m.id === "gemini-4-hydrogen"));
});

test("verifier rejects broken shims and passes synthesizeAndVerify in mock mode", async () => {
  const spec = { mount: "navigator.thermal", transport: "macos-thermal", format: "webidl", text: "interface ThermalInfo {}" };
  const bad = await verifySynthesizedShim(spec, "navigator.thermal = {};");
  assert.equal(bad.ok, false);

  const mockCode = synthesizeMock(spec);
  const good = await verifySynthesizedShim(spec, mockCode);
  assert.equal(good.ok, true);

  const synth = await synthesizeAndVerify(spec, { router: new TransportRouter({ autoConsent: true }), llmOptions: { mock: true } });
  assert.equal(synth.verification.ok, true);
});

test("demo-server serves demo pages, external spec, /api/provenance, /api/config, and /api/demo-source", async () => {
  const cacheDir = makeTempCacheDir();
  const state = { provider: "mock", model: undefined, googleApi: undefined, mock: true, useCache: true };
  const runtimeConfig = {
    get: () => ({ ...state }),
    update: (patch) => Object.assign(state, patch),
  };
  const { server, origin } = await startDemoServer({
    cacheDir,
    port: 0,
    runtimeLog: [{ event: "test" }],
    runtimeConfig,
    diagnosticsLogPath: null,
  });
  try {
    const idx = await fetch(`${origin}/`);
    assert.equal(idx.status, 200);
    assert.match(await idx.text(), /Runtime Capability Synthesis/);

    const amb = await fetch(`${origin}/ambient-light.html`);
    assert.equal(amb.status, 200);

    const spec = await fetch(`${origin}/specs/ambient-light.spec`);
    assert.equal(spec.status, 200);
    assert.match(await spec.text(), /interface QuantizedAmbientLight/);

    const prov = await fetch(`${origin}/api/provenance`);
    assert.equal(prov.status, 200);
    const body = await prov.json();
    assert.equal(body.ok, true);
    assert.equal(body.recentEvents.length, 1);

    // /api/config GET & POST (never leaks secret env keys)
    const cfgRes = await fetch(`${origin}/api/config`);
    assert.equal(cfgRes.status, 200);
    const cfgBody = await cfgRes.json();
    assert.equal(cfgBody.ok, true);
    assert.equal(typeof cfgBody.envProviders.google, "boolean");
    assert.ok(cfgBody.catalog.google.defaultModel === "gemini-4-hydrogen");

    const updRes = await fetch(`${origin}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", model: "gemini-4-carbon", googleApi: "generateContent", useCache: false }),
    });
    assert.equal(updRes.status, 200);
    const updBody = await updRes.json();
    assert.equal(updBody.resolved.provider, "google");
    assert.equal(updBody.resolved.model, "gemini-4-carbon");
    assert.equal(updBody.resolved.googleApi, "generateContent");
    assert.equal(state.useCache, false);

    const badCfg = await fetch(`${origin}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "unknown-vendor" }),
    });
    assert.equal(badCfg.status, 400);

    // /api/demo-source extracts specs, linked .spec files, author scripts, and host transport schemas
    for (const p of ["/heart-rate.html", "/ambient-light.html", "/compute-pressure.html", "/window-api.html"]) {
      const srcRes = await fetch(`${origin}/api/demo-source?page=${encodeURIComponent(p)}`);
      assert.equal(srcRes.status, 200, `Expected 200 for /api/demo-source?page=${p}`);
      const srcBody = await srcRes.json();
      assert.equal(srcBody.ok, true);
      assert.ok(srcBody.rawHtml.length > 100);
      assert.ok(Array.isArray(srcBody.transportSchemas) && srcBody.transportSchemas.length >= 1);
      if (p === "/compute-pressure.html") {
        assert.match(srcBody.specDeclarations[0]?.content || "", /interface PressureObserver/);
      }
    }

    const travSrc = await fetch(`${origin}/api/demo-source?page=/../package.json`);
    assert.equal(travSrc.status, 404);

    const miss = await fetch(`${origin}/../package.json`);
    assert.equal(miss.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("cli --list-models exits cleanly and lists latest models and aliases", async () => {
  const { stdout } = await execFileAsync(process.execPath, ["src/cli.js", "--list-models"], {
    cwd: path.resolve(DEMOS_DIR, ".."),
  });
  assert.match(stdout, /gemini-4-hydrogen/);
  assert.match(stdout, /--model=hydrogen/);
  assert.match(stdout, /claude-sonnet-5-5/);
  assert.match(stdout, /gpt-6\.1-sol/);
});

test("sha256Hex and injectSynthesizedShims fallback insertion work without offset", () => {
  assert.equal(sha256Hex("abc").length, 64);
  const out = injectSynthesizedShims("<html><head></head><body></body></html>", [
    {
      artifactKey: "k1",
      spec: { mount: "navigator.test", specHash: "h1", insertAt: null },
      code: "navigator.test = 1;",
      provenance: { artifactKey: "k1" },
    },
  ]);
  assert.match(out, /navigator\.test = 1;[\s\S]*<\/head>/);
});

test("<link rel='spec'> parses as lazy-proxy without fetching during HTML pass and digests HTML specs", async () => {
  let fetchCalled = 0;
  const html = fs.readFileSync(path.join(DEMOS_DIR, "compute-pressure.html"), "utf8");
  const specs = await extractCapabilitySpecs(html, {
    baseUrl: "http://127.0.0.1/",
    fetchSpec: async () => {
      fetchCalled += 1;
      return "";
    },
  });
  assert.equal(specs.length, 1);
  assert.equal(fetchCalled, 0);
  assert.equal(specs[0].sourceKind, "external-spec-proxy");
  assert.equal(specs[0].mode, "lazy-proxy");
  assert.equal(specs[0].mount, "window.PressureObserver");
  assert.equal(specs[0].text, null);

  const sampleW3cHtml = `<!doctype html><html><head><title>Compute Pressure Level 1</title><script>ignored()</script></head><body><h1>Compute Pressure</h1><pre class="idl">interface PressureObserver { Promise<undefined> observe(DOMString source); };</pre><p>Coarse CPU thermal and load states for adaptive web applications.</p></body></html>`;
  const digest = extractSpecDigestFromHtml(sampleW3cHtml);
  assert.match(digest, /# Compute Pressure Level 1/);
  assert.match(digest, /interface PressureObserver/);
  assert.doesNotMatch(digest, /ignored\(\)/);

  const cacheDir = makeTempCacheDir();
  const router = new TransportRouter({ autoConsent: true });
  try {
    const res = await processHtmlDocument({
      html,
      url: "http://127.0.0.1/compute-pressure.html",
      fetchSpec: readDemoSpecFromDisk,
      router,
      llmOptions: { mock: true },
      cacheDir,
    });
    assert.equal(res.artifacts.length, 1);
    assert.equal(res.artifacts[0].materialized, false);
    assert.equal(res.artifacts[0].synthesisMs, 0);
    assert.match(res.html, /__LazySpecTarget/);
  } finally {
    router.closeAll();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("Lazy <link rel='spec'> Proxy materializes window.PressureObserver on first observe() and caches on disk", async () => {
  const cacheDir = makeTempCacheDir();
  const router = new TransportRouter({ allowedOrigins: ["http://127.0.0.1"], autoConsent: true });
  try {
    const html = fs.readFileSync(path.join(DEMOS_DIR, "compute-pressure.html"), "utf8");
    const docRes = await processHtmlDocument({
      html,
      url: "http://127.0.0.1/compute-pressure.html",
      router,
      llmOptions: { mock: true },
      cacheDir,
    });

    const scriptMatch = /<script data-spec-mount="window\.PressureObserver"[^>]*>([\s\S]*?)<\/script>/.exec(docRes.html);
    assert.ok(scriptMatch, "Proxy script must be injected for window.PressureObserver");
    const proxyScript = scriptMatch[1].replace(/<\\\/script/gi, "</script");

    const dispatchedEvents = [];
    const activeSubs = new Map();
    let subSeq = 0;

    class MockCustomEvent extends Event {
      constructor(type, init = {}) {
        super(type, init);
        this.detail = init?.detail ?? null;
      }
    }

    const sandbox = {
      navigator: { userActivation: { isActive: true } },
      EventTarget,
      Event,
      CustomEvent: MockCustomEvent,
      AbortController,
      AbortSignal,
      DOMException,
      Error,
      TypeError,
      Object,
      Array,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      performance: { now: () => Date.now() },
      setTimeout,
      clearTimeout,
      __specMaterializedTargets: Object.create(null),
      dispatchEvent: (ev) => {
        dispatchedEvents.push(ev);
        return true;
      },
      __specRuntimeCall: (t, m, p) => router.call("http://127.0.0.1", t, m, p),
      __specRuntimeSubscribe: (t, m, p, onEvent) => {
        const sid = `vm-sub-${++subSeq}`;
        let stopped = false;
        activeSubs.set(sid, true);
        router.subscribe("http://127.0.0.1", sid, t, m, p, (payload) => {
          if (!stopped) onEvent(payload);
        });
        return () => {
          stopped = true;
          activeSubs.delete(sid);
          router.unsubscribe(sid);
        };
      },
      __specRuntimeMaterialize: async (specMeta, trigger) => {
        const res = await materializeLazySpec({
          specMeta,
          trigger,
          fetchSpec: readDemoSpecFromDisk,
          router,
          llmOptions: { mock: true },
          cacheDir,
        });
        vm.runInContext(res.code, ctx);
        return { provenance: res.provenance, cached: res.cached };
      },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    vm.runInContext(proxyScript, ctx);
    assert.equal(sandbox.PressureObserver.__isLazySpecProxy, true);
    assert.equal(sandbox.PressureObserver.__specState().materialized, false);

    // Construct observer BEFORE materialization has occurred.
    const updates = [];
    sandbox._cb = (changes) => updates.push(...changes);
    const obs = vm.runInContext(`new window.PressureObserver(window._cb)`, ctx);
    assert.equal(sandbox.PressureObserver.__specState().materialized, false);

    // Calling observe("cpu") triggers lazy fetch, synthesis, node:vm verification, and binding.
    await obs.observe("cpu", { sampleInterval: 1000 });
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(sandbox.PressureObserver.__specState().materialized, true);
    assert.ok(sandbox.PressureObserver.knownSources.includes("cpu"));
    assert.ok(updates.length >= 1);
    assert.equal(updates[0].source, "cpu");
    assert.ok(["nominal", "fair", "serious", "critical"].includes(updates[0].state));
    assert.ok(dispatchedEvents.some((e) => e.type === "spec-materialized"));

    obs.disconnect();
    assert.equal(activeSubs.size, 0);
    assert.equal(router.activeSubscriptions.size, 0);

    // Second materialization for same spec hits disk cache.
    const secondMat = await materializeLazySpec({
      specMeta: docRes.specs[0],
      trigger: { kind: "test-second" },
      fetchSpec: readDemoSpecFromDisk,
      router,
      llmOptions: { mock: true },
      cacheDir,
    });
    assert.equal(secondMat.cached, true);
  } finally {
    router.closeAll();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("window.api.* recursive Proxy plans transports, materializes, caches, composes, refuses unsafe calls, and exports specs", async () => {
  const cacheDir = makeTempCacheDir();
  const router = new TransportRouter({ allowedOrigins: ["http://127.0.0.1"], autoConsent: true });
  try {
    const activeSubs = new Map();
    let subSeq = 0;

    class MockCustomEvent extends Event {
      constructor(type, init = {}) {
        super(type, init);
        this.detail = init?.detail ?? null;
      }
    }

    const sandbox = {
      navigator: { userActivation: { isActive: true } },
      EventTarget,
      Event,
      CustomEvent: MockCustomEvent,
      AbortController,
      AbortSignal,
      DataView,
      Uint8Array,
      ArrayBuffer,
      DOMException,
      Error,
      TypeError,
      performance: { now: () => Date.now() },
      setTimeout,
      clearTimeout,
      dispatchEvent: () => true,
      __specRuntimeCall: (t, m, p) => router.call("http://127.0.0.1", t, m, p),
      __specRuntimeSubscribe: (t, m, p, onEvent) => {
        const sid = `api-sub-${++subSeq}`;
        activeSubs.set(sid, true);
        router.subscribe("http://127.0.0.1", sid, t, m, p, onEvent);
        return () => {
          activeSubs.delete(sid);
          router.unsubscribe(sid);
        };
      },
      __specRuntimeDiscoverApi: async (request) => {
        const res = await discoverAndMaterializeApi({
          request,
          router,
          llmOptions: { mock: true },
          cacheDir,
        });
        if (res.status === "materialized") {
          vm.runInContext(res.code, ctx);
        }
        return {
          status: res.status,
          plan: res.plan,
          provenance: res.provenance,
          code: res.code || null,
          error: res.error || null,
        };
      },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    vm.runInContext(buildWindowApiProxyScript(), ctx);
    assert.equal(sandbox.api.__isDynamicApiProxy, true);

    // 1. Single transport: thermal
    sandbox.api.__setCallerContext("await window.api.system.getThermalSummary()");
    const therm = await vm.runInContext(`window.api.system.getThermalSummary()`, ctx);
    assert.ok(["nominal", "fair", "serious", "critical"].includes(therm.thermalState));
    assert.ok(therm.recommendation);

    // Second invocation reuses in-page materialized registry without re-discovering.
    const therm2 = await vm.runInContext(`window.api.system.getThermalSummary()`, ctx);
    assert.ok(therm2.thermalState);
    const insp1 = sandbox.api.__inspect();
    assert.equal(insp1.materialized.find((m) => m.path === "system.getThermalSummary")?.callCount, 2);

    // 2. User-activated haptics
    const hap = await vm.runInContext(`window.api.trackpad.tap("alignment")`, ctx);
    assert.equal(hap.ok, true);
    assert.equal(hap.pattern, "alignment");

    // 3. Ambient light
    const light = await vm.runInContext(`window.api.room.getLightingRecommendation()`, ctx);
    assert.equal(light.quantized, true);
    assert.ok([5, 30, 180, 650, 2500].includes(light.illuminance));

    // 4. Streaming BLE heart rate + cleanup
    const hrEvents = [];
    sandbox._hrCb = (r) => hrEvents.push(r);
    const hrHandle = await vm.runInContext(`window.api.fitness.watchHeartRate({ mode: "simulator" }, window._hrCb)`, ctx);
    await new Promise((r) => setTimeout(r, 90));
    hrHandle.stop();
    assert.ok(hrEvents.length >= 1);
    assert.equal(typeof hrEvents[0].bpm, "number");
    assert.equal(activeSubs.size, 0);

    // 5. Multi-transport composition (thermal + ambient light)
    const profile = await vm.runInContext(`window.api.device.getEnvironmentProfile()`, ctx);
    assert.deepEqual([...profile.composedFrom], ["macos-thermal", "macos-ambient-light"]);
    assert.ok(profile.recommendedTheme === "dark" || profile.recommendedTheme === "light");

    // 6. Explicit refusal for unbridged USB capability
    await assert.rejects(
      () => vm.runInContext(`window.api.usb.flashRawFirmware({ vendorId: 0x1234 })`, ctx),
      (err) => err.name === "CapabilityUnavailableError" && err.plan?.status === "unsupported",
    );

    // 7. Pure-JS fallback for non-hardware math helper
    const zoneRes = await vm.runInContext(`window.api.math.classifyHeartRateZone(155, 190)`, ctx);
    assert.equal(zoneRes.zone, "threshold");

    // 8. Export discovered endpoint into reproducible <script type="text/spec">
    const exported = sandbox.api.__exportSpec("system.getThermalSummary");
    assert.match(exported, /<script type="text\/spec"/);
    assert.match(exported, /data-transport="macos-thermal"/);
  } finally {
    router.closeAll();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("verifyDiscoveredApi enforces Binding Plan transport allowlist and demo-server serves new demos", async () => {
  const plan = planApiBindingMock(
    { path: "system.getThermalSummary", argShapes: [], callerContext: "" },
    [{ name: "macos-thermal" }, { name: "macos-haptics" }],
  );
  assert.deepEqual(plan.matchedTransports, ["macos-thermal"]);

  const escalatedCode = `(() => {
    window.__specInstalledApis["system.getThermalSummary"] = async () => {
      return window.__specRuntimeCall("macos-haptics", "perform", { pattern: "generic", userActivation: true });
    };
  })();`;
  const check = await verifyDiscoveredApi({ path: "system.getThermalSummary", argShapes: [] }, plan, escalatedCode);
  assert.equal(check.ok, false);
  assert.match(check.error, /Security invariant violation/);

  const cacheDir = makeTempCacheDir();
  const { server, origin } = await startDemoServer({ cacheDir, port: 0, diagnosticsLogPath: null });
  try {
    for (const p of ["/compute-pressure.html", "/window-api.html", "/loading.html", "/specs/w3c-compute-pressure.spec.md"]) {
      const r = await fetch(`${origin}${p}`);
      assert.equal(r.status, 200, `Expected 200 for ${p}`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("activity-bus, cli-reporter, TransportRouter activity hooks, and SSE /api/events work end-to-end", async () => {
  const activityBus = createActivityBus();
  const out = new PassThrough();
  const chunks = [];
  out.on("data", (d) => chunks.push(d.toString("utf8")));
  const reporter = attachCliReporter(activityBus, { stream: out, streamCode: true, isTTY: false });

  // Verify job lifecycle + consent tracking
  const job = activityBus.createJob({ kind: "eager-spec", mount: "navigator.thermal", transport: "macos-thermal", provider: "google", model: "gemini-4-hydrogen" });
  job.stage("llm-connect", "Connecting...");
  job.reasoningDelta("Thinking about WebIDL...", 1);
  job.codeDelta("(() => { return 1; })();", 1);
  job.verify({ ok: true, passed: 2, failed: 0, assertions: [] }, 1);
  job.complete({ status: "complete", cached: false });

  let prompted = 0;
  let resumed = 0;
  const router = new TransportRouter({
    allowedOrigins: ["http://127.0.0.1:9999"],
    confirmConsent: async () => true,
    onActivity: (evt) => activityBus.recordTransportEvent(evt),
    beforePrompt: () => {
      prompted += 1;
      reporter.pause();
    },
    afterPrompt: () => {
      resumed += 1;
      reporter.resume();
    },
  });
  await router.call("http://127.0.0.1:9999", "macos-thermal", "readSnapshot", {});
  assert.equal(prompted, 1);
  assert.equal(resumed, 1);

  const outputText = chunks.join("");
  assert.match(outputText, /navigator\.thermal/);
  assert.match(outputText, /--- streaming js ---/);
  assert.match(outputText, /\[consent needed\]/);
  assert.match(outputText, /\[consent granted\]/);

  // Verify /api/activity and /api/events SSE stream
  const cacheDir = makeTempCacheDir();
  const { server, origin } = await startDemoServer({ cacheDir, port: 0, activityBus, router, diagnosticsLogPath: null });
  const abortController = new AbortController();
  try {
    const actRes = await fetch(`${origin}/api/activity`);
    assert.equal(actRes.status, 200);
    const actBody = await actRes.json();
    assert.equal(actBody.ok, true);
    assert.equal(actBody.recentJobs[0].mount, "navigator.thermal");

    const sseRes = await fetch(`${origin}/api/events`, { signal: abortController.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type") || "", /text\/event-stream/);
    const reader = sseRes.body.getReader();
    const dec = new TextDecoder();
    const firstChunk = dec.decode((await reader.read()).value);
    assert.match(firstChunk, /event: snapshot/);

    // Trigger live pipeline activity and confirm it arrives over SSE
    const hapticsHtml = fs.readFileSync(path.join(DEMOS_DIR, "haptics.html"), "utf8");
    await processHtmlDocument({
      html: hapticsHtml,
      url: `${origin}/haptics.html`,
      router,
      llmOptions: { mock: true },
      cacheDir,
      activityBus,
    });

    let liveSeen = "";
    for (let i = 0; i < 6; i += 1) {
      const next = await reader.read();
      if (next.done) break;
      liveSeen += dec.decode(next.value);
      if (liveSeen.includes("navigator.haptics")) break;
    }
    assert.match(liveSeen, /event: activity/);
    assert.match(liveSeen, /navigator\.haptics/);
    abortController.abort();
  } finally {
    abortController.abort();
    reporter.stop();
    router.closeAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("Equivalent zero-spec Proxy demos deduplicate discovery, scrape <script> callers, run all 4 hardware shapes, and serve cleanly", async () => {
  const cacheDir = makeTempCacheDir();
  const router = new TransportRouter({ allowedOrigins: ["http://127.0.0.1"], autoConsent: true });
  try {
    const activeSubs = new Map();
    let subSeq = 0;
    const discoverRequests = [];

    class MockCustomEvent extends Event {
      constructor(type, init = {}) {
        super(type, init);
        this.detail = init?.detail ?? null;
      }
    }

    const fakeAuthorScript = {
      type: "module",
      dataset: {},
      textContent: `
        function onReading(d) {
          bpmEl.textContent = d.bpm;
          hex = d.rawBytes;
        }
        await window.api.heartRate.start({ mode: "simulator" }, onReading);
      `,
    };

    const sandbox = {
      navigator: { userActivation: { isActive: true } },
      document: {
        querySelectorAll: (sel) => (sel === "script" ? [fakeAuthorScript] : []),
      },
      EventTarget,
      Event,
      CustomEvent: MockCustomEvent,
      AbortController,
      AbortSignal,
      DataView,
      Uint8Array,
      ArrayBuffer,
      DOMException,
      Error,
      TypeError,
      performance: { now: () => Date.now() },
      setTimeout,
      clearTimeout,
      dispatchEvent: () => true,
      __specRuntimeCall: (t, m, p) => router.call("http://127.0.0.1", t, m, p),
      __specRuntimeSubscribe: (t, m, p, onEvent) => {
        const sid = `proxy-sub-${++subSeq}`;
        activeSubs.set(sid, true);
        router.subscribe("http://127.0.0.1", sid, t, m, p, onEvent);
        return () => {
          activeSubs.delete(sid);
          router.unsubscribe(sid);
        };
      },
      __specRuntimeDiscoverApi: async (request) => {
        discoverRequests.push(request);
        const res = await discoverAndMaterializeApi({
          request,
          router,
          llmOptions: { mock: true },
          cacheDir,
        });
        if (res.status === "materialized") {
          vm.runInContext(res.code, ctx);
        }
        return {
          status: res.status,
          plan: res.plan,
          provenance: res.provenance,
          code: res.code || null,
          error: res.error || null,
        };
      },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    vm.runInContext(buildWindowApiProxyScript(), ctx);

    // 1. Concurrent cold calls to window.api.haptics.pulse must trigger discovery only ONCE.
    const burst = await vm.runInContext(
      `Promise.allSettled([
        window.api.haptics.pulse("generic"),
        window.api.haptics.pulse("generic"),
        window.api.haptics.pulse("generic"),
      ])`,
      ctx,
    );
    const pulseDiscoveries = discoverRequests.filter((r) => r.path === "haptics.pulse");
    assert.equal(pulseDiscoveries.length, 1);
    assert.equal(burst[0].status, "fulfilled");
    assert.equal(burst[1].status, "rejected");

    await new Promise((r) => setTimeout(r, 65));
    const seqRes = await vm.runInContext(`window.api.haptics.playPattern(["alignment", "generic"], 60)`, ctx);
    assert.equal(seqRes.ok, true);
    assert.equal(seqRes.count, 2);

    // 2. Heart rate Proxy automatically scrapes caller <script> context and returns rawBytes.
    const hrDevices = await vm.runInContext(`window.api.heartRate.listDevices({ mode: "simulator" })`, ctx);
    assert.equal(hrDevices.mode, "simulator");
    const hrSeen = [];
    sandbox._hrOnReading = (r) => hrSeen.push(r);
    const hrAc = new AbortController();
    sandbox._hrAc = hrAc;
    const hrHandle = await vm.runInContext(
      `window.api.heartRate.start({ mode: "simulator", signal: window._hrAc.signal }, window._hrOnReading)`,
      ctx,
    );
    const hrReq = discoverRequests.find((r) => r.path === "heartRate.start");
    assert.match(hrReq?.callerContext || "", /d\.rawBytes/);
    await new Promise((r) => setTimeout(r, 90));
    hrAc.abort();
    hrHandle.stop();
    assert.ok(hrSeen.length >= 1);
    assert.ok(Array.isArray(hrSeen[0].rawBytes));
    assert.equal(activeSubs.size, 0);

    const waitFor = async (cond, timeoutMs = 2500) => {
      const deadline = Date.now() + timeoutMs;
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    // 3. Thermal Proxy equivalent (window.api.thermal.*)
    const thermSnap = await vm.runInContext(`window.api.thermal.read()`, ctx);
    assert.ok(["nominal", "fair", "serious", "critical"].includes(thermSnap.thermalState));
    const thermSeen = [];
    sandbox._thermCb = (s) => thermSeen.push(s);
    const thermAc = new AbortController();
    sandbox._thermAc = thermAc;
    const thermWatch = await vm.runInContext(
      `window.api.thermal.watch({ intervalMs: 1000, signal: window._thermAc.signal }, window._thermCb)`,
      ctx,
    );
    await waitFor(() => thermSeen.length >= 1, 2000);
    thermAc.abort();
    thermWatch.stop();
    assert.ok(thermSeen.length >= 1);
    assert.equal(activeSubs.size, 0);

    // 4. Ambient Light Proxy equivalent (window.api.ambientLight.*)
    const lightSnap = await vm.runInContext(`window.api.ambientLight.read()`, ctx);
    assert.equal(lightSnap.quantized, true);
    assert.ok([5, 30, 180, 650, 2500].includes(lightSnap.illuminance));
    const lightSeen = [];
    sandbox._lightCb = (r) => lightSeen.push(r);
    const lightAc = new AbortController();
    sandbox._lightAc = lightAc;
    const lightWatch = await vm.runInContext(
      `window.api.ambientLight.start({ intervalMs: 1000, signal: window._lightAc.signal }, window._lightCb)`,
      ctx,
    );
    await waitFor(() => lightSeen.length >= 1, 2500);
    lightAc.abort();
    lightWatch.stop();
    assert.ok(lightSeen.length >= 1);
    assert.equal(lightSeen[0].quantized, true);
    assert.equal(activeSubs.size, 0);
  } finally {
    router.closeAll();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  // Verify demo-server serves all 4 *-proxy.html pages and /api/demo-source confirms 0 spec blocks.
  const srvCache = makeTempCacheDir();
  const { server, origin } = await startDemoServer({ cacheDir: srvCache, port: 0, diagnosticsLogPath: null });
  try {
    for (const p of ["/heart-rate-proxy.html", "/haptics-proxy.html", "/thermal-proxy.html", "/ambient-light-proxy.html"]) {
      const pageRes = await fetch(`${origin}${p}`);
      assert.equal(pageRes.status, 200, `Expected 200 for ${p}`);
      const pageHtml = await pageRes.text();
      assert.doesNotMatch(pageHtml, /<script\b[^>]*type=["']text\/spec["']/i, `${p} must not declare inline text/spec`);
      const parsed = await extractCapabilitySpecs(pageHtml, { baseUrl: `${origin}${p}` });
      assert.equal(parsed.length, 0, `${p} must extract 0 declarative specs`);

      const srcRes = await fetch(`${origin}/api/demo-source?page=${encodeURIComponent(p)}`);
      assert.equal(srcRes.status, 200);
      const srcJson = await srcRes.json();
      assert.equal(srcJson.specDeclarations.length, 0);
      assert.ok(srcJson.authorScripts.length >= 1);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(srvCache, { recursive: true, force: true });
  }
});

test("GET /api/nav-status reports eager cache status, useCache overrides, lazy/proxy pages, and blocks traversal", async () => {
  const cacheDir = makeTempCacheDir();
  const router = new TransportRouter({ autoConsent: true });
  const state = { provider: "mock", model: undefined, googleApi: undefined, mock: true, useCache: true };
  const runtimeConfig = {
    get: () => ({ ...state }),
    update: (patch) => Object.assign(state, patch),
  };
  const { server, origin } = await startDemoServer({ cacheDir, port: 0, router, runtimeConfig, diagnosticsLogPath: null });
  try {
    // (a) Eager page (/heart-rate.html) before cache is populated
    const hrBeforeRes = await fetch(`${origin}/api/nav-status?page=/heart-rate.html`);
    assert.equal(hrBeforeRes.status, 200);
    assert.equal(hrBeforeRes.headers.get("cache-control"), "no-store");
    const hrBefore = await hrBeforeRes.json();
    assert.equal(hrBefore.ok, true);
    assert.equal(hrBefore.page, "/heart-rate.html");
    assert.equal(hrBefore.eager, true);
    assert.equal(hrBefore.cached, false);
    assert.equal(hrBefore.needsSynthesis, true);
    assert.deepEqual(hrBefore.mounts, ["navigator.heartRate"]);
    assert.equal(hrBefore.provider, "mock");
    assert.equal(hrBefore.model, "deterministic-mock-v1");
    assert.equal(hrBefore.googleApi, null);

    // Also verify external SRI-linked eager spec (/ambient-light.html) resolves locally before cache
    const ambBeforeRes = await fetch(`${origin}/api/nav-status?page=/ambient-light.html`);
    assert.equal(ambBeforeRes.status, 200);
    const ambBefore = await ambBeforeRes.json();
    assert.equal(ambBefore.ok, true);
    assert.equal(ambBefore.eager, true);
    assert.equal(ambBefore.cached, false);
    assert.equal(ambBefore.needsSynthesis, true);
    assert.deepEqual(ambBefore.mounts, ["navigator.ambientLight"]);

    // (b) After processHtmlDocument populates cacheDir -> cached: true, needsSynthesis: false
    const hrHtml = fs.readFileSync(path.join(DEMOS_DIR, "heart-rate.html"), "utf8");
    await processHtmlDocument({
      html: hrHtml,
      url: `${origin}/heart-rate.html`,
      fetchSpec: readDemoSpecFromDisk,
      router,
      llmOptions: { mock: true },
      cacheDir,
    });
    const hrAfterRes = await fetch(`${origin}/api/nav-status?page=/heart-rate.html`);
    assert.equal(hrAfterRes.status, 200);
    const hrAfter = await hrAfterRes.json();
    assert.equal(hrAfter.eager, true);
    assert.equal(hrAfter.cached, true);
    assert.equal(hrAfter.needsSynthesis, false);
    assert.deepEqual(hrAfter.mounts, ["navigator.heartRate"]);

    // (c) When runtimeConfig has useCache: false -> cached: false, needsSynthesis: true
    state.useCache = false;
    const hrNoCacheRes = await fetch(`${origin}/api/nav-status?page=/heart-rate.html`);
    assert.equal(hrNoCacheRes.status, 200);
    const hrNoCache = await hrNoCacheRes.json();
    assert.equal(hrNoCache.eager, true);
    assert.equal(hrNoCache.cached, false);
    assert.equal(hrNoCache.needsSynthesis, true);
    state.useCache = true;

    // (d) Lazy-proxy page (/compute-pressure.html) -> eager: false, cached: true, needsSynthesis: false, mounts: []
    const cpRes = await fetch(`${origin}/api/nav-status?page=/compute-pressure.html`);
    assert.equal(cpRes.status, 200);
    const cpBody = await cpRes.json();
    assert.equal(cpBody.ok, true);
    assert.equal(cpBody.eager, false);
    assert.equal(cpBody.cached, true);
    assert.equal(cpBody.needsSynthesis, false);
    assert.deepEqual(cpBody.mounts, []);

    // (e) Zero-spec proxy pages -> eager: false, cached: true, needsSynthesis: false
    for (const p of ["/heart-rate-proxy.html", "/window-api.html", "/compare-formats.html"]) {
      const res = await fetch(`${origin}/api/nav-status?page=${encodeURIComponent(p)}`);
      assert.equal(res.status, 200, `Expected 200 for /api/nav-status?page=${p}`);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.eager, false);
      assert.equal(body.cached, true);
      assert.equal(body.needsSynthesis, false);
      assert.deepEqual(body.mounts, []);
    }

    // (f) Path traversal -> HTTP 404
    const travRes = await fetch(`${origin}/api/nav-status?page=/../package.json`);
    assert.equal(travRes.status, 404);
    const travBody = await travRes.json();
    assert.equal(travBody.ok, false);
  } finally {
    router.closeAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("UI hygiene & static invariants across DEMOS_DIR", async () => {
  const entries = fs.readdirSync(DEMOS_DIR, { withFileTypes: true });
  const htmlFiles = entries.filter((e) => e.isFile() && e.name.endsWith(".html")).map((e) => e.name).sort();
  const jsFiles = entries.filter((e) => e.isFile() && e.name.endsWith(".js")).map((e) => e.name).sort();

  // (a) Zero occurrences of innerHTML, outerHTML, or insertAdjacentHTML in any .html or .js file in DEMOS_DIR
  const forbiddenDomSink = /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/;
  for (const file of [...htmlFiles, ...jsFiles]) {
    const text = fs.readFileSync(path.join(DEMOS_DIR, file), "utf8");
    assert.doesNotMatch(text, forbiddenDomSink, `${file} must not use innerHTML, outerHTML, or insertAdjacentHTML`);
  }

  // (b) workbench.js and api-playground.js are served at HTTP 200 (application/javascript) and pass node --check
  const cacheDir = makeTempCacheDir();
  const { server, origin } = await startDemoServer({ cacheDir, port: 0, diagnosticsLogPath: null });
  try {
    const wbRes = await fetch(`${origin}/workbench.js`);
    assert.equal(wbRes.status, 200, "Expected /workbench.js to be served at HTTP 200");
    assert.match(wbRes.headers.get("content-type") || "", /application\/javascript/i);

    const pgRes = await fetch(`${origin}/api-playground.js`);
    assert.equal(pgRes.status, 200, "Expected /api-playground.js to be served at HTTP 200");
    assert.match(pgRes.headers.get("content-type") || "", /application\/javascript/i);
    await execFileAsync(process.execPath, ["--check", path.join(DEMOS_DIR, "api-playground.js")]);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  // (c) ambient-light.html retains its exact SHA-384 SRI integrity attribute
  const ambientHtml = fs.readFileSync(path.join(DEMOS_DIR, "ambient-light.html"), "utf8");
  assert.ok(
    ambientHtml.includes('integrity="sha384-JuJ+Fj6min0bIz6Sl5C7yVicE2nkN2sjy9XiGnZcIzmg/U66tN+Mxmz60MHS4T/4"'),
    "ambient-light.html must retain exact SHA-384 SRI integrity attribute",
  );

  // (d) All 27 demo HTML pages include <body data-page=... and <div class="wb-shell">
  assert.equal(htmlFiles.length, 27, `Expected 27 demo HTML pages, found ${htmlFiles.length}`);
  for (const file of htmlFiles) {
    const text = fs.readFileSync(path.join(DEMOS_DIR, file), "utf8");
    assert.match(text, /<body\b[^>]*\bdata-page=/i, `${file} must include <body data-page=...`);
    assert.ok(text.includes('<div class="wb-shell">'), `${file} must include <div class="wb-shell">`);
  }
});

test("TransportRouter requireConsent stays pending in non-TTY mode until resolvePendingConsent resolves it", async () => {
  const originalDesc = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  const router = new TransportRouter({
    allowedOrigins: ["http://127.0.0.1:9123"],
    autoConsent: false,
  });
  try {
    let settled = false;
    const pendingCall = router.call("http://127.0.0.1:9123", "os-accelerator", "readBudget", {}).then(
      (val) => {
        settled = true;
        return val;
      },
      (err) => {
        settled = true;
        throw err;
      },
    );

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(settled, false, "Non-TTY consent prompt must remain pending instead of auto-denying");
    const snap = router.getPermissionsSnapshot();
    assert.equal(snap.pending.length, 1);
    assert.equal(snap.pending[0].transport, "os-accelerator");

    const resolved = router.resolvePendingConsent("http://127.0.0.1:9123", "os-accelerator", true);
    assert.equal(resolved, true);
    const budget = await pendingCall;
    assert.equal(budget.quantized, true);
  } finally {
    router.closeAll();
    if (originalDesc) {
      Object.defineProperty(process.stdin, "isTTY", originalDesc);
    } else {
      delete process.stdin.isTTY;
    }
  }
});

test("TransportRouter cancelPendingConsent rejects orphaned prompts with ConsentCancelled without revoking transport", async () => {
  const activityBus = createActivityBus();
  const events = [];
  let promptAttempt = 0;
  const router = new TransportRouter({
    allowedOrigins: ["http://127.0.0.1:9124"],
    autoConsent: false,
    onActivity: (evt) => {
      events.push(evt);
      activityBus.recordTransportEvent(evt);
    },
    confirmConsent: ({ signal }) => {
      promptAttempt += 1;
      if (promptAttempt === 1) {
        return new Promise((resolve) => {
          signal?.addEventListener("abort", () => resolve(false), { once: true });
        });
      }
      return Promise.resolve(true);
    },
  });

  try {
    assert.equal(router.cancelPendingConsent("not-a-valid-origin"), 0);

    const pendingCall = router.call("http://127.0.0.1:9124", "os-accelerator", "readBudget", {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(router.getPermissionsSnapshot().pending.length, 1);
    assert.equal(activityBus.getSnapshot().pendingConsents.length, 1);

    const cancelledCount = router.cancelPendingConsent("http://127.0.0.1:9124/app-reader.html");
    assert.equal(cancelledCount, 1);
    assert.equal(router.getPermissionsSnapshot().pending.length, 0);
    assert.equal(activityBus.getSnapshot().pendingConsents.length, 0);

    await assert.rejects(
      () => pendingCall,
      (err) => err.code === "ConsentCancelled",
    );

    assert.ok(
      events.some((e) => e.kind === "consent-cancelled" && e.origin === "http://127.0.0.1:9124" && e.transport === "os-accelerator"),
      "Expected consent-cancelled activity event",
    );

    const grantsAfterCancel = router.getPermissionsSnapshot().grants;
    assert.equal(
      grantsAfterCancel.some((g) => g.transport === "os-accelerator" && g.revoked === true),
      false,
      "cancelPendingConsent must NOT mark transport as revoked",
    );

    // Subsequent call must prompt cleanly and succeed when approved
    const budget = await router.call("http://127.0.0.1:9124", "os-accelerator", "readBudget", {});
    assert.equal(budget.quantized, true);
    assert.equal(promptAttempt, 2);
  } finally {
    router.closeAll();
  }
});
