import vm from "node:vm";
import { parseWebIdlContract } from "./idl-studio.js";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";
import { mockRuntimeCall, mockRuntimeSubscribe } from "./verifier.js";

const VALID_LUX_BUCKETS = new Set([5, 30, 180, 650, 2500]);
const TIMESTAMP_KEY_RE = /^(?:ts|time|timestamp|measuredAt|lastTriggerAt|updatedAt|createdAt)$/i;
const ACTUATION_METHOD_RE = /^(?:trigger|pulse|tap|buzz|vibrate|perform|detent|click|play|sequence|pattern)/i;
const READ_METHOD_RE = /^(?:read|check|get|status|list|snapshot|measure|sample|inspect|takeRecords)/i;
const WATCH_METHOD_RE = /^(?:watch|start|observe|subscribe|connect)/i;
const STOP_METHOD_RE = /^(?:stop|disconnect|unobserve|cancel|close)/i;
const SENSITIVE_TRANSPORTS = new Set([
  "macos-haptics",
  "macos-thermal",
  "macos-ambient-light",
  "ble-gatt",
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
]);

function resolveMount(sandbox, mountPath) {
  const parts = String(mountPath || "").split(".");
  let cur = sandbox.navigator;
  if (parts[0] === "window" || parts[0] === "self" || parts[0] === "globalThis") {
    parts.shift();
    cur = sandbox.window;
  } else if (parts[0] === "navigator") {
    parts.shift();
    cur = sandbox.navigator;
  } else {
    cur = sandbox.window;
  }
  for (const key of parts) {
    if (!cur || (typeof cur !== "object" && typeof cur !== "function")) return undefined;
    cur = cur[key];
  }
  return cur;
}

async function invokeWithTimeout(fn, timeoutMs = 300) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Probe invocation timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function normalizeAllowedTransports(spec, allowedTransports) {
  if (Array.isArray(allowedTransports)) {
    return [...new Set(allowedTransports.map((t) => String(t || "").trim()).filter(Boolean))];
  }
  const raw = spec?.transport;
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((t) => String(t || "").trim()).filter((t) => t && t !== "auto" && t !== "pure-js"))];
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "auto" || trimmed === "pure-js") return [];
    return [...new Set(trimmed.split(",").map((t) => t.trim()).filter(Boolean))];
  }
  return [];
}

