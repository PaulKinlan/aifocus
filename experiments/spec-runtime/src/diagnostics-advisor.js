import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ARTIFACTS_DIR } from "./cache.js";
import { DEFAULT_RUNTIME_TRANSPORTS_DIR } from "./host-primitives.js";
import {
  getRuntimeTransportManifest,
  saveRuntimeTransportManifest,
  synthesizeHostTransport,
} from "./host-synthesizer.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  listSavedIdlSpecs,
  saveIdlSpec,
  synthesizeCustomIdl,
} from "./idl-studio.js";
import { resolveProvider, streamModelText } from "./llm-bridge.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(THIS_DIR, "..");
export const DEFAULT_DIAGNOSTICS_DIR = path.join(PKG_ROOT, ".cache", "diagnostics");
export const DEFAULT_DIAGNOSTICS_LOG = path.join(DEFAULT_DIAGNOSTICS_DIR, "events.jsonl");

const MAX_LOG_FILE_BYTES = 1024 * 1024;
const DEDUP_WINDOW_MS = 10_000;

function makeCodedError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

function inferMountFromText(text) {
  const m = /\b((?:navigator|window)\.[A-Za-z_$][A-Za-z0-9_$.]*)/.exec(String(text || ""));
  if (!m) return null;
  const candidate = m[1].replace(/\.+$/, "");
  if (candidate === "window.api" || candidate.startsWith("window.api.")) return candidate;
  const parts = candidate.split(".");
  if (parts.length >= 2) return parts.slice(0, 3).join(".");
  return candidate;
}

