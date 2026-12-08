export function buildLazySpecProxyScript(specMeta, initialProvenance) {
  const specMetaJson = JSON.stringify({
    mount: specMeta.mount,
    transport: specMeta.transport || null,
    format: specMeta.format || "spec-doc",
    integrity: specMeta.integrity || null,
    href: specMeta.href,
    specHash: specMeta.specHash,
    sourceKind: specMeta.sourceKind || "external-spec-proxy",
  });

  return `(() => {
  const SPEC_META = ${specMetaJson};
  let materialized = false;
  let materializingPromise = null;
  let backingImpl = null;
  const trapLog = [];
  const pendingListeners = [];

  function recordTrap(trap, extra = {}) {
    trapLog.push({ ts: Date.now(), trap, materialized, ...extra });
    if (trapLog.length > 200) trapLog.shift();
  }

  function resolveTarget(root, mountPath) {
    const parts = String(mountPath || "").split(".");
    if (parts[0] === "window" || parts[0] === "self" || parts[0] === "globalThis") parts.shift();
    let cur = root;
    for (const part of parts) {
      if (!cur || (typeof cur !== "object" && typeof cur !== "function")) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function mountValue(root, mountPath, value) {
    const parts = String(mountPath || "").split(".");
    if (parts[0] === "window" || parts[0] === "self" || parts[0] === "globalThis") parts.shift();
    let cur = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const k = parts[i];
      if (!cur[k] || typeof cur[k] !== "object") {
        cur[k] = {};
      }
      cur = cur[k];
    }
    const leaf = parts[parts.length - 1];
    Object.defineProperty(cur, leaf, { value, configurable: true, enumerable: true, writable: true });
  }

  async function ensureMaterialized(trigger = {}) {
    if (materialized && backingImpl) return backingImpl;
    if (!materializingPromise) {
      materializingPromise = (async () => {
        recordTrap("materialize:start", { trigger });
        const res = await window.__specRuntimeMaterialize(SPEC_META, trigger);
        const targets = window.__specMaterializedTargets || {};
        const impl = targets[SPEC_META.mount] || resolveTarget(globalThis, SPEC_META.mount);
        if (!impl || impl === proxy) {
          throw new Error("Lazy spec materializer did not mount " + SPEC_META.mount);
        }
        backingImpl = impl;
        targets[SPEC_META.mount] = impl;
        materialized = true;
        mountValue(globalThis, SPEC_META.mount, proxy);
        if (pendingListeners.length && typeof backingImpl.addEventListener === "function") {
          for (const entry of pendingListeners.splice(0, pendingListeners.length)) {
            try {
              backingImpl.addEventListener(entry.type, entry.listener, entry.options);
            } catch {}
          }
        }
        if (!Array.isArray(navigator.__specProvenance)) {
          Object.defineProperty(navigator, "__specProvenance", { value: [], configurable: true });
        }
        if (res?.provenance) {
          navigator.__specProvenance.push(res.provenance);
        }
        recordTrap("materialize:done", { provider: res?.provenance?.provider, cached: Boolean(res?.provenance?.cached) });
        window.dispatchEvent(new CustomEvent("spec-materialized", {
          detail: { mount: SPEC_META.mount, provenance: res?.provenance || null, trapLog: [...trapLog] },
        }));
        return impl;
      })().finally(() => {
        if (!materialized) materializingPromise = null;
      });
    }
    return materializingPromise;
  }

  const proxy = new Proxy(function __LazySpecTarget() {}, {
    get(_target, prop) {
      if (prop === "then" || prop === "catch" || prop === "finally") return undefined;
      if (prop === Symbol.toStringTag) return "LazySpecProxy";
      if (prop === "__isLazySpecProxy") return true;
      if (prop === "__specTrapLog") return trapLog;
      if (prop === "__specState") {
        return () => ({
          materialized,
          mount: SPEC_META.mount,
          href: SPEC_META.href,
          trapLog: [...trapLog],
        });
      }
      if (prop === "__materialize") {
        return () => ensureMaterialized({ kind: "explicit" });
      }
      if (typeof prop === "symbol") return undefined;

      recordTrap("get", { prop: String(prop) });
      if (prop === "addEventListener") {
        if (backingImpl && typeof backingImpl.addEventListener === "function") {
          return backingImpl.addEventListener.bind(backingImpl);
        }
        return (type, listener, options) => {
          recordTrap("queue-listener", { type: String(type) });
          if (backingImpl && typeof backingImpl.addEventListener === "function") {
            return backingImpl.addEventListener(type, listener, options);
          }
          pendingListeners.push({ type, listener, options });
        };
      }
      if (prop === "removeEventListener") {
        if (backingImpl && typeof backingImpl.removeEventListener === "function") {
          return backingImpl.removeEventListener.bind(backingImpl);
        }
        return (type, listener, options) => {
          recordTrap("remove-listener", { type: String(type) });
          if (backingImpl && typeof backingImpl.removeEventListener === "function") {
            return backingImpl.removeEventListener(type, listener, options);
          }
          for (let i = pendingListeners.length - 1; i >= 0; i -= 1) {
            if (pendingListeners[i].type === type && pendingListeners[i].listener === listener) {
              pendingListeners.splice(i, 1);
            }
          }
        };
      }
      if (prop === "stop") {
        return (...args) => {
          recordTrap("noop", { prop: "stop" });
          if (backingImpl && typeof backingImpl.stop === "function") {
            return backingImpl.stop(...args);
          }
        };
      }
      if (backingImpl) {
        const val = Reflect.get(backingImpl, prop);
        return typeof val === "function" ? val.bind(backingImpl) : val;
      }
      return (...args) => {
        const hadUserActivation = Boolean(navigator.userActivation?.isActive || window.__specCapturedUserActivation);
        return (async () => {
          const impl = await ensureMaterialized({ kind: "static-or-method", prop: String(prop), argCount: args.length });
          const val = impl[prop];
          if (typeof val !== "function") return val;
          window.__specCapturedUserActivation = hadUserActivation;
          try {
            return await val.apply(impl, args);
          } finally {
            window.__specCapturedUserActivation = false;
          }
        })();
      };
    },

    construct(_target, ctorArgs) {
      recordTrap("construct", { argCount: ctorArgs.length });
      if (backingImpl) {
        return new backingImpl(...ctorArgs);
      }

      let realInstance = null;
      let stoppedEarly = false;

      const instanceProxy = new Proxy({}, {
        get(_instTarget, prop) {
          if (prop === "then" || prop === "catch" || prop === "finally") return undefined;
          if (prop === Symbol.toStringTag) return "LazySpecInstanceProxy";
          if (prop === "__isLazySpecInstanceProxy") return true;
          if (typeof prop === "symbol") return undefined;

          if (realInstance) {
            const v = realInstance[prop];
            return typeof v === "function" ? v.bind(realInstance) : v;
          }

          const name = String(prop);
          if (name === "disconnect" || name === "unobserve") {
            return (...unobsArgs) => {
              recordTrap("instance-noop", { prop: name });
              if (name === "disconnect") stoppedEarly = true;
              if (realInstance && typeof realInstance[name] === "function") {
                return realInstance[name](...unobsArgs);
              }
            };
          }
          if (name === "takeRecords") {
            return () => {
              recordTrap("instance-peek", { prop: name });
              return realInstance && typeof realInstance.takeRecords === "function" ? realInstance.takeRecords() : [];
            };
          }

          return async (...methodArgs) => {
            recordTrap("instance-call", { prop: name, argCount: methodArgs.length });
            const Impl = await ensureMaterialized({
              kind: "construct+call",
              method: name,
              ctorArgCount: ctorArgs.length,
              argCount: methodArgs.length,
            });
            if (!realInstance) {
              realInstance = new Impl(...ctorArgs);
            }
            if (stoppedEarly && typeof realInstance.disconnect === "function") {
              realInstance.disconnect();
              stoppedEarly = false;
            }
            const fn = realInstance[name];
            if (typeof fn !== "function") return fn;
            return fn.apply(realInstance, methodArgs);
          };
        },
      });
      return instanceProxy;
    },

    apply(_target, thisArg, args) {
      recordTrap("apply", { argCount: args.length });
      return (async () => {
        const impl = await ensureMaterialized({ kind: "apply", argCount: args.length });
        return impl.apply(thisArg, args);
      })();
    },
  });

  mountValue(globalThis, SPEC_META.mount, proxy);
  if (typeof window === "object" && window && !(${JSON.stringify(initialProvenance)} == null)) {
    window.__specLazyPendingCount = (window.__specLazyPendingCount || 0) + 1;
  }
})();`;
}