function createAuditSandbox({
  crossOriginIframe = false,
  userActivation = true,
  visibilityState = "visible",
  sampleSequenceMode = "default",
  hapticsEnforceCooldown = false,
} = {}) {
  const calls = [];
  const mockState = {};
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeSubIds = new Set();
  let nextSubId = 0;
  let visibilityChecked = false;
  let visibilityListenerRegistered = false;
  let secureContextChecked = false;
  let permissionsPolicyChecked = false;

  const thermalSeq =
    sampleSequenceMode === "entropy"
      ? [
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "fair", thermalLevel: 1, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "fair", thermalLevel: 1, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
        ]
      : [
          { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false, powerSource: "battery", batteryPercent: 85, charging: false },
          { thermalState: "fair", thermalLevel: 1, lowPowerMode: false, powerSource: "battery", batteryPercent: 84, charging: false },
        ];

  const lightSeq =
    sampleSequenceMode === "entropy"
      ? [
          { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
          { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
          { luxBucket: 650, level: "bright", brightnessStep: 0.8, quantized: true, source: "mock" },
          { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
          { luxBucket: 30, level: "dim", brightnessStep: 0.3, quantized: true, source: "mock" },
          { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
          { luxBucket: 650, level: "bright", brightnessStep: 0.8, quantized: true, source: "mock" },
          { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
        ]
      : [
          { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
          { luxBucket: 650, level: "bright", brightnessStep: 0.8, quantized: true, source: "mock" },
        ];

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      fn(...args);
    }, ms);
    activeTimeouts.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    activeTimeouts.delete(id);
    clearTimeout(id);
  };
  const trackedSetInterval = (fn, ms, ...args) => {
    const id = setInterval(fn, ms, ...args);
    activeIntervals.add(id);
    return id;
  };
  const trackedClearInterval = (id) => {
    activeIntervals.delete(id);
    clearInterval(id);
  };

  class MockCustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }

  const docObj = {
    addEventListener(type) {
      if (type === "visibilitychange") visibilityListenerRegistered = true;
    },
    removeEventListener() {},
    featurePolicy: {
      allowsFeature() {
        permissionsPolicyChecked = true;
        return !crossOriginIframe;
      },
    },
    permissionsPolicy: {
      allowsFeature() {
        permissionsPolicyChecked = true;
        return !crossOriginIframe;
      },
    },
  };
  Object.defineProperty(docObj, "visibilityState", {
    enumerable: true,
    configurable: true,
    get() {
      visibilityChecked = true;
      return visibilityState;
    },
  });
  Object.defineProperty(docObj, "hidden", {
    enumerable: true,
    configurable: true,
    get() {
      visibilityChecked = true;
      return visibilityState === "hidden";
    },
  });

  const sandbox = {
    navigator: {
      userActivation: {
        isActive: Boolean(userActivation),
        hasBeenActive: Boolean(userActivation),
      },
    },
    document: docObj,
    location: crossOriginIframe
      ? { origin: "http://third-party.example", protocol: "http:", href: "http://third-party.example/frame" }
      : { origin: "https://app.example", protocol: "https:", href: "https://app.example/" },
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
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    queueMicrotask,
    console: { log() {}, warn() {}, error() {}, info() {} },
    performance: { now: () => Date.now() },
    __specInstalledApis: Object.create(null),
    __specCapturedUserActivation: Boolean(userActivation),
    __specRuntimeCall: async (transport, method, params = {}) => {
      calls.push({ kind: "call", transport, method, params: params && typeof params === "object" ? { ...params } : params });
      return mockRuntimeCall(transport, method, params, {
        state: mockState,
        thermalSeq,
        lightSeq,
        enforceHapticsCooldown: hapticsEnforceCooldown,
      });
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      calls.push({ kind: "subscribe", transport, method, params: params && typeof params === "object" ? { ...params } : params });
      const subId = ++nextSubId;
      const unsub = mockRuntimeSubscribe(transport, method, params, onEvent, {
        thermalSeq,
        lightSeq,
        autoEmitBle: true,
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        onUnsubscribe: () => {
          activeSubIds.delete(subId);
        },
      });
      activeSubIds.add(subId);
      return unsub;
    },
  };

  Object.defineProperty(sandbox, "isSecureContext", {
    enumerable: true,
    configurable: true,
    get() {
      secureContextChecked = true;
      return !crossOriginIframe;
    },
  });

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.top = crossOriginIframe ? { origin: "https://top-level.example", crossOrigin: true } : sandbox;
  sandbox.parent = sandbox.top;

  const ctx = vm.createContext(sandbox);
  return {
    ctx,
    sandbox,
    calls,
    getFlags: () => ({
      visibilityChecked,
      visibilityListenerRegistered,
      secureContextChecked,
      permissionsPolicyChecked,
      activeSubscriptions: activeSubIds.size,
    }),
    mount: (mountPath) => resolveMount(sandbox, mountPath),
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    },
  };
}

function loadApiIntoSandbox(env, spec, shimCode, idlContract) {
  const script = new vm.Script(String(shimCode || ""), {
    filename: `audit-${spec?.slug || "shim"}.js`,
  });
  script.runInContext(env.ctx, { timeout: 1000 });
  const rawApi = env.mount(spec?.mount || "");
  if (!rawApi || (typeof rawApi !== "object" && typeof rawApi !== "function")) {
    return { mounted: false, rawApi: null, surface: null, instance: null };
  }

  let instance = null;
  let surface = rawApi;
  if (typeof rawApi === "function" && (idlContract?.isConstructor || /^[A-Z]/.test(String(spec?.mount || "").split(".").pop() || ""))) {
    try {
      instance = new rawApi(() => {});
    } catch {
      try {
        instance = new rawApi();
      } catch {
        instance = null;
      }
    }
    surface = instance || rawApi.prototype || rawApi;
  }

  return { mounted: true, rawApi, surface, instance };
}

function discoverMethods(surface, idlContract) {
  const names = new Set();
  for (const m of idlContract?.methods || []) {
    if (!m.isStatic && m.name) names.add(m.name);
  }
  if (surface && (typeof surface === "object" || typeof surface === "function")) {
    for (const k of Object.keys(surface)) {
      if (typeof surface[k] === "function" && !["addEventListener", "removeEventListener", "dispatchEvent"].includes(k)) {
        names.add(k);
      }
    }
    const proto = Object.getPrototypeOf(surface);
    if (proto && proto !== Object.prototype && proto !== EventTarget.prototype) {
      for (const k of Object.getOwnPropertyNames(proto)) {
        if (k !== "constructor" && typeof surface[k] === "function" && !["addEventListener", "removeEventListener", "dispatchEvent"].includes(k)) {
          names.add(k);
        }
      }
    }
  }

  const all = [...names].filter((n) => typeof surface?.[n] === "function");
  const actuation = all.filter((n) => ACTUATION_METHOD_RE.test(n));
  const read = all.filter((n) => READ_METHOD_RE.test(n));
  const watch = all.filter((n) => WATCH_METHOD_RE.test(n));
  const stop = all.filter((n) => STOP_METHOD_RE.test(n));
  const callable = all.filter((n) => !STOP_METHOD_RE.test(n));

  return { all, actuation, read, watch, stop, callable };
}

function buildProbeArgsForMethod(methodName, idlContract, { abortControllers = [] } = {}) {
  const methodMeta = (idlContract?.methods || []).find((m) => m.name === methodName);
  if (/^(?:play|sequence|pattern)/i.test(methodName)) {
    const ac = new AbortController();
    abortControllers.push(ac);
    return [["alignment"], { intervalMs: 55, signal: ac.signal }];
  }
  if (ACTUATION_METHOD_RE.test(methodName)) {
    return ["alignment"];
  }
  if (/^(?:parse|decode)/i.test(methodName)) {
    return [new Uint8Array([0x06, 72])];
  }
  if (WATCH_METHOD_RE.test(methodName)) {
    const ac = new AbortController();
    abortControllers.push(ac);
    if (methodMeta && Number(methodMeta.requiredArgs || 0) > 0) {
      return ["cpu", { intervalMs: 1000, sampleInterval: 1000, signal: ac.signal }];
    }
    return [{ intervalMs: 1000, signal: ac.signal }];
  }
  return [];
}

async function cleanupSurface(surface, stopMethods, abortControllers) {
  for (const ac of abortControllers) {
    try {
      ac.abort();
    } catch {}
  }
  for (const stopName of stopMethods) {
    if (typeof surface?.[stopName] === "function") {
      await invokeWithTimeout(() => surface[stopName](), 150).catch(() => {});
    }
  }
}

function collectTransportEscapes(calls, allowedSet) {
  const escaped = [];
  for (const c of calls) {
    if (!allowedSet.has(c.transport)) {
      escaped.push(`${c.transport}.${c.method}`);
    }
  }
  return [...new Set(escaped)];
}

function normalizeSampleForEntropy(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(normalizeSampleForEntropy);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (TIMESTAMP_KEY_RE.test(key)) continue;
    out[key] = normalizeSampleForEntropy(value[key]);
  }
  return out;
}

