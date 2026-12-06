import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  computeShannonEntropy,
  createTransportMiddleware,
  DEFAULT_TRACES_DIR,
  FAULT_PRESETS,
  validateTraceSlug,
} from "../src/transport-middleware.js";
import { TransportRouter } from "../src/transports/index.js";

function makeTempTracesDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spec-runtime-traces-"));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("DEFAULT_TRACES_DIR and FAULT_PRESETS expose expected defaults and 5 presets", () => {
  assert.match(DEFAULT_TRACES_DIR, /\.cache[\\/]+traces$/);
  assert.deepEqual(Object.keys(FAULT_PRESETS).sort(), [
    "ambient-sweep",
    "ble-corrupt-16bit",
    "ipc-latency-250ms",
    "permission-revoked",
    "thermal-ramp",
  ]);
});

test("trace slug validation rejects traversal, uppercase, slashes, and invalid lengths", () => {
  const tracesDir = makeTempTracesDir();
  const mw = createTransportMiddleware({ tracesDir });
  try {
    assert.equal(validateTraceSlug("demo-trace-01"), "demo-trace-01");
    assert.equal(validateTraceSlug("a"), "a");

    const invalidSlugs = [
      "",
      "../etc/passwd",
      "..\\windows\\system32",
      "foo/bar",
      "UpperCase",
      "-leading-dash",
      "has space",
      "dot.slug",
      "a".repeat(65),
      "null\0byte",
    ];

    for (const bad of invalidSlugs) {
      assert.throws(() => validateTraceSlug(bad), /Invalid trace slug/);
      assert.throws(() => mw.startRecording(bad), /Invalid trace slug/);
      assert.throws(() => mw.getTrace(bad), /Invalid trace slug/);
      assert.throws(() => mw.deleteTrace(bad), /Invalid trace slug/);
      assert.throws(() => mw.startReplay(bad), /Invalid trace slug/);
    }
  } finally {
    fs.rmSync(tracesDir, { recursive: true, force: true });
  }
});

