import assert from "node:assert/strict";
import vm from "node:vm";

function resolveMount(navigatorObj, mountPath) {
  const parts = String(mountPath || "").split(".");
  if (parts[0] === "navigator") parts.shift();
  let cur = navigatorObj;
  for (const key of parts) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = cur[key];
  }
  return cur;
}

function createSandbox(spec) {
  const calls = [];
  let activeSubs = 0;
  let totalSubsCreated = 0;
  let subCallback = null;

  class MockCustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }

  const sandbox = {
    navigator: {
      userActivation: { isActive: true, hasBeenActive: true },
    },
    EventTarget,
    Event,
    CustomEvent: MockCustomEvent,
    AbortController,
    AbortSignal,
    DataView,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    DOMException,
    Error,
    TypeError,
    Math,
    Date,
    JSON,
    Promise,
    setTimeout,
    clearTimeout,
    console,
    __specRuntimeCall: async (transport, method, params = {}) => {
      calls.push({ kind: "call", transport, method, params });
      if (transport === "ble-gatt" && method === "listDevices") {
        return { mode: "simulator", state: "poweredOn", devices: [{ id: "sim-1", name: "Mock HR", rssi: -50 }] };
      }
      if (transport === "macos-haptics" && method === "perform") {
        if (!params?.userActivation) throw new Error("UserActivationRequired");
        return { ok: true, pattern: params.pattern || "generic", simulated: true, ts: Date.now() };
      }
      if (transport === "macos-thermal" && method === "readSnapshot") {
        return {
          thermalState: "nominal",
          thermalLevel: 0,
          lowPowerMode: false,
          powerSource: "battery",
          batteryPercent: 85,
          charging: false,
          remaining: "9:00",
          measuredAt: Date.now(),
        };
      }
      if (transport === "macos-ambient-light" && method === "readQuantized") {
        return { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock", measuredAt: Date.now() };
      }
      throw new Error(`Unexpected mock call: ${transport}.${method}`);
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      calls.push({ kind: "subscribe", transport, method, params });
      activeSubs += 1;
      totalSubsCreated += 1;
      subCallback = onEvent;
      if (transport === "macos-thermal") {
        queueMicrotask(() => onEvent({ thermalState: "fair", thermalLevel: 1, lowPowerMode: false, powerSource: "battery", batteryPercent: 80, charging: false, measuredAt: Date.now() }));
      } else if (transport === "macos-ambient-light") {
        queueMicrotask(() => onEvent({ luxBucket: 650, level: "bright", brightnessStep: 0.8, quantized: true, measuredAt: Date.now() }));
      }
      return () => {
        activeSubs = Math.max(0, activeSubs - 1);
      };
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  return {
    ctx,
    sandbox,
    calls,
    emitSubEvent: (evt) => subCallback?.(evt),
    stats: () => ({ activeSubs, totalSubsCreated }),
    mount: () => resolveMount(sandbox.navigator, spec.mount),
  };
}

export async function verifySynthesizedShim(spec, code) {
  const start = Date.now();
  const assertions = [];
  const pass = (name) => assertions.push({ name, ok: true });
  const env = createSandbox(spec);

  try {
    const script = new vm.Script(code, { filename: `${spec.transport}-shim.js` });
    script.runInContext(env.ctx, { timeout: 1000 });
    const api = env.mount();
    assert.ok(api && typeof api === "object", `${spec.mount} must be defined on navigator`);
    pass(`mount ${spec.mount} exists`);

    if (spec.transport === "ble-gatt") {
      assert.equal(typeof api.start, "function", "heartRate.start() required");
      assert.equal(typeof api.stop, "function", "heartRate.stop() required");
      assert.equal(typeof api.parseMeasurement, "function", "heartRate.parseMeasurement() required");

      const p8 = api.parseMeasurement(new Uint8Array([0x06, 72]));
      assert.equal(p8.bpm, 72);
      assert.equal(p8.sensorContact, true);
      pass("parses 8-bit 0x2A37 BPM + contact");

      const p16 = api.parseMeasurement(new Uint8Array([0x01, 0x2c, 0x01]));
      assert.equal(p16.bpm, 300);
      pass("parses 16-bit LE 0x2A37 BPM");

      const prr = api.parseMeasurement(new Uint8Array([0x16, 68, 0x00, 0x04]));
      assert.equal(prr.bpm, 68);
      assert.ok(Array.isArray(prr.rrIntervals) && prr.rrIntervals.length === 1);
      assert.equal(Math.round(prr.rrIntervals[0]), 1000);
      pass("parses RR-intervals in 1/1024s units");

      const ac = new AbortController();
      let seenReading = null;
      api.addEventListener?.("reading", (e) => {
        seenReading = e.detail || api;
      });
      await api.start({ signal: ac.signal });
      env.emitSubEvent({ event: "reading", deviceName: "Mock HR", bytes: [0x06, 84], ts: Date.now() });
      assert.equal(api.bpm, 84);
      assert.ok(seenReading !== null || api.bpm === 84);
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must unsubscribe BLE stream");
      pass("start() + live packet + AbortSignal cleanup");
    } else if (spec.transport === "macos-haptics") {
      assert.equal(typeof api.pulse, "function", "haptics.pulse() required");
      assert.equal(typeof api.playPattern, "function", "haptics.playPattern() required");
      assert.equal(typeof api.stop, "function", "haptics.stop() required");

      const r = await api.pulse("alignment");
      assert.equal(r.ok, true);
      pass("pulse('alignment') invokes macos-haptics transport");

      await assert.rejects(() => api.pulse("invalid-pattern"), TypeError);
      pass("rejects invalid pattern with TypeError");

      const ac = new AbortController();
      const seq = api.playPattern(["generic", "levelChange"], 60, { signal: ac.signal });
      ac.abort();
      await seq.catch(() => {});
      pass("playPattern() handles AbortSignal");
    } else if (spec.transport === "macos-thermal") {
      assert.equal(typeof api.read, "function", "thermal.read() required");
      assert.equal(typeof api.watch, "function", "thermal.watch() required");

      const snap = await api.read();
      assert.equal(snap.thermalState, "nominal");
      assert.equal(api.state, "nominal");
      pass("read() updates state and returns snapshot");

      const ac = new AbortController();
      await api.watch({ intervalMs: 1000, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(api.state, "fair");
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop thermal watch");
      pass("watch() streams updates and cleans up on AbortSignal");
    } else if (spec.transport === "macos-ambient-light") {
      assert.equal(typeof api.read, "function", "ambientLight.read() required");
      assert.equal(typeof api.start, "function", "ambientLight.start() required");
      assert.equal(typeof api.stop, "function", "ambientLight.stop() required");

      const snap = await api.read();
      assert.equal(snap.quantized, true);
      assert.equal(snap.illuminance, 180);
      assert.equal(api.level, "indoor");
      pass("read() preserves quantized illuminance bucket");

      const ac = new AbortController();
      await api.start({ intervalMs: 1000, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(api.illuminance, 650);
      assert.equal(api.level, "bright");
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop ambient light watcher");
      pass("start() + live bucket transition + AbortSignal cleanup");
    }

    return {
      ok: true,
      passed: assertions.length,
      failed: 0,
      assertions,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      passed: assertions.length,
      failed: 1,
      assertions: [...assertions, { name: "contract", ok: false, error: String(err?.message || err) }],
      error: String(err?.stack || err?.message || err).slice(0, 600),
      durationMs: Date.now() - start,
    };
  }
}
