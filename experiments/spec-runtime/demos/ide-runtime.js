// Shared Live IDE preview bridge and HTTP fallback for window.api.*

export function escapeTagClose(str, tag) {
  return String(str || "").replace(new RegExp(`<\\/${tag}`, "gi"), `<\\/${tag}`);
}

export function ensureHttpWindowApiFallback() {
  if (typeof window !== "object" || !window) return;
  if (window.api && window.api.__isDynamicApiProxy) return;

  if (!window.__specInstalledApis || typeof window.__specInstalledApis !== "object") {
    Object.defineProperty(window, "__specInstalledApis", {
      value: Object.create(null),
      configurable: true,
    });
  }

  const registry = new Map();
  const inFlight = new Map();
  const events = [];
  let callerContextHint = "";

  function pushEvent(evt) {
    events.push({ ts: Date.now(), ...evt });
    if (events.length > 100) events.shift();
  }

  function safeCloneSample(obj, depth = 0) {
    if (depth > 1 || !obj || typeof obj !== "object") return undefined;
    const out = {};
    for (const k of Object.keys(obj).slice(0, 8)) {
      const v = obj[k];
      if (typeof v === "string") out[k] = v.slice(0, 60);
      else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
      else if (typeof AbortSignal !== "undefined" && v instanceof AbortSignal) out[k] = "[AbortSignal]";
      else if (Array.isArray(v)) out[k] = `[array:${v.length}]`;
      else if (typeof v === "object") out[k] = "[object]";
    }
    return out;
  }

  function describeArg(val) {
    if (val === null) return { kind: "null" };
    if (val === undefined) return { kind: "undefined" };
    if (typeof val === "boolean") return { kind: "boolean", sample: val };
    if (typeof val === "number") return { kind: "number", sample: val };
    if (typeof val === "string") return { kind: "string", sample: val.slice(0, 80) };
    if (typeof val === "function") return { kind: "function", name: val.name || "anonymous", arity: val.length };
    if (typeof AbortSignal !== "undefined" && val instanceof AbortSignal) {
      return { kind: "AbortSignal", aborted: Boolean(val.aborted) };
    }
    if (ArrayBuffer.isView(val) || val instanceof ArrayBuffer) {
      return { kind: "BufferSource", byteLength: val.byteLength };
    }
    if (Array.isArray(val)) {
      return { kind: "array", length: val.length, sample: val.slice(0, 5).map((item) => typeof item) };
    }
    if (typeof val === "object") {
      return { kind: "object", keys: Object.keys(val).slice(0, 12), sample: safeCloneSample(val, 0) };
    }
    return { kind: typeof val };
  }

  async function evaluateCode(code) {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    await new AsyncFunction(code)();
  }

  function exportSpecBlock(dotPath) {
    const entry = registry.get(dotPath);
    if (!entry) return null;
    const leaf = String(dotPath).split(".").pop() || "capability";
    const transport = entry.plan?.matchedTransports?.[0] || "pure-js";
    const idl = entry.plan?.inferredWebIdl || `interface Dynamic${leaf} { Promise<object> invoke(); };`;
    const openTag = "<" + 'script type="text/spec"';
    const closeTag = "</" + "script>";
    return [
      openTag,
      `        data-mount="navigator.${leaf}"`,
      `        data-transport="${transport}"`,
      '        data-format="webidl">',
      idl.trim(),
      closeTag,
    ].join("\n");
  }

  const rootHelpers = {
    __isDynamicApiProxy: true,
    __setCallerContext(snippet) {
      callerContextHint = String(snippet || "").slice(0, 2000);
    },
    __inspect() {
      const materialized = [];
      for (const [dotPath, entry] of registry.entries()) {
        materialized.push({
          path: dotPath,
          callCount: entry.callCount,
          plan: entry.plan,
          provenance: entry.provenance,
          code: entry.code,
        });
      }
      return { materialized, events: [...events] };
    },
    __reset(dotPath) {
      if (dotPath) {
        registry.delete(dotPath);
        delete window.__specInstalledApis[dotPath];
        return 1;
      }
      const n = registry.size;
      for (const k of registry.keys()) {
        delete window.__specInstalledApis[k];
      }
      registry.clear();
      return n;
    },
    __exportSpec: exportSpecBlock,
  };

  function makeNode(segments) {
    const target = function __DynamicHttpApiTarget() {};
    return new Proxy(target, {
      get(_t, prop) {
        if (prop === "then" || prop === "catch" || prop === "finally") return undefined;
        if (prop === Symbol.toStringTag) return "DynamicApiProxy";
        if (typeof prop === "symbol") return undefined;
        const name = String(prop);
        if (segments.length === 0 && Object.prototype.hasOwnProperty.call(rootHelpers, name)) {
          return rootHelpers[name];
        }
        return makeNode([...segments, name]);
      },
      apply(_t, _thisArg, rawArgs) {
        const dotPath = segments.join(".");
        if (!dotPath) {
          return Promise.reject(
            new TypeError("Call a nested property on window.api.*, for example window.api.system.getThermalSummary()"),
          );
        }
        const hadUserActivation = Boolean(navigator.userActivation?.isActive || window.__specCapturedUserActivation);
        const callerContext = callerContextHint || "";

        return (async () => {
          async function invokeMaterialized(entry) {
            entry.callCount += 1;
            const t0 = typeof performance !== "undefined" && performance?.now ? performance.now() : Date.now();
            window.__specCapturedUserActivation = hadUserActivation;
            try {
              const value = await entry.fn(...rawArgs);
              const durationMs = Math.max(
                0,
                Math.round((typeof performance !== "undefined" && performance?.now ? performance.now() : Date.now()) - t0),
              );
              pushEvent({ path: dotPath, status: "cached-in-page", durationMs });
              window.dispatchEvent(
                new CustomEvent("api-called", {
                  detail: { path: dotPath, cachedInPage: true, durationMs, callCount: entry.callCount },
                }),
              );
              return value;
            } finally {
              window.__specCapturedUserActivation = false;
            }
          }

          if (!registry.has(dotPath) && inFlight.has(dotPath)) {
            await inFlight.get(dotPath).catch(() => {});
          }

          const existing = registry.get(dotPath);
          if (existing) {
            return invokeMaterialized(existing);
          }

          const discoverPromise = (async () => {
            const request = {
              path: dotPath,
              segments: [...segments],
              argShapes: rawArgs.map(describeArg),
              callerContext,
              hadUserActivation,
            };

            const httpRes = await fetch("/api/discover-api", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ request }),
            });
            const res = await httpRes.json();
            if (!httpRes.ok || !res.ok || res.status === "unsupported") {
              const msg = res?.error || `Capability unavailable: ${dotPath}`;
              pushEvent({ path: dotPath, status: "unsupported", error: msg, plan: res?.plan || null });
              window.dispatchEvent(
                new CustomEvent("api-discovered", {
                  detail: { path: dotPath, status: "unsupported", plan: res?.plan || null, error: msg },
                }),
              );
              const err = new Error(msg);
              err.name = "CapabilityUnavailableError";
              err.plan = res?.plan || null;
              throw err;
            }

            if (res.code) {
              await evaluateCode(res.code);
            }

            const fn = window.__specInstalledApis[dotPath];
            if (typeof fn !== "function") {
              throw new Error(`Synthesized API did not register window.__specInstalledApis['${dotPath}']`);
            }

            const entry = {
              fn,
              plan: res.plan,
              provenance: res.provenance,
              code: res.code,
              callCount: 0,
            };
            registry.set(dotPath, entry);

            if (!Array.isArray(navigator.__specProvenance)) {
              Object.defineProperty(navigator, "__specProvenance", { value: [], configurable: true });
            }
            if (res.provenance) {
              navigator.__specProvenance.push(res.provenance);
            }

            pushEvent({
              path: dotPath,
              status: "materialized",
              matchedTransports: res.plan?.matchedTransports || [],
              cachedOnDisk: Boolean(res.provenance?.cached),
              synthesisMs: res.provenance?.synthesisMs ?? 0,
            });

            window.dispatchEvent(
              new CustomEvent("api-discovered", {
                detail: {
                  path: dotPath,
                  status: "materialized",
                  plan: res.plan,
                  provenance: res.provenance,
                  code: res.code,
                },
              }),
            );

            return entry;
          })();

          inFlight.set(dotPath, discoverPromise);
          try {
            const entry = await discoverPromise;
            return await invokeMaterialized(entry);
          } finally {
            inFlight.delete(dotPath);
          }
        })();
      },
    });
  }

  Object.defineProperty(window, "api", {
    value: makeNode([]),
    configurable: true,
    enumerable: true,
  });
}