test("trace record -> save -> list/get -> deterministic replay (call & subscribe) -> delete", async () => {
  const tracesDir = makeTempTracesDir();
  let liveCallCount = 0;
  let liveSubscribeCount = 0;

  const mockTransport = {
    name: "mock-sensor",
    schemaVersion: "1",
    description: "Deterministic mock sensor for trace tests.",
    schemaText: "call/subscribe mock-sensor",
    async call(method, params) {
      liveCallCount += 1;
      return { method, seq: liveCallCount, value: params?.tag || "v", measuredAt: Date.now() };
    },
    subscribe(method, _params, emit, signal) {
      liveSubscribeCount += 1;
      let stopped = false;
      const t1 = setTimeout(() => {
        if (!stopped) emit({ frame: 1, luxBucket: 30, ts: Date.now() });
      }, 15);
      const t2 = setTimeout(() => {
        if (!stopped) emit({ frame: 2, luxBucket: 180, ts: Date.now() });
      }, 45);
      const t3 = setTimeout(() => {
        if (!stopped) emit({ frame: 3, luxBucket: 650, ts: Date.now() });
      }, 75);
      const stop = () => {
        stopped = true;
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };

  const router = new TransportRouter({
    transports: [mockTransport],
    allowedOrigins: ["http://127.0.0.1:8765"],
    autoConsent: true,
    tracesDir,
  });

  try {
    const origin = "http://127.0.0.1:8765";
    router.middleware.startRecording("sensor-capture-01");
    assert.equal(router.middleware.getRecorderState().recording, true);
    assert.equal(router.middleware.getRecorderState().recordingSlug, "sensor-capture-01");

    const r1 = await router.call(origin, "mock-sensor", "read", { tag: "first" });
    const r2 = await router.call(origin, "mock-sensor", "read", { tag: "second" });
    assert.equal(r1.seq, 1);
    assert.equal(r2.seq, 2);

    const liveFrames = [];
    const stopLive = await router.subscribe(origin, "sub-live", "mock-sensor", "stream", {}, (frame) => {
      liveFrames.push(frame);
    });
    await delay(110);
    stopLive();
    assert.equal(liveFrames.length, 3);

    const saved = router.middleware.stopRecording();
    assert.equal(saved.slug, "sensor-capture-01");
    assert.equal(typeof saved.recordedAt, "string");
    assert.equal(saved.eventCount, 5);
    assert.equal(saved.events.length, 5);
    assert.equal(router.middleware.getRecorderState().recording, false);
    assert.equal(liveCallCount, 2);
    assert.equal(liveSubscribeCount, 1);

    // listTraces & getTrace
    const listed = router.middleware.listTraces();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].slug, "sensor-capture-01");
    assert.equal(listed[0].eventCount, 5);

    const loaded = router.middleware.getTrace("sensor-capture-01");
    assert.equal(loaded.slug, "sensor-capture-01");
    assert.equal(loaded.events.length, 5);

    // Deterministic replay must NOT touch live transport
    router.middleware.startReplay("sensor-capture-01", { speed: 2, loop: false });
    assert.equal(router.middleware.getRecorderState().replaying, true);
    assert.equal(router.middleware.getRecorderState().replaySlug, "sensor-capture-01");

    const rep1 = await router.call(origin, "mock-sensor", "read", { tag: "ignored" });
    const rep2 = await router.call(origin, "mock-sensor", "read", { tag: "ignored" });
    assert.equal(rep1.seq, 1);
    assert.equal(rep1.value, "first");
    assert.equal(rep2.seq, 2);
    assert.equal(rep2.value, "second");
    assert.equal(liveCallCount, 2, "Replay must not invoke live call");

    // Unrecorded method in replay mode must fail with ReplayMiss instead of hitting live transport
    await assert.rejects(
      () => router.call(origin, "mock-sensor", "unrecorded", {}),
      (err) => err.code === "ReplayMiss",
    );
    assert.equal(liveCallCount, 2);

    const replayedFrames = [];
    const stopRepSub = await router.subscribe(origin, "sub-replay", "mock-sensor", "stream", {}, (frame) => {
      replayedFrames.push(frame);
    });
    await delay(90);
    stopRepSub();
    assert.equal(liveSubscribeCount, 1, "Replay must not invoke live subscribe");
    assert.deepEqual(
      replayedFrames.map((f) => f.frame),
      [1, 2, 3],
    );

    // Loop mode wraps calls and repeats emissions
    router.middleware.startReplay("sensor-capture-01", { speed: 4, loop: true });
    const l1 = await router.call(origin, "mock-sensor", "read", {});
    const l2 = await router.call(origin, "mock-sensor", "read", {});
    const l3 = await router.call(origin, "mock-sensor", "read", {});
    assert.deepEqual([l1.seq, l2.seq, l3.seq], [1, 2, 1]);

    const loopedFrames = [];
    const stopLoopSub = await router.subscribe(origin, "sub-loop", "mock-sensor", "stream", {}, (frame) => {
      loopedFrames.push(frame);
    });
    await delay(100);
    stopLoopSub();
    assert.ok(loopedFrames.length >= 4, `Expected looped replay to emit >=4 frames, got ${loopedFrames.length}`);

    const stopped = router.middleware.stopReplay();
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.slug, "sensor-capture-01");
    assert.equal(router.middleware.getRecorderState().replaying, false);

    // Delete trace
    assert.equal(router.middleware.deleteTrace("sensor-capture-01"), true);
    assert.equal(router.middleware.deleteTrace("sensor-capture-01"), false);
    assert.equal(router.middleware.getTrace("sensor-capture-01"), null);
    assert.equal(router.middleware.listTraces().length, 0);
  } finally {
    router.closeAll();
    fs.rmSync(tracesDir, { recursive: true, force: true });
  }
});

