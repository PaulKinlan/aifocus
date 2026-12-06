import vm from "node:vm";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";

const CUSTOM_ELEMENT_TAG_RE = /^[a-z][a-z0-9._-]*-[a-z0-9._-]*$/;
const RESERVED_CUSTOM_ELEMENT_NAMES = new Set([
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-src",
  "font-face-uri",
  "font-face-format",
  "font-face-name",
  "missing-glyph",
]);
const ATTR_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/i;
const MOUNT_PATH_RE =
  /^(?:(?:navigator|window|self|globalThis)\.)?[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*){0,4}$/;
const SAFE_SMOKE_METHOD_RE = /^(?:read|check|get|status|list|snapshot)(?=[A-Z0-9_]|$)/;
const FORBIDDEN_HTML_SINK_KEYS = [
  "inner" + "HTML",
  "outer" + "HTML",
  "insertAdjacent" + "HTML",
];
const FORBIDDEN_HTML_SINK_RE = new RegExp(
  "\\b(" + ["inner", "outer", "insertAdjacent"].join("|") + ")HTML\\b",
  "i",
);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function validateTargetOrigin(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Target origin must be a non-empty URL string");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.includes("*")) {
    throw new Error(`Invalid target origin '${trimmed}': wildcards are not permitted`);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid target origin '${trimmed}': malformed URL`);
  }

  if (parsed.username || parsed.password) {
    throw new Error(`Invalid target origin '${trimmed}': embedded credentials are not permitted`);
  }

  if (parsed.protocol === "https:") {
    if (!parsed.hostname) {
      throw new Error(`Invalid target origin '${trimmed}': missing hostname`);
    }
  } else if (parsed.protocol === "http:") {
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new Error(
        `Invalid target origin '${trimmed}': http: is permitted only for loopback (127.0.0.1 or localhost)`,
      );
    }
  } else {
    throw new Error(
      `Invalid target origin '${trimmed}': protocol '${parsed.protocol}' is not permitted`,
    );
  }

  if (!parsed.origin || parsed.origin === "null") {
    throw new Error(`Invalid target origin '${trimmed}': opaque origin is not permitted`);
  }

  return {
    origin: parsed.origin,
    url: parsed.toString(),
  };
}

export function buildOriginTrialBundle({
  targetOrigin,
  savedSpecs = [],
  overrideSnippet = "",
} = {}) {
  let validated = null;
  if (targetOrigin !== undefined && targetOrigin !== null && targetOrigin !== "") {
    validated = validateTargetOrigin(targetOrigin);
  }

  if (!Array.isArray(savedSpecs)) {
    throw new Error("savedSpecs must be an array");
  }
  if (overrideSnippet !== undefined && overrideSnippet !== null && typeof overrideSnippet !== "string") {
    throw new Error("overrideSnippet must be a string");
  }

  const selected = [];
  for (const spec of savedSpecs) {
    if (!spec || typeof spec !== "object") continue;
    const synth = spec.lastSynthesis;
    if (!synth || typeof synth.code !== "string" || !synth.code.trim()) continue;
    if (synth.verification && synth.verification.ok === false) continue;
    selected.push({
      slug: String(spec.slug || ""),
      mount: String(spec.mount || synth.provenance?.mount || spec.slug || "unknown"),
      code: synth.code,
    });
  }

  const lines = [
    "(() => {",
    `  const __expectedOrigin = ${JSON.stringify(validated?.origin || null)};`,
    '  if (__expectedOrigin && typeof location !== "undefined" && location && typeof location.origin === "string" && location.origin !== __expectedOrigin) {',
    "    return;",
    "  }",
    "  const __installedMounts = [];",
    "  const __errors = [];",
  ];

  for (const item of selected) {
    lines.push(
      "  try {",
      item.code,
      `    __installedMounts.push(${JSON.stringify(item.mount)});`,
      "  } catch (__err) {",
      `    __errors.push({ mount: ${JSON.stringify(item.mount)}, error: String(__err && __err.message ? __err.message : __err) });`,
      "  }",
    );
  }

  const cleanOverride = String(overrideSnippet || "").trim();
  if (cleanOverride) {
    lines.push(
      "  try {",
      cleanOverride,
      "  } catch (__err) {",
      '    __errors.push({ mount: "__override__", error: String(__err && __err.message ? __err.message : __err) });',
      "  }",
    );
  }

  lines.push(
    "  let __cspMetaPresent = false;",
    "  try {",
    '    if (typeof document !== "undefined" && document) {',
    '      if (typeof document.querySelectorAll === "function") {',
    '        const __metas = document.querySelectorAll("meta[http-equiv]");',
    "        for (const __m of __metas) {",
    '          if (String(__m && __m.getAttribute ? __m.getAttribute("http-equiv") : "").toLowerCase() === "content-security-policy") {',
    "            __cspMetaPresent = true;",
    "            break;",
    "          }",
    "        }",
    '      } else if (typeof document.querySelector === "function") {',
    '        __cspMetaPresent = Boolean(document.querySelector(\'meta[http-equiv="Content-Security-Policy"]\'));',
    "      }",
    "    }",
    "  } catch {}",
    "  const __diagnostics = {",
    '    targetOrigin: __expectedOrigin || (typeof location !== "undefined" && location && location.origin ? location.origin : null),',
    "    installedMounts: __installedMounts,",
    '    visibilityState: typeof document !== "undefined" && document && document.visibilityState ? String(document.visibilityState) : "unknown",',
    "    cspMetaPresent: __cspMetaPresent,",
    "    installedAt: Date.now(),",
    "  };",
    "  if (__errors.length > 0) __diagnostics.errors = __errors;",
    '  const __root = typeof window !== "undefined" ? window : globalThis;',
    '  Object.defineProperty(__root, "__specOriginTrialDiagnostics", {',
    "    value: __diagnostics,",
    "    configurable: true,",
    "    enumerable: true,",
    "    writable: true,",
    "  });",
    "})();",
  );

  return {
    targetOrigin: validated?.origin || null,
    targetUrl: validated?.url || null,
    mounts: selected.map((s) => s.mount),
    specCount: selected.length,
    script: lines.join("\n"),
  };
}

function stripJsCommentsAndStrings(src) {
  const s = String(src || "");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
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
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += " ";
      i += 1;
      while (i < s.length) {
        if (s[i] === "\\" && i + 1 < s.length) {
          i += 2;
          continue;
        }
        if (s[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function resolveWorkerMount(sandbox, mountPath) {
  const parts = String(mountPath || "").split(".").filter(Boolean);
  if (!parts.length) return undefined;
  let cur;
  if (parts[0] === "navigator") {
    parts.shift();
    cur = sandbox.navigator;
  } else if (parts[0] === "self" || parts[0] === "globalThis" || parts[0] === "window") {
    parts.shift();
    cur = sandbox.self;
  } else {
    cur = sandbox.self;
  }
  for (const key of parts) {
    if (!cur || (typeof cur !== "object" && typeof cur !== "function")) return undefined;
    cur = cur[key];
  }
  return cur;
}

function createMockTransportBridge(calls, subState) {
  return {
    __specRuntimeCall: async (transport, method, params = {}) => {
      calls.push({ kind: "call", transport, method, params });
      if (transport === "ble-gatt" && method === "listDevices") {
        return {
          mode: "simulator",
          state: "poweredOn",
          devices: [{ id: "sim-1", name: "Mock HR", rssi: -50 }],
        };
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
        return {
          luxBucket: 180,
          level: "indoor",
          brightnessStep: 0.6,
          quantized: true,
          source: "mock",
          measuredAt: Date.now(),
        };
      }
      throw new Error(`Unexpected mock call: ${transport}.${method}`);
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      calls.push({ kind: "subscribe", transport, method, params });
      subState.activeSubs += 1;
      subState.totalSubsCreated += 1;
      if (transport === "macos-thermal") {
        queueMicrotask(() =>
          onEvent({
            thermalState: "fair",
            thermalLevel: 1,
            lowPowerMode: false,
            powerSource: "battery",
            batteryPercent: 80,
            charging: false,
            measuredAt: Date.now(),
          }),
        );
      } else if (transport === "macos-ambient-light") {
        queueMicrotask(() =>
          onEvent({
            luxBucket: 650,
            level: "bright",
            brightnessStep: 0.8,
            quantized: true,
            measuredAt: Date.now(),
          }),
        );
      }
      return () => {
        subState.activeSubs = Math.max(0, subState.activeSubs - 1);
      };
    },
  };
}

function createWorkerSandbox() {
  const calls = [];
  const subState = { activeSubs: 0, totalSubsCreated: 0 };
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const postedMessages = [];

  class WorkerGlobalScope extends EventTarget {}
  class WorkerNavigator {
    constructor() {
      this.hardwareConcurrency = 4;
      this.onLine = true;
      this.language = "en-US";
    }
  }
  class MockCustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }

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

  const bridge = createMockTransportBridge(calls, subState);
  const scopeEvents = new WorkerGlobalScope();

  const sandbox = {
    WorkerGlobalScope,
    WorkerNavigator,
    navigator: new WorkerNavigator(),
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
    console,
    performance: { now: () => Date.now() },
    postMessage: (msg) => postedMessages.push(msg),
    addEventListener: scopeEvents.addEventListener.bind(scopeEvents),
    removeEventListener: scopeEvents.removeEventListener.bind(scopeEvents),
    dispatchEvent: scopeEvents.dispatchEvent.bind(scopeEvents),
    __specRuntimeCall: bridge.__specRuntimeCall,
    __specRuntimeSubscribe: bridge.__specRuntimeSubscribe,
  };

  // Deliberately NO `window`, NO `document`, NO `HTMLElement`, NO `navigator.userActivation`.
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  return {
    ctx,
    sandbox,
    calls,
    subState,
    postedMessages,
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    },
  };
}

async function invokeWithTimeout(fn, timeoutMs = 400) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Worker smoke invocation timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function verifyWorkerExposure(
  spec,
  shimCode,
  { allowedTransports = [], idlContract = null } = {},
) {
  const start = Date.now();
  const code = String(shimCode || "");
  const allowed = new Set(Array.isArray(allowedTransports) ? allowedTransports : []);
  const errors = [];
  const warnings = [];
  const mainThreadAssumptions = [];
  const assertions = [];

  const recordAssertion = (name, ok, error = null) => {
    assertions.push(error ? { name, ok, error } : { name, ok });
  };

  const cleanedCode = stripJsCommentsAndStrings(code);
  const withoutTypeofWindow = cleanedCode.replace(/typeof\s+window\b/g, "typeof_guard");
  const withoutTypeofDocument = cleanedCode.replace(/typeof\s+document\b/g, "typeof_guard");
  const withoutTypeofHtmlElement = cleanedCode.replace(/typeof\s+HTMLElement\b/g, "typeof_guard");

  const staticChecks = [
    {
      symbol: "window.",
      re: /\bwindow\s*\./,
      target: withoutTypeofWindow,
      severity: "error",
      reason: "References window.* which is undefined inside WorkerGlobalScope; use self or globalThis.",
    },
    {
      symbol: "window",
      re: /Object\.defineProperty\(\s*window\b/,
      target: withoutTypeofWindow,
      severity: "error",
      reason: "Defines properties on window instead of self/globalThis.",
    },
    {
      symbol: "document.",
      re: /\bdocument\s*\./,
      target: withoutTypeofDocument,
      severity: "error",
      reason: "References document.* which is unavailable in WorkerGlobalScope.",
    },
    {
      symbol: "HTMLElement",
      re: /\bHTMLElement\b/,
      target: withoutTypeofHtmlElement,
      severity: "error",
      reason: "References DOM HTMLElement constructor which is unavailable in Workers.",
    },
    {
      symbol: "navigator.userActivation",
      re: /\bnavigator\s*(?:\?\.|\.)\s*userActivation\b/,
      target: cleanedCode,
      severity: /\bnavigator\s*\.\s*userActivation\s*\./.test(cleanedCode) ? "error" : "warning",
      reason: "WorkerNavigator does not expose navigator.userActivation.",
    },
    {
      symbol: "CustomEvent",
      re: /\bCustomEvent\b/,
      target: cleanedCode,
      severity: "warning",
      reason: "Uses CustomEvent; confirm target WorkerGlobalScope support or use Event / postMessage.",
    },
  ];

  const seenSymbols = new Set();
  for (const check of staticChecks) {
    if (check.re.test(check.target) && !seenSymbols.has(check.symbol)) {
      seenSymbols.add(check.symbol);
      const entry = {
        symbol: check.symbol,
        severity: check.severity,
        reason: check.reason,
      };
      mainThreadAssumptions.push(entry);
      if (check.severity === "error") {
        errors.push(`Static main-thread assumption (${check.symbol}): ${check.reason}`);
      } else {
        warnings.push(`Worker portability warning (${check.symbol}): ${check.reason}`);
      }
    }
  }

  if (String(spec?.mount || "").startsWith("window.")) {
    const msg = `Spec mount '${spec.mount}' targets window.*; Worker exposure should also register on self/globalThis ([Exposed=(Window,Worker)]).`;
    warnings.push(msg);
    if (!seenSymbols.has("window.mount")) {
      mainThreadAssumptions.push({
        symbol: "window.mount",
        severity: "warning",
        reason: msg,
      });
    }
  }

  recordAssertion(
    "static worker-global scan",
    errors.length === 0,
    errors.length ? errors[0] : null,
  );

  const env = createWorkerSandbox();
  try {
    const script = new vm.Script(code, {
      filename: `worker-${spec?.slug || "shim"}.js`,
    });
    script.runInContext(env.ctx, { timeout: 1000 });
    recordAssertion("executes in WorkerGlobalScope without window/document", true);

    const mountPath = String(spec?.mount || "");
    if (mountPath) {
      const api = resolveWorkerMount(env.sandbox, mountPath);
      if (api && (typeof api === "object" || typeof api === "function")) {
        recordAssertion(`mount ${mountPath} resolved in worker scope`, true);
        const surface = idlContract?.isConstructor && typeof api === "function" ? api.prototype : api;

        if (idlContract && surface) {
          for (const method of idlContract.methods || []) {
            const holder = method.isStatic ? api : surface;
            if (typeof holder?.[method.name] !== "function") {
              const msg = `Missing method ${method.name}() on worker mount ${mountPath}`;
              errors.push(msg);
              recordAssertion(`worker method ${method.name}()`, false, msg);
            }
          }
          for (const attr of idlContract.attributes || []) {
            const holder = attr.isStatic ? api : surface;
            if (!holder || !(attr.name in holder)) {
              const msg = `Missing attribute '${attr.name}' on worker mount ${mountPath}`;
              errors.push(msg);
              recordAssertion(`worker attribute ${attr.name}`, false, msg);
            }
          }
        }

        if (!idlContract?.isConstructor && surface && typeof surface === "object") {
          const smokeMethodNames = idlContract?.methods
            ? idlContract.methods
                .filter(
                  (m) =>
                    !m.isStatic &&
                    Number(m.requiredArgs || 0) === 0 &&
                    SAFE_SMOKE_METHOD_RE.test(m.name),
                )
                .map((m) => m.name)
                .slice(0, 2)
            : Object.keys(surface)
                .filter(
                  (k) =>
                    typeof surface[k] === "function" &&
                    surface[k].length === 0 &&
                    SAFE_SMOKE_METHOD_RE.test(k),
                )
                .slice(0, 2);

          for (const methodName of smokeMethodNames) {
            try {
              await invokeWithTimeout(() => surface[methodName](), 400);
              recordAssertion(`worker smoke-invoked ${methodName}()`, true);
            } catch (invokeErr) {
              const msg = `Worker invocation ${methodName}() failed: ${invokeErr?.message || invokeErr}`;
              errors.push(msg);
              recordAssertion(`worker smoke-invoked ${methodName}()`, false, msg);
            }
          }
        }
      } else {
        const msg = `Mount '${mountPath}' was not exposed on WorkerGlobalScope/WorkerNavigator`;
        errors.push(msg);
        recordAssertion(`mount ${mountPath} resolved in worker scope`, false, msg);
      }
    }

    for (const c of env.calls) {
      if (!allowed.has(c.transport)) {
        const msg = `Worker transport allowlist violation: called '${c.transport}' outside [${[...allowed].join(", ")}]`;
        errors.push(msg);
        recordAssertion("worker transport allowlist", false, msg);
      }
    }
    if (env.calls.every((c) => allowed.has(c.transport))) {
      recordAssertion("worker transport allowlist", true);
    }
  } catch (err) {
    const msg = String(err?.message || err);
    errors.push(`Worker runtime error: ${msg}`);
    recordAssertion("executes in WorkerGlobalScope without window/document", false, msg);
  } finally {
    env.cleanup();
  }

  return {
    workerCompatible: errors.length === 0,
    errors,
    warnings,
    mainThreadAssumptions,
    assertions,
    durationMs: Date.now() - start,
  };
}

export function buildWorkerBridgeSnippet(mount) {
  const cleanMount = String(mount || "").trim();
  if (!MOUNT_PATH_RE.test(cleanMount)) {
    throw new Error(`Invalid mount '${cleanMount}' for worker bridge snippet`);
  }

  return [
    `// Main-thread Worker RPC proxy bridge for ${cleanMount}`,
    "function attachSpecWorkerBridge(worker, { allowedTransports = null } = {}) {",
    "  if (!worker || typeof worker.addEventListener !== \"function\" || typeof worker.postMessage !== \"function\") {",
    "    throw new TypeError(\"attachSpecWorkerBridge requires a Worker instance\");",
    "  }",
    "  const allowSet = Array.isArray(allowedTransports) ? new Set(allowedTransports) : null;",
    "  const activeSubs = new Map();",
    "",
    "  const cleanup = () => {",
    "    for (const unsub of activeSubs.values()) {",
    "      try { unsub(); } catch {}",
    "    }",
    "    activeSubs.clear();",
    "  };",
    "",
    "  const onMessage = async (event) => {",
    "    const msg = event && event.data;",
    "    if (!msg || msg.__specWorkerRpc !== true) return;",
    "    const { id, kind, transport, method, params } = msg;",
    "    if (allowSet && transport && !allowSet.has(transport)) {",
    "      worker.postMessage({ __specWorkerRpcReply: true, id, ok: false, error: \"Transport not allowed: \" + String(transport) });",
    "      return;",
    "    }",
    "    try {",
    "      if (kind === \"call\") {",
    "        if (typeof window.__specRuntimeCall !== \"function\") {",
    "          throw new Error(\"Host RPC bridge window.__specRuntimeCall is unavailable\");",
    "        }",
    "        const result = await window.__specRuntimeCall(transport, method, params || {});",
    "        worker.postMessage({ __specWorkerRpcReply: true, id, ok: true, result });",
    "      } else if (kind === \"subscribe\") {",
    "        if (typeof window.__specRuntimeSubscribe !== \"function\") {",
    "          throw new Error(\"Host RPC bridge window.__specRuntimeSubscribe is unavailable\");",
    "        }",
    "        const unsub = window.__specRuntimeSubscribe(transport, method, params || {}, (payload) => {",
    "          worker.postMessage({ __specWorkerRpcEvent: true, id, payload });",
    "        });",
    "        activeSubs.set(id, unsub);",
    "        worker.postMessage({ __specWorkerRpcReply: true, id, ok: true, subscribed: true });",
    "      } else if (kind === \"unsubscribe\") {",
    "        const unsub = activeSubs.get(id);",
    "        if (unsub) {",
    "          activeSubs.delete(id);",
    "          unsub();",
    "        }",
    "        worker.postMessage({ __specWorkerRpcReply: true, id, ok: true, unsubscribed: true });",
    "      }",
    "    } catch (err) {",
    "      worker.postMessage({ __specWorkerRpcReply: true, id, ok: false, error: String(err && err.message ? err.message : err) });",
    "    }",
    "  };",
    "",
    "  worker.addEventListener(\"message\", onMessage);",
    "  worker.addEventListener(\"error\", cleanup);",
    "  return () => {",
    "    worker.removeEventListener(\"message\", onMessage);",
    "    worker.removeEventListener(\"error\", cleanup);",
    "    cleanup();",
    "  };",
    "}",
  ].join("\n");
}