export function buildWindowApiProxyScript() {
  return `(() => {
  if (window.api && window.api.__isDynamicApiProxy) return;

  try {
    if (
      typeof location === "object" &&
      location &&
      location.href === "about:srcdoc" &&
      window !== window.top &&
      window.parent &&
      window.parent.api &&
      window.parent.api.__isDynamicApiProxy
    ) {
      Object.defineProperty(window, "api", {
        value: window.parent.api,
        configurable: true,
        writable: true,
        enumerable: true,
      });
      return;
    }
  } catch {}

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
      else if (Array.isArray(v)) out[k] = "[array:" + v.length + "]";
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

  function extractCallerSnippet(dotPath) {
    try {
      if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
        const scripts = [...document.querySelectorAll("script")];
        const needleFull = "window.api." + dotPath;
        const needleLeaf = dotPath.includes(".") ? "." + dotPath.split(".").slice(-1)[0] + "(" : dotPath;
        for (const s of scripts) {
          if (s.type === "text/spec" || s.dataset?.specMount || s.dataset?.specProvenance) continue;
          const txt = String(s.textContent || "");
          if (!txt.includes("window.api.")) continue;
          let idx = txt.indexOf(needleFull);
          if (idx < 0) idx = txt.indexOf(needleLeaf);
          if (idx >= 0) {
            if (txt.length <= 2800) return txt.trim();
            const start = Math.max(0, idx - 800);
            const end = Math.min(txt.length, idx + 1800);
            return txt.slice(start, end).trim();
          }
        }
      }
      const lines = String(new Error().stack || "").split("\\n").slice(1, 6);
      return lines.map((l) => l.trim()).filter(Boolean).join(" | ").slice(0, 280);
    } catch {
      return "";
    }
  }

  function exportSpecBlock(dotPath) {
    const entry = registry.get(dotPath);
    if (!entry) return null;
    const leaf = String(dotPath).split(".").pop() || "capability";
    const transport = entry.plan?.matchedTransports?.[0] || "pure-js";
    const idl = entry.plan?.inferredWebIdl || ("interface Dynamic" + leaf + " { Promise<object> invoke(); };");
    return [
      '<script type="text/spec"',
      '        data-mount="navigator.' + leaf + '"',
      '        data-transport="' + transport + '"',
      '        data-format="webidl">',
      idl.trim(),
      "</script>",
    ].join("\\n");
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
    const target = function __DynamicApiTarget() {};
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
          return Promise.reject(new TypeError("Call a nested property on window.api.*, for example window.api.system.getThermalSummary()"));
        }
        const hadUserActivation = Boolean(navigator.userActivation?.isActive || window.__specCapturedUserActivation);
        const callerContext = callerContextHint || extractCallerSnippet(dotPath);
        if (callerContextHint) {
          Promise.resolve().then(() => { callerContextHint = ""; });
        }

        return (async () => {
          async function invokeMaterialized(entry) {
            entry.callCount += 1;
            const t0 = typeof performance !== "undefined" && performance?.now ? performance.now() : Date.now();
            window.__specCapturedUserActivation = hadUserActivation;
            try {
              const value = await entry.fn(...rawArgs);
              const durationMs = Math.max(0, Math.round((typeof performance !== "undefined" && performance?.now ? performance.now() : Date.now()) - t0));
              pushEvent({ path: dotPath, status: "cached-in-page", durationMs });
              window.dispatchEvent(new CustomEvent("api-called", {
                detail: { path: dotPath, cachedInPage: true, durationMs, callCount: entry.callCount },
              }));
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

          if (typeof window.__specRuntimeDiscoverApi !== "function") {
            throw new Error("window.__specRuntimeDiscoverApi bridge is not connected");
          }

          const discoverPromise = (async () => {
            const request = {
              path: dotPath,
              segments: [...segments],
              argShapes: rawArgs.map(describeArg),
              callerContext,
              hadUserActivation,
            };

            const res = await window.__specRuntimeDiscoverApi(request);
            if (!res || res.status === "unsupported") {
              const msg = res?.error || ("Capability unavailable: " + dotPath);
              pushEvent({ path: dotPath, status: "unsupported", error: msg, plan: res?.plan || null });
              window.dispatchEvent(new CustomEvent("api-discovered", {
                detail: { path: dotPath, status: "unsupported", plan: res?.plan || null, error: msg },
              }));
              const err = new Error(msg);
              err.name = "CapabilityUnavailableError";
              err.plan = res?.plan || null;
              throw err;
            }

            const fn = window.__specInstalledApis[dotPath];
            if (typeof fn !== "function") {
              throw new Error("Synthesized API did not register window.__specInstalledApis['" + dotPath + "']");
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

            window.dispatchEvent(new CustomEvent("api-discovered", {
              detail: {
                path: dotPath,
                status: "materialized",
                plan: res.plan,
                provenance: res.provenance,
                code: res.code,
              },
            }));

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
    writable: true,
    enumerable: true,
  });
})();`;
}
