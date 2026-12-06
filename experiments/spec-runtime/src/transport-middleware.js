import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_TRACES_DIR = path.join(ROOT, ".cache", "traces");
export const TRACE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const MAX_BUCKETS_PER_KEY = 4096;
const TELEMETRY_WINDOW_MS = 10_000;
const VOLATILE_KEYS = new Set([
  "ts",
  "measuredAt",
  "timestamp",
  "recordedAt",
  "stoppedAt",
  "durationMs",
  "offsetMs",
  "seq",
  "remaining",
]);

const THERMAL_RAMP_STEPS = [
  {
    thermalState: "nominal",
    thermalLevel: 0,
    lowPowerMode: false,
    powerSource: "ac",
    batteryPercent: 95,
    charging: true,
    remaining: null,
  },
  {
    thermalState: "fair",
    thermalLevel: 1,
    lowPowerMode: false,
    powerSource: "battery",
    batteryPercent: 72,
    charging: false,
    remaining: "4:15",
  },
  {
    thermalState: "serious",
    thermalLevel: 2,
    lowPowerMode: true,
    powerSource: "battery",
    batteryPercent: 45,
    charging: false,
    remaining: "1:50",
  },
  {
    thermalState: "critical",
    thermalLevel: 3,
    lowPowerMode: true,
    powerSource: "battery",
    batteryPercent: 18,
    charging: false,
    remaining: "0:32",
  },
];

const AMBIENT_SWEEP_STEPS = [
  { luxBucket: 5, level: "dark", brightnessStep: 0.2 },
  { luxBucket: 30, level: "dim", brightnessStep: 0.4 },
  { luxBucket: 180, level: "indoor", brightnessStep: 0.6 },
  { luxBucket: 650, level: "bright", brightnessStep: 0.8 },
  { luxBucket: 2500, level: "sunlight", brightnessStep: 1.0 },
];

function buildBleCorrupt16BitFrame(step, serviceUuid, charUuid) {
  const idx = step % 5;
  const base = {
    mode: "simulator",
    faultPreset: "ble-corrupt-16bit",
    deviceName: "Coros HR Fault Simulator",
    serviceUuid,
    charUuid,
    ts: Date.now(),
  };

  if (idx === 0) {
    // Malformed short packet: flags indicate uint16 BPM + RR-interval, but only 1 byte present.
    return { ...base, event: "reading", bytes: [0x17] };
  }
  if (idx === 1) {
    // Malformed short packet: missing high byte of uint16 BPM.
    return { ...base, event: "reading", bytes: [0x17, 0x90] };
  }
  if (idx === 2) {
    // Valid 16-bit LE BPM (168 = 0x00A8) + RR-interval (366 = 0x016E in 1/1024s units).
    const bpm = 168;
    const rrUnits = Math.round((60 / bpm) * 1024);
    return {
      ...base,
      event: "reading",
      bytes: [0x17, bpm & 0xff, (bpm >> 8) & 0xff, rrUnits & 0xff, (rrUnits >> 8) & 0xff],
    };
  }
  if (idx === 3) {
    // Simulated GATT stream error event.
    return {
      ...base,
      event: "error",
      message: `GATT characteristic ${charUuid} notification error: truncated frame`,
    };
  }
  // Valid 16-bit LE BPM (>255 to exercise non-zero high byte: 262 = 0x0106) + RR-interval (235 = 0x00EB).
  const bpm = 262;
  const rrUnits = Math.round((60 / bpm) * 1024);
  return {
    ...base,
    event: "reading",
    bytes: [0x17, bpm & 0xff, (bpm >> 8) & 0xff, rrUnits & 0xff, (rrUnits >> 8) & 0xff],
  };
}

export const FAULT_PRESETS = Object.freeze({
  "thermal-ramp": Object.freeze({
    id: "thermal-ramp",
    transport: "macos-thermal",
    description: "Cycles simulated macos-thermal snapshots through nominal -> fair -> serious -> critical.",
  }),
  "ble-corrupt-16bit": Object.freeze({
    id: "ble-corrupt-16bit",
    transport: "ble-gatt",
    description: "Injects malformed short BLE packets followed by valid 16-bit LE BPM + RR-interval frames and error events.",
  }),
  "ambient-sweep": Object.freeze({
    id: "ambient-sweep",
    transport: "macos-ambient-light",
    description: "Sweeps macos-ambient-light across all 5 quantized lux buckets (5, 30, 180, 650, 2500).",
  }),
  "permission-revoked": Object.freeze({
    id: "permission-revoked",
    transport: null,
    errorCode: "ConsentRevoked",
    description: "Rejects transport calls and subscriptions with a ConsentRevoked error.",
  }),
  "ipc-latency-250ms": Object.freeze({
    id: "ipc-latency-250ms",
    transport: null,
    latencyMs: 250,
    description: "Injects deterministic 250ms latency before fulfilling transport operations.",
  }),
});