function assertValidCustomElementTag(rawTag) {
  const tag = String(rawTag ?? "").trim();
  if (!tag || tag.length > 64 || !CUSTOM_ELEMENT_TAG_RE.test(tag)) {
    throw new Error(
      `Invalid custom element tagName '${tag}': must match /^[a-z][a-z0-9._-]*-[a-z0-9._-]*$/`,
    );
  }
  if (RESERVED_CUSTOM_ELEMENT_NAMES.has(tag)) {
    throw new Error(`Reserved custom element tagName '${tag}' is not permitted`);
  }
  return tag;
}

function normalizeElementAttributes(attributes = []) {
  if (!Array.isArray(attributes)) {
    throw new Error("attributes must be an array of attribute names");
  }
  const out = [];
  const seen = new Set();
  for (const raw of attributes) {
    const clean = String(raw ?? "").trim().toLowerCase();
    if (!clean) continue;
    if (!ATTR_NAME_RE.test(clean)) {
      throw new Error(`Invalid attribute name '${clean}'`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function resolveElementTransports(transport, router) {
  const raw = transport === undefined || transport === null || transport === "" ? "pure-js" : transport;
  const tokens = Array.isArray(raw)
    ? raw.map((t) => String(t ?? "").trim()).filter(Boolean)
    : String(raw)
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

  if (tokens.length === 0 || (tokens.length === 1 && tokens[0] === "pure-js")) {
    return [];
  }

  const available = router ? new Set(router.listTransports()) : null;
  const deduped = [];
  for (const tok of tokens) {
    if (tok === "pure-js") {
      throw new Error("Transport 'pure-js' cannot be combined with host transports");
    }
    if (!/^[a-z0-9-]+$/i.test(tok)) {
      throw new Error(`Invalid transport name '${tok}'`);
    }
    if (available && !available.has(tok)) {
      throw new Error(
        `Unknown transport '${tok}' (available: ${[...available].join(", ") || "none"})`,
      );
    }
    if (!deduped.includes(tok)) deduped.push(tok);
  }
  return deduped;
}

function tagToClassName(tagName) {
  return (
    tagName
      .split(/[-._]+/)
      .filter(Boolean)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join("") + "Element"
  );
}

function synthesizeMockElementCode({ tagName, attributes, specText, resolvedTransports }) {
  const className = tagToClassName(tagName);
  const summaryText = String(specText || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  const primaryTransport = resolvedTransports[0] || null;

  let transportReadExpr = "null";
  if (primaryTransport === "macos-thermal") {
    transportReadExpr = 'window.__specRuntimeCall("macos-thermal", "readSnapshot", {})';
  } else if (primaryTransport === "macos-ambient-light") {
    transportReadExpr = 'window.__specRuntimeCall("macos-ambient-light", "readQuantized", {})';
  } else if (primaryTransport === "ble-gatt") {
    transportReadExpr = 'window.__specRuntimeCall("ble-gatt", "listDevices", { mode: "simulator" })';
  }

  return [
    "(() => {",
    `  const TAG_NAME = ${JSON.stringify(tagName)};`,
    `  const OBSERVED_ATTRS = Object.freeze(${JSON.stringify(attributes)});`,
    `  const SPEC_SUMMARY = ${JSON.stringify(summaryText || `${tagName} custom element`)};`,
    `  class ${className} extends HTMLElement {`,
    "    #shadow;",
    "    #internals;",
    "    #titleEl;",
    "    #summaryEl;",
    "    #attrListEl;",
    "    #statusEl;",
    "    #unsub = null;",
    "    static get observedAttributes() {",
    "      return OBSERVED_ATTRS;",
    "    }",
    "    constructor() {",
    "      super();",
    '      this.#shadow = this.attachShadow({ mode: "open" });',
    '      this.#internals = typeof this.attachInternals === "function" ? this.attachInternals() : null;',
    '      const style = document.createElement("style");',
    '      style.textContent = ":host { display: block; font-family: system-ui, sans-serif; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; } .header { font-weight: 600; margin-bottom: 6px; } .summary { font-size: 0.9em; opacity: 0.85; margin-bottom: 8px; } .attrs { margin: 0; padding-left: 18px; } .status { margin-top: 8px; font-family: ui-monospace, monospace; font-size: 0.85em; }";',
    '      const container = document.createElement("section");',
    '      container.setAttribute("part", "container");',
    '      this.#titleEl = document.createElement("div");',
    '      this.#titleEl.className = "header";',
    "      this.#titleEl.textContent = TAG_NAME;",
    '      this.#summaryEl = document.createElement("div");',
    '      this.#summaryEl.className = "summary";',
    "      this.#summaryEl.textContent = SPEC_SUMMARY;",
    '      this.#attrListEl = document.createElement("ul");',
    '      this.#attrListEl.className = "attrs";',
    '      this.#statusEl = document.createElement("div");',
    '      this.#statusEl.className = "status";',
    '      this.#statusEl.textContent = "ready";',
    "      container.replaceChildren(this.#titleEl, this.#summaryEl, this.#attrListEl, this.#statusEl);",
    "      this.#shadow.replaceChildren(style, container);",
    "    }",
    "    connectedCallback() {",
    "      this.render();",
    primaryTransport && transportReadExpr !== "null"
      ? `      if (typeof window !== "undefined" && typeof window.__specRuntimeCall === "function") {`
      : "",
    primaryTransport && transportReadExpr !== "null"
      ? `        Promise.resolve(${transportReadExpr}).then((data) => { this.#statusEl.textContent = JSON.stringify(data); }).catch((err) => { this.#statusEl.textContent = String(err && err.message ? err.message : err); });`
      : "",
    primaryTransport && transportReadExpr !== "null" ? "      }" : "",
    "    }",
    "    disconnectedCallback() {",
    "      if (this.#unsub) {",
    "        try { this.#unsub(); } catch {}",
    "        this.#unsub = null;",
    "      }",
    "    }",
    "    attributeChangedCallback() {",
    "      this.render();",
    "    }",
    "    render() {",
    "      const items = [];",
    "      for (const attr of OBSERVED_ATTRS) {",
    '        const li = document.createElement("li");',
    "        const val = this.getAttribute(attr);",
    '        li.textContent = attr + ": " + (val === null ? "(unset)" : val);',
    "        items.push(li);",
    "      }",
    "      this.#attrListEl.replaceChildren(...items);",
    '      if (this.#internals && typeof this.#internals.setFormValue === "function") {',
    '        this.#internals.setFormValue(this.getAttribute(OBSERVED_ATTRS[0] || "value") || "");',
    "      }",
    "    }",
    "  }",
    "  if (!customElements.get(TAG_NAME)) {",
    `    customElements.define(TAG_NAME, ${className});`,
    "  }",
    "})();",
  ]
    .filter(Boolean)
    .join("\n");
}

function installForbiddenSinkGuards(proto) {
  for (const key of FORBIDDEN_HTML_SINK_KEYS) {
    Object.defineProperty(proto, key, {
      configurable: true,
      get() {
        throw new Error(`Forbidden HTML sink access: ${key}`);
      },
      set() {
        throw new Error(`Forbidden HTML sink assignment: ${key}`);
      },
    });
  }
}

function createDomVerificationSandbox(allowedTransports, domOptions = {}) {
  const calls = [];
  const subState = { activeSubs: 0, totalSubsCreated: 0 };
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const registeredProperties = [];
  const addedWorklets = [];
  const createdBlobUrls = [];
  const revokedBlobUrls = [];

  class MockNode extends EventTarget {
    constructor(tagName = "#node") {
      super();
      this.tagName = String(tagName).toUpperCase();
      this.childNodes = [];
      this.attributes = new Map();
      this._textContent = "";
      this.className = "";
      this.style = {
        setProperty(prop, val) {
          this[prop] = String(val ?? "");
        },
        getPropertyValue(prop) {
          return this[prop] ?? "";
        },
      };
      this.dataset = {};
    }
    get children() {
      return this.childNodes.slice();
    }
    get textContent() {
      return this._textContent;
    }
    set textContent(val) {
      this._textContent = String(val ?? "");
      this.childNodes = [];
    }
    setAttribute(name, value) {
      const k = String(name).toLowerCase();
      const prev = this.attributes.has(k) ? this.attributes.get(k) : null;
      const next = String(value);
      this.attributes.set(k, next);
      if (typeof this.attributeChangedCallback === "function") {
        const observed = this.constructor?.observedAttributes;
        if (!Array.isArray(observed) || observed.includes(k)) {
          this.attributeChangedCallback(k, prev, next);
        }
      }
    }
    getAttribute(name) {
      const k = String(name).toLowerCase();
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(String(name).toLowerCase());
    }
    removeAttribute(name) {
      const k = String(name).toLowerCase();
      const prev = this.attributes.has(k) ? this.attributes.get(k) : null;
      this.attributes.delete(k);
      if (typeof this.attributeChangedCallback === "function") {
        const observed = this.constructor?.observedAttributes;
        if (!Array.isArray(observed) || observed.includes(k)) {
          this.attributeChangedCallback(k, prev, null);
        }
      }
    }
    appendChild(child) {
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.childNodes.push(n);
    }
    replaceChildren(...nodes) {
      this.childNodes = [...nodes];
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 300, height: 150, right: 300, bottom: 150 };
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
  }
  installForbiddenSinkGuards(MockNode.prototype);

  class MockCanvasElement extends MockNode {
    constructor() {
      super("canvas");
      this.width = 300;
      this.height = 150;
      this.onpaint = null;
      this.geometryUpdates = [];
      this.drawCalls = [];
    }
    getElementImageDefaultSize() {
      return { width: this.width, height: this.height };
    }
    updateElementGeometry(el, opts) {
      this.geometryUpdates.push({ el, opts });
    }
    getContext(kind) {
      if (kind !== "2d") return null;
      const drawCalls = this.drawCalls;
      const ctx2d = {
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        arc() {},
        clip() {},
        fillRect() {},
        strokeRect() {},
      };
      if (domOptions.enableHtmlInCanvas !== false) {
        ctx2d.drawElementImage = (el, x, y, w, h) => {
          drawCalls.push({ el, x, y, w, h });
        };
      }
      return ctx2d;
    }
  }

  class MockShadowRoot extends MockNode {
    constructor(mode) {
      super("#shadow-root");
      this.mode = mode;
    }
  }
  installForbiddenSinkGuards(MockShadowRoot.prototype);

  class MockElementInternals {
    constructor() {
      this.formValue = null;
      this.states = new Set();
      this.role = null;
    }
    setFormValue(val) {
      this.formValue = val;
    }
  }

  class MockHTMLElement extends MockNode {
    constructor() {
      super("custom-element");
      this.shadowRoot = null;
      this._internals = null;
    }
    attachShadow(init = {}) {
      const mode = init?.mode === "closed" ? "closed" : "open";
      const root = new MockShadowRoot(mode);
      if (mode === "open") this.shadowRoot = root;
      return root;
    }
    attachInternals() {
      if (!this._internals) this._internals = new MockElementInternals();
      return this._internals;
    }
  }

  class MockCustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }

  class MockHighlight extends Set {
    constructor(...ranges) {
      super(ranges);
      this.priority = 0;
      this.type = "highlight";
    }
  }

  class MockDOMMatrix {
    constructor(init = null) {
      this.init = init;
      this.a = 1;
      this.d = 1;
      this.e = 0;
      this.f = 0;
    }
    translate(tx = 0, ty = 0) {
      this.e += Number(tx) || 0;
      this.f += Number(ty) || 0;
      return this;
    }
    scale(sx = 1, sy = sx) {
      this.a *= Number(sx) || 1;
      this.d *= Number(sy) || 1;
      return this;
    }
  }

  class MockResizeObserver {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const registry = new Map();
  const customElements = {
    define(name, ctor) {
      assertValidCustomElementTag(name);
      if (typeof ctor !== "function") {
        throw new TypeError("Custom element definition requires a constructor function");
      }
      if (registry.has(name)) {
        throw new Error(`Custom element '${name}' is already defined`);
      }
      registry.set(name, ctor);
    },
    get(name) {
      return registry.get(name);
    },
    whenDefined(name) {
      return Promise.resolve(registry.get(name));
    },
  };

  const headNode = new MockNode("head");
  const bodyNode = new MockNode("body");
  const documentElement = new MockNode("html");
  documentElement.appendChild(headNode);
  documentElement.appendChild(bodyNode);

  const documentMock = {
    head: headNode,
    body: bodyNode,
    documentElement,
    createElement(tag) {
      const lower = String(tag).toLowerCase();
      const ctor = registry.get(lower);
      if (ctor) return new ctor();
      if (lower === "canvas") return new MockCanvasElement();
      return new MockNode(lower);
    },
    createTextNode(text) {
      const n = new MockNode("#text");
      n.textContent = String(text ?? "");
      return n;
    },
    createRange() {
      return {
        startContainer: null,
        endContainer: null,
        startOffset: 0,
        endOffset: 0,
        selectNodeContents(node) {
          this.startContainer = node;
          this.endContainer = node;
        },
        setStart(node, offset) {
          this.startContainer = node;
          this.startOffset = offset;
        },
        setEnd(node, offset) {
          this.endContainer = node;
          this.endOffset = offset;
        },
      };
    },
    querySelector(sel) {
      return headNode.childNodes.find((n) => n.getAttribute("data-spec-primitive") === sel) || null;
    },
    querySelectorAll() {
      return [];
    },
    visibilityState: "visible",
  };

  const cssHighlights = domOptions.enableCustomHighlights !== false ? new Map() : undefined;
  const cssMock = {
    registerProperty(def) {
      registeredProperties.push(def);
    },
    supports() {
      return domOptions.enablePaintWorklet !== false;
    },
    ...(domOptions.enablePaintWorklet !== false
      ? {
          paintWorklet: {
            async addModule(url) {
              addedWorklets.push(String(url));
            },
          },
        }
      : {}),
    ...(cssHighlights ? { highlights: cssHighlights } : {}),
  };

  const urlMock = {
    createObjectURL(blob) {
      const id = `blob:spec-mock-${createdBlobUrls.length + 1}`;
      createdBlobUrls.push({ id, size: blob?.size ?? 0, type: blob?.type ?? "" });
      return id;
    },
    revokeObjectURL(url) {
      revokedBlobUrls.push(String(url));
    },
  };

  const bridge = createMockTransportBridge(calls, subState);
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

  const sandbox = {
    document: documentMock,
    HTMLElement: MockHTMLElement,
    Element: MockNode,
    customElements,
    CSS: cssMock,
    ...(domOptions.enableCustomHighlights !== false ? { Highlight: MockHighlight } : {}),
    DOMMatrix: MockDOMMatrix,
    ResizeObserver: MockResizeObserver,
    Blob,
    URL: urlMock,
    devicePixelRatio: 2,
    getComputedStyle: (el) => ({
      getPropertyValue: (prop) => String(el?.style?.getPropertyValue?.(prop) || ""),
    }),
    matchMedia: (query) => ({
      matches: Boolean(domOptions.reducedMotion && /prefers-reduced-motion/i.test(String(query))),
      media: String(query),
      addEventListener() {},
      removeEventListener() {},
    }),
    requestAnimationFrame: (cb) => trackedSetTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: trackedClearTimeout,
    navigator: {
      userActivation: { isActive: true, hasBeenActive: true },
    },
    EventTarget,
    Event,
    CustomEvent: MockCustomEvent,
    AbortController,
    AbortSignal,
    DOMException,
    Error,
    TypeError,
    Math,
    Date,
    JSON,
    Promise,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    queueMicrotask,
    console,
    performance: { now: () => Date.now() },
    __specRuntimeCall: bridge.__specRuntimeCall,
    __specRuntimeSubscribe: bridge.__specRuntimeSubscribe,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  return {
    ctx,
    sandbox,
    calls,
    subState,
    registeredProperties,
    addedWorklets,
    createdBlobUrls,
    revokedBlobUrls,
    cssHighlights,
    allowed: new Set(allowedTransports),
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    },
  };
}

export function verifyCustomElementCode({ tagName, attributes = [], code, allowedTransports = [] }) {
  const start = Date.now();
  const assertions = [];
  const pass = (name) => assertions.push({ name, ok: true });

  const sinkMatch = FORBIDDEN_HTML_SINK_RE.exec(String(code || ""));
  if (sinkMatch) {
    const msg = `Generated custom element code uses forbidden HTML sink '${sinkMatch[0]}'`;
    return {
      ok: false,
      passed: 0,
      failed: 1,
      assertions: [{ name: "zero forbidden HTML sinks", ok: false, error: msg }],
      error: msg,
      durationMs: Date.now() - start,
    };
  }
  pass("zero forbidden HTML sinks");

  const env = createDomVerificationSandbox(allowedTransports);
  try {
    const script = new vm.Script(String(code || ""), { filename: `element-${tagName}.js` });
    script.runInContext(env.ctx, { timeout: 1000 });

    const Ctor = env.sandbox.customElements.get(tagName);
    if (typeof Ctor !== "function") {
      throw new Error(`customElements.define('${tagName}', ...) was not registered`);
    }
    pass(`customElements.define('${tagName}') registered`);

    const instance = new Ctor();
    if (!instance.shadowRoot || instance.shadowRoot.mode !== "open") {
      throw new Error(`Custom element '${tagName}' must attach an open shadowRoot`);
    }
    pass("instantiation attaches open shadowRoot");

    if (typeof instance.connectedCallback === "function") {
      instance.connectedCallback();
    }
    for (const attr of attributes) {
      instance.setAttribute(attr, `sample-${attr}`);
    }
    pass(`exercised ${attributes.length} observed attribute(s)`);

    if (typeof instance.disconnectedCallback === "function") {
      instance.disconnectedCallback();
    }
    if (env.subState.activeSubs !== 0) {
      throw new Error("disconnectedCallback() must clean up active subscriptions");
    }
    pass("disconnectedCallback cleans up subscriptions");

    for (const c of env.calls) {
      if (!env.allowed.has(c.transport)) {
        throw new Error(
          `Security invariant violation: element called '${c.transport}' outside allowed transports [${[...env.allowed].join(", ")}]`,
        );
      }
    }
    pass(
      env.allowed.size
        ? `transport allowlist honored (${[...env.allowed].join(", ")})`
        : "makes zero host transport calls (pure-js)",
    );

    return {
      ok: true,
      passed: assertions.length,
      failed: 0,
      assertions,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const msg = String(err?.message || err);
    return {
      ok: false,
      passed: assertions.length,
      failed: 1,
      assertions: [...assertions, { name: "element-contract", ok: false, error: msg }],
      error: msg,
      durationMs: Date.now() - start,
    };
  } finally {
    env.cleanup();
  }
}

function buildElementSystemPrompt({ tagName, attributes, resolvedTransports, router }) {
  const schemasText = resolvedTransports
    .map((name) => router?.getTransportSchema(name))
    .filter(Boolean)
    .map((t) => `[${t.name} v${t.schemaVersion}] ${t.description}\n${t.schemaText}`)
    .join("\n\n");

  return [
    "You synthesize a self-contained browser JavaScript IIFE defining a Shadow DOM Custom Element.",
    "Rules:",
    "1. Return ONLY raw JavaScript code wrapped in (() => { ... })(). No markdown fences or prose.",
    `2. Register the custom element with customElements.define(${JSON.stringify(tagName)}, ...).`,
    "3. Attach an open Shadow DOM via this.attachShadow({ mode: \"open\" }) and call this.attachInternals?.() when available.",
    `4. Declare static get observedAttributes() returning ${JSON.stringify(attributes)}.`,
    "5. Construct all DOM nodes strictly via document.createElement, textContent, setAttribute, and replaceChildren. NEVER use HTML string parsing sinks.",
    resolvedTransports.length
      ? `6. You may ONLY call these approved host transports via window.__specRuntimeCall / window.__specRuntimeSubscribe: ${resolvedTransports.join(", ")}.`
      : "6. Pure browser JS mode: make ZERO calls to window.__specRuntimeCall or window.__specRuntimeSubscribe.",
    "7. Clean up all host subscriptions inside disconnectedCallback().",
    "",
    `Tag name: ${tagName}`,
    `Attributes: ${attributes.join(", ") || "(none)"}`,
    `Approved transports: ${resolvedTransports.join(", ") || "pure-js"}`,
    schemasText ? `Transport Schemas:\n${schemasText}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function synthesizeElementSpec({
  tagName,
  attributes = [],
  specText = "",
  transport = "pure-js",
  router = null,
  llmOptions = {},
  env = process.env,
  activityBus = null,
} = {}) {
  const validTag = assertValidCustomElementTag(tagName);
  const cleanAttrs = normalizeElementAttributes(attributes);
  const resolvedTransports = resolveElementTransports(transport, router);
  const providerInfo = resolveProvider(env, llmOptions);
  const transportLabel = resolvedTransports.length ? resolvedTransports.join("+") : "pure-js";

  const job = activityBus?.createJob({
    kind: "custom-element",
    mount: `<${validTag}>`,
    transport: transportLabel,
    format: "custom-element",
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi,
    message: `Synthesizing Custom Element <${validTag}> (${cleanAttrs.length} attributes)`,
  });

  try {
    if (providerInfo.provider === "mock") {
      job?.stage("llm-connect", `Synthesizing <${validTag}> with offline deterministic mock`);
      const code = synthesizeMockElementCode({
        tagName: validTag,
        attributes: cleanAttrs,
        specText,
        resolvedTransports,
      });
      job?.stage("streaming", `Streaming deterministic Custom Element <${validTag}>`);
      job?.codeDelta(code, 1);
      job?.stage("verify", `Verifying <${validTag}> in isolated DOM node:vm sandbox`);
      const verification = verifyCustomElementCode({
        tagName: validTag,
        attributes: cleanAttrs,
        code,
        allowedTransports: resolvedTransports,
      });
      job?.verify(verification, 1);
      if (!verification.ok) {
        throw new Error(`Mock custom element verification failed for <${validTag}>: ${verification.error}`);
      }
      job?.complete({ status: "complete", cached: false, code });
      return {
        tagName: validTag,
        code,
        verification,
        provider: providerInfo.provider,
        model: providerInfo.model,
      };
    }

    const model = createModelInstance(providerInfo, env);
    const instructions = buildElementSystemPrompt({
      tagName: validTag,
      attributes: cleanAttrs,
      resolvedTransports,
      router,
    });
    const messages = [
      {
        role: "user",
        content: `Synthesize the Shadow DOM Custom Element <${validTag}> with attributes [${cleanAttrs.join(", ")}].\n\nSpecification:\n${String(specText || "(none)")}`,
      },
    ];

    const maxAttempts = 3;
    let lastCode = "";
    let lastVerification = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (attempt > 1) job?.resetAttempt(attempt, maxAttempts);
      job?.stage(
        "llm-connect",
        `Connecting to ${providerInfo.provider}/${providerInfo.model} (attempt ${attempt}/${maxAttempts})`,
      );
      const raw = await streamModelText({
        model,
        instructions,
        messages,
        onReasoningDelta: (chunk) => job?.reasoningDelta(chunk, attempt),
        onTextDelta: (chunk) => job?.codeDelta(chunk, attempt),
      });
      lastCode = stripCodeFences(raw);
      job?.stage("verify", `Verifying <${validTag}> in isolated DOM node:vm (attempt ${attempt}/${maxAttempts})`);
      lastVerification = verifyCustomElementCode({
        tagName: validTag,
        attributes: cleanAttrs,
        code: lastCode,
        allowedTransports: resolvedTransports,
      });
      job?.verify(lastVerification, attempt);
      if (lastVerification.ok) {
        job?.complete({ status: "complete", cached: false, code: lastCode });
        return {
          tagName: validTag,
          code: lastCode,
          verification: lastVerification,
          provider: providerInfo.provider,
          model: providerInfo.model,
        };
      }
      messages.push(
        { role: "assistant", content: lastCode },
        {
          role: "user",
          content: `Verification failed: ${lastVerification.error}\nFix all issues using strictly document.createElement, textContent, and replaceChildren. Return only the raw JS IIFE.`,
        },
      );
    }

    throw new Error(
      `Custom element synthesis for <${validTag}> failed after ${maxAttempts} attempts: ${lastVerification?.error}`,
    );
  } catch (err) {
    job?.fail(err);
    throw err;
  }
}

function normalizeResponseHeaders(responseHeaders = []) {
  if (Array.isArray(responseHeaders)) {
    const out = [];
    for (const item of responseHeaders) {
      if (Array.isArray(item) && item.length >= 2) {
        const name = String(item[0] ?? "").trim();
        if (name) out.push({ name, value: String(item[1] ?? "").trim() });
      } else if (item && typeof item === "object" && typeof item.name === "string") {
        const name = item.name.trim();
        if (name) out.push({ name, value: String(item.value ?? "").trim() });
      }
    }
    return out;
  }
  if (responseHeaders && typeof responseHeaders === "object") {
    return Object.entries(responseHeaders)
      .map(([name, value]) => ({ name: String(name).trim(), value: String(value ?? "").trim() }))
      .filter((h) => Boolean(h.name));
  }
  return [];
}

function splitHeaderDirectives(value) {
  return String(value || "")
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function directiveMatches(directives, rawValue, ruleDirective) {
  const target = String(ruleDirective ?? "").trim().toLowerCase();
  if (!target || target === "*") return true;
  if (String(rawValue || "").trim().toLowerCase() === target) return true;
  for (const d of directives) {
    const low = d.toLowerCase();
    if (low === target) return true;
    const eqIdx = low.indexOf("=");
    if (eqIdx > 0 && low.slice(0, eqIdx).trim() === target) return true;
    if (target.includes("=")) {
      const normalizedDirective = low.replace(/\s+/g, "");
      const normalizedTarget = target.replace(/\s+/g, "");
      if (normalizedDirective === normalizedTarget) return true;
    }
  }
  return false;
}

export function evaluateCustomResponseHeaders(responseHeaders = [], headerRules = []) {
  const headers = normalizeResponseHeaders(responseHeaders);
  const rules = Array.isArray(headerRules) ? headerRules : [];

  const matchedHeaders = [];
  const policyFlags = {
    headers: {},
    actions: {},
    allowed: [],
    denied: [],
    clientHints: [],
  };

  for (const rule of rules) {
    if (!rule || typeof rule !== "object" || typeof rule.name !== "string" || !rule.name.trim()) {
      continue;
    }
    const ruleNameLower = rule.name.trim().toLowerCase();
    const ruleDirective = String(rule.directive ?? "").trim();
    const ruleAction = String(rule.action ?? "enforce").trim().toLowerCase() || "enforce";

    for (const hdr of headers) {
      if (hdr.name.toLowerCase() !== ruleNameLower) continue;
      const directives = splitHeaderDirectives(hdr.value);
      if (!directiveMatches(directives, hdr.value, ruleDirective)) continue;

      matchedHeaders.push({
        name: hdr.name,
        value: hdr.value,
        directives,
        rule: {
          name: rule.name.trim(),
          directive: ruleDirective,
          action: ruleAction,
        },
      });

      if (!policyFlags.headers[ruleNameLower]) {
        policyFlags.headers[ruleNameLower] = [];
      }
      policyFlags.headers[ruleNameLower].push(hdr.value);

      const flagKey = ruleDirective ? `${ruleNameLower}:${ruleDirective.toLowerCase()}` : ruleNameLower;
      policyFlags.actions[flagKey] = ruleAction;

      const isDenyDirective =
        ruleAction === "deny" ||
        ruleAction === "block" ||
        directives.some((d) => {
          const compact = d.replace(/\s+/g, "").toLowerCase();
          return (
            (!ruleDirective || compact.startsWith(ruleDirective.replace(/\s+/g, "").toLowerCase())) &&
            compact.endsWith("=()")
          );
        });

      if (isDenyDirective) {
        if (!policyFlags.denied.includes(flagKey)) policyFlags.denied.push(flagKey);
      } else if (ruleAction === "allow" || ruleAction === "enforce" || ruleAction === "grant") {
        if (!policyFlags.allowed.includes(flagKey)) policyFlags.allowed.push(flagKey);
      }

      if (ruleNameLower === "accept-ch" || ruleNameLower.startsWith("sec-ch-")) {
        const hintTokens = ruleNameLower === "accept-ch" ? directives : [`${hdr.name}=${hdr.value}`];
        for (const tok of hintTokens) {
          if (!policyFlags.clientHints.includes(tok)) {
            policyFlags.clientHints.push(tok);
          }
        }
      }
    }
  }

  const serializedPolicy = JSON.stringify({
    matchedHeaders,
    policyFlags,
  });

  const injectionScript = [
    "(() => {",
    "  const __deepFreeze = (obj) => {",
    '    if (!obj || typeof obj !== "object" || Object.isFrozen(obj)) return obj;',
    "    Object.freeze(obj);",
    "    for (const key of Object.keys(obj)) {",
    "      __deepFreeze(obj[key]);",
    "    }",
    "    return obj;",
    "  };",
    `  const __policy = __deepFreeze(${serializedPolicy});`,
    '  const __root = typeof window !== "undefined" ? window : globalThis;',
    '  Object.defineProperty(__root, "__specHeaderPolicy", {',
    "    value: __policy,",
    "    configurable: false,",
    "    enumerable: true,",
    "    writable: false,",
    "  });",
    "})();",
  ].join("\n");

  return {
    matchedHeaders,
    policyFlags,
    injectionScript,
  };
}

const CSS_PRIMITIVE_MODES = new Set(["html-in-canvas", "paint-worklet", "custom-highlight"]);
const CSS_CUSTOM_PROP_NAME_RE = /^--[a-z][a-z0-9-]{0,62}$/i;
const CSS_CUSTOM_PROP_SYNTAX_RE =
  /^(?:\*|<(?:length|number|percentage|length-percentage|color|angle|time|integer|custom-ident)>)$/;
const CSS_VALUE_FORBIDDEN_RE =
  /[{};<>`\\"'/\r\n]|url\s*\(|expression\s*\(|@import|javascript:/i;
const SHADER_PRESET_RE = /^[a-z0-9-]{1,48}$/i;

function deepFreeze(obj) {
  if (!obj || typeof obj !== "object" || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

export const CSS_PRIMITIVE_PRESETS = deepFreeze([
  {
    id: "canvas-slot",
    title: "Canvas Slot (Drawable Subtree)",
    mode: "html-in-canvas",
    tagName: "canvas-slot",
    shaderPreset: "passthrough",
    cssProperties: [
      { name: "--slot-radius", syntax: "<length>", initialValue: "12px", inherits: false },
      { name: "--slot-elevation", syntax: "<number>", initialValue: "1", inherits: false },
    ],
    description:
      'Adopts light DOM children inside a Shadow DOM <div drawable><slot></slot></div> inside <canvas content="drawable" layoutsubtree> with ctx.drawElementImage(...), canvas.onpaint, and showPlain() fallback when HTML-in-Canvas is unavailable.',
    capabilities: [
      "HTMLCanvasElement.layoutsubtree",
      "CanvasRenderingContext2D.drawElementImage",
      "HTMLCanvasElement.onpaint",
      "ElementInternals",
      "CSS.registerProperty",
    ],
  },
  {
    id: "dom-lens",
    title: "DOM Lens (Interactive Magnifier / Shader)",
    mode: "html-in-canvas",
    tagName: "dom-lens",
    shaderPreset: "magnify",
    cssProperties: [
      { name: "--lens-zoom", syntax: "<number>", initialValue: "1.35", inherits: false },
      { name: "--lens-radius", syntax: "<length>", initialValue: "72px", inherits: false },
      { name: "--lens-mode", syntax: "*", initialValue: "magnify", inherits: false },
    ],
    description:
      "Interactive shader/magnifier lens container driven by --lens-zoom, --lens-radius, and --lens-mode with canvas.updateElementGeometry hit-test sync and an accessible plain fallback.",
    capabilities: [
      "HTMLCanvasElement.layoutsubtree",
      "CanvasRenderingContext2D.drawElementImage",
      "HTMLCanvasElement.updateElementGeometry",
      "HTMLCanvasElement.onpaint",
      "CSS.registerProperty",
    ],
  },
  {
    id: "physical-ui",
    title: "Physical UI (Spring / Cloth Mesh)",
    mode: "html-in-canvas",
    tagName: "physical-ui",
    shaderPreset: "spring-mesh",
    cssProperties: [
      { name: "--spring-stiffness", syntax: "<number>", initialValue: "180", inherits: false },
      { name: "--spring-damping", syntax: "<number>", initialValue: "18", inherits: false },
      { name: "--mesh-amplitude", syntax: "<length>", initialValue: "10px", inherits: false },
    ],
    description:
      "Spring/cloth mesh deformation container around live interactive form controls keeping pointer hit-testing synced with canvas.updateElementGeometry and a prefers-reduced-motion static fallback.",
    capabilities: [
      "HTMLCanvasElement.layoutsubtree",
      "CanvasRenderingContext2D.drawElementImage",
      "HTMLCanvasElement.updateElementGeometry",
      "prefers-reduced-motion",
      "ElementInternals",
    ],
  },
  {
    id: "paint-worklet-bevel",
    title: "Paint Worklet Bevel",
    mode: "paint-worklet",
    tagName: null,
    workletName: "spec-bevel",
    shaderPreset: "bevel",
    cssProperties: [
      { name: "--bevel-radius", syntax: "<length>", initialValue: "12px", inherits: false },
      { name: "--bevel-accent", syntax: "<color>", initialValue: "#2563eb", inherits: false },
    ],
    description:
      "Registers typed --bevel-radius and --bevel-accent custom properties via CSS.registerProperty and registers a registerPaint(...) Paint Worklet via URL.createObjectURL(new Blob(...)) with a plain CSS border/background fallback when CSS.paintWorklet is unavailable.",
    capabilities: [
      "CSS.registerProperty",
      "CSS.paintWorklet",
      "URL.createObjectURL",
      "CSS.supports",
    ],
  },
  {
    id: "selection-fx",
    title: "Selection FX (CSS Custom Highlight API)",
    mode: "custom-highlight",
    tagName: "selection-fx",
    highlightName: "spec-selection-fx",
    shaderPreset: "highlight-pulse",
    cssProperties: [
      { name: "--highlight-bg", syntax: "<color>", initialValue: "#fde047", inherits: false },
      { name: "--highlight-fg", syntax: "<color>", initialValue: "#111827", inherits: false },
      { name: "--highlight-name", syntax: "*", initialValue: "spec-selection-fx", inherits: false },
    ],
    description:
      "Highlights ranges via CSS.highlights (new Highlight(range)) and ::highlight(...) stylesheet rules driven by custom properties, degrading cleanly when CSS.highlights is absent.",
    capabilities: [
      "CSS.highlights",
      "Highlight",
      "Range",
      "ElementInternals",
    ],
  },
]);

function normalizeCssCustomProperties(rawProps, fallbackProps = []) {
  const input = rawProps !== undefined ? rawProps : fallbackProps;
  if (!Array.isArray(input)) {
    throw new Error("cssProperties must be an array");
  }
  if (input.length > 24) {
    throw new Error("cssProperties cannot exceed 24 entries");
  }
  const out = [];
  const seen = new Set();
  for (const item of input) {
    let name;
    let syntax = "*";
    let initialValue = "";
    let inherits = false;

    if (typeof item === "string") {
      name = item.trim();
    } else if (item && typeof item === "object") {
      name = String(item.name ?? "").trim();
      syntax = item.syntax !== undefined ? String(item.syntax).trim() : "*";
      initialValue = item.initialValue !== undefined ? String(item.initialValue).trim() : "";
      inherits = Boolean(item.inherits);
    } else {
      throw new Error("Each cssProperties entry must be a custom property name string or object");
    }

    if (!CSS_CUSTOM_PROP_NAME_RE.test(name)) {
      throw new Error(
        `Invalid CSS custom property name '${name}': must match /^--[a-z][a-z0-9-]{0,62}$/i`,
      );
    }
    if (!CSS_CUSTOM_PROP_SYNTAX_RE.test(syntax)) {
      throw new Error(`Invalid CSS custom property syntax '${syntax}' for '${name}'`);
    }
    if (initialValue.length > 120 || CSS_VALUE_FORBIDDEN_RE.test(initialValue)) {
      throw new Error(
        `Unsafe CSS custom property initialValue '${initialValue}' for '${name}'`,
      );
    }
    if (syntax !== "*" && !initialValue) {
      throw new Error(
        `Typed CSS custom property '${name}' with syntax '${syntax}' requires a non-empty initialValue`,
      );
    }
    const lowerKey = name.toLowerCase();
    if (!seen.has(lowerKey)) {
      seen.add(lowerKey);
      out.push({ name, syntax, initialValue, inherits });
    }
  }
  return out;
}

function buildCssVarDefaultsBlock(cssProperties) {
  return cssProperties
    .filter((p) => p.initialValue)
    .map((p) => `${p.name}: ${p.initialValue};`)
    .join(" ");
}

function buildHtmlInCanvasCode({ tagName, presetId, shaderPreset, cssProperties, description }) {
  const className = tagToClassName(tagName);
  const varDefaults = buildCssVarDefaultsBlock(cssProperties);
  const propDefs = cssProperties.filter((p) => p.syntax !== "*");
  const isDomLens = presetId === "dom-lens" || shaderPreset === "magnify";
  const isPhysicalUi = presetId === "physical-ui" || shaderPreset === "spring-mesh";
  const observedAttrs = isDomLens
    ? ["zoom", "radius", "mode"]
    : isPhysicalUi
      ? ["stiffness", "damping", "amplitude"]
      : ["radius", "elevation"];

  return [
    "(() => {",
    `  const TAG_NAME = ${JSON.stringify(tagName)};`,
    `  const PRESET_ID = ${JSON.stringify(presetId || "canvas-slot")};`,
    `  const SHADER_PRESET = ${JSON.stringify(shaderPreset || "passthrough")};`,
    `  const DESCRIPTION = ${JSON.stringify(description || "")};`,
    `  const OBSERVED_ATTRS = Object.freeze(${JSON.stringify(observedAttrs)});`,
    `  const CSS_PROPERTIES = Object.freeze(${JSON.stringify(propDefs)});`,
    "  if (typeof CSS !== \"undefined\" && typeof CSS.registerProperty === \"function\") {",
    "    for (const def of CSS_PROPERTIES) {",
    "      try { CSS.registerProperty(def); } catch {}",
    "    }",
    "  }",
    `  class ${className} extends HTMLElement {`,
    "    #shadow;",
    "    #internals;",
    "    #styleEl;",
    "    #canvas;",
    "    #ctx = null;",
    "    #drawableHost;",
    "    #plainHost;",
    "    #slotEl;",
    "    #pointer = { x: 0.5, y: 0.5, active: false };",
    "    #spring = { dx: 0, dy: 0, vx: 0, vy: 0 };",
    "    #plainMode = false;",
    "    #rafId = null;",
    "    #onPointerMove;",
    "    #onPointerLeave;",
    "    #onContextLost;",
    "    #reducedMotionQuery = null;",
    "    #onMotionChange = null;",
    "    static get observedAttributes() {",
    "      return OBSERVED_ATTRS;",
    "    }",
    "    constructor() {",
    "      super();",
    '      this.#shadow = this.attachShadow({ mode: "open" });',
    '      this.#internals = typeof this.attachInternals === "function" ? this.attachInternals() : null;',
    '      this.#styleEl = document.createElement("style");',
    `      this.#styleEl.textContent = ":host { display: block; position: relative; ${varDefaults} } canvas[layoutsubtree] { display: block; width: 100%; height: 100%; } [data-plain-fallback] { display: block; }";`,
    '      this.#canvas = document.createElement("canvas");',
    '      this.#canvas.setAttribute("content", "drawable");',
    '      this.#canvas.setAttribute("layoutsubtree", "");',
    '      this.#canvas.setAttribute("part", "surface");',
    '      this.#drawableHost = document.createElement("div");',
    '      this.#drawableHost.setAttribute("drawable", "");',
    '      this.#drawableHost.setAttribute("part", "drawable");',
    '      this.#plainHost = document.createElement("div");',
    '      this.#plainHost.setAttribute("data-plain-fallback", "true");',
    '      this.#plainHost.setAttribute("part", "fallback");',
    '      this.#slotEl = document.createElement("slot");',
    "      this.#drawableHost.replaceChildren(this.#slotEl);",
    "      this.#canvas.replaceChildren(this.#drawableHost);",
    "      this.#shadow.replaceChildren(this.#styleEl, this.#canvas);",
    "      this.#onPointerMove = (evt) => {",
    "        const rect = this.getBoundingClientRect();",
    "        const w = Math.max(1, rect.width || 1);",
    "        const h = Math.max(1, rect.height || 1);",
    "        this.#pointer.x = Math.min(1, Math.max(0, ((evt.clientX || 0) - rect.left) / w));",
    "        this.#pointer.y = Math.min(1, Math.max(0, ((evt.clientY || 0) - rect.top) / h));",
    "        this.#pointer.active = true;",
    "        this.renderFrame();",
    "      };",
    "      this.#onPointerLeave = () => {",
    "        this.#pointer.active = false;",
    "        this.renderFrame();",
    "      };",
    "      this.#onContextLost = (evt) => {",
    '        if (evt && typeof evt.preventDefault === "function") evt.preventDefault();',
    "        this.showPlain();",
    "      };",
    "    }",
    "    get presetId() { return PRESET_ID; }",
    "    get shaderPreset() { return SHADER_PRESET; }",
    "    get description() { return DESCRIPTION; }",
    "    get isPlainFallback() { return this.#plainMode; }",
    "    showPlain() {",
    "      this.#plainMode = true;",
    '      this.setAttribute("data-fallback", "plain");',
    "      this.#plainHost.replaceChildren(this.#slotEl);",
    "      this.#shadow.replaceChildren(this.#styleEl, this.#plainHost);",
    "    }",
    "    connectedCallback() {",
    '      this.addEventListener("pointermove", this.#onPointerMove);',
    '      this.addEventListener("pointerleave", this.#onPointerLeave);',
    '      this.#canvas.addEventListener("webglcontextlost", this.#onContextLost);',
    isPhysicalUi
      ? '      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {'
      : "",
    isPhysicalUi
      ? '        this.#reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");'
      : "",
    isPhysicalUi
      ? "        this.#onMotionChange = () => { if (this.#reducedMotionQuery && this.#reducedMotionQuery.matches) this.showPlain(); };"
      : "",
    isPhysicalUi
      ? '        if (typeof this.#reducedMotionQuery.addEventListener === "function") this.#reducedMotionQuery.addEventListener("change", this.#onMotionChange);'
      : "",
    isPhysicalUi
      ? "        if (this.#reducedMotionQuery.matches) { this.showPlain(); return; }"
      : "",
    isPhysicalUi ? "      }" : "",
    '      const ctx = typeof this.#canvas.getContext === "function" ? this.#canvas.getContext("2d") : null;',
    '      if (!ctx || typeof ctx.drawElementImage !== "function") {',
    "        this.showPlain();",
    "        return;",
    "      }",
    "      this.#ctx = ctx;",
    "      this.#plainMode = false;",
    '      this.removeAttribute("data-fallback");',
    "      this.#drawableHost.replaceChildren(this.#slotEl);",
    "      this.#canvas.replaceChildren(this.#drawableHost);",
    "      this.#shadow.replaceChildren(this.#styleEl, this.#canvas);",
    "      this.#canvas.onpaint = () => {",
    "        this.renderFrame();",
    "      };",
    "      this.renderFrame();",
    "    }",
    "    disconnectedCallback() {",
    '      this.removeEventListener("pointermove", this.#onPointerMove);',
    '      this.removeEventListener("pointerleave", this.#onPointerLeave);',
    '      this.#canvas.removeEventListener("webglcontextlost", this.#onContextLost);',
    '      if (this.#reducedMotionQuery && this.#onMotionChange && typeof this.#reducedMotionQuery.removeEventListener === "function") {',
    '        this.#reducedMotionQuery.removeEventListener("change", this.#onMotionChange);',
    "      }",
    "      if (this.#rafId !== null && typeof cancelAnimationFrame === \"function\") {",
    "        cancelAnimationFrame(this.#rafId);",
    "        this.#rafId = null;",
    "      }",
    "      this.#canvas.onpaint = null;",
    "    }",
    "    attributeChangedCallback() {",
    "      if (!this.#plainMode) this.renderFrame();",
    "    }",
    "    renderFrame() {",
    '      if (this.#plainMode || !this.#ctx || typeof this.#ctx.drawElementImage !== "function") return;',
    "      const size = typeof this.#canvas.getElementImageDefaultSize === \"function\"",
    "        ? this.#canvas.getElementImageDefaultSize(this.#drawableHost)",
    "        : { width: this.#canvas.width || 300, height: this.#canvas.height || 150 };",
    "      const w = Math.max(1, Number(size && size.width) || 300);",
    "      const h = Math.max(1, Number(size && size.height) || 150);",
    "      this.#canvas.width = w;",
    "      this.#canvas.height = h;",
    "      this.#ctx.clearRect(0, 0, w, h);",
    "      this.#ctx.save();",
    isDomLens
      ? [
          '      const style = typeof getComputedStyle === "function" ? getComputedStyle(this) : null;',
          '      const zoom = Math.max(1, Number.parseFloat(this.getAttribute("zoom") || (style && style.getPropertyValue("--lens-zoom")) || "1.35") || 1.35);',
          '      const radius = Math.max(16, Number.parseFloat(this.getAttribute("radius") || (style && style.getPropertyValue("--lens-radius")) || "72") || 72);',
          "      this.#ctx.drawElementImage(this.#drawableHost, 0, 0, w, h);",
          "      if (this.#pointer.active) {",
          "        const cx = this.#pointer.x * w;",
          "        const cy = this.#pointer.y * h;",
          "        this.#ctx.beginPath();",
          "        this.#ctx.arc(cx, cy, radius, 0, Math.PI * 2);",
          "        this.#ctx.clip();",
          "        this.#ctx.translate(cx * (1 - zoom), cy * (1 - zoom));",
          "        this.#ctx.scale(zoom, zoom);",
          "        this.#ctx.drawElementImage(this.#drawableHost, 0, 0, w, h);",
          "      }",
          '      if (typeof this.#canvas.updateElementGeometry === "function" && typeof DOMMatrix === "function") {',
          "        this.#canvas.updateElementGeometry(this.#drawableHost, { canvasTransform: new DOMMatrix() });",
          "      }",
        ].join("\n")
      : isPhysicalUi
        ? [
            '      const style = typeof getComputedStyle === "function" ? getComputedStyle(this) : null;',
            '      const amp = Math.max(0, Number.parseFloat(this.getAttribute("amplitude") || (style && style.getPropertyValue("--mesh-amplitude")) || "10") || 10);',
            "      const targetDx = this.#pointer.active ? (this.#pointer.x - 0.5) * amp : 0;",
            "      const targetDy = this.#pointer.active ? (this.#pointer.y - 0.5) * amp : 0;",
            "      this.#spring.dx += (targetDx - this.#spring.dx) * 0.25;",
            "      this.#spring.dy += (targetDy - this.#spring.dy) * 0.25;",
            "      this.#ctx.translate(this.#spring.dx, this.#spring.dy);",
            "      this.#ctx.drawElementImage(this.#drawableHost, 0, 0, w, h);",
            '      if (typeof this.#canvas.updateElementGeometry === "function" && typeof DOMMatrix === "function") {',
            "        const matrix = new DOMMatrix().translate(this.#spring.dx, this.#spring.dy);",
            "        this.#canvas.updateElementGeometry(this.#drawableHost, { canvasTransform: matrix });",
            "      }",
          ].join("\n")
        : "      this.#ctx.drawElementImage(this.#drawableHost, 0, 0, w, h);",
    "      this.#ctx.restore();",
    "    }",
    "  }",
    "  if (!customElements.get(TAG_NAME)) {",
    `    customElements.define(TAG_NAME, ${className});`,
    "  }",
    "})();",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildPaintWorkletCode({ presetId, workletName, cssProperties, description }) {
  const safeWorkletName = /^[a-z][a-z0-9-]{0,47}$/i.test(String(workletName || ""))
    ? String(workletName)
    : "spec-bevel";
  const varDefaults = buildCssVarDefaultsBlock(cssProperties);
  const propNames = cssProperties.map((p) => p.name);
  const radiusProp = cssProperties.find((p) => /radius/i.test(p.name))?.name || "--bevel-radius";
  const accentProp = cssProperties.find((p) => /accent|color/i.test(p.name))?.name || "--bevel-accent";

  const workletSource = [
    `registerPaint(${JSON.stringify(safeWorkletName)}, class {`,
    `  static get inputProperties() { return ${JSON.stringify(propNames)}; }`,
    "  paint(ctx, geom, props) {",
    `    const rawRadius = props.get(${JSON.stringify(radiusProp)});`,
    `    const rawAccent = props.get(${JSON.stringify(accentProp)});`,
    '    const r = Math.max(0, Math.min(Math.min(geom.width, geom.height) / 2, Number.parseFloat(String(rawRadius || "12")) || 12));',
    '    const accent = String(rawAccent || "#2563eb").trim() || "#2563eb";',
    "    ctx.beginPath();",
    "    ctx.moveTo(r, 0);",
    "    ctx.lineTo(geom.width - r, 0);",
    "    ctx.lineTo(geom.width, r);",
    "    ctx.lineTo(geom.width, geom.height - r);",
    "    ctx.lineTo(geom.width - r, geom.height);",
    "    ctx.lineTo(r, geom.height);",
    "    ctx.lineTo(0, geom.height - r);",
    "    ctx.lineTo(0, r);",
    "    ctx.closePath();",
    "    ctx.fillStyle = accent;",
    "    ctx.fill();",
    "  }",
    "});",
  ].join("\n");

  const fallbackCss = [
    `:root { ${varDefaults} }`,
    `.${safeWorkletName}, [data-paint-worklet="${safeWorkletName}"] {`,
    `  border: 2px solid var(${accentProp}, #2563eb);`,
    `  border-radius: var(${radiusProp}, 12px);`,
    `  background-color: color-mix(in srgb, var(${accentProp}, #2563eb) 14%, transparent);`,
    "}",
    `@supports (background-image: paint(${safeWorkletName})) {`,
    `  .${safeWorkletName}, [data-paint-worklet="${safeWorkletName}"] {`,
    `    background-image: paint(${safeWorkletName});`,
    "  }",
    "}",
  ].join("\n");

  return [
    "(() => {",
    `  const PRESET_ID = ${JSON.stringify(presetId || "paint-worklet-bevel")};`,
    `  const WORKLET_NAME = ${JSON.stringify(safeWorkletName)};`,
    `  const DESCRIPTION = ${JSON.stringify(description || "")};`,
    `  const CSS_PROPERTIES = Object.freeze(${JSON.stringify(cssProperties)});`,
    `  const FALLBACK_CSS = ${JSON.stringify(fallbackCss)};`,
    `  const WORKLET_SOURCE = ${JSON.stringify(workletSource)};`,
    "  const registeredProperties = [];",
    '  if (typeof CSS !== "undefined" && typeof CSS.registerProperty === "function") {',
    "    for (const def of CSS_PROPERTIES) {",
    '      if (def.syntax && def.syntax !== "*") {',
    "        try {",
    "          CSS.registerProperty(def);",
    "          registeredProperties.push(def.name);",
    "        } catch {}",
    "      }",
    "    }",
    "  }",
    '  if (typeof document !== "undefined" && document && document.head) {',
    '    const styleEl = document.createElement("style");',
    '    styleEl.setAttribute("data-spec-primitive", WORKLET_NAME);',
    "    styleEl.textContent = FALLBACK_CSS;",
    "    document.head.appendChild(styleEl);",
    "  }",
    '  const hasPaintWorklet = typeof CSS !== "undefined" && Boolean(CSS.paintWorklet) && typeof CSS.paintWorklet.addModule === "function" && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function";',
    '  const root = typeof window !== "undefined" ? window : globalThis;',
    '  if (!root.__specCssPrimitives || typeof root.__specCssPrimitives !== "object") {',
    "    root.__specCssPrimitives = Object.create(null);",
    "  }",
    "  const record = {",
    "    presetId: PRESET_ID,",
    '    mode: "paint-worklet",',
    "    workletName: WORKLET_NAME,",
    "    description: DESCRIPTION,",
    "    registeredProperties,",
    "    fallback: !hasPaintWorklet,",
    "  };",
    "  root.__specCssPrimitives[WORKLET_NAME] = record;",
    "  if (hasPaintWorklet) {",
    '    const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });',
    "    const moduleUrl = URL.createObjectURL(blob);",
    "    Promise.resolve(CSS.paintWorklet.addModule(moduleUrl))",
    "      .catch(() => { record.fallback = true; })",
    '      .finally(() => { if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(moduleUrl); });',
    "  }",
    "})();",
  ].join("\n");
}

function buildCustomHighlightCode({ tagName, presetId, cssProperties, description }) {
  const className = tagToClassName(tagName);
  const varDefaults = buildCssVarDefaultsBlock(cssProperties);
  const nameProp = cssProperties.find((p) => p.name === "--highlight-name");
  const rawHighlightName = nameProp?.initialValue || "spec-selection-fx";
  const safeHighlightName = /^[a-z][a-z0-9-]{0,47}$/i.test(rawHighlightName)
    ? rawHighlightName
    : "spec-selection-fx";

  const highlightRule = `::highlight(${safeHighlightName}) { background-color: var(--highlight-bg, #fde047); color: var(--highlight-fg, #111827); }`;

  return [
    "(() => {",
    `  const TAG_NAME = ${JSON.stringify(tagName)};`,
    `  const PRESET_ID = ${JSON.stringify(presetId || "selection-fx")};`,
    `  const HIGHLIGHT_NAME = ${JSON.stringify(safeHighlightName)};`,
    `  const DESCRIPTION = ${JSON.stringify(description || "")};`,
    `  const CSS_PROPERTIES = Object.freeze(${JSON.stringify(cssProperties.filter((p) => p.syntax !== "*"))});`,
    `  const HIGHLIGHT_RULE = ${JSON.stringify(highlightRule)};`,
    '  if (typeof CSS !== "undefined" && typeof CSS.registerProperty === "function") {',
    "    for (const def of CSS_PROPERTIES) {",
    "      try { CSS.registerProperty(def); } catch {}",
    "    }",
    "  }",
    '  if (typeof document !== "undefined" && document && document.head) {',
    '    const docStyle = document.createElement("style");',
    '    docStyle.setAttribute("data-spec-primitive", HIGHLIGHT_NAME);',
    "    docStyle.textContent = HIGHLIGHT_RULE;",
    "    document.head.appendChild(docStyle);",
    "  }",
    `  class ${className} extends HTMLElement {`,
    "    #shadow;",
    "    #internals;",
    "    #wrapper;",
    "    #slotEl;",
    "    #activeHighlight = null;",
    "    static get observedAttributes() {",
    '      return ["highlight-name", "active"];',
    "    }",
    "    constructor() {",
    "      super();",
    '      this.#shadow = this.attachShadow({ mode: "open" });',
    '      this.#internals = typeof this.attachInternals === "function" ? this.attachInternals() : null;',
    '      const style = document.createElement("style");',
    `      style.textContent = ":host { display: inline-block; ${varDefaults} } " + HIGHLIGHT_RULE + " [data-highlight-fallback=true] { background-color: var(--highlight-bg, #fde047); color: var(--highlight-fg, #111827); border-radius: 3px; padding: 0 2px; }";`,
    '      this.#wrapper = document.createElement("span");',
    '      this.#wrapper.setAttribute("part", "content");',
    '      this.#slotEl = document.createElement("slot");',
    "      this.#wrapper.replaceChildren(this.#slotEl);",
    "      this.#shadow.replaceChildren(style, this.#wrapper);",
    "    }",
    "    get presetId() { return PRESET_ID; }",
    "    get description() { return DESCRIPTION; }",
    "    get highlightName() {",
    '      const raw = String(this.getAttribute("highlight-name") || HIGHLIGHT_NAME).trim();',
    "      return /^[a-z][a-z0-9-]{0,47}$/i.test(raw) ? raw : HIGHLIGHT_NAME;",
    "    }",
    "    applyRanges(ranges = []) {",
    '      const supported = typeof CSS !== "undefined" && Boolean(CSS.highlights) && typeof Highlight === "function";',
    "      if (!supported) {",
    '        this.#wrapper.setAttribute("data-highlight-fallback", "true");',
    '        this.setAttribute("data-fallback", "css-highlight-unavailable");',
    "        return { supported: false, count: 0 };",
    "      }",
    '      this.#wrapper.removeAttribute("data-highlight-fallback");',
    '      this.removeAttribute("data-fallback");',
    "      const validRanges = Array.isArray(ranges) ? ranges.filter(Boolean) : [];",
    "      if (!validRanges.length && typeof document.createRange === \"function\") {",
    "        const r = document.createRange();",
    '        if (typeof r.selectNodeContents === "function") r.selectNodeContents(this);',
    "        validRanges.push(r);",
    "      }",
    "      this.#activeHighlight = new Highlight(...validRanges);",
    "      CSS.highlights.set(this.highlightName, this.#activeHighlight);",
    "      return { supported: true, count: validRanges.length };",
    "    }",
    "    clearHighlight() {",
    '      if (typeof CSS !== "undefined" && CSS.highlights && typeof CSS.highlights.delete === "function") {',
    "        CSS.highlights.delete(this.highlightName);",
    "      }",
    "      this.#activeHighlight = null;",
    '      this.#wrapper.removeAttribute("data-highlight-fallback");',
    "    }",
    "    connectedCallback() {",
    "      this.applyRanges([]);",
    "    }",
    "    disconnectedCallback() {",
    "      this.clearHighlight();",
    "    }",
    "    attributeChangedCallback() {",
    "      this.applyRanges([]);",
    "    }",
    "  }",
    "  if (!customElements.get(TAG_NAME)) {",
    `    customElements.define(TAG_NAME, ${className});`,
    "  }",
    "})();",
  ].join("\n");
}

function verifyPaintWorkletCode({ workletName, code, cssProperties }) {
  const start = Date.now();
  const assertions = [];
  const pass = (name) => assertions.push({ name, ok: true });

  const sinkMatch = FORBIDDEN_HTML_SINK_RE.exec(String(code || ""));
  if (sinkMatch) {
    const msg = `Generated Paint Worklet code uses forbidden HTML sink '${sinkMatch[0]}'`;
    return {
      ok: false,
      passed: 0,
      failed: 1,
      assertions: [{ name: "zero forbidden HTML sinks", ok: false, error: msg }],
      error: msg,
      durationMs: Date.now() - start,
    };
  }
  pass("zero forbidden HTML sinks");

  const primaryEnv = createDomVerificationSandbox([], { enablePaintWorklet: true });
  const fallbackEnv = createDomVerificationSandbox([], { enablePaintWorklet: false });
  try {
    const script = new vm.Script(String(code || ""), { filename: `paint-worklet-${workletName}.js` });
    script.runInContext(primaryEnv.ctx, { timeout: 1000 });

    const expectedTyped = cssProperties.filter((p) => p.syntax !== "*").length;
    if (primaryEnv.registeredProperties.length < expectedTyped) {
      throw new Error(
        `Expected ${expectedTyped} CSS.registerProperty() calls, got ${primaryEnv.registeredProperties.length}`,
      );
    }
    pass(`registered ${primaryEnv.registeredProperties.length} typed CSS custom properties`);

    if (primaryEnv.addedWorklets.length < 1 || !primaryEnv.addedWorklets[0].startsWith("blob:")) {
      throw new Error("Expected CSS.paintWorklet.addModule(blobUrl) invocation");
    }
    pass("invoked CSS.paintWorklet.addModule via Blob URL");

    if (primaryEnv.sandbox.document.head.childNodes.length < 1) {
      throw new Error("Expected fallback <style> node appended to document.head");
    }
    pass("injected CSS fallback stylesheet via textContent");

    // Verify clean fallback when CSS.paintWorklet is unavailable
    script.runInContext(fallbackEnv.ctx, { timeout: 1000 });
    const fallbackRec = fallbackEnv.sandbox.__specCssPrimitives?.[workletName];
    if (!fallbackRec || fallbackRec.fallback !== true) {
      throw new Error("Paint Worklet must record fallback: true when CSS.paintWorklet is unavailable");
    }
    pass("degrades cleanly to plain CSS fallback when CSS.paintWorklet is absent");

    return {
      ok: true,
      passed: assertions.length,
      failed: 0,
      assertions,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const msg = String(err?.message || err);
    return {
      ok: false,
      passed: assertions.length,
      failed: 1,
      assertions: [...assertions, { name: "paint-worklet-contract", ok: false, error: msg }],
      error: msg,
      durationMs: Date.now() - start,
    };
  } finally {
    primaryEnv.cleanup();
    fallbackEnv.cleanup();
  }
}

function verifyCssElementFallbackPaths({ tagName, mode, presetId, code }) {
  const domOptions =
    mode === "html-in-canvas"
      ? { enableHtmlInCanvas: false, reducedMotion: presetId === "physical-ui" }
      : { enableCustomHighlights: false };
  const env = createDomVerificationSandbox([], domOptions);
  try {
    const script = new vm.Script(String(code || ""), { filename: `css-fallback-${tagName}.js` });
    script.runInContext(env.ctx, { timeout: 1000 });
    const Ctor = env.sandbox.customElements.get(tagName);
    if (typeof Ctor !== "function") {
      throw new Error(`Fallback check: customElements.get('${tagName}') missing`);
    }
    const inst = new Ctor();
    inst.connectedCallback?.();
    if (mode === "html-in-canvas" && inst.getAttribute("data-fallback") !== "plain") {
      throw new Error(`Expected showPlain() fallback attribute on <${tagName}> when HTML-in-Canvas is absent`);
    }
    if (mode === "custom-highlight" && inst.getAttribute("data-fallback") !== "css-highlight-unavailable") {
      throw new Error(`Expected highlight fallback attribute on <${tagName}> when CSS.highlights is absent`);
    }
    inst.disconnectedCallback?.();
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    env.cleanup();
  }
}

export function synthesizeCssPrimitiveSpec({
  presetId,
  tagName,
  mode,
  cssProperties,
  shaderPreset,
  description,
} = {}) {
  let preset = null;
  if (presetId !== undefined && presetId !== null && String(presetId).trim() !== "") {
    const cleanId = String(presetId).trim();
    preset = CSS_PRIMITIVE_PRESETS.find((p) => p.id === cleanId) || null;
    if (!preset) {
      throw new Error(
        `Unknown CSS primitive presetId '${cleanId}' (available: ${CSS_PRIMITIVE_PRESETS.map((p) => p.id).join(", ")})`,
      );
    }
  }

  const resolvedMode = String(mode ?? preset?.mode ?? "html-in-canvas").trim();
  if (!CSS_PRIMITIVE_MODES.has(resolvedMode)) {
    throw new Error(
      `Invalid CSS primitive mode '${resolvedMode}': must be one of html-in-canvas, paint-worklet, custom-highlight`,
    );
  }

  let resolvedTagName = null;
  if (resolvedMode !== "paint-worklet") {
    const candidateTag = tagName !== undefined && tagName !== null && String(tagName).trim() !== ""
      ? tagName
      : preset?.tagName;
    resolvedTagName = assertValidCustomElementTag(candidateTag);
  } else if (tagName !== undefined && tagName !== null && String(tagName).trim() !== "") {
    resolvedTagName = String(tagName).trim();
  }

  const resolvedShaderPreset = String(shaderPreset ?? preset?.shaderPreset ?? "passthrough").trim();
  if (!SHADER_PRESET_RE.test(resolvedShaderPreset)) {
    throw new Error(`Invalid shaderPreset '${resolvedShaderPreset}'`);
  }

  const normalizedProps = normalizeCssCustomProperties(
    cssProperties,
    preset?.cssProperties || [],
  );
  const resolvedDescription = String(description ?? preset?.description ?? "").trim();
  const resolvedPresetId = preset?.id || `${resolvedMode}-custom`;

  let code;
  let capabilitiesChecked;
  let verification;

  if (resolvedMode === "paint-worklet") {
    const workletName = preset?.workletName || "spec-bevel";
    code = buildPaintWorkletCode({
      presetId: resolvedPresetId,
      workletName,
      cssProperties: normalizedProps,
      description: resolvedDescription,
    });
    capabilitiesChecked = [
      "CSS.registerProperty",
      "CSS.paintWorklet",
      "URL.createObjectURL",
      "CSS.supports",
    ];
    verification = verifyPaintWorkletCode({
      workletName,
      code,
      cssProperties: normalizedProps,
    });
  } else if (resolvedMode === "custom-highlight") {
    code = buildCustomHighlightCode({
      tagName: resolvedTagName,
      presetId: resolvedPresetId,
      cssProperties: normalizedProps,
      description: resolvedDescription,
    });
    capabilitiesChecked = [
      "CSS.highlights",
      "Highlight",
      "Range",
      "CSS.registerProperty",
      "ElementInternals",
    ];
    verification = verifyCustomElementCode({
      tagName: resolvedTagName,
      attributes: ["highlight-name", "active"],
      code,
      allowedTransports: [],
    });
    if (verification.ok) {
      const fb = verifyCssElementFallbackPaths({
        tagName: resolvedTagName,
        mode: resolvedMode,
        presetId: resolvedPresetId,
        code,
      });
      verification.assertions.push({
        name: "graceful fallback when CSS.highlights is absent",
        ok: fb.ok,
        ...(fb.error ? { error: fb.error } : {}),
      });
      if (fb.ok) {
        verification.passed += 1;
      } else {
        verification.ok = false;
        verification.failed += 1;
        verification.error = fb.error;
      }
    }
  } else {
    code = buildHtmlInCanvasCode({
      tagName: resolvedTagName,
      presetId: resolvedPresetId,
      shaderPreset: resolvedShaderPreset,
      cssProperties: normalizedProps,
      description: resolvedDescription,
    });
    capabilitiesChecked = [
      "HTMLCanvasElement.layoutsubtree",
      "CanvasRenderingContext2D.drawElementImage",
      "HTMLCanvasElement.onpaint",
      "HTMLCanvasElement.updateElementGeometry",
      "prefers-reduced-motion",
      "CSS.registerProperty",
      "ElementInternals",
    ];
    verification = verifyCustomElementCode({
      tagName: resolvedTagName,
      attributes: [],
      code,
      allowedTransports: [],
    });
    if (verification.ok) {
      const fb = verifyCssElementFallbackPaths({
        tagName: resolvedTagName,
        mode: resolvedMode,
        presetId: resolvedPresetId,
        code,
      });
      verification.assertions.push({
        name: "showPlain() fallback when HTML-in-Canvas is unavailable",
        ok: fb.ok,
        ...(fb.error ? { error: fb.error } : {}),
      });
      if (fb.ok) {
        verification.passed += 1;
      } else {
        verification.ok = false;
        verification.failed += 1;
        verification.error = fb.error;
      }
    }
  }

  if (!verification.ok) {
    throw new Error(
      `CSS primitive verification failed for '${resolvedPresetId}': ${verification.error}`,
    );
  }

  return {
    ok: true,
    presetId: resolvedPresetId,
    mode: resolvedMode,
    tagName: resolvedTagName,
    cssProperties: normalizedProps,
    capabilitiesChecked,
    code,
    verification,
    previewHtmlFree: true,
  };
}