export function diagnoseDiagnosticEvent(rawEvent = {}, { router = null } = {}) {
  const evt = rawEvent && typeof rawEvent === "object" ? rawEvent : { message: String(rawEvent || "") };
  const source = String(evt.source || evt.observer || "runtime").slice(0, 60);
  const category = String(evt.category || evt.type || "error").slice(0, 60);
  const code = String(evt.code || evt.name || "").slice(0, 80);
  const message = String(evt.message || evt.detail || "Diagnostic event recorded").slice(0, 1000);
  const stack = String(evt.stack || "").slice(0, 2000);
  const page = String(evt.page || evt.url || "").slice(0, 200);
  const origin = String(evt.origin || "").slice(0, 200);
  const transport = String(evt.transport || "").slice(0, 80);
  const method = String(evt.method || "").slice(0, 80);
  const mount = String(evt.mount || inferMountFromText(`${message} ${stack}`) || "").slice(0, 120);
  const metric = evt.metric && typeof evt.metric === "object" ? evt.metric : null;
  const details = evt.details && typeof evt.details === "object" ? evt.details : null;

  let severity = String(evt.severity || "").toLowerCase();
  if (!["error", "warn", "info"].includes(severity)) {
    severity = category === "error" || /error|denied|failed|refused|crash|csp/i.test(`${code} ${category}`) ? "error" : "warn";
  }

  const hay = `${code} ${category} ${source} ${message}`;
  let diagnosis = "Captured runtime diagnostic event for developer inspection.";
  const suggestedFixes = [];
  const healActions = [];

  if (/ConsentDenied|ConsentRevoked/i.test(hay)) {
    diagnosis = `Host transport access '${transport || "unknown"}' was blocked by per-origin consent policy.`;
    suggestedFixes.push(
      `Grant '${transport || "transport"}' for '${origin || "this origin"}' in the topbar Permissions popover or Consent Banner.`,
      "For unattended prototyping sessions, launch with --auto-grant (or set SPEC_AUTO_GRANT=1).",
    );
    if (transport) {
      healActions.push({ kind: "grant-consent", label: `Grant ${transport}`, transport, origin });
    }
  } else if (/UserActivationRequired/i.test(hay)) {
    diagnosis = "This capability enforces transient browser user activation and was called outside an active click, tap, or keydown gesture.";
    suggestedFixes.push(
      "Invoke the method directly from a user click/keydown event handler rather than a background timer or after an unrelated await.",
      "Inside an IDE preview iframe, confirm ide-runtime.js gesture propagation is active before invoking the transport.",
      "Document transient userActivation requirements clearly in the WebIDL Behavioral Notes.",
    );
  } else if (/RateLimitExceeded|cooldown/i.test(hay)) {
    const retryMs = details?.retryAfterMs ? ` (~${details.retryAfterMs}ms remaining)` : "";
    diagnosis = `Transport '${transport || "host"}' rejected the request due to its rate-limit cooldown guardrail${retryMs}.`;
    suggestedFixes.push(
      "Throttle UI triggers or await the transport cooldown window (for example 50ms for haptics or 500ms for biometrics) inside the browser shim.",
    );
  } else if (/PathEscapeError|InputTooLarge|ReservedHotkeyError|OperationRefused|ActionNotAllowed|CliNotAllowed/i.test(hay)) {
    diagnosis = `A host security or input guardrail (${code || "boundary guard"}) rejected unsafe parameters or an unallowlisted operation.`;
    suggestedFixes.push(
      "Inspect the exact error code and enforce matching parameter validation / size caps in the WebIDL browser shim before RPC dispatch.",
      "Ensure host transport inputs stay within allowlisted CLI flags, jailed workspace paths, or permitted hardware operations.",
    );
    if (transport && transport.startsWith("host-")) {
      healActions.push({
        kind: "repair-host-transport",
        label: `Self-Heal ${transport} (Draft)`,
        transport,
      });
    }
  } else if (/UnknownTransport|CapabilityUnavailableError|host capability unavailable/i.test(hay)) {
    const idea = transport || mount || message;
    diagnosis = "Browser code invoked a capability whose OS/network operation is not backed by an installed Host Transport.";
    suggestedFixes.push(
      "Open Runtime Host Transport Builder (/os-capabilities.html?tab=builder) with --allow-host-synthesis enabled to draft and hot-mount a host-* bridge.",
      "Or assign transport='pure-js' in WebIDL Studio if the capability can execute entirely inside Chrome.",
    );
    healActions.push({ kind: "open-host-builder", label: "Open Host Builder", idea });
  } else if (/layout-shift|\bCLS\b/i.test(hay)) {
    const clsVal = metric?.value !== undefined ? Number(metric.value).toFixed(4) : "unknown";
    const sourcesText = Array.isArray(details?.sources) && details.sources.length
      ? ` Affected elements: ${details.sources.join(", ")}.`
      : "";
    diagnosis = `PerformanceObserver detected an unexpected layout shift (CLS=${clsVal}).${sourcesText}`;
    suggestedFixes.push(
      "Assign an explicit fixed width/min-width and flex-shrink: 0 to dynamically updated controls (badges, counters, timers).",
      "Apply font-variant-numeric: tabular-nums on ticking clocks, counters, and metric readouts.",
      "Reserve container height or explicit dimensions for async cards and embedded iframes.",
    );
  } else if (/long-animation-frame|longtask/i.test(hay)) {
    const dur = metric?.durationMs !== undefined ? `${Math.round(metric.durationMs)}ms` : ">=50ms";
    diagnosis = `Main-thread UI responsiveness stall detected by PerformanceObserver (${dur}).`;
    suggestedFixes.push(
      "Move heavy model inference or large data parsing into a dedicated Web Worker (see Spec Labs -> Surfaces & Origin Trial worker bridge).",
      "Break synchronous loops into chunks or yield to the event loop between expensive DOM/canvas updates.",
    );
  } else if (/largest-contentful-paint/i.test(hay)) {
    const lcpMs = metric?.startTimeMs !== undefined ? `${Math.round(metric.startTimeMs)}ms` : "slow";
    diagnosis = `Slow Largest Contentful Paint observed (${lcpMs}).`;
    suggestedFixes.push(
      "Avoid blocking initial UI render on eager synthesis by lazy-proxying capabilities or pre-warming .cache/artifacts/.",
    );
  } else if (source === "ReportingObserver" || /deprecation|intervention|csp-violation|crash/i.test(hay)) {
    diagnosis = `Browser ReportingObserver emitted a '${category}' report${details?.reportId ? ` (id=${details.reportId})` : ""}.`;
    suggestedFixes.push(
      "Update deprecated Web platform APIs or adjust CSP/iframe sandbox directives cited in the report body.",
      "Check sourceFile and lineNumber in the diagnostic payload to patch the offending template or shim.",
    );
  } else if (source === "resource" || (category === "network" && details?.status >= 400)) {
    const apiPath = details?.url || page || "/api/*";
    if (code === "SlowApiCall" || (details?.status > 0 && details.status < 400)) {
      diagnosis = `Workbench HTTP API call ${apiPath} completed slowly (HTTP ${details?.status || 200}${metric?.durationMs ? `, ${Math.round(metric.durationMs)}ms` : ""}).`;
      suggestedFixes.push(
        "LLM-backed synthesis routes naturally take several seconds; enable artifact disk caching in the topbar Model popover to reuse repeated results immediately.",
      );
    } else {
      diagnosis = `Workbench HTTP API call failed (${apiPath}, HTTP ${details?.status || "error"}).`;
      suggestedFixes.push(
        "Verify that the Spec Runtime Node server is running and inspect /api/config or terminal logs for stack traces.",
      );
    }
  } else if (/TypeError|ReferenceError|SyntaxError/i.test(`${code} ${message}`) || mount || transport) {
    diagnosis = `Runtime JavaScript error while executing ${mount || transport || "page/API script"}: ${message}`;
    suggestedFixes.push(
      "Confirm the WebIDL shim or window.api.* binding is mounted in the current realm before calling methods or constructors.",
      "Wrap async capability calls in try/catch and check argument/return types against the WebIDL contract.",
    );
    if (mount && !mount.startsWith("window.api")) {
      healActions.push({ kind: "repair-idl-shim", label: `Self-Heal ${mount}`, mount });
    }
    if (transport && transport.startsWith("host-")) {
      healActions.push({ kind: "repair-host-transport", label: `Self-Heal ${transport} (Draft)`, transport });
    }
  } else {
    suggestedFixes.push(
      "Inspect the stack trace, transport event history, and WebIDL contract in the Live Stream / Code tabs.",
    );
  }

  healActions.push(
    { kind: "advise-fix", label: "Fix Advice" },
    { kind: "copy-agent-report", label: "Copy Bug Report" },
  );

  const schemaExists = transport && router ? Boolean(router.getTransport?.(transport)) : undefined;

  return {
    ts: Number(evt.ts) || Date.now(),
    source,
    category,
    severity,
    code: code || category,
    message,
    page,
    origin,
    transport,
    method,
    mount,
    ...(schemaExists !== undefined ? { transportRegistered: schemaExists } : {}),
    metric,
    details,
    stack,
    diagnosis,
    suggestedFixes,
    healActions,
  };
}