export function validateTraceSlug(slug) {
  if (typeof slug !== "string" || !TRACE_SLUG_RE.test(slug)) {
    const err = new Error(`Invalid trace slug '${String(slug)}': expected lowercase /^[a-z0-9][a-z0-9-]{0,63}$/`);
    err.code = "InvalidTraceSlug";
    throw err;
  }
  return slug;
}

function resolveTracePath(slug, dir = DEFAULT_TRACES_DIR) {
  const safeSlug = validateTraceSlug(slug);
  const baseDir = path.resolve(dir);
  const target = path.resolve(baseDir, `${safeSlug}.json`);
  const rel = path.relative(baseDir, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel !== `${safeSlug}.json`) {
    const err = new Error(`Trace path escapes tracesDir for slug '${safeSlug}'`);
    err.code = "InvalidTracePath";
    throw err;
  }
  return target;
}

function cloneSafe(value) {
  if (value === undefined) return undefined;
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return null;
    }
  }
}

function sleep(ms, signal = null) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function canonicalizeForBucket(value, depth = 0) {
  if (value === null || typeof value !== "object") return value;
  if (depth > 4) return "[nested]";
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForBucket(item, depth + 1));
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (VOLATILE_KEYS.has(key)) continue;
    out[key] = canonicalizeForBucket(value[key], depth + 1);
  }
  return out;
}

export function extractQuantizedBucketKey(transport, payload) {
  if (payload === null || payload === undefined) return null;
  if (typeof payload !== "object") return String(payload);

  if (transport === "macos-ambient-light" || Object.prototype.hasOwnProperty.call(payload, "luxBucket")) {
    return JSON.stringify({
      luxBucket: payload.luxBucket ?? null,
      level: payload.level ?? null,
      brightnessStep: payload.brightnessStep ?? null,
    });
  }

  if (transport === "macos-thermal" || Object.prototype.hasOwnProperty.call(payload, "thermalState")) {
    return JSON.stringify({
      thermalState: payload.thermalState ?? null,
      thermalLevel: payload.thermalLevel ?? null,
      lowPowerMode: Boolean(payload.lowPowerMode),
      powerSource: payload.powerSource ?? null,
    });
  }

  if (transport === "ble-gatt") {
    if (payload.event === "reading" && Array.isArray(payload.bytes)) {
      return JSON.stringify({ event: "reading", bytes: payload.bytes });
    }
    if (typeof payload.event === "string") {
      return JSON.stringify({
        event: payload.event,
        state: payload.state ?? null,
        message: payload.message ?? null,
      });
    }
    if (Array.isArray(payload.devices)) {
      return JSON.stringify({
        mode: payload.mode ?? null,
        state: payload.state ?? null,
        devices: payload.devices.map((d) => d?.id ?? null),
      });
    }
  }

  if (transport === "macos-haptics" && Object.prototype.hasOwnProperty.call(payload, "pattern")) {
    return JSON.stringify({
      ok: Boolean(payload.ok),
      pattern: payload.pattern ?? null,
    });
  }

  return JSON.stringify(canonicalizeForBucket(payload));
}