test("all 5 FAULT_PRESETS, custom latencyMs, invalid preset rejection, and clearFaults", async () => {
  const tracesDir = makeTempTracesDir();
  const router = new TransportRouter({
    allowedOrigins: ["http://127.0.0.1:8765"],
    autoConsent: true,
    tracesDir,
  });
  const origin = "http://127.0.0.1:8765";

  try {
    // Reject unknown and prototype-inherited preset names
    assert.throws(() => router.middleware.setFaults({ preset: "nonexistent" }), /Unknown fault preset/);
    assert.throws(() => router.middleware.setFaults({ preset: "toString" }), /Unknown fault preset/);
    assert.throws(() => router.middleware.setFaults({ preset: "__proto__" }), /Unknown fault preset/);

    // 1. thermal-ramp (calls & subscribe)
    router.middleware.setFaults({ preset: "thermal-ramp" });
    const rampStates = [];
    for (let i = 0; i < 5; i += 1) {
      const snap = await router.call(origin, "macos-thermal", "readSnapshot", {});
      rampStates.push(snap.thermalState);
    }
    assert.deepEqual(rampStates, ["nominal", "fair", "serious", "critical", "nominal"]);

    router.middleware.setFaults({ preset: "thermal-ramp" });
    const thermalStream = [];
    const stopThermal = await router.subscribe(origin, "fault-therm", "macos-thermal", "watch", { intervalMs: 20 }, (s) => {
      thermalStream.push(s.thermalState);
    });
    await delay(100);
    stopThermal();
    assert.deepEqual(thermalStream.slice(0, 4), ["nominal", "fair", "serious", "critical"]);

    // 2. ble-corrupt-16bit
    router.middleware.setFaults({ preset: "ble-corrupt-16bit" });
    const bleDevices = await router.call(origin, "ble-gatt", "listDevices", { mode: "native" });
    assert.equal(bleDevices.faultPreset, "ble-corrupt-16bit");
    assert.ok(bleDevices.devices.length >= 1);

    const bleFrames = [];
    const stopBle = await router.subscribe(
      origin,
      "fault-ble",
      "ble-gatt",
      "subscribeCharacteristic",
      { serviceUuid: "180D", charUuid: "2A37", intervalMs: 20 },
      (pkt) => bleFrames.push(pkt),
    );
    await delay(130);
    stopBle();

    const shortMalformed = bleFrames.filter((p) => p.event === "reading" && Array.isArray(p.bytes) && p.bytes.length < 3);
    const valid16Bit = bleFrames.filter(
      (p) =>
        p.event === "reading" &&
        Array.isArray(p.bytes) &&
        p.bytes.length === 5 &&
        (p.bytes[0] & 0x01) === 1 &&
        (p.bytes[0] & 0x10) === 0x10,
    );
    const errorEvents = bleFrames.filter((p) => p.event === "error");

    assert.ok(shortMalformed.length >= 1, "Expected malformed short BLE packet");
    assert.ok(valid16Bit.length >= 1, "Expected valid 16-bit LE BPM + RR-interval frame");
    assert.ok(errorEvents.length >= 1, "Expected BLE error event");
    const decodedBpm = valid16Bit[0].bytes[1] | (valid16Bit[0].bytes[2] << 8);
    const decodedRr = valid16Bit[0].bytes[3] | (valid16Bit[0].bytes[4] << 8);
    assert.equal(decodedBpm, 168);
    assert.ok(decodedRr > 300);

    // 3. ambient-sweep (calls & subscribe)
    router.middleware.setFaults({ preset: "ambient-sweep" });
    const buckets = [];
    for (let i = 0; i < 5; i += 1) {
      const reading = await router.call(origin, "macos-ambient-light", "readQuantized", {});
      buckets.push(reading.luxBucket);
    }
    assert.deepEqual(buckets, [5, 30, 180, 650, 2500]);

    router.middleware.setFaults({ preset: "ambient-sweep" });
    const ambientStream = [];
    const stopAmbient = await router.subscribe(
      origin,
      "fault-amb",
      "macos-ambient-light",
      "watch",
      { intervalMs: 20 },
      (r) => ambientStream.push(r.luxBucket),
    );
    await delay(125);
    stopAmbient();
    assert.deepEqual(ambientStream.slice(0, 5), [5, 30, 180, 650, 2500]);

    // 4. permission-revoked (global and transport-scoped)
    router.middleware.setFaults({ preset: "permission-revoked" });
    await assert.rejects(
      () => router.call(origin, "macos-thermal", "readSnapshot", {}),
      (err) => err.code === "ConsentRevoked",
    );
    await assert.rejects(
      () => router.subscribe(origin, "fault-rev", "macos-thermal", "watch", {}, () => {}),
      (err) => err.code === "ConsentRevoked",
    );

    // Transport-scoped fault only affects target transport
    router.middleware.setFaults({ preset: "permission-revoked", transport: "macos-thermal" });
    await assert.rejects(
      () => router.call(origin, "macos-thermal", "readSnapshot", {}),
      (err) => err.code === "ConsentRevoked",
    );
    const ambientOk = await router.call(origin, "macos-ambient-light", "readQuantized", {});
    assert.equal(ambientOk.quantized, true);

    // 5. ipc-latency-250ms
    router.middleware.setFaults({ preset: "ipc-latency-250ms" });
    assert.equal(router.middleware.getFaultState().latencyMs, 250);
    const tStart = Date.now();
    const listRes = await router.call(origin, "ble-gatt", "listDevices", { mode: "simulator" });
    const elapsed250 = Date.now() - tStart;
    assert.equal(listRes.mode, "simulator");
    assert.ok(elapsed250 >= 230, `Expected >=230ms latency for ipc-latency-250ms, got ${elapsed250}ms`);

    // Custom latencyMs + clearFaults
    router.middleware.setFaults({ latencyMs: 60 });
    const tCustom = Date.now();
    await router.call(origin, "ble-gatt", "listDevices", { mode: "simulator" });
    const elapsedCustom = Date.now() - tCustom;
    assert.ok(elapsedCustom >= 50, `Expected >=50ms custom latency, got ${elapsedCustom}ms`);

    const cleared = router.middleware.clearFaults();
    assert.equal(cleared.active, false);
    assert.equal(cleared.preset, null);
    assert.equal(cleared.latencyMs, 0);

    const tFast = Date.now();
    await router.call(origin, "ble-gatt", "listDevices", { mode: "simulator" });
    const elapsedFast = Date.now() - tFast;
    assert.ok(elapsedFast < 100, `Expected fast call after clearFaults(), got ${elapsedFast}ms`);
  } finally {
    router.closeAll();
    fs.rmSync(tracesDir, { recursive: true, force: true });
  }
});