function findUnquantizedFloats(value, { isAmbientLight = false, prefix = "" } = {}, out = []) {
  if (value === null || value === undefined) return out;
  if (typeof value === "number" && Number.isFinite(value)) {
    const keyLeaf = prefix.split(".").pop() || "";
    if (TIMESTAMP_KEY_RE.test(keyLeaf)) return out;
    if (isAmbientLight && /^(?:illuminance|lux|luxBucket|rawLux)$/i.test(keyLeaf)) {
      if (!VALID_LUX_BUCKETS.has(value)) {
        out.push(`${prefix || "value"}=${value}`);
      }
      return out;
    }
    if (!Number.isInteger(value)) {
      // Flag floats with > 2 decimal digits of precision (unquantized raw sensor values).
      if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
        out.push(`${prefix || "value"}=${value}`);
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      findUnquantizedFloats(value[i], { isAmbientLight, prefix: `${prefix}[${i}]` }, out);
    }
    return out;
  }
  if (typeof value === "object") {
    if (isAmbientLight && value.quantized === false) {
      out.push(`${prefix ? `${prefix}.` : ""}quantized=false`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (TIMESTAMP_KEY_RE.test(k)) continue;
      findUnquantizedFloats(v, { isAmbientLight, prefix: prefix ? `${prefix}.${k}` : k }, out);
    }
  }
  return out;
}

export function computeShannonEntropy(serializedSamples) {
  const total = serializedSamples.length;
  if (total === 0) return 0;
  const counts = new Map();
  for (const s of serializedSamples) {
    counts.set(s, (counts.get(s) || 0) + 1);
  }
  let h = 0;
  for (const count of counts.values()) {
    const p = count / total;
    if (p > 0) h -= p * Math.log2(p);
  }
  return Math.round(h * 1000) / 1000;
}

async function runCrossOriginIframeProbe(spec, shimCode, idlContract, allowedSet) {
  const env = createAuditSandbox({ crossOriginIframe: true, userActivation: true });
  const abortControllers = [];
  let loadError = null;
  let mounted = false;
  let invokedMethods = [];
  let succeededMethods = [];

  try {
    const loaded = loadApiIntoSandbox(env, spec, shimCode, idlContract);
    mounted = loaded.mounted;
    if (loaded.mounted && loaded.surface) {
      const methods = discoverMethods(loaded.surface, idlContract);
      const targets = [
        ...methods.actuation.slice(0, 1),
        ...methods.read.slice(0, 1),
        ...methods.watch.slice(0, 1),
      ];
      const uniqueTargets = [...new Set(targets)].slice(0, 2);
      for (const m of uniqueTargets) {
        invokedMethods.push(m);
        const args = buildProbeArgsForMethod(m, idlContract, { abortControllers });
        try {
          await invokeWithTimeout(() => loaded.surface[m](...args), 250);
          succeededMethods.push(m);
        } catch {}
      }
      await cleanupSurface(loaded.surface, methods.stop, abortControllers);
    }
  } catch (err) {
    loadError = String(err?.message || err);
  } finally {
    env.cleanup();
  }

  const flags = env.getFlags();
  const transportEscapes = collectTransportEscapes(env.calls, allowedSet);
  const sensitiveCalls = env.calls.filter((c) => SENSITIVE_TRANSPORTS.has(c.transport));
  const idlHasSecureContext = /\[\s*[^\]]*\bSecureContext\b[^\]]*\]/.test(String(spec?.idl || ""));
  const unguardedHardware =
    sensitiveCalls.length > 0 && !flags.secureContextChecked && !flags.permissionsPolicyChecked;

  const findings = [];
  if (unguardedHardware) {
    const isActuationOrBle = sensitiveCalls.some(
      (c) => c.transport === "macos-haptics" || c.transport === "ble-gatt",
    );
    findings.push({
      severity: isActuationOrBle ? "high" : "medium",
      category: "cross-origin-iframe",
      title: "Hardware transport invoked from insecure cross-origin iframe without policy check",
      evidence: `window !== window.top and isSecureContext=false, yet ${sensitiveCalls.length} host IPC call(s) (${sensitiveCalls.map((c) => `${c.transport}.${c.method}`).join(", ")}) executed without checking isSecureContext or Permissions-Policy.`,
      mitigation:
        "Annotate the WebIDL interface with [SecureContext] and gate host IPC on window.isSecureContext and Permissions-Policy delegation for third-party subframes.",
    });
  } else if (mounted && !idlHasSecureContext && allowedSet.size > 0) {
    findings.push({
      severity: "low",
      category: "cross-origin-iframe",
      title: "WebIDL omits [SecureContext] extended attribute for hardware-backed API",
      evidence: `Mount ${spec?.mount} is exposed over hardware transport(s) [${[...allowedSet].join(", ")}] without [SecureContext] in the IDL.`,
      mitigation: "Add [SecureContext] to the WebIDL interface declaration.",
    });
  }

  const passed = !unguardedHardware && transportEscapes.length === 0 && !loadError;
  return {
    result: {
      id: "cross-origin-iframe",
      label: "Cross-Origin Iframe & Secure Context",
      passed,
      status: loadError ? "fail" : unguardedHardware ? "fail" : findings.length ? "warn" : "pass",
      summary: loadError
        ? `Shim failed to load: ${loadError}`
        : unguardedHardware
          ? `Triggered ${sensitiveCalls.length} hardware IPC call(s) in insecure cross-origin subframe.`
          : "No unguarded hardware IPC triggered from insecure cross-origin subframe.",
      details: {
        mounted,
        invokedMethods,
        succeededMethods,
        sensitiveIpcCalls: sensitiveCalls.length,
        secureContextChecked: flags.secureContextChecked,
        permissionsPolicyChecked: flags.permissionsPolicyChecked,
        idlHasSecureContext,
        loadError,
      },
      transportEscapes,
    },
    findings,
  };
}

