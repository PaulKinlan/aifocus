import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildAllHelpers } from "../src/build-helpers.js";
import { clearCachedArtifacts, getCachedArtifact, listCachedArtifacts, putCachedArtifact } from "../src/cache.js";
import { DEMOS_DIR, startDemoServer } from "../src/demo-server.js";
import { resolveProvider, synthesizeAndVerify, synthesizeMock } from "../src/llm-bridge.js";
import { processHtmlDocument } from "../src/pipeline.js";
import { extractCapabilitySpecs, injectSynthesizedShims, sha256Hex, verifySriIntegrity } from "../src/spec-parser.js";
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
import { verifySynthesizedShim } from "../src/verifier.js";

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
  assert.equal(results.length, 3);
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

test("resolveProvider selects expected provider precedence and mock fallback", () => {
  assert.deepEqual(resolveProvider({}, {}), { provider: "mock", model: "deterministic-mock-v1" });
  assert.deepEqual(resolveProvider({ GEMINI_API_KEY: "k", OPENAI_API_KEY: "o" }, {}), { provider: "google", model: "gemini-2.5-flash" });
  assert.deepEqual(resolveProvider({ GROQ_API_KEY: "g" }, {}), { provider: "groq", model: "llama-3.3-70b-versatile" });
  assert.deepEqual(resolveProvider({ ANTHROPIC_API_KEY: "a" }, {}), { provider: "anthropic", model: "claude-sonnet-4-20250514" });
  assert.deepEqual(resolveProvider({ OPENAI_API_KEY: "o" }, {}), { provider: "openai", model: "gpt-4.1-mini" });
  assert.deepEqual(resolveProvider({ OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1" }, {}), { provider: "ollama", model: "qwen2.5-coder:14b" });
  assert.deepEqual(resolveProvider({ GEMINI_API_KEY: "k" }, { mock: true }), { provider: "mock", model: "deterministic-mock-v1" });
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

test("demo-server serves demo pages, external spec, and /api/provenance", async () => {
  const cacheDir = makeTempCacheDir();
  const { server, origin } = await startDemoServer({ cacheDir, port: 0, runtimeLog: [{ event: "test" }] });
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

    const miss = await fetch(`${origin}/../package.json`);
    assert.equal(miss.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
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