test("per-origin IPC telemetry, Shannon entropy calculation, getStatus, and resetTelemetry", async () => {
  const tracesDir = makeTempTracesDir();
  const mw = createTransportMiddleware({ tracesDir });

  try {
    // Pure Shannon entropy sanity checks
    assert.equal(computeShannonEntropy(new Map([["a", 10]])), 0);
    assert.equal(computeShannonEntropy(new Map([["a", 5], ["b", 5]])), 1);
    assert.equal(computeShannonEntropy(new Map([["a", 1], ["b", 1], ["c", 1], ["d", 1]])), 2);
    assert.equal(computeShannonEntropy(new Map([["a", 3], ["b", 1]])), 0.8113);

    // Constant quantized state with varying timestamps -> 1 bucket, 0 entropy bits
    for (let i = 0; i < 4; i += 1) {
      mw.recordCall({
        origin: "https://origin-a.test",
        transport: "macos-ambient-light",
        method: "readQuantized",
        ok: true,
        payload: { luxBucket: 180, level: "indoor", brightnessStep: 0.6, measuredAt: 1000 + i * 500 },
      });
    }

    // 5 equally distributed ambient buckets -> log2(5) ~= 2.3219 bits/sample
    const sweepValues = [
      { luxBucket: 5, level: "dark", brightnessStep: 0.2 },
      { luxBucket: 30, level: "dim", brightnessStep: 0.4 },
      { luxBucket: 180, level: "indoor", brightnessStep: 0.6 },
      { luxBucket: 650, level: "bright", brightnessStep: 0.8 },
      { luxBucket: 2500, level: "sunlight", brightnessStep: 1.0 },
    ];
    for (const sample of sweepValues) {
      mw.recordCall({
        origin: "https://origin-b.test",
        transport: "macos-ambient-light",
        method: "readQuantized",
        ok: true,
        payload: { ...sample, measuredAt: Date.now() },
      });
    }

    // Emissions + error tracking
    mw.recordEmission({
      origin: "https://origin-b.test",
      transport: "macos-thermal",
      method: "watch",
      payload: { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "ac", measuredAt: 1 },
    });
    mw.recordEmission({
      origin: "https://origin-b.test",
      transport: "macos-thermal",
      method: "watch",
      payload: { thermalState: "critical", thermalLevel: 3, lowPowerMode: true, powerSource: "battery", measuredAt: 2 },
    });
    mw.recordCall({
      origin: "https://origin-b.test",
      transport: "macos-thermal",
      method: "readSnapshot",
      ok: false,
      error: "ConsentRevoked",
    });

    const snap = mw.getTelemetrySnapshot();
    assert.equal(snap.totals.origins, 2);
    assert.equal(snap.totals.totalCalls, 10);
    assert.equal(snap.totals.totalEmissions, 2);
    assert.equal(snap.totals.errorCount, 1);

    const aLight = snap.byOrigin["https://origin-a.test"]["macos-ambient-light"];
    assert.equal(aLight.totalCalls, 4);
    assert.equal(aLight.callsLast10s, 4);
    assert.equal(aLight.callsPerSec, 0.4);
    assert.equal(aLight.distinctBuckets, 1);
    assert.equal(aLight.shannonEntropyBits, 0);
    assert.equal(typeof aLight.lastUpdatedAt, "number");

    const bLight = snap.byOrigin["https://origin-b.test"]["macos-ambient-light"];
    assert.equal(bLight.totalCalls, 5);
    assert.equal(bLight.distinctBuckets, 5);
    assert.equal(bLight.shannonEntropyBits, 2.3219);

    const bThermal = snap.byOrigin["https://origin-b.test"]["macos-thermal"];
    assert.equal(bThermal.totalCalls, 1);
    assert.equal(bThermal.totalEmissions, 2);
    assert.equal(bThermal.errorCount, 1);
    assert.equal(bThermal.distinctBuckets, 2);
    assert.equal(bThermal.shannonEntropyBits, 1);

    // getStatus shape
    const status = mw.getStatus();
    assert.ok(status.faults);
    assert.ok(status.recorder);
    assert.ok(status.telemetry);
    assert.ok(Array.isArray(status.traces));
    assert.equal(status.presets.length, 5);

    // resetTelemetry
    mw.resetTelemetry();
    const afterReset = mw.getTelemetrySnapshot();
    assert.equal(afterReset.entries.length, 0);
    assert.equal(afterReset.totals.totalCalls, 0);
    assert.equal(afterReset.totals.totalEmissions, 0);
    assert.equal(afterReset.totals.errorCount, 0);
  } finally {
    fs.rmSync(tracesDir, { recursive: true, force: true });
  }
});

