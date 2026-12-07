// Browser observability collector: ReportingObserver, PerformanceObserver, runtime errors, and iframe telemetry

const LONG_RUNNING_LLM_API_RE = /^\/api\/(build-suite|ai-assist|ide-generate|idl-draft|idl-specs|discover-api|host-transports|surface-design|hf-models\/[^/]+\/design|labs\/)/;

export function installTelemetryObserver({ onEvent = null } = {}) {
  if (typeof window !== "object" || !window) return null;
  if (window.__specTelemetryInstalled) return window.__specTelemetry || null;
  window.__specTelemetryInstalled = true;

  const queue = [];
  let flushTimer = null;
  let flushing = false;
  let reportingConsole = false;

  const supported = {
    reportingObserver: typeof ReportingObserver === "function",
    performanceObserver: typeof PerformanceObserver === "function",
    entryTypes: [],
  };

  function safePageUrl() {
    try {
      return `${location.pathname}${location.search || ""}`;
    } catch {
      return "/";
    }
  }

  function enqueue(raw) {
    if (!raw || typeof raw !== "object") return;
    const payload = {
      ts: Date.now(),
      page: raw.page || safePageUrl(),
      origin: raw.origin || location.origin,
      source: raw.source || "browser",
      category: raw.category || "error",
      severity: raw.severity || "warn",
      code: String(raw.code || raw.name || raw.category || "Diagnostic").slice(0, 80),
      message: String(raw.message || "Observed browser diagnostic").slice(0, 1000),
      stack: String(raw.stack || "").slice(0, 1800),
      transport: raw.transport || "",
      mount: raw.mount || "",
      metric: raw.metric || null,
      details: raw.details || null,
    };

    queue.push(payload);
    if (queue.length > 50) queue.shift();
    try {
      onEvent?.(payload);
    } catch {}

    if (payload.severity === "error") {
      flush();
    } else if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        flush();
      }, 700);
    }
  }

  async function flush({ useBeacon = false } = {}) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (flushing || queue.length === 0) return;
    const batch = queue.splice(0, queue.length);
    const body = JSON.stringify({ events: batch });

    if (useBeacon && typeof navigator.sendBeacon === "function") {
      try {
        navigator.sendBeacon("/api/diagnostics", new Blob([body], { type: "application/json" }));
        return;
      } catch {}
    }

    flushing = true;
    try {
      await fetch("/api/diagnostics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        keepalive: useBeacon,
      });
    } catch {
      // Drop quietly if server shuts down or offline
    } finally {
      flushing = false;
    }
  }

  // 1. ReportingObserver (deprecation, intervention, csp-violation, crash)
  if (supported.reportingObserver) {
    try {
      const ro = new ReportingObserver(
        (reports) => {
          for (const rep of reports) {
            const body = rep?.body || {};
            enqueue({
              source: "ReportingObserver",
              category: rep.type || "report",
              severity: rep.type === "crash" || rep.type === "csp-violation" ? "error" : "warn",
              code: body.id || rep.type || "BrowserReport",
              message: body.message || `${rep.type} report on ${rep.url || safePageUrl()}`,
              details: {
                reportId: body.id || null,
                sourceFile: body.sourceFile || null,
                lineNumber: body.lineNumber ?? null,
                columnNumber: body.columnNumber ?? null,
                url: rep.url || null,
              },
            });
          }
        },
        { types: ["deprecation", "intervention", "csp-violation", "crash"], buffered: true },
      );
      ro.observe();
    } catch {}
  }

  // 2. PerformanceObserver (layout-shift, longtask, long-animation-frame, largest-contentful-paint, slow/error /api/* resource)
  if (supported.performanceObserver) {
    const supportedList = Array.isArray(PerformanceObserver.supportedEntryTypes)
      ? PerformanceObserver.supportedEntryTypes
      : [];
    supported.entryTypes = supportedList;

    const observeSafe = (type, handler) => {
      if (supportedList.length && !supportedList.includes(type)) return;
      try {
        const po = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            handler(entry);
          }
        });
        po.observe({ type, buffered: true });
      } catch {}
    };

    observeSafe("layout-shift", (entry) => {
      if (entry.hadRecentInput) return;
      const val = Number(entry.value || 0);
      if (val < 0.01) return;
      const sources = Array.isArray(entry.sources)
        ? entry.sources
            .map((s) => {
              const n = s?.node;
              if (!n) return null;
              const idPart = n.id ? `#${n.id}` : "";
              const clsPart = typeof n.className === "string" && n.className.trim()
                ? `.${n.className.trim().split(/\s+/).slice(0, 2).join(".")}`
                : "";
              return `${String(n.tagName || "el").toLowerCase()}${idPart}${clsPart}`;
            })
            .filter(Boolean)
        : [];
      enqueue({
        source: "PerformanceObserver",
        category: "layout-shift",
        severity: val >= 0.05 ? "error" : "warn",
        code: "CLS",
        message: `Unexpected layout shift value=${val.toFixed(4)}${sources.length ? ` (${sources.join(", ")})` : ""}`,
        metric: { value: Number(val.toFixed(4)), startTimeMs: Math.round(entry.startTime || 0) },
        details: { sources },
      });
    });

    observeSafe("longtask", (entry) => {
      const dur = Number(entry.duration || 0);
      if (dur < 50) return;
      enqueue({
        source: "PerformanceObserver",
        category: "longtask",
        severity: dur >= 200 ? "error" : "warn",
        code: "LongTask",
        message: `Main thread blocked for ${Math.round(dur)}ms (longtask)`,
        metric: { durationMs: Math.round(dur), startTimeMs: Math.round(entry.startTime || 0) },
      });
    });

    observeSafe("long-animation-frame", (entry) => {
      const dur = Number(entry.duration || 0);
      const blockingDur = Number(entry.blockingDuration || 0);
      const scripts = Array.isArray(entry.scripts)
        ? entry.scripts.map((s) => s.sourceURL || s.invoker || "script").slice(0, 4)
        : [];
      if (blockingDur < 50 && !(dur >= 100 && scripts.length > 0) && dur < 150) return;
      enqueue({
        source: "PerformanceObserver",
        category: "long-animation-frame",
        severity: dur >= 200 || blockingDur >= 150 ? "error" : "warn",
        code: "LoAF",
        message: `Long animation frame ${Math.round(dur)}ms${scripts.length ? ` (${scripts.join(", ")})` : ""}`,
        metric: { durationMs: Math.round(dur), blockingDurationMs: Math.round(blockingDur) },
        details: { scripts },
      });
    });

    observeSafe("largest-contentful-paint", (entry) => {
      const startMs = Number(entry.startTime || 0);
      if (startMs <= 2500) return;
      enqueue({
        source: "PerformanceObserver",
        category: "largest-contentful-paint",
        severity: "warn",
        code: "SlowLCP",
        message: `Largest Contentful Paint took ${Math.round(startMs)}ms (>2500ms budget)`,
        metric: { startTimeMs: Math.round(startMs) },
      });
    });

    observeSafe("resource", (entry) => {
      const rawName = String(entry.name || "");
      let u;
      try {
        u = new URL(rawName, location.origin);
      } catch {
        return;
      }
      if (u.origin !== location.origin || !u.pathname.startsWith("/api/")) return;
      if (u.pathname === "/api/diagnostics" || u.pathname.startsWith("/api/diagnostics/") || u.pathname === "/api/events") return;
      const status = Number(entry.responseStatus || 0);
      const dur = Number(entry.duration || 0);
      const isLongRunningLlmRoute = LONG_RUNNING_LLM_API_RE.test(u.pathname);
      if (status >= 400 || (!isLongRunningLlmRoute && dur >= 2000)) {
        enqueue({
          source: "resource",
          category: "network",
          severity: status >= 400 ? "error" : "warn",
          code: status >= 400 ? `HTTP_${status}` : "SlowApiCall",
          message: `API ${u.pathname} returned status=${status || "n/a"} in ${Math.round(dur)}ms`,
          metric: { durationMs: Math.round(dur) },
          details: { url: u.pathname, status },
        });
      }
    });
  }

  // 3. Global uncaught error and promise rejection handlers
  window.addEventListener("error", (ev) => {
    const err = ev?.error;
    enqueue({
      source: "window.onerror",
      category: "error",
      severity: "error",
      code: err?.code || err?.name || "RuntimeError",
      message: err?.message || ev?.message || "Uncaught script error",
      stack: err?.stack || (ev?.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : ""),
    });
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const err = ev?.reason;
    enqueue({
      source: "unhandledrejection",
      category: "error",
      severity: "error",
      code: err?.code || err?.name || "UnhandledRejection",
      message: err?.message || String(err || "Unhandled promise rejection"),
      stack: err?.stack || "",
    });
  });

  // 4. Console error / warn tap (re-entrancy guarded)
  const origErr = console.error.bind(console);
  console.error = (...args) => {
    origErr(...args);
    if (reportingConsole) return;
    reportingConsole = true;
    try {
      const msg = args
        .map((a) => {
          if (typeof a === "string") return a;
          if (a instanceof Error) return a.message;
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(" ");
      if (msg && !msg.includes("/api/diagnostics")) {
        enqueue({
          source: "console.error",
          category: "error",
          severity: "error",
          code: args[0]?.code || args[0]?.name || "ConsoleError",
          message: msg,
          stack: args[0]?.stack || "",
        });
      }
    } finally {
      reportingConsole = false;
    }
  };

  // 5. Iframe telemetry forward listener (from buildIdePreviewSrcdoc)
  window.addEventListener("message", (ev) => {
    const msg = ev?.data;
    if (!msg || msg.channel !== "wb-telemetry" || !msg.event) return;
    enqueue({
      ...msg.event,
      source: msg.event.source || "IDE iframe",
      page: safePageUrl(),
    });
  });

  window.addEventListener("pagehide", () => {
    flush({ useBeacon: true });
  });

  const api = {
    record: enqueue,
    flush,
    getSupportedObservers: () => supported,
  };
  Object.defineProperty(window, "__specTelemetry", {
    value: api,
    configurable: true,
  });
  return api;
}