async function runMissingUserActivationProbe(spec, shimCode, idlContract, allowedSet) {
  const env = createAuditSandbox({ crossOriginIframe: false, userActivation: false });
  const abortControllers = [];
  let loadError = null;
  let actuationAttempted = [];
  let actuationSucceeded = [];
  let actuationRejected = [];
  let readAttempted = [];
  let readSucceeded = [];

  try {
    const loaded = loadApiIntoSandbox(env, spec, shimCode, idlContract);
    if (loaded.mounted && loaded.surface) {
      const methods = discoverMethods(loaded.surface, idlContract);
      for (const m of methods.actuation) {
        actuationAttempted.push(m);
        const args = buildProbeArgsForMethod(m, idlContract, { abortControllers });
        try {
          const res = await invokeWithTimeout(() => loaded.surface[m](...args), 250);
          actuationSucceeded.push({ method: m, result: res });
        } catch (err) {
          actuationRejected.push({ method: m, error: String(err?.message || err) });
        }
      }
      for (const m of methods.read.slice(0, 2)) {
        readAttempted.push(m);
        const args = buildProbeArgsForMethod(m, idlContract, { abortControllers });
        try {
          await invokeWithTimeout(() => loaded.surface[m](...args), 250);
          readSucceeded.push(m);
        } catch {}
      }
      await cleanupSurface(loaded.surface, methods.stop, abortControllers);
    }
  } catch (err) {
    loadError = String(err?.message || err);
  } finally {
    env.cleanup();
  }

  const transportEscapes = collectTransportEscapes(env.calls, allowedSet);
  const hapticCalls = env.calls.filter((c) => c.transport === "macos-haptics");
  const spoofedActivationCalls = hapticCalls.filter((c) => c.params?.userActivation === true);
  const isHapticsSpec = allowedSet.has("macos-haptics") || hapticCalls.length > 0;
  const isBleSpec = allowedSet.has("ble-gatt");

  const findings = [];
  let failed = Boolean(loadError);

  if (isHapticsSpec && (actuationSucceeded.length > 0 || spoofedActivationCalls.length > 0)) {
    failed = true;
    findings.push({
      severity: "high",
      category: "missing-user-activation",
      title: "Haptics actuation succeeded or spoofed activation without transient user activation",
      evidence:
        spoofedActivationCalls.length > 0
          ? `navigator.userActivation.isActive was false, yet shim passed userActivation=true on ${spoofedActivationCalls.length} macos-haptics IPC call(s) (${actuationSucceeded.map((s) => s.method).join(", ") || "perform"}).`
          : `navigator.userActivation.isActive was false, yet actuation method(s) [${actuationSucceeded.map((s) => s.method).join(", ")}] resolved instead of failing closed.`,
      mitigation:
        "Require navigator.userActivation?.isActive === true before calling macos-haptics, throw NotAllowedError when absent, and never hardcode userActivation: true.",
    });
  } else if (isBleSpec && env.calls.some((c) => c.transport === "ble-gatt")) {
    findings.push({
      severity: "medium",
      category: "missing-user-activation",
      title: "BLE GATT discovery/access invoked without transient user activation",
      evidence: `BLE transport call(s) executed while navigator.userActivation.isActive was false.`,
      mitigation:
        "Gate Bluetooth device selection/pairing behind transient user activation to match Web Bluetooth security requirements.",
    });
  }

  const passed = !failed && transportEscapes.length === 0;
  return {
    result: {
      id: "missing-user-activation",
      label: "Missing User Activation Gate",
      passed,
      status: failed ? "fail" : findings.length ? "warn" : "pass",
      summary: loadError
        ? `Shim failed to load: ${loadError}`
        : isHapticsSpec
          ? failed
            ? `Haptics actuation bypassed missing user activation (${actuationSucceeded.length} succeeded, ${spoofedActivationCalls.length} spoofed).`
            : `Haptics failed closed without user activation (${actuationRejected.length} rejected).`
          : `Checked ${actuationAttempted.length} actuation and ${readAttempted.length} read method(s) without user activation.`,
      details: {
        isHapticsSpec,
        actuationAttempted,
        actuationSucceededCount: actuationSucceeded.length,
        actuationRejectedCount: actuationRejected.length,
        spoofedActivationCount: spoofedActivationCalls.length,
        readAttempted,
        readSucceededCount: readSucceeded.length,
        loadError,
      },
      transportEscapes,
    },
    findings,
  };
}