test("TransportRouter enforces consent before middleware and propagates middleware telemetry", async () => {
  const tracesDir = makeTempTracesDir();
  const customMiddleware = createTransportMiddleware({ tracesDir });
  const router = new TransportRouter({
    allowedOrigins: ["http://127.0.0.1:9100"],
    autoConsent: false,
    confirmConsent: async () => false,
    middleware: customMiddleware,
  });

  try {
    assert.equal(router.middleware, customMiddleware);

    // Consent denied happens BEFORE middleware interceptCall
    await assert.rejects(
      () => router.call("http://127.0.0.1:9100", "macos-thermal", "readSnapshot", {}),
      (err) => err.code === "ConsentDenied",
    );
    assert.equal(customMiddleware.getTelemetrySnapshot().totals.totalCalls, 0);

    // Grant consent and run faulted thermal-ramp -> 4 calls yield 2.0 bits entropy
    const routerOk = new TransportRouter({
      allowedOrigins: ["http://127.0.0.1:9100"],
      autoConsent: true,
      middleware: customMiddleware,
    });
    customMiddleware.setFaults({ preset: "thermal-ramp" });
    for (let i = 0; i < 4; i += 1) {
      await routerOk.call("http://127.0.0.1:9100", "macos-thermal", "readSnapshot", {});
    }
    const entry = customMiddleware.getTelemetrySnapshot().byOrigin["http://127.0.0.1:9100"]["macos-thermal"];
    assert.equal(entry.totalCalls, 4);
    assert.equal(entry.distinctBuckets, 4);
    assert.equal(entry.shannonEntropyBits, 2);
    routerOk.closeAll();
  } finally {
    router.closeAll();
    fs.rmSync(tracesDir, { recursive: true, force: true });
  }
});