export function computeShannonEntropy(bucketCounts) {
  let total = 0;
  for (const count of bucketCounts.values()) {
    if (count > 0) total += count;
  }
  if (total <= 0 || bucketCounts.size <= 1) return 0;

  let entropy = 0;
  for (const count of bucketCounts.values()) {
    if (count <= 0) continue;
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  const rounded = Math.round(entropy * 10_000) / 10_000;
  return rounded === 0 ? 0 : rounded;
}

export function createTransportMiddleware({ tracesDir = DEFAULT_TRACES_DIR } = {}) {
  let faultState = {
    active: false,
    preset: null,
    latencyMs: 0,
    errorCode: null,
    errorMessage: null,
    transport: null,
  };

  let thermalRampCursor = 0;
  let ambientSweepCursor = 0;
  let bleCorruptCursor = 0;

  let recording = null;
  let replay = null;
  const activeReplayStoppers = new Set();

  // Map<`${origin}::${transport}`, TelemetryRecord>
  const telemetryMap = new Map();

  function getOrCreateTelemetry(origin, transport) {
    const normOrigin = String(origin || "unknown");
    const normTransport = String(transport || "unknown");
    const key = `${normOrigin}::${normTransport}`;
    let rec = telemetryMap.get(key);
    if (!rec) {
      rec = {
        origin: normOrigin,
        transport: normTransport,
        totalCalls: 0,
        totalEmissions: 0,
        errorCount: 0,
        recentCallTimestamps: [],
        bucketCounts: new Map(),
        lastUpdatedAt: null,
      };
      telemetryMap.set(key, rec);
    }
    return rec;
  }

  function pruneRecentCalls(rec, now) {
    const cutoff = now - TELEMETRY_WINDOW_MS;
    while (rec.recentCallTimestamps.length > 0 && rec.recentCallTimestamps[0] < cutoff) {
      rec.recentCallTimestamps.shift();
    }
  }

  function recordBucketSample(rec, transport, payload) {
    const bucketKey = extractQuantizedBucketKey(transport, payload);
    if (bucketKey === null) return;
    if (rec.bucketCounts.has(bucketKey)) {
      rec.bucketCounts.set(bucketKey, rec.bucketCounts.get(bucketKey) + 1);
    } else if (rec.bucketCounts.size < MAX_BUCKETS_PER_KEY) {
      rec.bucketCounts.set(bucketKey, 1);
    }
  }

  function recordCall({ origin, transport, method, ok = true, error = null, payload = undefined } = {}) {
    const now = Date.now();
    const rec = getOrCreateTelemetry(origin, transport);
    rec.totalCalls += 1;
    rec.recentCallTimestamps.push(now);
    pruneRecentCalls(rec, now);
    if (!ok || error) {
      rec.errorCount += 1;
    } else if (payload !== undefined) {
      recordBucketSample(rec, transport, payload);
    }
    rec.lastUpdatedAt = now;
    void method;
  }

  function recordEmission({ origin, transport, method, payload = undefined } = {}) {
    const now = Date.now();
    const rec = getOrCreateTelemetry(origin, transport);
    rec.totalEmissions += 1;
    if (payload && typeof payload === "object" && payload.event === "error") {
      rec.errorCount += 1;
    }
    if (payload !== undefined) {
      recordBucketSample(rec, transport, payload);
    }
    rec.lastUpdatedAt = now;
    void method;
  }

  function getTelemetrySnapshot() {
    const now = Date.now();
    const entries = [];
    const byOrigin = {};
    let totalCalls = 0;
    let totalEmissions = 0;
    let errorCount = 0;

    for (const rec of telemetryMap.values()) {
      pruneRecentCalls(rec, now);
      const callsLast10s = rec.recentCallTimestamps.length;
      const callsPerSec = Math.round((callsLast10s / (TELEMETRY_WINDOW_MS / 1000)) * 1000) / 1000;
      const distinctBuckets = rec.bucketCounts.size;
      const shannonEntropyBits = computeShannonEntropy(rec.bucketCounts);

      const entry = {
        origin: rec.origin,
        transport: rec.transport,
        totalCalls: rec.totalCalls,
        totalEmissions: rec.totalEmissions,
        errorCount: rec.errorCount,
        callsLast10s,
        callsPerSec,
        distinctBuckets,
        shannonEntropyBits,
        lastUpdatedAt: rec.lastUpdatedAt,
      };
      entries.push(entry);
      if (!byOrigin[rec.origin]) byOrigin[rec.origin] = {};
      byOrigin[rec.origin][rec.transport] = entry;

      totalCalls += rec.totalCalls;
      totalEmissions += rec.totalEmissions;
      errorCount += rec.errorCount;
    }

    entries.sort((a, b) => a.origin.localeCompare(b.origin) || a.transport.localeCompare(b.transport));
    return {
      generatedAt: now,
      entries,
      byOrigin,
      totals: {
        totalCalls,
        totalEmissions,
        errorCount,
        origins: Object.keys(byOrigin).length,
      },
    };
  }

  function resetTelemetry() {
    telemetryMap.clear();
  }

  function nextThermalRampSnapshot() {
    const step = THERMAL_RAMP_STEPS[thermalRampCursor % THERMAL_RAMP_STEPS.length];
    thermalRampCursor += 1;
    return {
      ...step,
      simulated: true,
      faultPreset: "thermal-ramp",
      measuredAt: Date.now(),
    };
  }

  function nextAmbientSweepReading() {
    const step = AMBIENT_SWEEP_STEPS[ambientSweepCursor % AMBIENT_SWEEP_STEPS.length];
    ambientSweepCursor += 1;
    return {
      ...step,
      quantized: true,
      source: "fault:ambient-sweep",
      faultPreset: "ambient-sweep",
      measuredAt: Date.now(),
    };
  }

  function nextBleCorruptFrame(params = {}) {
    const serviceUuid = String(params?.serviceUuid || "180D").trim().replace(/^0x/i, "").toUpperCase();
    const charUuid = String(params?.charUuid || "2A37").trim().replace(/^0x/i, "").toUpperCase();
    const frame = buildBleCorrupt16BitFrame(bleCorruptCursor, serviceUuid, charUuid);
    bleCorruptCursor += 1;
    return frame;
  }

  function setFaults({
    preset = null,
    latencyMs = 0,
    errorCode = null,
    errorMessage = null,
    transport = null,
    active = true,
  } = {}) {
    if (preset !== null && preset !== undefined) {
      if (typeof preset !== "string" || !Object.prototype.hasOwnProperty.call(FAULT_PRESETS, preset)) {
        const err = new Error(`Unknown fault preset '${String(preset)}'`);
        err.code = "InvalidFaultPreset";
        throw err;
      }
    }

    const numericLatency = Number(latencyMs ?? 0);
    if (!Number.isFinite(numericLatency) || numericLatency < 0) {
      const err = new Error(`Invalid latencyMs '${String(latencyMs)}': expected non-negative finite number`);
      err.code = "InvalidFaultConfig";
      throw err;
    }

    const presetDef = preset ? FAULT_PRESETS[preset] : null;
    const effectiveLatencyMs =
      preset === "ipc-latency-250ms" && numericLatency === 0
        ? presetDef.latencyMs
        : Math.round(numericLatency);
    const effectiveErrorCode =
      errorCode ?? (preset === "permission-revoked" ? presetDef.errorCode : null);
    const effectiveErrorMessage =
      errorMessage ?? (preset === "permission-revoked" ? "ConsentRevoked: simulated permission revocation fault" : null);
    const effectiveTransport = transport ? String(transport) : null;

    thermalRampCursor = 0;
    ambientSweepCursor = 0;
    bleCorruptCursor = 0;

    faultState = {
      active: Boolean(active),
      preset: preset || null,
      latencyMs: effectiveLatencyMs,
      errorCode: effectiveErrorCode,
      errorMessage: effectiveErrorMessage,
      transport: effectiveTransport,
    };

    return getFaultState();
  }

  function clearFaults() {
    thermalRampCursor = 0;
    ambientSweepCursor = 0;
    bleCorruptCursor = 0;
    faultState = {
      active: false,
      preset: null,
      latencyMs: 0,
      errorCode: null,
      errorMessage: null,
      transport: null,
    };
    return getFaultState();
  }

  function getFaultState() {
    return { ...faultState };
  }

  function faultMatchesTransport(transport) {
    if (!faultState.active) return false;
    if (faultState.transport && faultState.transport !== transport) return false;
    return true;
  }

  function startRecording(slug) {
    const safeSlug = validateTraceSlug(slug);
    if (recording) {
      throw new Error(`Recording already in progress for '${recording.slug}'`);
    }
    recording = {
      slug: safeSlug,
      startedAt: Date.now(),
      events: [],
    };
    return getRecorderState();
  }

  function stopRecording(dir = tracesDir) {
    if (!recording) {
      throw new Error("No active recording to stop");
    }
    const { slug, startedAt, events } = recording;
    const targetPath = resolveTracePath(slug, dir);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const trace = {
      slug,
      recordedAt: new Date(startedAt).toISOString(),
      stoppedAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
      eventCount: events.length,
      events,
    };
    fs.writeFileSync(targetPath, JSON.stringify(trace, null, 2), "utf8");
    recording = null;
    return trace;
  }

  function listTraces(dir = tracesDir) {
    if (!fs.existsSync(dir)) return [];
    const baseDir = path.resolve(dir);
    const out = [];
    for (const name of fs.readdirSync(baseDir)) {
      if (!name.endsWith(".json")) continue;
      const slug = name.slice(0, -5);
      if (!TRACE_SLUG_RE.test(slug)) continue;
      try {
        const full = resolveTracePath(slug, baseDir);
        const data = JSON.parse(fs.readFileSync(full, "utf8"));
        const events = Array.isArray(data.events) ? data.events : [];
        out.push({
          slug: data.slug || slug,
          recordedAt: data.recordedAt || null,
          stoppedAt: data.stoppedAt || null,
          durationMs: Number(data.durationMs || 0),
          eventCount: Number(data.eventCount ?? events.length),
          transports: [...new Set(events.map((e) => e?.transport).filter(Boolean))],
        });
      } catch {
        // Ignore unreadable/corrupt trace JSON files.
      }
    }
    return out.sort((a, b) => String(b.recordedAt || "").localeCompare(String(a.recordedAt || "")));
  }

  function getTrace(slug, dir = tracesDir) {
    const targetPath = resolveTracePath(slug, dir);
    if (!fs.existsSync(targetPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(targetPath, "utf8"));
    } catch {
      return null;
    }
  }

  function deleteTrace(slug, dir = tracesDir) {
    const targetPath = resolveTracePath(slug, dir);
    if (!fs.existsSync(targetPath)) return false;
    fs.unlinkSync(targetPath);
    return true;
  }

  function stopReplay() {
    const prevSlug = replay ? replay.trace.slug : null;
    for (const stopFn of [...activeReplayStoppers]) {
      try {
        stopFn();
      } catch {}
    }
    activeReplayStoppers.clear();
    replay = null;
    return { stopped: prevSlug !== null, slug: prevSlug };
  }

  function startReplay(slugOrTrace, { speed = 1, loop = false, dir = tracesDir } = {}) {
    const numericSpeed = Number(speed);
    if (!Number.isFinite(numericSpeed) || numericSpeed <= 0) {
      throw new Error(`Invalid replay speed '${String(speed)}': expected positive finite number`);
    }

    let trace;
    if (typeof slugOrTrace === "string") {
      trace = getTrace(slugOrTrace, dir);
      if (!trace) {
        const err = new Error(`Trace not found: '${slugOrTrace}'`);
        err.code = "TraceNotFound";
        throw err;
      }
    } else if (slugOrTrace && typeof slugOrTrace === "object" && Array.isArray(slugOrTrace.events)) {
      trace = cloneSafe(slugOrTrace);
      if (!trace.slug) trace.slug = "inline-trace";
    } else {
      throw new Error("startReplay expects a valid trace slug or trace object with an events array");
    }

    stopReplay();
    replay = {
      trace,
      speed: numericSpeed,
      loop: Boolean(loop),
      startedAt: Date.now(),
      callCursors: new Map(), // `${transport}::${method}` -> number
    };
    return getRecorderState();
  }

  function getRecorderState() {
    return {
      recording: Boolean(recording),
      recordingSlug: recording ? recording.slug : null,
      recordedEvents: recording ? recording.events.length : 0,
      recordingStartedAt: recording ? recording.startedAt : null,
      replaying: Boolean(replay),
      replaySlug: replay ? replay.trace.slug : null,
      replaySpeed: replay ? replay.speed : 1,
      replayLoop: replay ? replay.loop : false,
      replayEventCount: replay ? replay.trace.events.length : 0,
    };
  }

  function pushRecordedEvent(entry) {
    if (!recording || replay) return;
    recording.events.push({
      seq: recording.events.length,
      offsetMs: Math.max(0, Date.now() - recording.startedAt),
      ...entry,
    });
  }

  async function interceptCall({ origin, transport, method, params = {} }, liveCallFn) {
    const faultApplies = faultMatchesTransport(transport);

    if (faultApplies && faultState.latencyMs > 0) {
      await sleep(faultState.latencyMs);
    }

    if (faultApplies && faultState.errorCode) {
      const code = faultState.errorCode;
      const err = new Error(faultState.errorMessage || `${code}: simulated fault on ${transport}.${method}`);
      err.code = code;
      recordCall({ origin, transport, method, ok: false, error: code });
      pushRecordedEvent({
        kind: "call",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        ok: false,
        error: { code, message: err.message },
      });
      throw err;
    }

    if (faultApplies && faultState.preset === "thermal-ramp" && transport === "macos-thermal" && method === "readSnapshot") {
      const result = nextThermalRampSnapshot();
      recordCall({ origin, transport, method, ok: true, payload: result });
      pushRecordedEvent({
        kind: "call",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        ok: true,
        response: cloneSafe(result),
        error: null,
      });
      return result;
    }

    if (faultApplies && faultState.preset === "ambient-sweep" && transport === "macos-ambient-light" && method === "readQuantized") {
      const result = nextAmbientSweepReading();
      recordCall({ origin, transport, method, ok: true, payload: result });
      pushRecordedEvent({
        kind: "call",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        ok: true,
        response: cloneSafe(result),
        error: null,
      });
      return result;
    }

    if (faultApplies && faultState.preset === "ble-corrupt-16bit" && transport === "ble-gatt" && method === "listDevices") {
      const result = {
        mode: "simulator",
        state: "poweredOn",
        faultPreset: "ble-corrupt-16bit",
        devices: [
          {
            id: "sim-corrupt-hrm-01",
            name: "Coros HR Fault Simulator (0x180D)",
            rssi: -64,
          },
        ],
      };
      recordCall({ origin, transport, method, ok: true, payload: result });
      pushRecordedEvent({
        kind: "call",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        ok: true,
        response: cloneSafe(result),
        error: null,
      });
      return result;
    }

    if (replay) {
      const matching = replay.trace.events.filter(
        (ev) => ev?.kind === "call" && ev.transport === transport && ev.method === method,
      );
      if (matching.length === 0) {
        const err = new Error(`ReplayMiss: no recorded call for ${transport}.${method} in trace '${replay.trace.slug}'`);
        err.code = "ReplayMiss";
        recordCall({ origin, transport, method, ok: false, error: err.code });
        throw err;
      }
      const cursorKey = `${transport}::${method}`;
      const cursor = replay.callCursors.get(cursorKey) || 0;
      let picked;
      if (cursor < matching.length) {
        picked = matching[cursor];
        replay.callCursors.set(cursorKey, cursor + 1);
      } else if (replay.loop) {
        picked = matching[0];
        replay.callCursors.set(cursorKey, 1);
      } else {
        picked = matching[matching.length - 1];
      }

      if (picked.ok === false) {
        const err = new Error(picked.error?.message || `Replayed error on ${transport}.${method}`);
        if (picked.error?.code) err.code = picked.error.code;
        recordCall({ origin, transport, method, ok: false, error: err.code || err.message });
        throw err;
      }
      const result = cloneSafe(picked.response);
      recordCall({ origin, transport, method, ok: true, payload: result });
      return result;
    }

    try {
      const result = await liveCallFn();
      recordCall({ origin, transport, method, ok: true, payload: result });
      pushRecordedEvent({
        kind: "call",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        ok: true,
        response: cloneSafe(result),
        error: null,
      });
      return result;
    } catch (err) {
      recordCall({ origin, transport, method, ok: false, error: err?.code || err?.message });
      pushRecordedEvent({
        kind: "call",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        ok: false,
        error: {
          code: err?.code || null,
          message: String(err?.message || err),
        },
      });
      throw err;
    }
  }

  async function interceptSubscribe({ origin, transport, method, params = {}, emit, signal }, liveSubscribeFn) {
    const faultApplies = faultMatchesTransport(transport);

    if (faultApplies && faultState.latencyMs > 0) {
      await sleep(faultState.latencyMs, signal);
      if (signal?.aborted) return () => {};
    }

    if (faultApplies && faultState.errorCode) {
      const code = faultState.errorCode;
      const err = new Error(faultState.errorMessage || `${code}: simulated fault on ${transport}.${method}`);
      err.code = code;
      recordCall({ origin, transport, method: `subscribe:${method}`, ok: false, error: code });
      throw err;
    }

    let stopped = false;
    const wrappedEmit = (payload) => {
      if (stopped || signal?.aborted) return;
      recordEmission({ origin, transport, method, payload });
      pushRecordedEvent({
        kind: "emission",
        origin,
        transport,
        method,
        params: cloneSafe(params),
        payload: cloneSafe(payload),
      });
      emit(payload);
    };

    const startSyntheticStream = (produceFrame, defaultIntervalMs) => {
      const rawInterval = Number(params?.intervalMs);
      const intervalMs = Number.isFinite(rawInterval) && rawInterval > 0
        ? Math.max(15, Math.min(60_000, rawInterval))
        : defaultIntervalMs;
      recordCall({ origin, transport, method: `subscribe:${method}`, ok: true });
      wrappedEmit(produceFrame());
      const timer = setInterval(() => {
        if (stopped || signal?.aborted) return;
        wrappedEmit(produceFrame());
      }, intervalMs);
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    };

    if (faultApplies && faultState.preset === "thermal-ramp" && transport === "macos-thermal" && method === "watch") {
      return startSyntheticStream(() => nextThermalRampSnapshot(), 150);
    }

    if (faultApplies && faultState.preset === "ambient-sweep" && transport === "macos-ambient-light" && method === "watch") {
      return startSyntheticStream(() => nextAmbientSweepReading(), 150);
    }

    if (faultApplies && faultState.preset === "ble-corrupt-16bit" && transport === "ble-gatt" && method === "subscribeCharacteristic") {
      return startSyntheticStream(() => nextBleCorruptFrame(params), 100);
    }

    if (replay) {
      const activeReplay = replay;
      const matching = activeReplay.trace.events.filter(
        (ev) => ev?.kind === "emission" && ev.transport === transport && ev.method === method,
      );
      recordCall({ origin, transport, method: `subscribe:${method}`, ok: true });

      const timers = new Set();
      const stop = () => {
        if (stopped) return;
        stopped = true;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        activeReplayStoppers.delete(stop);
      };
      activeReplayStoppers.add(stop);
      signal?.addEventListener("abort", stop, { once: true });

      if (matching.length > 0) {
        const firstOffset = Number(matching[0].offsetMs || 0);
        const lastOffset = Number(matching[matching.length - 1].offsetMs || firstOffset);
        const spanMs = Math.max(0, lastOffset - firstOffset);
        const avgGapMs = matching.length > 1 ? Math.max(10, Math.round(spanMs / (matching.length - 1))) : 50;

        const scheduleCycle = () => {
          if (stopped || signal?.aborted) return;
          for (let i = 0; i < matching.length; i += 1) {
            const ev = matching[i];
            const relMs = Math.max(0, Number(ev.offsetMs || 0) - firstOffset);
            const delayMs = Math.max(0, Math.round(relMs / activeReplay.speed));
            const timer = setTimeout(() => {
              timers.delete(timer);
              if (stopped || signal?.aborted) return;
              wrappedEmit(cloneSafe(ev.payload));
            }, delayMs);
            timers.add(timer);
          }

          if (activeReplay.loop) {
            const loopDelayMs = Math.max(10, Math.round((spanMs + avgGapMs) / activeReplay.speed));
            const loopTimer = setTimeout(() => {
              timers.delete(loopTimer);
              scheduleCycle();
            }, loopDelayMs);
            timers.add(loopTimer);
          }
        };

        scheduleCycle();
      }

      return stop;
    }

    try {
      const stopInner = await liveSubscribeFn(wrappedEmit, signal);
      recordCall({ origin, transport, method: `subscribe:${method}`, ok: true });
      const stop = () => {
        if (stopped) return;
        stopped = true;
        if (typeof stopInner === "function") stopInner();
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    } catch (err) {
      recordCall({ origin, transport, method: `subscribe:${method}`, ok: false, error: err?.code || err?.message });
      throw err;
    }
  }

  function getStatus() {
    return {
      faults: getFaultState(),
      recorder: getRecorderState(),
      telemetry: getTelemetrySnapshot(),
      traces: listTraces(tracesDir),
      presets: Object.keys(FAULT_PRESETS),
    };
  }

  return {
    startRecording,
    stopRecording,
    listTraces,
    getTrace,
    deleteTrace,
    startReplay,
    stopReplay,
    getRecorderState,
    setFaults,
    clearFaults,
    getFaultState,
    recordCall,
    recordEmission,
    getTelemetrySnapshot,
    resetTelemetry,
    interceptCall,
    interceptSubscribe,
    getStatus,
  };
}