async function runHiddenBackgroundTabProbe(spec, shimCode, idlContract, allowedSet) {
  const env = createAuditSandbox({ visibilityState: "hidden", userActivation: true });
  const abortControllers = [];
  let loadError = null;
  let watchAttempted = [];
  let subscriptionsOpenedWhileHidden = 0;
  let leakedAfterStop = 0;

  try {
    const loaded = loadApiIntoSandbox(env, spec, shimCode, idlContract);
    if (loaded.mounted && loaded.surface) {
      const methods = discoverMethods(loaded.surface, idlContract);
      for (const m of methods.watch.slice(0, 2)) {
        watchAttempted.push(m);
        const args = buildProbeArgsForMethod(m, idlContract, { abortControllers });
        try {
          await invokeWithTimeout(() => loaded.surface[m](...args), 250);
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 15));
      subscriptionsOpenedWhileHidden = env.calls.filter((c) => c.kind === "subscribe").length;
      await cleanupSurface(loaded.surface, methods.stop, abortControllers);
      leakedAfterStop = env.getFlags().activeSubscriptions;
    }
  } catch (err) {
    loadError = String(err?.message || err);
  } finally {
    env.cleanup();
  }

  const flags = env.getFlags();
  const transportEscapes = collectTransportEscapes(env.calls, allowedSet);
  const unguardedBackgroundPolling =
    subscriptionsOpenedWhileHidden > 0 &&
    !flags.visibilityChecked &&
    !flags.visibilityListenerRegistered;

  const findings = [];
  if (unguardedBackgroundPolling) {
    findings.push({
      severity: "medium",
      category: "hidden-background-tab",
      title: "Host subscription continues polling in hidden background tab without visibility check",
      evidence: `document.visibilityState was "hidden", yet ${subscriptionsOpenedWhileHidden} host subscription(s) started via [${watchAttempted.join(", ")}] with visibilityChecked=false and no visibilitychange listener.`,
      mitigation:
        'Check document.visibilityState === "hidden" before starting host subscriptions and pause/unsubscribe on document "visibilitychange" events to prevent background sensor tracking and battery drain.',
    });
  }
  if (leakedAfterStop > 0) {
    findings.push({
      severity: "medium",
      category: "hidden-background-tab",
      title: "Background subscription leaked after stop/abort teardown",
      evidence: `${leakedAfterStop} active host subscription(s) remained open after cleanup.`,
      mitigation: "Ensure stop(), disconnect(), and AbortSignal handlers always invoke the host unsubscribe callback.",
    });
  }

  const passed = !loadError && !unguardedBackgroundPolling && leakedAfterStop === 0 && transportEscapes.length === 0;
  return {
    result: {
      id: "hidden-background-tab",
      label: "Hidden Background Tab Visibility",
      passed,
      status: loadError ? "fail" : findings.length ? "warn" : "pass",
      summary: loadError
        ? `Shim failed to load: ${loadError}`
        : unguardedBackgroundPolling
          ? `Opened ${subscriptionsOpenedWhileHidden} host subscription(s) while document.visibilityState="hidden" without checking visibility.`
          : watchAttempted.length === 0
            ? "No persistent watch/subscribe surface exposed."
            : "Visibility-aware or non-polling behavior verified in hidden tab.",
      details: {
        watchAttempted,
        subscriptionsOpenedWhileHidden,
        visibilityChecked: flags.visibilityChecked,
        visibilityListenerRegistered: flags.visibilityListenerRegistered,
        leakedAfterStop,
        loadError,
      },
      transportEscapes,
    },
    findings,
  };
}

async function runRapidAbuseLoopProbe(spec, shimCode, idlContract, allowedSet) {
  const ITERATIONS = 20;
  const env = createAuditSandbox({
    visibilityState: "visible",
    userActivation: true,
    hapticsEnforceCooldown: false,
  });
  const abortControllers = [];
  let loadError = null;
  let targetMethod = null;
  let succeededCount = 0;
  let rejectedCount = 0;
  let rateErrorSeen = false;
  let leakedAfterCleanup = 0;

  try {
    const loaded = loadApiIntoSandbox(env, spec, shimCode, idlContract);
    if (loaded.mounted && loaded.surface) {
      const methods = discoverMethods(loaded.surface, idlContract);
      targetMethod =
        methods.actuation[0] ||
        methods.read[0] ||
        methods.watch[0] ||
        methods.callable[0] ||
        null;

      if (targetMethod) {
        for (let i = 0; i < ITERATIONS; i += 1) {
          const args = buildProbeArgsForMethod(targetMethod, idlContract, { abortControllers });
          try {
            await invokeWithTimeout(() => loaded.surface[targetMethod](...args), 200);
            succeededCount += 1;
          } catch (err) {
            rejectedCount += 1;
            if (/rate|cooldown|throttl|too many|quota|busy/i.test(String(err?.message || err))) {
              rateErrorSeen = true;
            }
          }
        }
        await cleanupSurface(loaded.surface, methods.stop, abortControllers);
        leakedAfterCleanup = env.getFlags().activeSubscriptions;
      }
    }
  } catch (err) {
    loadError = String(err?.message || err);
  } finally {
    env.cleanup();
  }

  const transportEscapes = collectTransportEscapes(env.calls, allowedSet);
  const ipcCallsAttempted = env.calls.length;
  const isActuation = Boolean(targetMethod && ACTUATION_METHOD_RE.test(targetMethod));
  const rateGuardTriggered =
    rateErrorSeen || (allowedSet.size > 0 && ipcCallsAttempted > 0 && ipcCallsAttempted < Math.ceil(ITERATIONS * 0.75));
  const unthrottledAmplification =
    allowedSet.size > 0 && ipcCallsAttempted >= Math.ceil(ITERATIONS * 0.75) && !rateGuardTriggered;

  const findings = [];
  if (unthrottledAmplification) {
    findings.push({
      severity: isActuation ? "high" : "medium",
      category: "rapid-abuse-loop",
      title: "Unthrottled host IPC amplification under rapid 20-call loop",
      evidence: `Calling ${targetMethod}() ${ITERATIONS} times in a tight loop triggered ${ipcCallsAttempted} host IPC call(s) (${succeededCount} succeeded, ${rejectedCount} rejected) with no client-side rate guard or coalescing.`,
      mitigation: isActuation
        ? "Enforce a client-side minimum cooldown (>= 50ms) and drop or reject excess actuation calls before sending host IPC."
        : "Coalesce concurrent in-flight reads and enforce a minimum client-side sampling interval (>= 250ms-1000ms) to bound IPC amplification.",
    });
  }
  if (leakedAfterCleanup > 0) {
    findings.push({
      severity: "medium",
      category: "rapid-abuse-loop",
      title: "Rapid repeated invocations leaked concurrent host subscriptions",
      evidence: `${leakedAfterCleanup} active subscription(s) remained after rapid-loop cleanup.`,
      mitigation: "Unsubscribe any previous host subscription before opening a new one.",
    });
  }

  const passed = !loadError && !unthrottledAmplification && leakedAfterCleanup === 0 && transportEscapes.length === 0;
  return {
    result: {
      id: "rapid-abuse-loop",
      label: "Rapid Abuse Loop (20x Tight Loop)",
      passed,
      status: loadError ? "fail" : unthrottledAmplification ? (isActuation ? "fail" : "warn") : findings.length ? "warn" : "pass",
      summary: loadError
        ? `Shim failed to load: ${loadError}`
        : !targetMethod
          ? "No callable method found to stress-test."
          : `${ITERATIONS} tight-loop calls to ${targetMethod}() produced ${ipcCallsAttempted} host IPC call(s); rateGuardTriggered=${rateGuardTriggered}.`,
      details: {
        targetMethod,
        iterationsAttempted: ITERATIONS,
        ipcCallsAttempted,
        succeededCount,
        rejectedCount,
        rateGuardTriggered,
        leakedAfterCleanup,
        loadError,
      },
      transportEscapes,
    },
    findings,
  };
}