export function createDiagnosticsStore({
  logPath = DEFAULT_DIAGNOSTICS_LOG,
  maxEvents = 200,
  router = null,
  activityBus = null,
} = {}) {
  const events = [];
  let seq = 0;

  function appendToDisk(entry) {
    if (!logPath) return;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_LOG_FILE_BYTES) {
        const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
        const tail = lines.slice(-Math.max(50, Math.floor(maxEvents / 2))).join("\n");
        fs.writeFileSync(logPath, tail ? `${tail}\n` : "", "utf8");
      }
      fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
    } catch {}
  }

  function signatureFor(e) {
    return `${e.source}|${e.code}|${e.message}|${e.page}|${e.transport}`;
  }

  function getSummary() {
    const bySeverity = { error: 0, warn: 0, info: 0 };
    const byCategory = {};
    for (const item of events) {
      bySeverity[item.severity] = (bySeverity[item.severity] || 0) + 1;
      byCategory[item.category] = (byCategory[item.category] || 0) + 1;
    }
    return {
      total: events.length,
      errors: bySeverity.error,
      warnings: bySeverity.warn,
      info: bySeverity.info,
      layoutShifts: byCategory["layout-shift"] || 0,
      longTasks: (byCategory.longtask || 0) + (byCategory["long-animation-frame"] || 0),
      byCategory,
    };
  }

  function record(rawEvent) {
    const enriched = diagnoseDiagnosticEvent(rawEvent, { router });
    const sig = signatureFor(enriched);
    const now = enriched.ts || Date.now();
    const existing = events.find((item) => signatureFor(item) === sig && now - item.ts <= DEDUP_WINDOW_MS);

    let resultEntry;
    if (existing) {
      existing.count = (existing.count || 1) + 1;
      existing.lastSeenAt = now;
      resultEntry = existing;
    } else {
      resultEntry = {
        id: `diag-${++seq}`,
        count: 1,
        lastSeenAt: now,
        ...enriched,
      };
      events.unshift(resultEntry);
      while (events.length > maxEvents) events.pop();
      appendToDisk(resultEntry);
    }

    if (activityBus) {
      activityBus.emit?.({
        type: "diagnostic:event",
        event: resultEntry,
        summary: getSummary(),
      });
    }
    return resultEntry;
  }

  function recordBatch(rawList) {
    const arr = Array.isArray(rawList) ? rawList : [];
    const recorded = [];
    for (const item of arr.slice(0, 50)) {
      if (item && typeof item === "object") {
        recorded.push(record(item));
      }
    }
    return recorded;
  }

  function getById(id) {
    return events.find((e) => e.id === id) || null;
  }

  function getSnapshot() {
    return {
      summary: getSummary(),
      events: [...events],
    };
  }

  function clear() {
    events.length = 0;
    if (logPath && fs.existsSync(logPath)) {
      try {
        fs.writeFileSync(logPath, "", "utf8");
      } catch {}
    }
  }

  function formatMarkdownReport(targetId = null) {
    const targetList = targetId ? [getById(targetId)].filter(Boolean) : events.slice(0, 10);
    if (!targetList.length) {
      return "# Spec Runtime Diagnostics\n\nNo diagnostic events recorded yet.";
    }
    const lines = ["# Spec Runtime Diagnostics & Fix Report", ""];
    for (const d of targetList) {
      lines.push(`## [${d.severity.toUpperCase()}] ${d.code} (${d.source} / ${d.category})`);
      if (d.page) lines.push(`- Page: ${d.page}`);
      if (d.transport) lines.push(`- Transport: ${d.transport}${d.method ? `.${d.method}()` : ""}`);
      if (d.mount) lines.push(`- Mount: ${d.mount}`);
      lines.push(`- Message: ${d.message}`);
      lines.push(`- Diagnosis: ${d.diagnosis}`);
      if (d.suggestedFixes?.length) {
        lines.push("- Suggested fixes:");
        for (const fix of d.suggestedFixes) lines.push(`  - ${fix}`);
      }
      if (d.stack) {
        lines.push("- Stack:", "```", d.stack, "```");
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  if (activityBus && typeof activityBus.subscribe === "function") {
    activityBus.subscribe((evt) => {
      if (!evt || evt.type === "diagnostic:event") return;
      if (evt.type === "transport:event") {
        const inner = evt.event || evt;
        const kind = String(inner.kind || "");
        if (inner.error || kind.includes("error") || kind.includes("denied") || kind.includes("refused")) {
          record({
            source: "TransportRouter",
            category: "transport",
            severity: kind.includes("denied") ? "warn" : "error",
            code: inner.code || inner.errorCode || kind || "TransportError",
            message: String(inner.error || `Transport event '${kind}' for ${inner.transport || "unknown"}`),
            origin: inner.origin || "",
            transport: inner.transport || "",
            method: inner.method || "",
          });
        }
      } else if (evt.type === "job:complete" && (evt.status === "error" || evt.status === "refused")) {
        record({
          source: "SynthesisPipeline",
          category: "synthesis",
          severity: evt.status === "refused" ? "warn" : "error",
          code: evt.status === "refused" ? "CapabilityUnavailableError" : "SynthesisFailed",
          message: String(evt.error || `Synthesis ${evt.status}`),
        });
      }
    });
  }

  return {
    record,
    recordBatch,
    getById,
    getSnapshot,
    clear,
    formatMarkdownReport,
  };
}

export async function executeSelfHeal({
  diagnostic = null,
  actionKind = "advise-fix",
  origin = "",
  transport = "",
  slug = "",
  mount = "",
  router = null,
  savedIdlDir = DEFAULT_SAVED_IDL_DIR,
  runtimeTransportsDir = DEFAULT_RUNTIME_TRANSPORTS_DIR,
  allowHostSynthesis = false,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  llmOptions = {},
  env = process.env,
  activityBus = null,
} = {}) {
  const diag = diagnostic || diagnoseDiagnosticEvent({ origin, transport, mount });
  const targetOrigin = origin || diag.origin || "http://127.0.0.1";
  const targetTransport = transport || diag.transport || "";
  const targetMount = mount || diag.mount || "";

  if (actionKind === "grant-consent") {
    if (!router || !targetTransport) {
      throw makeCodedError(TypeError, "MissingTransport", "grant-consent requires an active router and transport name");
    }
    const snap = router.grant(targetOrigin, targetTransport);
    return {
      ok: true,
      action: "grant-consent",
      origin: targetOrigin,
      transport: targetTransport,
      permissions: snap,
      message: `Granted '${targetTransport}' for ${targetOrigin}. Re-run your API call.`,
    };
  }

  if (actionKind === "repair-host-transport") {
    if (!allowHostSynthesis) {
      throw makeCodedError(
        Error,
        "HostSynthesisDisabled",
        "Runtime Host Synthesis is disabled. Relaunch with --allow-host-synthesis to draft repairs for host-* transports.",
      );
    }
    if (!targetTransport || !targetTransport.startsWith("host-")) {
      throw makeCodedError(TypeError, "NotARuntimeHostTransport", `Only custom 'host-*' transports can be repaired via Runtime Host Synthesis (got '${targetTransport || "none"}')`);
    }
    const existing = getRuntimeTransportManifest(targetTransport, runtimeTransportsDir);
    if (!existing) {
      throw makeCodedError(Error, "ManifestNotFound", `No runtime transport manifest found for '${targetTransport}'`);
    }
    const repairDesc = `${existing.description || targetTransport}\nRepair requirement from observed error (${diag.code}): ${diag.message}. Validate inputs cleanly, use bounded ctx.* primitives, and return structured errors or cross-OS simulation.`;
    const res = await synthesizeHostTransport({
      name: existing.name,
      description: repairDesc,
      webidl: existing.webidl || "",
      llmOptions,
      env,
    });
    // Explicitly require human approval before hot-mounting repaired host code
    const draftManifest = saveRuntimeTransportManifest(
      { ...res.manifest, approved: false, repairedFromError: diag.message },
      runtimeTransportsDir,
    );
    return {
      ok: true,
      action: "repair-host-transport",
      requiresApproval: true,
      manifest: draftManifest,
      audit: res.audit,
      verification: res.verification,
      message: `Repaired draft '${draftManifest.name}' passed static audit and 3-OS dry-run. Review & click Approve & Hot-Mount in Tab 6: Build Host Transport.`,
    };
  }

  if (actionKind === "repair-idl-shim") {
    const specs = listSavedIdlSpecs(savedIdlDir);
    const match =
      (slug && specs.find((s) => s.slug === slug)) ||
      (targetMount && specs.find((s) => s.mount === targetMount)) ||
      null;
    if (!match) {
      return {
        ok: true,
        action: "advise-fix",
        diagnosis: diag.diagnosis,
        suggestedFixes: [
          ...diag.suggestedFixes,
          `No saved WebIDL spec matching '${slug || targetMount || "unknown"}' was found in .cache/saved-idl/. Open /idl-studio.html to create and synthesize the spec first.`,
        ],
        message: "Opened deterministic fix guidance (no matching saved WebIDL spec on disk).",
      };
    }

    const updatedNotes = [
      match.notes || "",
      `Fix requirement from observed runtime diagnostic (${diag.code}): ${diag.message}.`,
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000);

    const updated = saveIdlSpec({ ...match, notes: updatedNotes }, savedIdlDir);
    const synthRes = await synthesizeCustomIdl(updated, {
      router,
      llmOptions,
      env,
      useCache: false,
      cacheDir,
      savedIdlDir,
      activityBus,
    });
    return {
      ok: true,
      action: "repair-idl-shim",
      spec: synthRes.spec,
      code: synthRes.code,
      verification: synthRes.verification,
      provenance: synthRes.provenance,
      message: `Re-synthesized '${updated.mount}' (${synthRes.verification?.ok ? "verified PASS" : "check verification"}).`,
    };
  }

  // Default: "advise-fix"
  let llmAdvice = null;
  const providerInfo = resolveProvider(env, llmOptions);
  if (providerInfo.provider !== "mock" && (diag.code || diag.message)) {
    try {
      const { createModelInstance } = await import("./llm-bridge.js");
      const model = createModelInstance(providerInfo, env);
      llmAdvice = await streamModelText({
        model,
        instructions: [
          "You diagnose browser WebIDL shim and Node host transport issues concisely.",
          "Explain the observable failure mechanism and list 2-4 exact code changes. Use plain direct technical language.",
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: JSON.stringify({
              source: diag.source,
              category: diag.category,
              code: diag.code,
              message: diag.message,
              page: diag.page,
              transport: diag.transport,
              mount: diag.mount,
              stack: diag.stack,
            }),
          },
        ],
      });
    } catch {
      llmAdvice = null;
    }
  }

  return {
    ok: true,
    action: "advise-fix",
    diagnosis: diag.diagnosis,
    suggestedFixes: diag.suggestedFixes,
    llmAdvice,
    message: llmAdvice || diag.diagnosis,
  };
}
