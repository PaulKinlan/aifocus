import vm from "node:vm";
import {
  parseWebIdlContract,
  synthesizeCustomIdl,
  validateIdlSpecInput,
} from "./idl-studio.js";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";
import { TransportRouter } from "./transports/index.js";
import { mockRuntimeCall, mockRuntimeSubscribe } from "./verifier.js";

export const BAKEOFF_PRESETS = Object.freeze([
  {
    id: "thermal-eventtarget-vs-observer",
    title: "Thermal: EventTarget vs Callback Observer",
    taskPrompt:
      "Monitor CPU thermal state for two readings, classify pressure severity, and stop cleanly via cleanup handle.",
    proposalA: {
      slug: "thermal-events",
      title: "Thermal Events (EventTarget)",
      mount: "navigator.thermalEvents",
      transport: "macos-thermal",
      idl: [
        'enum ThermalSeverity { "nominal", "fair", "serious", "critical" };',
        "",
        "dictionary ThermalSnapshot {",
        "  ThermalSeverity thermalState;",
        "  unsigned short thermalLevel;",
        "  boolean lowPowerMode;",
        "  DOMString powerSource;",
        "  unsigned short? batteryPercent;",
        "  boolean charging;",
        "  DOMHighResTimeStamp measuredAt;",
        "};",
        "",
        "dictionary ThermalWatchOptions {",
        "  unsigned long intervalMs = 1000;",
        "  AbortSignal signal;",
        "};",
        "",
        "[Exposed=Window]",
        "interface ThermalEvents : EventTarget {",
        "  readonly attribute ThermalSeverity state;",
        "  readonly attribute unsigned short level;",
        "  readonly attribute boolean watching;",
        "  Promise<ThermalSnapshot> read();",
        "  Promise<undefined> watch(optional ThermalWatchOptions options = {});",
        "  undefined stop();",
        "};",
      ].join("\n"),
      notes:
        "EventTarget singleton over macos-thermal providing read(), watch(options), stop(), and 'change' CustomEvent updates with AbortSignal cleanup.",
    },
    proposalB: {
      slug: "thermal-observer",
      title: "ThermalObserver (Callback Observer)",
      mount: "window.ThermalObserver",
      transport: "macos-thermal",
      idl: [
        'enum ThermalSeverity { "nominal", "fair", "serious", "critical" };',
        "",
        "dictionary ThermalSnapshot {",
        "  ThermalSeverity thermalState;",
        "  unsigned short thermalLevel;",
        "  boolean lowPowerMode;",
        "  DOMString powerSource;",
        "  unsigned short? batteryPercent;",
        "  boolean charging;",
        "  DOMHighResTimeStamp measuredAt;",
        "};",
        "",
        "dictionary ThermalObserverOptions {",
        "  unsigned long intervalMs = 1000;",
        "};",
        "",
        "callback ThermalObserverCallback = undefined (sequence<ThermalSnapshot> records, ThermalObserver observer);",
        "",
        "[Exposed=Window]",
        "interface ThermalObserver {",
        "  constructor(ThermalObserverCallback callback);",
        "  readonly attribute ThermalSeverity state;",
        "  readonly attribute boolean watching;",
        "  Promise<undefined> observe(optional ThermalObserverOptions options = {});",
        "  sequence<ThermalSnapshot> takeRecords();",
        "  undefined disconnect();",
        "};",
      ].join("\n"),
      notes:
        "Callback observer constructor over macos-thermal providing ThermalObserver(callback), observe(options), takeRecords(), and disconnect().",
    },
  },
  {
    id: "light-pull-vs-stream",
    title: "Ambient Light: AsyncIterator/Pull vs EventTarget Watch",
    taskPrompt:
      "Read initial quantized illuminance, track two brightness transitions, and tear down subscriptions.",
    proposalA: {
      slug: "light-pull",
      title: "Ambient Light Pull / AsyncIterator",
      mount: "navigator.lightPull",
      transport: "macos-ambient-light",
      idl: [
        'enum LightLevelBucket { "dark", "dim", "indoor", "bright", "sunlight" };',
        "",
        "dictionary LightSample {",
        "  double illuminance;",
        "  LightLevelBucket level;",
        "  double brightnessStep;",
        "  boolean quantized;",
        "  DOMHighResTimeStamp measuredAt;",
        "};",
        "",
        "dictionary LightPullOptions {",
        "  unsigned long count = 2;",
        "  AbortSignal signal;",
        "};",
        "",
        "[Exposed=Window]",
        "interface LightPull {",
        "  readonly attribute double illuminance;",
        "  readonly attribute LightLevelBucket level;",
        "  readonly attribute double brightnessStep;",
        "  readonly attribute boolean quantized;",
        "  Promise<LightSample> read();",
        "  Promise<LightSample> samples(optional LightPullOptions options = {});",
        "};",
      ].join("\n"),
      notes:
        "Pull-oriented ambient light API over macos-ambient-light exposing read() and samples() for quantized illuminance readings without persistent subscriptions.",
    },
    proposalB: {
      slug: "light-stream",
      title: "Ambient Light Stream (EventTarget Watch)",
      mount: "navigator.lightStream",
      transport: "macos-ambient-light",
      idl: [
        'enum LightLevelBucket { "dark", "dim", "indoor", "bright", "sunlight" };',
        "",
        "dictionary LightSample {",
        "  double illuminance;",
        "  LightLevelBucket level;",
        "  double brightnessStep;",
        "  boolean quantized;",
        "  DOMHighResTimeStamp measuredAt;",
        "};",
        "",
        "dictionary LightStreamOptions {",
        "  unsigned long intervalMs = 1000;",
        "  AbortSignal signal;",
        "};",
        "",
        "[Exposed=Window]",
        "interface LightStream : EventTarget {",
        "  readonly attribute double illuminance;",
        "  readonly attribute LightLevelBucket level;",
        "  readonly attribute double brightnessStep;",
        "  readonly attribute boolean quantized;",
        "  readonly attribute boolean active;",
        "  Promise<LightSample> read();",
        "  Promise<undefined> start(optional LightStreamOptions options = {});",
        "  undefined stop();",
        "};",
      ].join("\n"),
      notes:
        "Push-oriented EventTarget stream over macos-ambient-light exposing read(), start(options), stop(), and 'reading' CustomEvent updates.",
    },
  },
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

function makeFallbackSlug(proposal, label) {
  const raw = String(proposal?.slug || proposal?.mount || label || "variant")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return /^[a-z0-9]/.test(raw) ? raw : `variant-${label.toLowerCase()}`;
}

function stripJsCommentsAndStrings(code) {
  const s = String(code || "");
  let out = "";
  let i = 0;
  let quote = null;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (quote) {
      if (ch === "\\" && i + 1 < s.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += " ";
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < s.length && s[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function analyzeConsumerCode(consumerCode) {
  const src = String(consumerCode || "").trim();
  const lines = src ? src.split(/\r?\n/) : [];
  const linesOfCode = lines.length;
  const nonEmptyLines = lines.filter((line) => {
    const t = line.trim();
    return Boolean(t) && !t.startsWith("//");
  }).length;

  const cleaned = stripJsCommentsAndStrings(src);
  const keywordMatches = cleaned.match(/\b(?:if|for|while|switch|case|catch)\b/g) || [];
  const operatorMatches = cleaned.match(/&&|\|\||\?\?|\?(?!\.)/g) || [];
  const branchCount = keywordMatches.length + operatorMatches.length;

  const handlesAbortSignal = /\b(?:AbortController|AbortSignal)\b|\.abort\s*\(|\bsignal\s*[:),]/.test(src);
  const handlesErrors = /\btry\s*\{[\s\S]*?\bcatch\b|\.catch\s*\(/.test(src);

  return {
    linesOfCode,
    nonEmptyLines,
    branchCount,
    handlesAbortSignal,
    handlesErrors,
  };
}

function findMethod(contract, regex) {
  const methods = Array.isArray(contract?.methods) ? contract.methods : [];
  return methods.find((m) => !m.isStatic && regex.test(m.name)) || null;
}

function synthesizeMockConsumerCode({ spec, idlContract, resolvedTransports }) {
  const mount = spec.mount;
  const hasThermal = resolvedTransports.includes("macos-thermal");
  const hasLight = resolvedTransports.includes("macos-ambient-light");
  const hasHaptics = resolvedTransports.includes("macos-haptics");
  const hasBle = resolvedTransports.includes("ble-gatt");

  const readMethod = findMethod(idlContract, /^(?:read|getStatus|getState|check|snapshot|status)/i);
  const watchMethod = findMethod(idlContract, /^(?:watch|start|observe|subscribe)/i);
  const stopMethod = findMethod(idlContract, /^(?:stop|disconnect|unobserve|cancel|close)/i);
  const takeRecordsMethod = findMethod(idlContract, /^takeRecords$/i);
  const samplesMethod = findMethod(idlContract, /^samples?$/i);
  const triggerMethod = findMethod(idlContract, /^(?:trigger|pulse|perform|tap|vibrate|detent)/i);

  // 1) Callback Observer constructor pattern (e.g. window.ThermalObserver, window.PressureObserver)
  if (idlContract?.isConstructor && watchMethod) {
    const observeName = watchMethod.name;
    const stopName = stopMethod?.name || "disconnect";
    const needsSourceArg = Number(watchMethod.requiredArgs || 0) > 0;
    const observeCall = needsSourceArg
      ? `await observer.${observeName}("cpu", { intervalMs: 1000, sampleInterval: 1000 });`
      : `await observer.${observeName}({ intervalMs: 1000 });`;

    return [
      "const readings = [];",
      "let observer = null;",
      "try {",
      `  observer = new ${mount}((records) => {`,
      "    const batch = Array.isArray(records) ? records : [records];",
      "    for (const item of batch) {",
      "      if (item) readings.push(item);",
      "    }",
      "  });",
      `  ${observeCall}`,
      "  await new Promise((resolve) => setTimeout(resolve, 4));",
      takeRecordsMethod
        ? `  if (readings.length === 0) { const first = observer.${takeRecordsMethod.name}(); if (first) readings.push(...(Array.isArray(first) ? first : [first])); }`
        : "",
      "  await new Promise((resolve) => setTimeout(resolve, 16));",
      takeRecordsMethod
        ? `  if (readings.length < 2) { const next = observer.${takeRecordsMethod.name}(); if (next) readings.push(...(Array.isArray(next) ? next : [next])); }`
        : "",
      '  const states = readings.map((r) => r?.thermalState ?? r?.state ?? "nominal");',
      '  const severity = states.includes("critical") || states.includes("serious") ? "elevated" : states.includes("fair") ? "moderate" : "normal";',
      "  return { count: readings.length, states, severity };",
      "} catch (err) {",
      "  return { error: String(err?.message || err), count: readings.length };",
      "} finally {",
      `  observer?.${stopName}?.();`,
      "}",
    ]
      .filter(Boolean)
      .join("\n");
  }

  // 2) EventTarget streaming pattern (e.g. navigator.thermalEvents, navigator.lightStream)
  if (idlContract?.inheritsEventTarget && watchMethod) {
    const eventName = hasLight || hasBle ? "reading" : hasThermal ? "change" : "statechange";
    const watchName = watchMethod.name;
    const stopName = stopMethod?.name || "stop";

    if (hasLight) {
      return [
        "const controller = new AbortController();",
        "const transitions = [];",
        "let initial = null;",
        "let resolveDone;",
        "const done = new Promise((resolve) => { resolveDone = resolve; });",
        "const onReading = (evt) => {",
        "  const sample = evt?.detail ?? evt;",
        "  if (!sample) return;",
        "  transitions.push({ illuminance: sample.illuminance, level: sample.level });",
        "  if (transitions.length >= 2) resolveDone();",
        "};",
        "try {",
        readMethod ? `  initial = await ${mount}.${readMethod.name}();` : "",
        `  ${mount}.addEventListener(${JSON.stringify(eventName)}, onReading);`,
        `  await ${mount}.${watchName}({ intervalMs: 1000, signal: controller.signal });`,
        "  await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 30))]);",
        "  return { initialLevel: initial?.level ?? null, transitions };",
        "} catch (err) {",
        "  return { error: String(err?.message || err), transitions };",
        "} finally {",
        `  ${mount}.removeEventListener(${JSON.stringify(eventName)}, onReading);`,
        "  controller.abort();",
        `  ${mount}.${stopName}?.();`,
        "}",
      ]
        .filter(Boolean)
        .join("\n");
    }

    return [
      "const controller = new AbortController();",
      "const readings = [];",
      "let resolveDone;",
      "const done = new Promise((resolve) => { resolveDone = resolve; });",
      "const onUpdate = (evt) => {",
      "  const snap = evt?.detail ?? evt;",
      "  if (!snap) return;",
      "  readings.push(snap);",
      "  if (readings.length >= 2) resolveDone();",
      "};",
      "try {",
      `  ${mount}.addEventListener(${JSON.stringify(eventName)}, onUpdate);`,
      readMethod ? `  const initial = await ${mount}.${readMethod.name}();` : "",
      readMethod ? "  if (initial && readings.length === 0) readings.push(initial);" : "",
      `  await ${mount}.${watchName}({ intervalMs: 1000, signal: controller.signal });`,
      "  await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 30))]);",
      '  const states = readings.map((r) => r?.thermalState ?? r?.state ?? r?.level ?? "nominal");',
      '  const severity = states.includes("critical") || states.includes("serious") ? "elevated" : states.includes("fair") ? "moderate" : "normal";',
      "  return { count: readings.length, states, severity };",
      "} catch (err) {",
      "  return { error: String(err?.message || err), count: readings.length };",
      "} finally {",
      `  ${mount}.removeEventListener(${JSON.stringify(eventName)}, onUpdate);`,
      "  controller.abort();",
      `  ${mount}.${stopName}?.();`,
      "}",
    ]
      .filter(Boolean)
      .join("\n");
  }

  // 3) Pull / AsyncIterator pattern (e.g. navigator.lightPull with read() & samples())
  if (readMethod && samplesMethod) {
    return [
      "const controller = new AbortController();",
      "const transitions = [];",
      "try {",
      `  const initial = await ${mount}.${readMethod.name}();`,
      `  const batch = await ${mount}.${samplesMethod.name}({ count: 2, signal: controller.signal });`,
      "  if (batch && typeof batch[Symbol.asyncIterator] === \"function\") {",
      "    for await (const sample of batch) {",
      "      transitions.push({ illuminance: sample?.illuminance, level: sample?.level });",
      "      if (transitions.length >= 2) break;",
      "    }",
      "  } else if (Array.isArray(batch)) {",
      "    for (const sample of batch.slice(0, 2)) transitions.push({ illuminance: sample?.illuminance, level: sample?.level });",
      "  } else {",
      "    if (batch) transitions.push({ illuminance: batch.illuminance, level: batch.level });",
      `    const second = await ${mount}.${samplesMethod.name}({ count: 1, signal: controller.signal });`,
      "    if (second) transitions.push({ illuminance: second.illuminance, level: second.level });",
      "  }",
      "  return { initialLevel: initial?.level ?? null, transitions };",
      "} catch (err) {",
      "  return { error: String(err?.message || err), transitions };",
      "} finally {",
      "  controller.abort();",
      "}",
    ].join("\n");
  }

  // 4) Haptics actuation pattern
  if (hasHaptics && triggerMethod) {
    return [
      "const results = [];",
      "try {",
      `  results.push(await ${mount}.${triggerMethod.name}("alignment"));`,
      `  results.push(await ${mount}.${triggerMethod.name}("levelChange"));`,
      "  return { count: results.length, ok: results.every((r) => Boolean(r?.ok)) };",
      "} catch (err) {",
      "  return { error: String(err?.message || err), count: results.length };",
      "} finally {",
      stopMethod ? `  ${mount}.${stopMethod.name}?.();` : "",
      "}",
    ]
      .filter(Boolean)
      .join("\n");
  }

  // 5) Generic pull / pure-js fallback
  const primaryMethod = readMethod || idlContract?.methods?.find((m) => !m.isStatic) || null;
  return [
    "const readings = [];",
    "try {",
    primaryMethod ? `  readings.push(await ${mount}.${primaryMethod.name}());` : `  readings.push(${mount});`,
    primaryMethod ? `  readings.push(await ${mount}.${primaryMethod.name}());` : "",
    "  return { count: readings.length, readings };",
    "} catch (err) {",
    "  return { error: String(err?.message || err), count: readings.length };",
    "} finally {",
    stopMethod ? `  ${mount}.${stopMethod.name}?.();` : "",
    "}",
  ]
    .filter(Boolean)
    .join("\n");
}

async function synthesizeConsumerCode({ spec, idlContract, resolvedTransports, taskPrompt, llmOptions, env }) {
  const providerInfo = resolveProvider(env, llmOptions);
  if (providerInfo.provider === "mock") {
    return synthesizeMockConsumerCode({ spec, idlContract, resolvedTransports });
  }

  const model = createModelInstance(providerInfo, env);
  const instructions = [
    "You write concise, idiomatic browser JavaScript consumer code that solves a developer task against a proposed Web API.",
    "Rules:",
    "1. Return ONLY raw JavaScript statements forming the body of an async function (no markdown fences, no outer async function wrapper, no imports).",
    `2. Use the API mounted at ${spec.mount} according to the WebIDL below.`,
    "3. Handle errors cleanly, honor cleanup/disconnect/stop/AbortSignal so zero host subscriptions leak, and return a JSON-serializable summary object.",
    "4. Keep any wait/timeout <= 40ms so the snippet finishes quickly in an automated sandbox.",
  ].join("\n");

  const prompt = [
    `Developer task: ${taskPrompt}`,
    `Mount path: ${spec.mount}`,
    `WebIDL:\n${spec.idl}`,
    spec.notes ? `Notes: ${spec.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await streamModelText({ model, instructions, prompt });
  return stripCodeFences(raw);
}

function createInstrumentedSandbox() {
  const ipcTrace = [];
  const mockState = {};
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeSubIds = new Set();
  let nextSubId = 0;

  const thermalSnapshots = [
    {
      thermalState: "nominal",
      thermalLevel: 0,
      lowPowerMode: false,
      powerSource: "battery",
      batteryPercent: 85,
      charging: false,
      remaining: "8:45",
    },
    {
      thermalState: "fair",
      thermalLevel: 1,
      lowPowerMode: false,
      powerSource: "battery",
      batteryPercent: 84,
      charging: false,
      remaining: "8:30",
    },
    {
      thermalState: "serious",
      thermalLevel: 2,
      lowPowerMode: true,
      powerSource: "battery",
      batteryPercent: 83,
      charging: false,
      remaining: "7:55",
    },
  ];

  const lightSnapshots = [
    { luxBucket: 180, level: "indoor", brightnessStep: 0.6, quantized: true, source: "mock" },
    { luxBucket: 650, level: "bright", brightnessStep: 0.8, quantized: true, source: "mock" },
    { luxBucket: 30, level: "dim", brightnessStep: 0.3, quantized: true, source: "mock" },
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

  const sandbox = {
    navigator: {
      userActivation: { isActive: true, hasBeenActive: true },
    },
    document: {
      visibilityState: "visible",
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
    },
    isSecureContext: true,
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
    console: {
      log() {},
      warn() {},
      error() {},
      info() {},
    },
    performance: { now: () => Date.now() },
    __specInstalledApis: Object.create(null),
    __specCapturedUserActivation: true,
    __specRuntimeCall: async (transport, method, params = {}) => {
      ipcTrace.push({ kind: "call", transport, method });
      return mockRuntimeCall(transport, method, params, {
        state: mockState,
        thermalSeq: thermalSnapshots,
        lightSeq: lightSnapshots,
      });
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      ipcTrace.push({ kind: "subscribe", transport, method });
      const subId = ++nextSubId;
      const unsub = mockRuntimeSubscribe(transport, method, params, onEvent, {
        thermalSeq: thermalSnapshots,
        lightSeq: lightSnapshots,
        autoEmitBle: true,
        emitSecondSample: true,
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

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.top = sandbox;
  sandbox.parent = sandbox;

  const ctx = vm.createContext(sandbox);

  return {
    ctx,
    sandbox,
    ipcTrace,
    getActiveSubscriptions: () => activeSubIds.size,
    mount: (mountPath) => resolveMount(sandbox, mountPath),
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    },
  };
}

async function executeConsumerInSandbox({ spec, shimCode, consumerCode, timeoutMs = 1500 }) {
  const codeMetrics = analyzeConsumerCode(consumerCode);
  const env = createInstrumentedSandbox();
  let executionOk = false;
  let error = null;
  let output = null;

  try {
    const shimScript = new vm.Script(String(shimCode || ""), {
      filename: `bakeoff-shim-${spec.slug || "variant"}.js`,
    });
    shimScript.runInContext(env.ctx, { timeout: 1000 });

    const mounted = env.mount(spec.mount);
    if (!mounted || (typeof mounted !== "object" && typeof mounted !== "function")) {
      throw new Error(`Expected shim mount '${spec.mount}' to be defined`);
    }

    const wrappedConsumer = `(async () => {\n${consumerCode}\n})()`;
    const consumerScript = new vm.Script(wrappedConsumer, {
      filename: `bakeoff-consumer-${spec.slug || "variant"}.js`,
    });

    let timer = null;
    try {
      const promise = consumerScript.runInContext(env.ctx, { timeout: 1000 });
      output = await Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Consumer execution timed out after ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
      executionOk = true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    executionOk = false;
    error = String(err?.message || err);
  } finally {
    // Allow microtasks from abort/unsubscribe handlers to settle before cleanup.
    await new Promise((r) => setImmediate(r));
    env.cleanup();
  }

  const activeSubscriptionsAfterRun = env.getActiveSubscriptions();
  const leakedSubscriptions = activeSubscriptionsAfterRun;
  const ipcCallsTotal = env.ipcTrace.length;

  let safeOutput = output;
  try {
    safeOutput = output === undefined ? null : JSON.parse(JSON.stringify(output));
  } catch {
    safeOutput = String(output);
  }

  return {
    linesOfCode: codeMetrics.linesOfCode,
    nonEmptyLines: codeMetrics.nonEmptyLines,
    branchCount: codeMetrics.branchCount,
    ipcCallsTotal,
    activeSubscriptionsAfterRun,
    leakedSubscriptions,
    handlesAbortSignal: codeMetrics.handlesAbortSignal,
    handlesErrors: codeMetrics.handlesErrors,
    executionOk,
    error,
    output: safeOutput,
    consumerCode,
    ipcTrace: env.ipcTrace,
  };
}

function buildComparison(variantA, variantB) {
  let lowerIpcVariant = "tie";
  if (variantA.ipcCallsTotal < variantB.ipcCallsTotal) lowerIpcVariant = "A";
  else if (variantB.ipcCallsTotal < variantA.ipcCallsTotal) lowerIpcVariant = "B";

  let fewerLinesVariant = "tie";
  if (variantA.nonEmptyLines < variantB.nonEmptyLines) fewerLinesVariant = "A";
  else if (variantB.nonEmptyLines < variantA.nonEmptyLines) fewerLinesVariant = "B";

  const zeroLeakBoth =
    variantA.leakedSubscriptions === 0 && variantB.leakedSubscriptions === 0;

  const notes = [];
  if (fewerLinesVariant === "tie") {
    notes.push(
      `Both variants required ${variantA.nonEmptyLines} non-empty lines of consumer code (branches: A=${variantA.branchCount}, B=${variantB.branchCount}).`,
    );
  } else {
    const winner = fewerLinesVariant === "A" ? variantA : variantB;
    const loser = fewerLinesVariant === "A" ? variantB : variantA;
    notes.push(
      `Variant ${fewerLinesVariant} (${winner.spec.mount}) used fewer non-empty consumer lines (${winner.nonEmptyLines} vs ${loser.nonEmptyLines}; branches ${winner.branchCount} vs ${loser.branchCount}).`,
    );
  }

  if (lowerIpcVariant === "tie") {
    notes.push(
      `Both variants issued ${variantA.ipcCallsTotal} host IPC call(s) during the benchmark task.`,
    );
  } else {
    const winner = lowerIpcVariant === "A" ? variantA : variantB;
    const loser = lowerIpcVariant === "A" ? variantB : variantA;
    notes.push(
      `Variant ${lowerIpcVariant} (${winner.spec.mount}) required fewer host IPC calls (${winner.ipcCallsTotal} vs ${loser.ipcCallsTotal}).`,
    );
  }

  if (zeroLeakBoth) {
    notes.push("Both variants tore down all host subscriptions cleanly (0 leaked subscriptions).");
  } else {
    notes.push(
      `Subscription leaks detected: Variant A=${variantA.leakedSubscriptions}, Variant B=${variantB.leakedSubscriptions}.`,
    );
  }

  if (!variantA.executionOk || !variantB.executionOk) {
    notes.push(
      `Execution status: Variant A=${variantA.executionOk ? "ok" : variantA.error}, Variant B=${variantB.executionOk ? "ok" : variantB.error}.`,
    );
  }

  return {
    lowerIpcVariant,
    fewerLinesVariant,
    zeroLeakBoth,
    notes,
  };
}

async function runSingleVariant({
  rawProposal,
  label,
  taskPrompt,
  router,
  availableTransports,
  llmOptions,
  env,
  cacheDir,
  activityBus,
}) {
  const start = Date.now();
  const withSlug = {
    ...rawProposal,
    slug: rawProposal?.slug || makeFallbackSlug(rawProposal, label),
  };
  const normalized = validateIdlSpecInput(withSlug, availableTransports);

  // Strip slug before calling synthesizeCustomIdl so .cache/saved-idl/ is never mutated.
  const synthSpec = { ...normalized, slug: undefined };
  const providerInfo = resolveProvider(env, llmOptions);
  const useCache = Boolean(cacheDir) || providerInfo.provider !== "mock";
  const synthesized = await synthesizeCustomIdl(synthSpec, {
    router,
    llmOptions,
    env,
    useCache,
    ...(cacheDir ? { cacheDir } : {}),
    activityBus,
  });

  const idlContract =
    synthesized.idlContract || parseWebIdlContract(normalized.idl, { mount: normalized.mount });
  const consumerCode = await synthesizeConsumerCode({
    spec: normalized,
    idlContract,
    resolvedTransports: synthesized.resolvedTransports || [],
    taskPrompt,
    llmOptions,
    env,
  });

  const runMetrics = await executeConsumerInSandbox({
    spec: normalized,
    shimCode: synthesized.code,
    consumerCode,
  });

  return {
    spec: normalized,
    idlContract,
    resolvedTransports: synthesized.resolvedTransports || [],
    shimCode: synthesized.code,
    verification: synthesized.verification,
    provider: synthesized.provenance?.provider || providerInfo.provider,
    model: synthesized.provenance?.model || providerInfo.model,
    durationMs: Date.now() - start,
    ...runMetrics,
  };
}

export async function runErgonomicsBakeOff({
  proposalA,
  proposalB,
  taskPrompt = "",
  router = null,
  llmOptions = {},
  env = process.env,
  cacheDir = undefined,
  activityBus = null,
} = {}) {
  if (!proposalA || typeof proposalA !== "object") {
    throw new Error("runErgonomicsBakeOff requires proposalA");
  }
  if (!proposalB || typeof proposalB !== "object") {
    throw new Error("runErgonomicsBakeOff requires proposalB");
  }

  const effectiveRouter = router || new TransportRouter({ autoConsent: true });
  const availableTransports = effectiveRouter.listTransports();
  const effectivePrompt =
    String(taskPrompt || "").trim() ||
    "Execute the proposed API lifecycle for two readings or transitions and clean up all handles.";

  const variantA = await runSingleVariant({
    rawProposal: proposalA,
    label: "A",
    taskPrompt: effectivePrompt,
    router: effectiveRouter,
    availableTransports,
    llmOptions,
    env,
    cacheDir,
    activityBus,
  });

  const variantB = await runSingleVariant({
    rawProposal: proposalB,
    label: "B",
    taskPrompt: effectivePrompt,
    router: effectiveRouter,
    availableTransports,
    llmOptions,
    env,
    cacheDir,
    activityBus,
  });

  const comparison = buildComparison(variantA, variantB);

  return {
    taskPrompt: effectivePrompt,
    variantA,
    variantB,
    comparison,
  };
}