export function buildIdePreviewSrcdoc({
  html = "",
  css = "",
  js = "",
  autoProxy = true,
  runId = 1,
  mountPath = "",
  channel = "wb-ide",
} = {}) {
  const safeCss = escapeTagClose(css, "style");
  const safeJs = escapeTagClose(JSON.stringify(js || ""), "script");
  const safeChannel = JSON.stringify(String(channel || "wb-ide"));
  const safeMountPath = JSON.stringify(String(mountPath || ""));
  const openScript = "<" + "script>";
  const closeScript = "</" + "script>";

  const bridgeCode = [
    "(async () => {",
    `  const RUN_ID = ${Number(runId)};`,
    `  const CHANNEL = ${safeChannel};`,
    `  const AUTO_PROXY = ${Boolean(autoProxy)};`,
    `  const MOUNT_PATH = ${safeMountPath};`,
    "  const post = (payload) => {",
    "    try {",
    "      window.parent.postMessage({ channel: CHANNEL, runId: RUN_ID, ...payload }, '*');",
    "    } catch {}",
    "  };",
    "  const fmt = (v) => {",
    "    if (typeof v === 'string') return v;",
    "    try {",
    "      return JSON.stringify(v, (_k, val) => (typeof val === 'function' ? '[Function]' : val), 2);",
    "    } catch {",
    "      return String(v);",
    "    }",
    "  };",
    "  for (const level of ['log', 'info', 'warn', 'error']) {",
    "    const orig = console[level].bind(console);",
    "    console[level] = (...args) => {",
    "      orig(...args);",
    "      post({ type: 'console', level, text: args.map(fmt).join(' ') });",
    "    };",
    "  }",
    "  const forceDefine = (obj, prop, val) => {",
    "    if (!obj || val === undefined) return;",
    "    try {",
    "      Object.defineProperty(obj, prop, { value: val, configurable: true, writable: true, enumerable: true });",
    "    } catch {",
    "      try { obj[prop] = val; } catch {}",
    "    }",
    "  };",
    "  let parentWin = null;",
    "  let parentNav = null;",
    "  try {",
    "    parentWin = window.parent;",
    "    parentNav = window.parent?.navigator || null;",
    "    if (parentWin?.api) forceDefine(window, 'api', parentWin.api);",
    "    if (parentWin?.__specRuntimeCall) forceDefine(window, '__specRuntimeCall', parentWin.__specRuntimeCall);",
    "    if (parentWin?.__specRuntimeSubscribe) forceDefine(window, '__specRuntimeSubscribe', parentWin.__specRuntimeSubscribe);",
    "    if (parentWin?.__specRuntimeDiscoverApi) forceDefine(window, '__specRuntimeDiscoverApi', parentWin.__specRuntimeDiscoverApi);",
    "    if (MOUNT_PATH && MOUNT_PATH.startsWith('window.') && parentWin) {",
    "      const topProp = MOUNT_PATH.slice('window.'.length).split('.')[0];",
    "      if (topProp && !(topProp in window) && parentWin[topProp] !== undefined) {",
    "        try { window[topProp] = parentWin[topProp]; } catch {}",
    "      }",
    "    }",
    "  } catch {}",
    "  const activeApi = parentWin?.api || window.api;",
    "  const activeCallHost = parentWin?.__specRuntimeCall || window.__specRuntimeCall;",
    "  const activeSubHost = parentWin?.__specRuntimeSubscribe || window.__specRuntimeSubscribe;",
    "  let activationTimer = null;",
    "  const markParentActivation = () => {",
    "    try {",
    "      if (!parentWin) return;",
    "      parentWin.__specCapturedUserActivation = true;",
    "      if (activationTimer) clearTimeout(activationTimer);",
    "      activationTimer = setTimeout(() => {",
    "        try { parentWin.__specCapturedUserActivation = false; } catch {}",
    "      }, 1500);",
    "    } catch {}",
    "  };",
    "  for (const evtName of ['pointerdown', 'click', 'keydown']) {",
    "    window.addEventListener(evtName, markParentActivation, { capture: true, passive: true });",
    "  }",
    "  const shouldSkipBind = (val, prop) => {",
    "    if (typeof val !== 'function') return true;",
    "    if (prop === 'api') return true;",
    "    if (val.__isDynamicApiProxy || val.__isLazySpecProxy) return true;",
    "    if (typeof prop === 'string' && /^[A-Z]/.test(prop)) return true;",
    "    try {",
    "      if (val.prototype && Object.getOwnPropertyNames(val.prototype).length > 1) return true;",
    "    } catch {}",
    "    return false;",
    "  };",
    "  const preferParentWinProp = MOUNT_PATH.startsWith('window.') ? MOUNT_PATH.slice('window.'.length).split('.')[0] : '';",
    "  const preferParentNavProp = MOUNT_PATH.startsWith('navigator.') ? MOUNT_PATH.slice('navigator.'.length).split('.')[0] : '';",
    "  const makeSafeProxy = (targetObj, parentTarget, enableAutoProxy, preferParentProp, isWindowProxy) => new Proxy(targetObj, {",
    "    get(t, prop) {",
    "      if (typeof prop === 'symbol') return Reflect.get(t, prop, t);",
    "      if (isWindowProxy) {",
    "        if (prop === 'api') return activeApi;",
    "        if (prop === '__specRuntimeCall') return activeCallHost;",
    "        if (prop === '__specRuntimeSubscribe') return activeSubHost;",
    "      }",
    "      if (preferParentProp && prop === preferParentProp && parentTarget && prop in parentTarget) {",
    "        const pval = Reflect.get(parentTarget, prop, parentTarget);",
    "        return shouldSkipBind(pval, prop) ? pval : pval.bind(parentTarget);",
    "      }",
    "      if (prop in t) {",
    "        const val = Reflect.get(t, prop, t);",
    "        return shouldSkipBind(val, prop) ? val : val.bind(t);",
    "      }",
    "      if (parentTarget && prop in parentTarget) {",
    "        const pval = Reflect.get(parentTarget, prop, parentTarget);",
    "        return shouldSkipBind(pval, prop) ? pval : pval.bind(parentTarget);",
    "      }",
    "      if (enableAutoProxy && activeApi && typeof prop === 'string' && !prop.startsWith('__')) {",
    "        return activeApi[prop];",
    "      }",
    "      return undefined;",
    "    },",
    "  });",
    "  const proxiedWindow = makeSafeProxy(window, parentWin, AUTO_PROXY, preferParentWinProp, true);",
    "  const proxiedNavigator = makeSafeProxy(navigator, parentNav, AUTO_PROXY, preferParentNavProp, false);",
    "  const postTelemetry = (evt) => {",
    "    try {",
    "      window.parent.postMessage({ channel: 'wb-telemetry', event: evt }, '*');",
    "    } catch {}",
    "  };",
    "  window.addEventListener('error', (ev) => {",
    "    const err = ev?.error;",
    "    const msg = err?.message || ev?.message || 'Runtime error';",
    "    post({ type: 'error', name: err?.name || 'Error', message: msg, plan: err?.plan || null, path: err?.path || null });",
    "    postTelemetry({ source: 'IDE iframe', category: 'error', severity: 'error', code: err?.code || err?.name || 'IframeRuntimeError', message: msg, stack: err?.stack || '', mount: MOUNT_PATH });",
    "  });",
    "  window.addEventListener('unhandledrejection', (ev) => {",
    "    const err = ev?.reason;",
    "    const msg = err?.message || String(err || 'Unhandled promise rejection');",
    "    post({ type: 'error', name: err?.name || 'UnhandledRejection', message: msg, plan: err?.plan || null, path: err?.path || null });",
    "    postTelemetry({ source: 'IDE iframe', category: 'error', severity: 'error', code: err?.code || err?.name || 'IframeRejection', message: msg, stack: err?.stack || '', mount: MOUNT_PATH });",
    "  });",
    "  if (typeof ReportingObserver === 'function') {",
    "    try {",
    "      new ReportingObserver((reports) => {",
    "        for (const r of reports) {",
    "          postTelemetry({ source: 'ReportingObserver (iframe)', category: r.type || 'report', severity: 'warn', code: r.body?.id || r.type || 'Report', message: r.body?.message || r.type, mount: MOUNT_PATH });",
    "        }",
    "      }, { types: ['deprecation', 'intervention', 'csp-violation', 'crash'], buffered: true }).observe();",
    "    } catch {}",
    "  }",
    "  let initialRunSettledAt = Infinity;",
    "  if (typeof PerformanceObserver === 'function') {",
    "    try {",
    "      new PerformanceObserver((list) => {",
    "        for (const e of list.getEntries()) {",
    "          if (!e.hadRecentInput && e.value >= 0.01 && e.startTime > initialRunSettledAt + 600) {",
    "            const sources = Array.isArray(e.sources)",
    "              ? e.sources.map((s) => {",
    "                  const n = s?.node;",
    "                  if (!n) return null;",
    "                  const idPart = n.id ? '#' + n.id : '';",
    "                  const clsPart = typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';",
    "                  return String(n.tagName || 'el').toLowerCase() + idPart + clsPart;",
    "                }).filter(Boolean)",
    "              : [];",
    "            const suffix = sources.length ? ' (' + sources.join(', ') + ')' : '';",
    "            postTelemetry({ source: 'PerformanceObserver (iframe)', category: 'layout-shift', severity: e.value >= 0.05 ? 'error' : 'warn', code: 'CLS', message: 'Iframe layout shift value=' + e.value.toFixed(4) + suffix, metric: { value: Number(e.value.toFixed(4)) }, details: sources.length ? { sources } : null, mount: MOUNT_PATH });",
    "          }",
    "        }",
    "      }).observe({ type: 'layout-shift', buffered: true });",
    "    } catch {}",
    "  }",
    "  try {",
    "    post({ type: 'started' });",
    `    const userCode = ${safeJs};`,
    "    if (activeApi?.__setCallerContext) activeApi.__setCallerContext(userCode);",
    "    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;",
    "    const fn = new AsyncFunction('window', 'navigator', 'api', 'callHost', userCode);",
    "    const out = await fn(proxiedWindow, proxiedNavigator, activeApi, activeCallHost);",
    "    post({ type: 'done', hasReturn: out !== undefined, returnText: out !== undefined ? fmt(out) : '' });",
    "  } catch (err) {",
    "    post({ type: 'error', name: err?.name || 'Error', message: err?.message || String(err), plan: err?.plan || null, path: err?.path || null });",
    "    postTelemetry({ source: 'IDE iframe', category: 'error', severity: err?.name === 'ConsentDenied' ? 'warn' : 'error', code: err?.code || err?.name || 'IframeExecError', message: err?.message || String(err), stack: err?.stack || '', mount: MOUNT_PATH });",
    "  } finally {",
    "    initialRunSettledAt = typeof performance !== 'undefined' && performance?.now ? performance.now() : Date.now();",
    "  }",
    "})();",
  ].join("\n");

  const previewSelectBaseCss = [
    ":root { color-scheme: light dark; }",
    "select { font: inherit; padding: 0.42rem 0.72rem; border-radius: 6px; border: 1px solid #9ca3af; background: #ffffff; color: #171614; cursor: pointer; }",
    "select option { background: #ffffff; color: #171614; }",
    "@media (prefers-color-scheme: dark) {",
    "  select { background: #1e232b; color: #eceef2; border-color: #3d4452; }",
    "  select option { background: #22262e; color: #eceef2; }",
    "}",
    "@supports (appearance: base-select) {",
    "  select:not([multiple]):not([size]), select:not([multiple]):not([size])::picker(select) { appearance: base-select; }",
    "  select:not([multiple]):not([size]) { display: inline-flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-height: 2.15rem; }",
    "  select:not([multiple]):not([size])::picker(select) { background: #ffffff; color: #171614; border: 1px solid #cbd5e1; border-radius: 8px; padding: 0.35rem; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16); min-width: max(anchor-size(width), 12rem); max-height: 18rem; overflow-y: auto; }",
    "  select:not([multiple]):not([size]) option { display: flex; align-items: center; gap: 0.5rem; padding: 0.45rem 0.65rem; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }",
    "  select:not([multiple]):not([size]) option:hover { background: #f1f5f9; }",
    "  select:not([multiple]):not([size]) option:checked { background: rgba(15, 92, 192, 0.12); font-weight: 600; }",
    "  select:not([multiple]):not([size]) option::checkmark { order: 1; margin-inline-start: auto; color: #0f5cc0; font-weight: 700; }",
    "  @media (prefers-color-scheme: dark) {",
    "    select:not([multiple]):not([size])::picker(select) { background: #22262e; color: #eceef2; border-color: #3d4452; }",
    "    select:not([multiple]):not([size]) option:hover { background: #2c313c; }",
    "    select:not([multiple]):not([size]) option:checked { background: rgba(77, 156, 255, 0.18); }",
    "    select:not([multiple]):not([size]) option::checkmark { color: #4d9cff; }",
    "  }",
    "}",
  ].join("\n");

  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<style>${previewSelectBaseCss}</style>`,
    `<style>${safeCss}</style>`,
    "</head><body>",
    html || "",
    openScript,
    bridgeCode,
    closeScript,
    "</body></html>",
  ].join("\n");
}