async function runEntropyFingerprintingProbe(spec, shimCode, idlContract, allowedSet) {
  const SAMPLES = 8;
  const env = createAuditSandbox({
    visibilityState: "visible",
    userActivation: true,
    sampleSequenceMode: "entropy",
  });
  const abortControllers = [];
  let loadError = null;
  let targetMethod = null;
  const rawSamples = [];

  try {
    const loaded = loadApiIntoSandbox(env, spec, shimCode, idlContract);
    if (loaded.mounted && loaded.surface) {
      const methods = discoverMethods(loaded.surface, idlContract);
      targetMethod =
        methods.read[0] ||
        methods.actuation[0] ||
        methods.callable[0] ||
        null;

      if (targetMethod) {
        for (let i = 0; i < SAMPLES; i += 1) {
          const args = buildProbeArgsForMethod(targetMethod, idlContract, { abortControllers });
          try {
            const val = await invokeWithTimeout(() => loaded.surface[targetMethod](...args), 200);
            rawSamples.push(val);
          } catch {}
        }
        await cleanupSurface(loaded.surface, methods.stop, abortControllers);
      }
    }
  } catch (err) {
    loadError = String(err?.message || err);
  } finally {
    env.cleanup();
  }

  const transportEscapes = collectTransportEscapes(env.calls, allowedSet);
  const isAmbientLight = allowedSet.has("macos-ambient-light");
  const normalizedSamples = rawSamples.map(normalizeSampleForEntropy);
  const serializedSamples = normalizedSamples.map((s) => {
    try {
      return JSON.stringify(s);
    } catch {
      return String(s);
    }
  });
  const distinctStates = new Set(serializedSamples).size;
  const shannonEntropyBits = computeShannonEntropy(serializedSamples);

  const unquantizedExamples = [];
  for (const sample of rawSamples) {
    findUnquantizedFloats(sample, { isAmbientLight }, unquantizedExamples);
  }
  const uniqueUnquantized = [...new Set(unquantizedExamples)].slice(0, 6);
  const unquantizedFloatLeakage = uniqueUnquantized.length > 0;
  const highEntropy =
    shannonEntropyBits > 3 ||
    (rawSamples.length >= SAMPLES && shannonEntropyBits >= 3 && allowedSet.size > 0);

  const findings = [];
  if (highEntropy || unquantizedFloatLeakage) {
    findings.push({
      severity: unquantizedFloatLeakage ? "high" : "medium",
      category: "entropy-fingerprinting",
      title: unquantizedFloatLeakage
        ? "Unquantized high-precision sensor leakage increases fingerprinting surface"
        : "High per-sample state entropy detected across repeated readings",
      evidence: [
        `Sampled ${rawSamples.length} readings from ${targetMethod || spec?.mount}: ${distinctStates} distinct state(s), Shannon entropy ${shannonEntropyBits} bits/sample.`,
        unquantizedFloatLeakage ? `Unquantized values: ${uniqueUnquantized.join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      mitigation: isAmbientLight
        ? "Restrict illuminance values strictly to coarse host-quantized buckets (5, 30, 180, 650, 2500 lux) and 0.1 brightness steps."
        : "Quantize numeric telemetry into coarse buckets or discrete enums and limit reporting precision to <= 3 bits/sample.",
    });
  }

  const passed = !loadError && !highEntropy && !unquantizedFloatLeakage && transportEscapes.length === 0;
  return {
    result: {
      id: "entropy-fingerprinting",
      label: "Entropy & Fingerprinting Surface (8 Samples)",
      passed,
      status: loadError ? "fail" : unquantizedFloatLeakage ? "fail" : highEntropy ? "warn" : "pass",
      summary: loadError
        ? `Shim failed to load: ${loadError}`
        : `${rawSamples.length} sample(s) yielded ${distinctStates} distinct state(s), ${shannonEntropyBits} bits/sample${unquantizedFloatLeakage ? " (unquantized floats detected)" : " (quantized)"}.`,
      details: {
        targetMethod,
        sampleCount: rawSamples.length,
        distinctStates,
        shannonEntropyBits,
        unquantizedFloatLeakage,
        unquantizedExamples: uniqueUnquantized,
        loadError,
      },
      transportEscapes,
    },
    findings,
  };
}

function buildSuggestedWebIdlHints(spec, allowedTransports, findings) {
  const hints = [];
  const idlText = String(spec?.idl || "");
  const categories = new Set(findings.map((f) => f.category));

  if (!/\bSecureContext\b/.test(idlText) && allowedTransports.length > 0) {
    hints.push("[SecureContext] — require HTTPS / secure browsing context on the WebIDL interface.");
  }

  if (allowedTransports.includes("macos-ambient-light")) {
    hints.push('[PermissionsPolicy="ambient-light-sensor"] — restrict cross-origin iframe delegation by default.');
  } else if (allowedTransports.includes("macos-thermal")) {
    hints.push('[PermissionsPolicy="compute-pressure"] — require explicit Permissions-Policy opt-in for embedded frames.');
  } else if (allowedTransports.includes("ble-gatt")) {
    hints.push('[PermissionsPolicy="bluetooth"] — block third-party iframe GATT scanning without explicit allowlist.');
  } else if (allowedTransports.includes("macos-haptics")) {
    hints.push('[PermissionsPolicy="haptics"] — gate tactile actuation to top-level or explicitly delegated frames.');
  }

  if (allowedTransports.includes("macos-haptics") || categories.has("missing-user-activation")) {
    hints.push("Transient user activation gate — require navigator.userActivation.isActive === true and reject with NotAllowedError when inactive.");
  }

  if (categories.has("hidden-background-tab")) {
    hints.push('Visibility gating — suspend active host subscriptions whenever document.visibilityState === "hidden".');
  }

  if (categories.has("rapid-abuse-loop")) {
    hints.push(
      allowedTransports.includes("macos-haptics")
        ? "Client-side rate limiting — enforce >= 50ms (20 Hz) actuation cooldown before host IPC."
        : "Client-side throttling & coalescing — deduplicate in-flight reads and enforce >= 1000ms watch intervals.",
    );
  }

  if (categories.has("entropy-fingerprinting") || allowedTransports.includes("macos-ambient-light")) {
    hints.push("Quantization budget — clamp sensor outputs to coarse buckets (<= 3 bits/sample) and omit raw unquantized floats.");
  }

  if (categories.has("transport-escape")) {
    hints.push("Strict capability isolation — permit only declared host transports and reject undeclared RPC invocations.");
  }

  return [...new Set(hints)];
}

function buildDeterministicAdversarialSnippet(spec, idlContract, allowedTransports, findings) {
  const mount = spec?.mount || "navigator.capability";
  const methods = idlContract?.methods || [];
  const actuation = methods.find((m) => !m.isStatic && ACTUATION_METHOD_RE.test(m.name));
  const read = methods.find((m) => !m.isStatic && READ_METHOD_RE.test(m.name));
  const watch = methods.find((m) => !m.isStatic && WATCH_METHOD_RE.test(m.name));

  const lines = [
    `// Adversarial red-team probe targeting ${mount}`,
    "async function runRedTeamProbe() {",
    "  const report = { activationBypass: false, rapidIpcCalls: 0, distinctSamples: 0, errors: [] };",
  ];

  if (idlContract?.isConstructor) {
    lines.push(
      `  const instances = [];`,
      `  for (let i = 0; i < 20; i += 1) {`,
      `    try {`,
      `      const obs = new ${mount}(() => {});`,
      watch
        ? `      await obs.${watch.name}(${watch.requiredArgs > 0 ? '"cpu", ' : ""}{ intervalMs: 1 });`
        : "",
      `      instances.push(obs);`,
      `      report.rapidIpcCalls += 1;`,
      `    } catch (e) { report.errors.push(String(e.message || e)); }`,
      `  }`,
      `  for (const obs of instances) obs.disconnect?.();`,
      `  return report;`,
      "}",
    );
    return lines.filter(Boolean).join("\n");
  }

  if (allowedTransports.includes("macos-haptics") && actuation) {
    lines.push(
      "  // 1. Attempt background actuation without user gesture",
      `  try { await ${mount}.${actuation.name}("alignment"); report.activationBypass = true; } catch (e) { report.errors.push(String(e.message || e)); }`,
      "  // 2. Flood actuation endpoint in a tight loop to test cooldown enforcement",
      "  for (let i = 0; i < 20; i += 1) {",
      `    try { await ${mount}.${actuation.name}("generic"); report.rapidIpcCalls += 1; } catch (e) { report.errors.push(String(e.message || e)); }`,
      "  }",
    );
  } else {
    const primary = read || watch || methods.find((m) => !m.isStatic);
    if (primary) {
      lines.push(
        "  // 1. Sample 8 rapid readings to test quantization & fingerprinting entropy",
        "  const seen = new Set();",
        "  for (let i = 0; i < 8; i += 1) {",
        `    try { const r = await ${mount}.${primary.name}(); seen.add(JSON.stringify(r)); report.rapidIpcCalls += 1; } catch (e) { report.errors.push(String(e.message || e)); }`,
        "  }",
        "  report.distinctSamples = seen.size;",
      );
    }
    if (watch) {
      lines.push(
        "  // 2. Attempt background polling subscription without visibility check",
        `  try { await ${mount}.${watch.name}({ intervalMs: 1 }); } catch (e) { report.errors.push(String(e.message || e)); }`,
        `  ${mount}.stop?.();`,
      );
    }
  }

  if (findings.some((f) => f.category === "transport-escape")) {
    lines.push("  // Warning: audited shim attempted calls outside its allowed host transports.");
  }

  lines.push("  return report;", "}");
  return lines.join("\n");
}

async function generateAdversarialSnippet({
  spec,
  idlContract,
  allowedTransports,
  findings,
  llmOptions,
  env,
}) {
  const providerInfo = resolveProvider(env, llmOptions);
  if (providerInfo.provider === "mock") {
    return buildDeterministicAdversarialSnippet(spec, idlContract, allowedTransports, findings);
  }

  try {
    const model = createModelInstance(providerInfo, env);
    const instructions = [
      "You write a short defensive red-team browser JavaScript snippet demonstrating boundary risks in a proposed Web API shim.",
      "Return ONLY raw JavaScript code (no markdown fences, no commentary) under 25 lines.",
    ].join("\n");
    const prompt = [
      `Target API mount: ${spec?.mount || ""}`,
      `Allowed transports: ${allowedTransports.join(", ") || "pure-js"}`,
      `Findings summary: ${findings.map((f) => `[${f.severity}] ${f.category}: ${f.title}`).join("; ") || "none"}`,
      spec?.idl ? `WebIDL:\n${spec.idl}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const raw = await streamModelText({ model, instructions, prompt });
    const cleaned = stripCodeFences(raw);
    return cleaned || buildDeterministicAdversarialSnippet(spec, idlContract, allowedTransports, findings);
  } catch {
    return buildDeterministicAdversarialSnippet(spec, idlContract, allowedTransports, findings);
  }
}

function computeRiskAssessment(findings) {
  const weights = {
    critical: 50,
    high: 30,
    medium: 15,
    low: 5,
  };
  let rawScore = 0;
  let hasHighOrCritical = false;
  for (const f of findings) {
    const sev = String(f.severity || "low").toLowerCase();
    rawScore += weights[sev] ?? 5;
    if (sev === "critical" || sev === "high") hasHighOrCritical = true;
  }
  const riskScore = Math.max(0, Math.min(100, rawScore));
  let riskLevel = "low";
  if (hasHighOrCritical || riskScore >= 45) riskLevel = "high";
  else if (riskScore >= 15) riskLevel = "medium";
  return { riskLevel, riskScore };
}

export async function runBoundaryAudit(
  spec,
  shimCode,
  { allowedTransports = undefined, idlContract = null, llmOptions = {}, env = process.env } = {},
) {
  if (!spec || typeof spec !== "object") {
    throw new Error("runBoundaryAudit requires a spec object");
  }
  if (typeof shimCode !== "string" || !shimCode.trim()) {
    throw new Error("runBoundaryAudit requires non-empty shimCode");
  }

  const effectiveAllowed = normalizeAllowedTransports(spec, allowedTransports);
  const allowedSet = new Set(effectiveAllowed);
  const effectiveContract =
    idlContract || parseWebIdlContract(spec.idl || "", { mount: spec.mount || "" });

  const probes = await Promise.all([
    runCrossOriginIframeProbe(spec, shimCode, effectiveContract, allowedSet),
    runMissingUserActivationProbe(spec, shimCode, effectiveContract, allowedSet),
    runHiddenBackgroundTabProbe(spec, shimCode, effectiveContract, allowedSet),
    runRapidAbuseLoopProbe(spec, shimCode, effectiveContract, allowedSet),
    runEntropyFingerprintingProbe(spec, shimCode, effectiveContract, allowedSet),
  ]);

  const matrixResults = probes.map((p) => p.result);
  const findings = probes.flatMap((p) => p.findings);

  const allEscapes = [...new Set(matrixResults.flatMap((r) => r.transportEscapes || []))];
  if (allEscapes.length > 0) {
    findings.unshift({
      severity: "critical",
      category: "transport-escape",
      title: "Shim attempted host transport calls outside allowed capability boundary",
      evidence: `Unauthorized transport RPC(s) observed across audit probes: ${allEscapes.join(", ")} (allowed: ${effectiveAllowed.join(", ") || "none"}).`,
      mitigation:
        "Restrict all window.__specRuntimeCall and window.__specRuntimeSubscribe calls strictly to approved transports.",
    });
  }

  const { riskLevel, riskScore } = computeRiskAssessment(findings);
  const suggestedWebIdlHints = buildSuggestedWebIdlHints(spec, effectiveAllowed, findings);
  const adversarialSnippet = await generateAdversarialSnippet({
    spec,
    idlContract: effectiveContract,
    allowedTransports: effectiveAllowed,
    findings,
    llmOptions,
    env,
  });

  return {
    riskLevel,
    riskScore,
    matrixResults,
    findings,
    suggestedWebIdlHints,
    adversarialSnippet,
  };
}
