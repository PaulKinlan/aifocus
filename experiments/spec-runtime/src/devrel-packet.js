import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parseWebIdlContract } from "./idl-studio.js";
import { mockRuntimeCall, mockRuntimeSubscribe } from "./verifier.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_DEVREL_PACKETS_DIR = path.join(ROOT, ".cache", "devrel-packets");

export const READINESS_DIMENSIONS = Object.freeze([
  "problemValidity",
  "endUserImpact",
  "developerDemand",
  "apiErgonomics",
  "interoperability",
  "accessibilityPrivacySecurity",
  "frameworkServerIntegration",
  "docsAndSamples",
  "supportability",
  "measurement",
]);

export const ALLOWED_READINESS_STATUSES = Object.freeze([
  "supported",
  "partial",
  "unknown",
  "contradicted",
  "not-relevant",
]);

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ACTUATION_METHOD_RE =
  /^(?:trigger|pulse|tap|buzz|vibrate|perform|detent|click|play|sequence|pattern|invokeAction|invokeIntent|invoke)/i;
const READ_METHOD_RE =
  /^(?:read|check|get|status|list|snapshot|measure|sample|inspect|takeRecords)/i;
const WATCH_METHOD_RE = /^(?:watch|start|observe|subscribe|connect)/i;
const STOP_METHOD_RE = /^(?:stop|disconnect|unobserve|cancel|close|reset)/i;
const USER_ACTIVATION_TRANSPORTS = new Set([
  "macos-haptics",
  "os-app-intents",
  "os-audio-state",
  "os-biometrics-attest",
  "os-continuity-network",
  "os-security-devices",
]);
const SENSORY_A11Y_TRANSPORTS = new Set([
  "macos-haptics",
  "macos-ambient-light",
  "os-display-geometry",
  "os-audio-state",
]);
const INVALID_ENUM_SENTINEL = "__dx_invalid_enum_value__";

const DEFAULT_READINESS_RATIONALES = Object.freeze({
  problemValidity: "Initial intake; public problem evidence not yet reconciled.",
  endUserImpact: "User benefit, resource cost, and consent model not yet evaluated.",
  developerDemand: "Independent developer-signal families not yet queried.",
  apiErgonomics: "Explainer and failure/fallback ergonomics not yet friction-tested.",
  interoperability: "Mozilla, WebKit, and TAG positions not yet retrieved.",
  accessibilityPrivacySecurity:
    "Pre-review rehearsal for a11y, privacy, and security not yet completed.",
  frameworkServerIntegration:
    "SSR, bundler, header, and policy integration boundaries not yet mapped.",
  docsAndSamples: "Four-layer runnable samples and MDN/BCD inventory not yet built.",
  supportability: "Owner map, escalation route, and known-issue diagnostics not yet assigned.",
  measurement: "UseCounter, WebDX/BCD, and guardrail thresholds not yet defined.",
});

const SOURCE_CLASS_MAP = new Map([
  ["discovered-during-run", "discovered-during-run"],
  ["discovered_during_run", "discovered-during-run"],
  ["external-report", "external-report"],
  ["external_report", "external-report"],
  ["hypothesis/question", "hypothesis/question"],
  ["hypothesis", "hypothesis/question"],
  ["question", "hypothesis/question"],
]);

const TEST_RESULT_MAP = new Map([
  ["pass", "pass"],
  ["fail", "fail"],
  ["blocked", "blocked"],
]);

const REPRODUCTION_OUTCOME_MAP = new Map([
  ["reproduced", "reproduced"],
  ["not-reproduced", "not-reproduced"],
  ["not_reproduced", "not-reproduced"],
  ["notreproduced", "not-reproduced"],
  ["blocked", "blocked"],
  ["not-attempted", "not-attempted"],
  ["not_attempted", "not-attempted"],
  ["notattempted", "not-attempted"],
]);

const RESOLUTION_STATUS_MAP = new Map([
  ["open", "open"],
  ["disputed", "disputed"],
  ["fixed-unverified", "fixed-unverified"],
  ["fixed_unverified", "fixed-unverified"],
  ["fixedunverified", "fixed-unverified"],
  ["verified", "verified"],
  ["blocked", "blocked"],
  ["decision-required", "decision-required"],
  ["decision_required", "decision-required"],
  ["decisionrequired", "decision-required"],
  ["accepted-risk", "accepted-risk"],
  ["accepted_risk", "accepted-risk"],
  ["acceptedrisk", "accepted-risk"],
]);

function assertValidSlug(rawSlug) {
  const slug = String(rawSlug ?? "").trim();
  if (!SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid feature packet slug '${slug}': must match /^[a-z0-9][a-z0-9-]{0,63}$/`,
    );
  }
  return slug;
}

function normalizeSourceClass(raw, { strict = false } = {}) {
  if (raw === undefined || raw === null || raw === "") {
    return "discovered-during-run";
  }
  const key = String(raw).trim().toLowerCase();
  const mapped = SOURCE_CLASS_MAP.get(key);
  if (!mapped && strict) {
    throw new Error(
      `Invalid sourceClass '${raw}': expected discovered-during-run, external-report, or hypothesis/question`,
    );
  }
  return mapped || "discovered-during-run";
}

function normalizeTestResult(raw, { strict = false } = {}) {
  if (raw === undefined || raw === null || raw === "") return null;
  const key = String(raw).trim().toLowerCase();
  const mapped = TEST_RESULT_MAP.get(key);
  if (!mapped && strict) {
    throw new Error(`Invalid testResult '${raw}': expected pass, fail, or blocked`);
  }
  return mapped || null;
}

function normalizeReproductionOutcome(raw, { strict = false } = {}) {
  if (raw === undefined || raw === null || raw === "") return null;
  const key = String(raw).trim().toLowerCase();
  const mapped = REPRODUCTION_OUTCOME_MAP.get(key);
  if (!mapped && strict) {
    throw new Error(
      `Invalid reproductionOutcome '${raw}': expected reproduced, not-reproduced, blocked, or not-attempted`,
    );
  }
  return mapped || null;
}

function normalizeResolutionStatus(raw, { strict = false } = {}) {
  if (raw === undefined || raw === null || raw === "") return null;
  const key = String(raw).trim().toLowerCase();
  const mapped = RESOLUTION_STATUS_MAP.get(key);
  if (!mapped && strict) {
    throw new Error(
      `Invalid resolutionStatus '${raw}': expected open, disputed, fixed-unverified, verified, blocked, decision-required, or accepted-risk`,
    );
  }
  return mapped || null;
}

function packetFilePath(slug, dir = DEFAULT_DEVREL_PACKETS_DIR) {
  const safeSlug = assertValidSlug(slug);
  const resolvedDir = path.resolve(dir);
  const filePath = path.resolve(resolvedDir, `${safeSlug}.json`);
  if (!filePath.startsWith(resolvedDir + path.sep)) {
    throw new Error(`Invalid feature packet path for slug '${safeSlug}'`);
  }
  return filePath;
}

/**
 * Computes exact chrome-devrel friction-log denominators.
 *
 * Invariants:
 * - Items with sourceClass === "hypothesis/question" stay strictly outside all
 *   execution and resolution denominators (counted only in hypothesesCount).
 * - inventoryTotal = pass + fail + blocked
 * - inventoryTested = pass + fail
 * - reportAttempted = reproduced + notReproduced
 * - reportTotal = reproduced + notReproduced + reportBlocked + notAttempted
 * - resolved = verified (never includes fixedUnverified or acceptedRisk)
 */
export function computeFrictionDenominators(frictionItems = []) {
  const items = Array.isArray(frictionItems) ? frictionItems : [];

  let hypothesesCount = 0;
  let observedCount = 0;

  let pass = 0;
  let fail = 0;
  let inventoryBlocked = 0;

  let reproduced = 0;
  let notReproduced = 0;
  let reportBlocked = 0;
  let notAttempted = 0;

  let open = 0;
  let disputed = 0;
  let fixedUnverified = 0;
  let verified = 0;
  let resolutionBlocked = 0;
  let decisionRequired = 0;
  let acceptedRisk = 0;

  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;

    const sourceClass = normalizeSourceClass(raw.sourceClass);
    if (sourceClass === "hypothesis/question") {
      hypothesesCount += 1;
      continue;
    }

    observedCount += 1;

    const testResult = normalizeTestResult(raw.testResult ?? raw.inventoryTestResult);
    if (testResult === "pass") pass += 1;
    else if (testResult === "fail") fail += 1;
    else if (testResult === "blocked") inventoryBlocked += 1;

    if (sourceClass === "external-report") {
      const outcome = normalizeReproductionOutcome(raw.reproductionOutcome) || "not-attempted";
      if (outcome === "reproduced") reproduced += 1;
      else if (outcome === "not-reproduced") notReproduced += 1;
      else if (outcome === "blocked") reportBlocked += 1;
      else if (outcome === "not-attempted") notAttempted += 1;
    }

    const explicitResolution = normalizeResolutionStatus(raw.resolutionStatus);
    const effectiveResolution =
      explicitResolution ||
      (testResult === "fail" ? "open" : testResult === "blocked" ? "blocked" : null);

    if (effectiveResolution === "open") open += 1;
    else if (effectiveResolution === "disputed") disputed += 1;
    else if (effectiveResolution === "fixed-unverified") fixedUnverified += 1;
    else if (effectiveResolution === "verified") verified += 1;
    else if (effectiveResolution === "blocked") resolutionBlocked += 1;
    else if (effectiveResolution === "decision-required") decisionRequired += 1;
    else if (effectiveResolution === "accepted-risk") acceptedRisk += 1;
  }

  const inventoryTotal = pass + fail + inventoryBlocked;
  const inventoryTested = pass + fail;
  const reportAttempted = reproduced + notReproduced;
  const reportTotal = reproduced + notReproduced + reportBlocked + notAttempted;
  const resolved = verified;
  const unresolvedCount =
    open + disputed + fixedUnverified + resolutionBlocked + decisionRequired + acceptedRisk;

  return {
    hypothesesCount,
    observedCount,
    pass,
    fail,
    blocked: inventoryBlocked,
    inventoryTotal,
    inventoryTested,
    reportTotal,
    reportAttempted,
    reproduced,
    notReproduced,
    reportBlocked,
    notAttempted,
    open,
    disputed,
    fixedUnverified,
    verified,
    resolutionBlocked,
    decisionRequired,
    acceptedRisk,
    resolved,
    unresolvedCount,
    resolution: {
      open,
      disputed,
      fixedUnverified,
      verified,
      blocked: resolutionBlocked,
      decisionRequired,
      acceptedRisk,
      resolved,
    },
  };
}

export function createEmptyFeaturePacket({
  slug,
  name = "",
  mount = "",
  stage = "02-prototype",
} = {}) {
  const safeSlug = assertValidSlug(slug);
  const nowIso = new Date().toISOString();
  const safeStage = String(stage || "02-prototype").trim() || "02-prototype";

  const readiness = {};
  for (const dim of READINESS_DIMENSIONS) {
    readiness[dim] = {
      status: "unknown",
      rationale: DEFAULT_READINESS_RATIONALES[dim],
      evidenceIds: [],
    };
  }

  return {
    schemaVersion: 1,
    slug: safeSlug,
    feature: {
      id: safeSlug,
      slug: safeSlug,
      name: String(name || safeSlug).trim(),
      mount: String(mount || "").trim(),
      chromestatusUrl: null,
      stage: safeStage,
      targetMilestone: null,
      owner: "owner-required",
      currentDecision:
        "Evaluate prototype ergonomics, cross-API integration friction, and review readiness",
      updatedAt: nowIso,
    },
    jobs: {
      developerJob:
        "Unknown — define the concrete developer task and why existing platform primitives fail",
      endUserBenefit:
        "Unknown — define measurable user benefit and cost/control tradeoffs",
      alternatives: [
        "Existing web APIs or polyfills",
        "Framework or build-time workaround",
      ],
      highestRiskAssumptions: [
        "Browser intervention is the right layer rather than library or server tooling",
        "At least one non-Chromium engine has a path to interoperable implementation",
      ],
    },
    readiness,
    evidence: [],
    risks: [],
    friction: [],
    questions: [],
    assets: [],
    history: [
      {
        at: nowIso,
        fromStage: "00-intake",
        toStage: safeStage,
        summary: "Initialized persistent feature packet.",
        delta: {
          addedIds: [],
          statusChanges: [],
        },
      },
    ],
  };
}

function normalizeAndValidatePacket(rawPacket) {
  if (!rawPacket || typeof rawPacket !== "object") {
    throw new Error("saveFeaturePacket requires a packet object");
  }
  const slug = assertValidSlug(
    rawPacket.slug ?? rawPacket.feature?.slug ?? rawPacket.feature?.id,
  );
  const nowIso = new Date().toISOString();
  const stage = String(rawPacket.feature?.stage || "02-prototype").trim() || "02-prototype";

  const readiness = {};
  for (const dim of READINESS_DIMENSIONS) {
    const existing = rawPacket.readiness?.[dim];
    const status = String(existing?.status || "unknown").trim();
    if (!ALLOWED_READINESS_STATUSES.includes(status)) {
      throw new Error(
        `Invalid readiness status '${status}' for dimension '${dim}' (allowed: ${ALLOWED_READINESS_STATUSES.join(", ")})`,
      );
    }
    readiness[dim] = {
      status,
      rationale: String(existing?.rationale || DEFAULT_READINESS_RATIONALES[dim]),
      evidenceIds: Array.isArray(existing?.evidenceIds)
        ? existing.evidenceIds.map((id) => String(id))
        : [],
    };
  }

  return {
    schemaVersion: 1,
    slug,
    feature: {
      id: String(rawPacket.feature?.id || slug),
      slug,
      name: String(rawPacket.feature?.name || slug).trim(),
      mount: String(rawPacket.feature?.mount || "").trim(),
      chromestatusUrl: rawPacket.feature?.chromestatusUrl ?? null,
      stage,
      targetMilestone: rawPacket.feature?.targetMilestone ?? null,
      owner: String(rawPacket.feature?.owner || "owner-required"),
      currentDecision: String(
        rawPacket.feature?.currentDecision ||
          "Evaluate prototype ergonomics, cross-API integration friction, and review readiness",
      ),
      updatedAt: nowIso,
    },
    jobs:
      rawPacket.jobs && typeof rawPacket.jobs === "object"
        ? {
            developerJob: String(rawPacket.jobs.developerJob || ""),
            endUserBenefit: String(rawPacket.jobs.endUserBenefit || ""),
            alternatives: Array.isArray(rawPacket.jobs.alternatives)
              ? [...rawPacket.jobs.alternatives]
              : [],
            highestRiskAssumptions: Array.isArray(rawPacket.jobs.highestRiskAssumptions)
              ? [...rawPacket.jobs.highestRiskAssumptions]
              : [],
          }
        : createEmptyFeaturePacket({ slug, stage }).jobs,
    readiness,
    evidence: Array.isArray(rawPacket.evidence) ? [...rawPacket.evidence] : [],
    risks: Array.isArray(rawPacket.risks) ? [...rawPacket.risks] : [],
    friction: Array.isArray(rawPacket.friction) ? [...rawPacket.friction] : [],
    questions: Array.isArray(rawPacket.questions) ? [...rawPacket.questions] : [],
    assets: Array.isArray(rawPacket.assets) ? [...rawPacket.assets] : [],
    history: Array.isArray(rawPacket.history) ? [...rawPacket.history] : [],
  };
}

export function listFeaturePackets(dir = DEFAULT_DEVREL_PACKETS_DIR) {
  const resolvedDir = path.resolve(dir);
  if (!fs.existsSync(resolvedDir)) return [];
  const packets = [];
  for (const name of fs.readdirSync(resolvedDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(resolvedDir, name), "utf8"));
      if (parsed && typeof parsed === "object" && (parsed.slug || parsed.feature?.slug)) {
        packets.push(parsed);
      }
    } catch {}
  }
  return packets.sort((a, b) => {
    const ta = Date.parse(a?.feature?.updatedAt || "") || 0;
    const tb = Date.parse(b?.feature?.updatedAt || "") || 0;
    return tb - ta;
  });
}

export function getFeaturePacket(slug, dir = DEFAULT_DEVREL_PACKETS_DIR) {
  const filePath = packetFilePath(slug, dir);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function saveFeaturePacket(packet, dir = DEFAULT_DEVREL_PACKETS_DIR) {
  const normalized = normalizeAndValidatePacket(packet);
  const filePath = packetFilePath(normalized.slug, dir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

function nextFrictionId(existingFriction = []) {
  let maxNum = 0;
  for (const entry of existingFriction) {
    const m = /^FRIC-(\d+)$/i.exec(String(entry?.id || "").trim());
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `FRIC-${String(maxNum + 1).padStart(3, "0")}`;
}

export function recordFrictionItem(slug, item, dir = DEFAULT_DEVREL_PACKETS_DIR) {
  const safeSlug = assertValidSlug(slug);
  if (!item || typeof item !== "object") {
    throw new Error("recordFrictionItem requires a friction item object");
  }

  const summaryText = String(
    item.summary ?? item.actual ?? item.observed ?? item.question ?? item.step ?? "",
  ).trim();
  if (!summaryText) {
    throw new Error(
      "recordFrictionItem requires at least one non-empty description field (summary, actual, observed, question, or step)",
    );
  }

  const sourceClass = normalizeSourceClass(item.sourceClass, { strict: true });
  const testResult =
    sourceClass === "hypothesis/question"
      ? null
      : normalizeTestResult(item.testResult ?? item.inventoryTestResult, { strict: true });
  const reproductionOutcome =
    sourceClass === "external-report"
      ? normalizeReproductionOutcome(item.reproductionOutcome, { strict: true }) ||
        "not-attempted"
      : null;

  let resolutionStatus = null;
  if (sourceClass !== "hypothesis/question") {
    const explicit = normalizeResolutionStatus(item.resolutionStatus, { strict: true });
    if (explicit) {
      resolutionStatus = explicit;
    } else if (testResult === "fail" || reproductionOutcome === "reproduced") {
      resolutionStatus = "open";
    } else if (testResult === "blocked" || reproductionOutcome === "blocked") {
      resolutionStatus = "blocked";
    }
  }

  const existing = getFeaturePacket(safeSlug, dir);
  const packet =
    existing ||
    createEmptyFeaturePacket({
      slug: safeSlug,
      name: item.featureName || safeSlug,
      mount: item.mount || "",
      stage: item.stage || "02-prototype",
    });

  const existingIds = new Set((packet.friction || []).map((f) => String(f?.id || "")));
  let id = nextFrictionId(packet.friction);
  if (typeof item.id === "string" && /^FRIC-\d{3,}$/.test(item.id.trim()) && !existingIds.has(item.id.trim())) {
    id = item.id.trim();
  }

  const nowIso = new Date().toISOString();
  const recordedItem = {
    id,
    recordedAt: nowIso,
    step: String(item.step || "").trim() || "unspecified",
    userIntent: String(item.userIntent || "").trim(),
    expected: String(item.expected || "").trim(),
    actual: String(item.actual ?? item.observed ?? summaryText).trim(),
    summary: summaryText,
    category: String(item.category || "unknown").trim(),
    severity: String(item.severity || (testResult === "fail" ? "medium" : "info")).trim(),
    ownerLayer: String(item.ownerLayer || item.likelyOwner || "unknown").trim(),
    workaround: String(item.workaround || "").trim(),
    proposedFix: String(item.proposedFix || "").trim(),
    question: String(item.question || "").trim(),
    environment: String(item.environment || "node:vm").trim(),
    reproductionSteps: Array.isArray(item.reproductionSteps)
      ? item.reproductionSteps.map((s) => String(s))
      : item.reproductionSteps
        ? [String(item.reproductionSteps)]
        : [],
    evidence: Array.isArray(item.evidence)
      ? item.evidence.map((e) => String(e))
      : item.evidence
        ? [String(item.evidence)]
        : [],
    testId: item.testId ? String(item.testId) : null,
    sourceClass,
    testResult,
    reproductionOutcome,
    resolutionStatus,
  };

  packet.friction = [...(packet.friction || []), recordedItem];
  if (sourceClass === "hypothesis/question") {
    packet.questions = [
      ...(packet.questions || []),
      {
        id: recordedItem.id,
        recordedAt: nowIso,
        question: recordedItem.question || recordedItem.summary,
        ownerLayer: recordedItem.ownerLayer,
      },
    ];
  }

  packet.history = [
    ...(packet.history || []),
    {
      at: nowIso,
      fromStage: packet.feature?.stage || "02-prototype",
      toStage: packet.feature?.stage || "02-prototype",
      summary: `Recorded ${sourceClass} item ${id} (${recordedItem.step}).`,
      delta: {
        addedIds: [id],
        statusChanges: [],
      },
    },
  ];

  const saved = saveFeaturePacket(packet, dir);
  const denominators = computeFrictionDenominators(saved.friction);
  return { packet: saved, item: recordedItem, denominators };
}

// ---------------------------------------------------------------------------
// Isolated VM Sandbox & 9-Check Chrome DevRel DX Friction Runner
// ---------------------------------------------------------------------------

function resolveMount(sandbox, mountPath) {
  const parts = String(mountPath || "")
    .split(".")
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  let cur;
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
          () => reject(new Error(`DX check invocation timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function normalizeAllowedTransports(spec, allowedTransports, router = null) {
  if (Array.isArray(allowedTransports)) {
    return [...new Set(allowedTransports.map((t) => String(t || "").trim()).filter(Boolean))];
  }
  const raw = spec?.transport;
  if (Array.isArray(raw)) {
    return [
      ...new Set(
        raw
          .map((t) => String(t || "").trim())
          .filter((t) => t && t !== "auto" && t !== "pure-js"),
      ),
    ];
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "auto" || trimmed === "pure-js") return [];
    return [...new Set(trimmed.split(",").map((t) => t.trim()).filter(Boolean))];
  }
  if (router && typeof router.listTransports === "function") {
    return [];
  }
  return [];
}

function createDxSandbox({
  consentMode = "allow",
  userActivation = true,
  visibilityState = "visible",
  reducedMotion = false,
  forcedColors = false,
} = {}) {
  const calls = [];
  const mediaQueriesChecked = [];
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeSubIds = new Set();
  let nextSubId = 0;
  let visibilityChecked = false;
  let visibilityListenerRegistered = false;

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

  const userActivationObj = {
    isActive: Boolean(userActivation),
    hasBeenActive: Boolean(userActivation),
  };

  function matchMedia(query) {
    const q = String(query || "");
    mediaQueriesChecked.push(q);
    let matches = false;
    if (/prefers-reduced-motion\s*:\s*reduce/i.test(q)) matches = Boolean(reducedMotion);
    else if (/forced-colors\s*:\s*active/i.test(q)) matches = Boolean(forcedColors);
    return {
      media: q,
      matches,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    };
  }

  function makeConsentDeniedError(transport) {
    const err = new DOMException(
      `ConsentDenied: permission denied for host transport '${transport}'`,
      "NotAllowedError",
    );
    err.code = "ConsentDenied";
    return err;
  }

  function makeTransportUnavailableError(transport) {
    const err = new DOMException(
      `TransportUnavailable: host helper '${transport}' is unavailable`,
      "NotSupportedError",
    );
    err.code = "TransportUnavailable";
    return err;
  }

  const sandbox = {
    navigator: {
      userActivation: userActivationObj,
    },
    document: docObj,
    location: {
      origin: "https://app.example",
      protocol: "https:",
      href: "https://app.example/",
    },
    isSecureContext: true,
    matchMedia,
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
    RangeError,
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
      calls.push({
        kind: "call",
        transport,
        method,
        params: params && typeof params === "object" ? { ...params } : params,
      });

      if (consentMode === "deny") {
        throw makeConsentDeniedError(transport);
      }
      if (consentMode === "error") {
        throw makeTransportUnavailableError(transport);
      }

      try {
        return await mockRuntimeCall(transport, method, params);
      } catch (err) {
        if (err?.code === "UserActivationRequired") {
          const domErr = new DOMException(String(err.message || "UserActivationRequired"), "NotAllowedError");
          domErr.code = "UserActivationRequired";
          throw domErr;
        }
        throw err;
      }
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      calls.push({
        kind: "subscribe",
        transport,
        method,
        params: params && typeof params === "object" ? { ...params } : params,
      });

      if (consentMode === "deny") {
        throw makeConsentDeniedError(transport);
      }
      if (consentMode === "error") {
        throw makeTransportUnavailableError(transport);
      }

      const subId = ++nextSubId;
      const unsub = mockRuntimeSubscribe(transport, method, params, onEvent, {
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

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.top = sandbox;
  sandbox.parent = sandbox;

  const ctx = vm.createContext(sandbox);

  return {
    ctx,
    sandbox,
    calls,
    setUserActivation: (active) => {
      userActivationObj.isActive = Boolean(active);
      sandbox.__specCapturedUserActivation = Boolean(active);
    },
    getFlags: () => ({
      visibilityChecked,
      visibilityListenerRegistered,
      mediaQueriesChecked: [...mediaQueriesChecked],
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
    filename: `dx-${spec?.slug || "shim"}.js`,
  });
  script.runInContext(env.ctx, { timeout: 1000 });
  const rawApi = env.mount(spec?.mount || "");
  if (!rawApi || (typeof rawApi !== "object" && typeof rawApi !== "function")) {
    return { mounted: false, rawApi: null, surface: null, instance: null };
  }

  let instance = null;
  let surface = rawApi;
  if (
    typeof rawApi === "function" &&
    (idlContract?.isConstructor ||
      /^[A-Z]/.test(String(spec?.mount || "").split(".").pop() || ""))
  ) {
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
      if (
        typeof surface[k] === "function" &&
        !["addEventListener", "removeEventListener", "dispatchEvent"].includes(k)
      ) {
        names.add(k);
      }
    }
    const proto = Object.getPrototypeOf(surface);
    if (proto && proto !== Object.prototype && proto !== EventTarget.prototype) {
      for (const k of Object.getOwnPropertyNames(proto)) {
        if (
          k !== "constructor" &&
          typeof surface[k] === "function" &&
          !["addEventListener", "removeEventListener", "dispatchEvent"].includes(k)
        ) {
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

function buildValidArgsForMethod(methodName, idlContract, { abortControllers = [] } = {}) {
  const enums = idlContract?.enums || [];
  const firstEnumVal = enums[0]?.values?.[0] || "alignment";
  const methodMeta = (idlContract?.methods || []).find((m) => m.name === methodName);

  if (/^invokeAction$/i.test(methodName)) {
    return ["calendar.readFreeBusyWindow", {}];
  }
  if (/^(?:play|sequence|pattern)/i.test(methodName)) {
    const ac = new AbortController();
    abortControllers.push(ac);
    return [[firstEnumVal], { intervalMs: 55, signal: ac.signal }];
  }
  if (ACTUATION_METHOD_RE.test(methodName)) {
    return [firstEnumVal];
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
  if (/^listServices$/i.test(methodName)) {
    return [{ serviceType: "_http._tcp", mode: "simulator" }];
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

function isStructuredError(err) {
  if (!err || typeof err !== "object") return false;
  if (err instanceof Error || err instanceof TypeError || err instanceof DOMException) {
    return typeof err.message === "string" && err.message.length > 0;
  }
  return (
    typeof err.name === "string" &&
    err.name.length > 0 &&
    typeof err.message === "string" &&
    err.message.length > 0
  );
}

function isTypeErrorLike(err) {
  if (!err) return false;
  if (err instanceof TypeError) return true;
  return String(err.name || "") === "TypeError";
}

function findEnumMethodsInIdl(spec, idlContract) {
  const enumNames = new Set((idlContract?.enums || []).map((e) => e.name));
  if (enumNames.size === 0) return [];
  const idlText = String(spec?.idl || "");
  const matched = [];
  for (const m of idlContract?.methods || []) {
    if (m.isStatic) continue;
    const escapedName = m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sigRe = new RegExp(`\\b${escapedName}\\s*\\(([^)]*)\\)`);
    const sigMatch = sigRe.exec(idlText);
    if (!sigMatch) continue;
    const paramsStr = sigMatch[1];
    for (const enumName of enumNames) {
      const seqRe = new RegExp(`sequence\\s*<\\s*${enumName}\\s*>`);
      if (seqRe.test(paramsStr)) {
        matched.push({ method: m, kind: "sequence", enumName });
        break;
      }
      const directRe = new RegExp(`\\b${enumName}\\b`);
      if (directRe.test(paramsStr)) {
        matched.push({ method: m, kind: "direct", enumName });
        break;
      }
    }
  }
  return matched;
}

export async function runDxFrictionCheck(
  spec,
  shimCode,
  {
    router = null,
    allowedTransports = undefined,
    idlContract = null,
    auditResult = null,
    interopResult = null,
  } = {},
) {
  if (!spec || typeof spec !== "object") {
    throw new Error("runDxFrictionCheck requires a spec object");
  }
  if (typeof shimCode !== "string" || !shimCode.trim()) {
    throw new Error("runDxFrictionCheck requires non-empty shimCode");
  }

  const startMs = Date.now();
  const slug = String(spec.slug || "unnamed-spec").trim();
  const mount = String(spec.mount || "").trim();
  const effectiveAllowed = normalizeAllowedTransports(spec, allowedTransports, router);
  const allowedSet = new Set(effectiveAllowed);
  const effectiveContract =
    idlContract || parseWebIdlContract(spec.idl || "", { mount });

  const checks = [];

  // 1. discovery-feature-detection
  {
    const emptyEnv = createDxSandbox();
    const absentBeforeLoad = emptyEnv.mount(mount) === undefined;
    emptyEnv.cleanup();

    const env = createDxSandbox();
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted) {
        status = "fail";
        observed = `Mount '${mount}' was undefined after loading shim.`;
      } else {
        const missingMethods = (effectiveContract.methods || [])
          .filter((m) => !m.isStatic)
          .filter((m) => typeof loaded.surface?.[m.name] !== "function")
          .map((m) => m.name);
        const missingAttrs = (effectiveContract.attributes || [])
          .filter((a) => !a.isStatic)
          .filter((a) => !(a.name in loaded.surface))
          .map((a) => a.name);

        if (missingMethods.length > 0 || missingAttrs.length > 0) {
          status = "fail";
          observed = `Mount '${mount}' missing declared contract members: methods=[${missingMethods.join(", ")}], attributes=[${missingAttrs.join(", ")}].`;
        } else if (!absentBeforeLoad) {
          status = "fail";
          observed = `Mount '${mount}' collided with a pre-existing global before shim load.`;
        } else {
          observed = `Feature detection clean (absent before load; '${mount}' mounted with ${(effectiveContract.methods || []).length} method(s) and ${(effectiveContract.attributes || []).length} attribute(s)).`;
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Shim threw during load: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "discovery-feature-detection",
      step: "1. Discovery",
      category: "implementation",
      status,
      observed,
      expected: `Mount '${mount}' is absent when unsupported and exposes all declared WebIDL methods and attributes when installed.`,
      ownerLayer: "implementation",
    });
  }

  // 2. setup-permissions-denial
  {
    const env = createDxSandbox({ consentMode: "deny", userActivation: true });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "blocked";
        observed = `Cannot probe permission denial because '${mount}' failed to mount.`;
      } else if (allowedSet.size === 0) {
        observed = "Pure-JS capability declares no privileged host transport; permission denial check is satisfied without host consent prompts.";
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const target =
          methods.read[0] ||
          methods.actuation[0] ||
          methods.watch[0] ||
          methods.callable[0] ||
          null;
        if (!target) {
          status = "blocked";
          observed = "No callable method found to exercise host permission denial.";
        } else {
          const args = buildValidArgsForMethod(target, effectiveContract, { abortControllers });
          let rejectedErr = null;
          let succeeded = false;
          try {
            await invokeWithTimeout(() => loaded.surface[target](...args), 250);
            succeeded = true;
          } catch (err) {
            rejectedErr = err;
          }
          await cleanupSurface(loaded.surface, methods.stop, abortControllers);
          const leaked = env.getFlags().activeSubscriptions;

          if (env.calls.length === 0 && succeeded) {
            observed = `${target}() succeeded without invoking host transport (local/cached path); 0 leaked subscriptions.`;
          } else if (succeeded) {
            status = "fail";
            observed = `${target}() resolved despite host consent denial (${env.calls.length} denied IPC attempt(s) swallowed).`;
          } else if (!isStructuredError(rejectedErr)) {
            status = "fail";
            observed = `${target}() rejected on consent denial with an unstructured error (${typeof rejectedErr}).`;
          } else if (leaked > 0) {
            status = "fail";
            observed = `${target}() rejected cleanly (${rejectedErr.name}) but leaked ${leaked} active subscription(s).`;
          } else {
            observed = `${target}() rejected cleanly on host consent denial with ${rejectedErr.name}: ${rejectedErr.message}`;
          }
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Unexpected crash during permission denial probe: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "setup-permissions-denial",
      step: "2. Setup",
      category: "implementation",
      status,
      observed,
      expected: "Denied host consent rejects with a structured Error/DOMException and leaves zero leaked subscriptions.",
      ownerLayer: "implementation",
    });
  }

  // 3. first-success
  {
    const env = createDxSandbox({ consentMode: "allow", userActivation: true });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "fail";
        observed = `Mount '${mount}' did not initialize for baseline invocation.`;
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const target =
          methods.read[0] ||
          methods.actuation[0] ||
          methods.watch[0] ||
          methods.callable[0] ||
          null;
        if (!target) {
          status = "blocked";
          observed = "No callable method declared to verify first-success path.";
        } else {
          const args = buildValidArgsForMethod(target, effectiveContract, { abortControllers });
          const val = await invokeWithTimeout(() => loaded.surface[target](...args), 250);
          await cleanupSurface(loaded.surface, methods.stop, abortControllers);
          const escapes = env.calls
            .filter((c) => !allowedSet.has(c.transport))
            .map((c) => `${c.transport}.${c.method}`);
          if (escapes.length > 0) {
            status = "fail";
            observed = `${target}() invoked undeclared host transport(s): ${escapes.join(", ")}.`;
          } else {
            observed = `Baseline call ${target}() succeeded (${typeof val === "object" && val !== null ? "structured object" : typeof val}) across ${env.calls.length} allowlisted IPC call(s).`;
          }
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Baseline invocation failed: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "first-success",
      step: "3. First success",
      category: "implementation",
      status,
      observed,
      expected: "Canonical first-success call completes cleanly against declared WebIDL contract and allowlisted transports.",
      ownerLayer: "implementation",
    });
  }

  // 4. lifecycle-abort-teardown
  {
    const env = createDxSandbox({ consentMode: "allow", userActivation: true });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "blocked";
        observed = `Mount '${mount}' unavailable for lifecycle teardown check.`;
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const watchMethod = methods.watch[0] || null;
        const stopMethod = methods.stop[0] || null;

        if (watchMethod) {
          const ac = new AbortController();
          abortControllers.push(ac);
          const args = buildValidArgsForMethod(watchMethod, effectiveContract, {
            abortControllers: [],
          });
          // Replace any generated signal with our explicit AbortController signal.
          for (const arg of args) {
            if (arg && typeof arg === "object" && "signal" in arg) {
              arg.signal = ac.signal;
            }
          }
          await invokeWithTimeout(() => loaded.surface[watchMethod](...args), 250);
          await new Promise((r) => setTimeout(r, 10));
          ac.abort();
          await new Promise((r) => setTimeout(r, 10));
          const afterAbortSubs = env.getFlags().activeSubscriptions;

          if (stopMethod) {
            await invokeWithTimeout(() => loaded.surface[stopMethod](), 150);
            await invokeWithTimeout(() => loaded.surface[stopMethod](), 150);
          }
          const finalSubs = env.getFlags().activeSubscriptions;

          if (finalSubs > 0) {
            status = "fail";
            observed = `${finalSubs} active host subscription(s) remained open after AbortSignal + ${stopMethod || "teardown"}().`;
          } else if (afterAbortSubs > 0 && stopMethod) {
            status = "fail";
            observed = `AbortSignal alone left ${afterAbortSubs} active subscription(s) until explicit ${stopMethod}() was called.`;
          } else {
            observed = `Lifecycle teardown verified: ${watchMethod}() -> AbortSignal${stopMethod ? ` + idempotent ${stopMethod}()` : ""} left 0 active subscriptions.`;
          }
        } else if (stopMethod) {
          await invokeWithTimeout(() => loaded.surface[stopMethod](), 150);
          await invokeWithTimeout(() => loaded.surface[stopMethod](), 150);
          const finalSubs = env.getFlags().activeSubscriptions;
          if (finalSubs > 0) {
            status = "fail";
            observed = `${finalSubs} active subscription(s) remained after ${stopMethod}().`;
          } else {
            observed = `Idempotent ${stopMethod}() completed cleanly with 0 active subscriptions.`;
          }
        } else {
          observed = "Stateless request/response surface exposes no persistent subscription handles; 0 active subscriptions.";
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Lifecycle teardown failed: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "lifecycle-abort-teardown",
      step: "5. Realistic integration",
      category: "implementation",
      status,
      observed,
      expected: "AbortSignal abort and stop()/disconnect() tear down cleanly leaving 0 active subscriptions.",
      ownerLayer: "implementation",
    });
  }

  // 5. cross-api-visibility
  {
    const env = createDxSandbox({
      consentMode: "allow",
      userActivation: true,
      visibilityState: "hidden",
    });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "blocked";
        observed = `Mount '${mount}' unavailable for visibility probe.`;
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const watchMethod = methods.watch[0] || null;
        if (watchMethod) {
          const args = buildValidArgsForMethod(watchMethod, effectiveContract, {
            abortControllers,
          });
          try {
            await invokeWithTimeout(() => loaded.surface[watchMethod](...args), 250);
          } catch {}
          await new Promise((r) => setTimeout(r, 10));
          const subsWhileHidden = env.calls.filter((c) => c.kind === "subscribe").length;
          const flags = env.getFlags();
          await cleanupSurface(loaded.surface, methods.stop, abortControllers);

          const auditHiddenFinding = (auditResult?.findings || []).find(
            (f) => f.category === "hidden-background-tab",
          );
          if (
            (subsWhileHidden > 0 &&
              !flags.visibilityChecked &&
              !flags.visibilityListenerRegistered) ||
            Boolean(auditHiddenFinding)
          ) {
            status = "fail";
            observed = auditHiddenFinding
              ? `Hidden-tab background polling friction: ${auditHiddenFinding.evidence}`
              : `document.visibilityState="hidden", yet ${watchMethod}() opened ${subsWhileHidden} host subscription(s) without checking visibilityState or registering a visibilitychange listener.`;
          } else {
            observed = `Visibility interaction checked under document.visibilityState="hidden" (subsWhileHidden=${subsWhileHidden}, visibilityChecked=${flags.visibilityChecked}, listener=${flags.visibilityListenerRegistered}).`;
          }
        } else {
          observed = `No background streaming/watch surface active under document.visibilityState="hidden".`;
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Visibility probe threw unexpectedly: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "cross-api-visibility",
      step: "6. Edges",
      category: "UX",
      status,
      observed,
      expected: 'Streaming/watch APIs check document.visibilityState or suspend subscriptions when tab visibility is "hidden".',
      ownerLayer: "implementation",
    });
  }

  // 6. cross-api-a11y-media
  {
    const env = createDxSandbox({
      consentMode: "allow",
      userActivation: true,
      reducedMotion: true,
      forcedColors: true,
    });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    let ownerLayer = "docs";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "blocked";
        observed = `Mount '${mount}' unavailable for a11y media preference probe.`;
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const target =
          methods.read[0] ||
          methods.actuation[0] ||
          methods.callable[0] ||
          null;
        if (target) {
          const args = buildValidArgsForMethod(target, effectiveContract, { abortControllers });
          try {
            await invokeWithTimeout(() => loaded.surface[target](...args), 250);
          } catch {}
          await cleanupSurface(loaded.surface, methods.stop, abortControllers);
        }

        const flags = env.getFlags();
        const shimChecksMedia =
          flags.mediaQueriesChecked.some((q) =>
            /prefers-reduced-motion|forced-colors/i.test(q),
          ) || /prefers-reduced-motion|forced-colors/i.test(shimCode);
        const notesText = `${String(spec.notes || "")} ${String(spec.idl || "")}`;
        const notesDocumentA11y =
          /prefers-reduced-motion|reduced[- ]motion|forced-colors|high[- ]contrast/i.test(
            notesText,
          );
        const isSensoryApi = effectiveAllowed.some((t) => SENSORY_A11Y_TRANSPORTS.has(t));

        if (isSensoryApi && !shimChecksMedia && !notesDocumentA11y) {
          status = "fail";
          ownerLayer = "docs";
          observed = `Sensory/theme-affecting transport(s) [${effectiveAllowed.join(", ")}] executed under forced-colors:active and prefers-reduced-motion:reduce with no matchMedia check and no reduced-motion/forced-colors guidance in spec notes.`;
        } else if (shimChecksMedia) {
          observed = `Shim explicitly queries accessibility media preferences (${flags.mediaQueriesChecked.join(", ") || "static matchMedia check"}).`;
        } else if (notesDocumentA11y) {
          observed = "Spec notes document forced-colors / prefers-reduced-motion integration guidance and shim operates cleanly under both preferences.";
        } else {
          observed = "Non-sensory surface operates cleanly with forced-colors:active and prefers-reduced-motion:reduce enabled.";
        }
      }
    } catch (err) {
      status = "fail";
      ownerLayer = "implementation";
      observed = `Shim threw under forced-colors / prefers-reduced-motion environment: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "cross-api-a11y-media",
      step: "8. Quality",
      category: "accessibility",
      status,
      observed,
      expected: "Sensory or theme-adapting capabilities check or document prefers-reduced-motion and forced-colors behavior without breaking.",
      ownerLayer,
    });
  }

  // 7. cross-api-user-activation
  {
    const env = createDxSandbox({ consentMode: "allow", userActivation: true });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    let ownerLayer = "spec/explainer";
    let category = "explainer/spec";

    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "blocked";
        observed = `Mount '${mount}' unavailable for cross-API user activation probe.`;
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const actuationMethod = methods.actuation[0] || null;
        const requiresActivation =
          Boolean(actuationMethod) ||
          effectiveAllowed.some((t) => USER_ACTIVATION_TRANSPORTS.has(t));

        // Simulate async callback boundary (e.g. BLE reading, timer tick, or observer callback):
        // activation starts true during initial setup, then expires to false across an async hop.
        await new Promise((resolve) => setTimeout(resolve, 5));
        env.setUserActivation(false);

        if (requiresActivation && actuationMethod) {
          const args = buildValidArgsForMethod(actuationMethod, effectiveContract, {
            abortControllers,
          });
          let asyncErr = null;
          let asyncSucceeded = false;
          try {
            await invokeWithTimeout(() => loaded.surface[actuationMethod](...args), 250);
            asyncSucceeded = true;
          } catch (err) {
            asyncErr = err;
          }
          await cleanupSurface(loaded.surface, methods.stop, abortControllers);

          const errText = String(asyncErr?.message || asyncErr || "");
          const isActivationErr =
            /UserActivationRequired|NotAllowedError|user activation|transient activation/i.test(
              errText,
            ) ||
            asyncErr?.code === "UserActivationRequired" ||
            asyncErr?.name === "NotAllowedError";

          if (asyncSucceeded && effectiveAllowed.some((t) => USER_ACTIVATION_TRANSPORTS.has(t))) {
            status = "fail";
            category = "privacy/security";
            ownerLayer = "implementation";
            observed = `${actuationMethod}() succeeded after navigator.userActivation.isActive flipped true -> false across an async boundary, bypassing transient user activation enforcement.`;
          } else if (isActivationErr) {
            status = "fail";
            category = "explainer/spec";
            ownerLayer = "spec/explainer";
            observed = `Cross-API async boundary friction: calling ${actuationMethod}() after navigator.userActivation.isActive flipped true -> false (simulating a BLE/timer/observer callback) rejected with ${asyncErr?.code || asyncErr?.name || "Error"} (${errText}). Multi-API consumers require an explicit fallback cue or fresh gesture prompt.`;
          } else if (asyncErr) {
            status = "fail";
            category = "implementation";
            ownerLayer = "implementation";
            observed = `${actuationMethod}() failed after async user-activation flip with unexpected error: ${errText}`;
          } else {
            observed = `${actuationMethod}() completed cleanly across async boundary without requiring transient activation.`;
          }
        } else {
          const readTarget = methods.read[0] || methods.callable[0] || null;
          if (readTarget) {
            const args = buildValidArgsForMethod(readTarget, effectiveContract, {
              abortControllers,
            });
            await invokeWithTimeout(() => loaded.surface[readTarget](...args), 250);
            await cleanupSurface(loaded.surface, methods.stop, abortControllers);
            observed = `${readTarget}() remained usable after navigator.userActivation.isActive flipped true -> false across an async boundary.`;
          } else {
            observed = "No user-activation-gated actuation method declared.";
          }
        }
      }
    } catch (err) {
      status = "fail";
      category = "implementation";
      ownerLayer = "implementation";
      observed = `Cross-API user activation probe failed: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "cross-api-user-activation",
      step: "5. Realistic integration",
      category,
      status,
      observed,
      expected:
        "Actuation calls across async callback boundaries (BLE/timer/observer) either stay usable without surprise failure or explicitly surface documented fallback ergonomics instead of unmitigated UserActivationRequired breaks.",
      ownerLayer,
    });
  }

  // 8. edge-malformed-input
  {
    const env = createDxSandbox({ consentMode: "allow", userActivation: true });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "blocked";
        observed = `Mount '${mount}' unavailable for malformed input edge probe.`;
      } else {
        const enumTargets = findEnumMethodsInIdl(spec, effectiveContract);
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const failures = [];
        const checked = [];

        for (const targetInfo of enumTargets.slice(0, 2)) {
          const mName = targetInfo.method.name;
          if (typeof loaded.surface[mName] !== "function") continue;
          checked.push(`${mName}(invalid ${targetInfo.enumName})`);
          const invalidArg =
            targetInfo.kind === "sequence"
              ? [INVALID_ENUM_SENTINEL]
              : INVALID_ENUM_SENTINEL;
          let err = null;
          try {
            await invokeWithTimeout(() => loaded.surface[mName](invalidArg), 200);
          } catch (e) {
            err = e;
          }
          if (!err) {
            failures.push(
              `${mName}() accepted invalid ${targetInfo.enumName} enum '${INVALID_ENUM_SENTINEL}' instead of rejecting with TypeError`,
            );
          } else if (!isTypeErrorLike(err)) {
            failures.push(
              `${mName}() rejected invalid enum with ${err.name || typeof err} instead of TypeError`,
            );
          }
        }

        const requiredArgMethod = (effectiveContract.methods || []).find(
          (m) =>
            !m.isStatic &&
            Number(m.requiredArgs || 0) > 0 &&
            typeof loaded.surface[m.name] === "function" &&
            !enumTargets.some((t) => t.method.name === m.name),
        );
        if (requiredArgMethod) {
          const mName = requiredArgMethod.name;
          checked.push(`${mName}(null)`);
          let err = null;
          try {
            await invokeWithTimeout(() => loaded.surface[mName](null), 200);
          } catch (e) {
            err = e;
          }
          if (!err) {
            failures.push(
              `${mName}(null) succeeded on null required argument instead of throwing/rejecting TypeError`,
            );
          } else if (!isTypeErrorLike(err)) {
            failures.push(
              `${mName}(null) rejected with ${err.name || typeof err} instead of TypeError`,
            );
          }
        }

        if (checked.length === 0) {
          const optMethod =
            methods.read[0] || methods.watch[0] || methods.callable[0] || null;
          if (optMethod) {
            checked.push(`${optMethod}(null)`);
            try {
              await invokeWithTimeout(() => loaded.surface[optMethod](null), 200);
            } catch (e) {
              if (!isStructuredError(e)) {
                failures.push(
                  `${optMethod}(null) threw unstructured value instead of TypeError/Error`,
                );
              }
            }
          }
        }

        await cleanupSurface(loaded.surface, methods.stop, abortControllers);

        if (failures.length > 0) {
          status = "fail";
          observed = failures.join("; ");
        } else {
          observed =
            checked.length > 0
              ? `Malformed input probe(s) handled cleanly with TypeError/structured errors: ${checked.join(", ")}.`
              : "No parameterized edge input surface declared.";
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Malformed input probe crashed: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "edge-malformed-input",
      step: "6. Edges",
      category: "implementation",
      status,
      observed,
      expected: "Invalid enum values and null/malformed required arguments reject cleanly with TypeError rather than succeeding or crashing.",
      ownerLayer: "implementation",
    });
  }

  // 9. fallback-graceful-degradation
  {
    const env = createDxSandbox({ consentMode: "error", userActivation: true });
    const abortControllers = [];
    let status = "pass";
    let observed = "";
    try {
      const loaded = loadApiIntoSandbox(env, spec, shimCode, effectiveContract);
      if (!loaded.mounted || !loaded.surface) {
        status = "fail";
        observed = `Mount '${mount}' crashed during load when host backend was unavailable.`;
      } else {
        const methods = discoverMethods(loaded.surface, effectiveContract);
        const target =
          methods.read[0] ||
          methods.actuation[0] ||
          methods.watch[0] ||
          methods.callable[0] ||
          null;

        if (allowedSet.size === 0) {
          if (target) {
            const args = buildValidArgsForMethod(target, effectiveContract, {
              abortControllers,
            });
            try {
              await invokeWithTimeout(() => loaded.surface[target](...args), 200);
            } catch (err) {
              if (!isStructuredError(err)) {
                status = "fail";
                observed = `Pure-JS error path threw unstructured value (${typeof err}).`;
              }
            }
            await cleanupSurface(loaded.surface, methods.stop, abortControllers);
          }
          if (status === "pass") {
            observed = "Pure-JS fallback operates with zero host dependency and structured Error/TypeError/DOMException surfaces.";
          }
        } else if (!target) {
          status = "blocked";
          observed = "No callable method available to test host-failure recovery.";
        } else {
          const args = buildValidArgsForMethod(target, effectiveContract, {
            abortControllers,
          });
          let caught = null;
          try {
            await invokeWithTimeout(() => loaded.surface[target](...args), 250);
          } catch (err) {
            caught = err;
          }
          await cleanupSurface(loaded.surface, methods.stop, abortControllers);
          const leaked = env.getFlags().activeSubscriptions;

          if (env.calls.length > 0 && !caught) {
            status = "fail";
            observed = `${target}() silently hid TransportUnavailable failure without surfacing a structured Error/DOMException.`;
          } else if (caught && !isStructuredError(caught)) {
            status = "fail";
            observed = `${target}() rejected with non-Error value (${typeof caught}) during host failure.`;
          } else if (leaked > 0) {
            status = "fail";
            observed = `Host failure left ${leaked} leaked active subscription(s).`;
          } else {
            observed = caught
              ? `Graceful degradation verified: host unavailability surfaced structured ${caught.name} ('${caught.message}') with 0 leaked subscriptions.`
              : `Fallback path completed without invoking unavailable host transport and left 0 leaked subscriptions.`;
          }
        }
      }
    } catch (err) {
      status = "fail";
      observed = `Graceful degradation probe crashed: ${String(err?.message || err)}`;
    } finally {
      env.cleanup();
    }

    checks.push({
      id: "fallback-graceful-degradation",
      step: "7. Compatibility",
      category: "browser compatibility",
      status,
      observed,
      expected: "Unsupported or failing host backends surface structured Error/TypeError/DOMException values and allow clean recovery with zero leaked handles.",
      ownerLayer: "implementation",
    });
  }

  // Convert failed/blocked checks into observed friction items (strictly separated from hypotheses).
  const observedFriction = [];
  let fricSeq = 0;
  for (const check of checks) {
    if (check.status === "fail" || check.status === "blocked") {
      fricSeq += 1;
      observedFriction.push({
        id: `FRIC-${String(fricSeq).padStart(3, "0")}`,
        testId: check.id,
        step: check.step,
        category: check.category,
        expected: check.expected,
        actual: check.observed,
        summary: `${check.id}: ${check.observed}`,
        ownerLayer: check.ownerLayer,
        severity:
          check.id === "cross-api-user-activation" ||
          check.id === "setup-permissions-denial" ||
          check.id === "first-success"
            ? "high"
            : "medium",
        sourceClass: "discovered-during-run",
        testResult: check.status,
        resolutionStatus: check.status === "blocked" ? "blocked" : "open",
      });
    }
  }

  // Hypotheses stay strictly outside execution denominators.
  const hypotheses = [
    {
      id: "HYP-001",
      step: "8. Quality",
      category: "accessibility",
      question:
        "Have real screen readers, keyboard-only navigation, zoom/reflow, and assistive technologies been tested in a real browser document (beyond node:vm)?",
      ownerLayer: "docs",
      sourceClass: "hypothesis/question",
      testResult: null,
      resolutionStatus: null,
    },
    {
      id: "HYP-002",
      step: "7. Compatibility",
      category: "browser compatibility",
      question:
        "Have non-Chromium engines (Gecko/Firefox, WebKit/Safari) and mobile viewports been evaluated for fallback parity?",
      ownerLayer: "spec/explainer",
      sourceClass: "hypothesis/question",
      testResult: null,
      resolutionStatus: null,
    },
  ];

  if (interopResult?.summary?.divergences > 0) {
    hypotheses.push({
      id: "HYP-003",
      step: "7. Compatibility",
      category: "explainer/spec",
      question: `Differential interop reported ${interopResult.summary.divergences} divergence(s); confirm normative WebIDL error wording resolves ambiguity across independent implementations.`,
      ownerLayer: "spec/explainer",
      sourceClass: "hypothesis/question",
      testResult: null,
      resolutionStatus: null,
    });
  }

  // Build full inventory list (9 observed checks + separated hypotheses) for exact denominators.
  const inventoryItems = [
    ...checks.map((c) => ({
      testId: c.id,
      sourceClass: "discovered-during-run",
      testResult: c.status,
      resolutionStatus:
        c.status === "fail" ? "open" : c.status === "blocked" ? "blocked" : null,
    })),
    ...hypotheses,
  ];
  const denominators = computeFrictionDenominators(inventoryItems);

  return {
    slug,
    mount,
    checks,
    observedFriction,
    hypotheses,
    denominators,
    durationMs: Date.now() - startMs,
  };
}

// ---------------------------------------------------------------------------
// Pre-Review Rehearsal Builder (Never Formal Approval)
// ---------------------------------------------------------------------------

function extractCheck(dxResult, id) {
  return (dxResult?.checks || []).find((c) => c.id === id) || null;
}

export function buildReviewRehearsal({
  spec = {},
  packet = null,
  dxResult = null,
  auditResult = null,
  interopResult = null,
  ergonomicsResult = null,
} = {}) {
  const slug = String(spec?.slug || packet?.slug || packet?.feature?.slug || "unnamed-spec").trim();
  const mount = String(spec?.mount || packet?.feature?.mount || "").trim();
  const name = String(spec?.title || spec?.name || packet?.feature?.name || slug).trim();
  const transports = normalizeAllowedTransports(spec);
  const generatedAt = new Date().toISOString();

  // 1. Benefit-cost ledger across end users, developers, and implementers.
  const endUsers = [];
  const developers = [];
  const implementers = [];

  if (transports.length > 0) {
    endUsers.push({
      kind: "control",
      summary: `Requires explicit per-origin consent mediation for host transport(s): ${transports.join(", ")}.`,
      evidenceStatus: dxResult ? "observed" : "hypothesis",
      source: dxResult ? "dx:setup-permissions-denial" : "spec:transport",
    });
  } else {
    endUsers.push({
      kind: "control",
      summary: "Pure-JS capability declares no privileged OS/hardware transport access.",
      evidenceStatus: dxResult ? "observed" : "hypothesis",
      source: "spec:transport",
    });
  }

  if (auditResult) {
    const entropyProbe = (auditResult.matrixResults || []).find(
      (r) => r.id === "entropy-fingerprinting",
    );
    const hiddenProbe = (auditResult.matrixResults || []).find(
      (r) => r.id === "hidden-background-tab",
    );
    endUsers.push({
      kind: auditResult.riskLevel === "high" ? "cost" : "control",
      summary: `Boundary audit observed riskLevel=${auditResult.riskLevel} (score=${auditResult.riskScore}) across ${(auditResult.matrixResults || []).length} security/privacy contexts.`,
      evidenceStatus: "observed",
      source: "audit:runBoundaryAudit",
    });
    if (entropyProbe) {
      endUsers.push({
        kind: entropyProbe.passed ? "control" : "cost",
        summary: `Fingerprinting probe: ${entropyProbe.summary}`,
        evidenceStatus: "observed",
        source: "audit:entropy-fingerprinting",
      });
    }
    if (hiddenProbe && !hiddenProbe.passed) {
      endUsers.push({
        kind: "cost",
        summary: `Background resource/privacy cost: ${hiddenProbe.summary}`,
        evidenceStatus: "observed",
        source: "audit:hidden-background-tab",
      });
    }
  } else {
    endUsers.push({
      kind: "unknown",
      summary: "End-user resource, battery, privacy, and low-end device costs have not yet been measured.",
      evidenceStatus: "unknown",
      source: "untested",
    });
  }

  if (dxResult) {
    const actCheck = extractCheck(dxResult, "cross-api-user-activation");
    const degCheck = extractCheck(dxResult, "fallback-graceful-degradation");
    developers.push({
      kind: dxResult.denominators?.fail > 0 ? "cost" : "benefit",
      summary: `DX integration suite executed ${dxResult.denominators?.inventoryTested ?? 0}/${dxResult.denominators?.inventoryTotal ?? 0} checks (${dxResult.denominators?.pass ?? 0} pass, ${dxResult.denominators?.fail ?? 0} fail, ${dxResult.denominators?.blocked ?? 0} blocked).`,
      evidenceStatus: "observed",
      source: "dx:runDxFrictionCheck",
    });
    if (actCheck && actCheck.status === "fail") {
      developers.push({
        kind: "cost",
        summary: `Cross-API composition friction: ${actCheck.observed}`,
        evidenceStatus: "observed",
        source: "dx:cross-api-user-activation",
      });
    }
    if (degCheck) {
      developers.push({
        kind: degCheck.status === "pass" ? "benefit" : "cost",
        summary: `Fallback behavior: ${degCheck.observed}`,
        evidenceStatus: "observed",
        source: "dx:fallback-graceful-degradation",
      });
    }
  } else {
    developers.push({
      kind: "unknown",
      summary: "Developer integration friction and fallback costs have not yet been tested.",
      evidenceStatus: "unknown",
      source: "untested",
    });
  }

  if (ergonomicsResult) {
    const comp = ergonomicsResult.comparison || {};
    developers.push({
      kind: comp.zeroLeakBoth === false ? "cost" : "benefit",
      summary: `Ergonomics A/B bake-off completed (zeroLeakBoth=${Boolean(comp.zeroLeakBoth)}).`,
      evidenceStatus: "observed",
      source: "ergonomics:runErgonomicsBakeOff",
    });
  }

  if (interopResult?.summary) {
    const s = interopResult.summary;
    implementers.push({
      kind: s.divergences > 0 || s.bothFail > 0 ? "cost" : "benefit",
      summary: `Independent WPT differential run: ${s.bothPass}/${s.totalTests} agreed, ${s.divergences} divergence(s), ${s.bothFail} mutual failure(s).`,
      evidenceStatus: "observed",
      source: "interop:runDifferentialInterop",
    });
  } else {
    implementers.push({
      kind: "unknown",
      summary: "Independent multi-implementation WPT testability and engine positions have not yet been evaluated.",
      evidenceStatus: "unknown",
      source: "untested",
    });
  }

  if (transports.length > 0) {
    implementers.push({
      kind: "cost",
      summary: `Requires narrowed cross-platform host/OS helper backends and permission enforcement for [${transports.join(", ")}].`,
      evidenceStatus: "hypothesis",
      source: "spec:transport",
    });
  }

  // 2. Six formal review perspective rehearsals (strictly pre-review hypotheses, never approval).
  const a11yCheck = extractCheck(dxResult, "cross-api-a11y-media");
  const accessibility = (() => {
    if (!a11yCheck) {
      return {
        status: "unknown",
        reviewState: "pre-review-hypothesis",
        isFormalApproval: false,
        observedEvidence: [],
        openQuestions: [
          "Has assistive-technology, screen-reader, keyboard-only, forced-colors, and prefers-reduced-motion testing been conducted in a real browser?",
          "Does the fallback path preserve the end-user task rather than only avoiding an uncaught exception?",
        ],
        requiredFormalReviewers: ["Accessibility review"],
      };
    }
    return {
      status: a11yCheck.status === "fail" ? "contradicted" : "partial",
      reviewState: "pre-review-hypothesis",
      isFormalApproval: false,
      observedEvidence: [`dx:cross-api-a11y-media (${a11yCheck.status}): ${a11yCheck.observed}`],
      openQuestions: [
        "Sandbox media-query checks do not cover real screen readers, focus order, or cognitive load; manual assistive-technology testing is required.",
      ],
      requiredFormalReviewers: ["Accessibility review"],
    };
  })();

  const privacyAndDataProtection = (() => {
    if (!auditResult) {
      return {
        status: "unknown",
        reviewState: "pre-review-hypothesis",
        isFormalApproval: false,
        observedEvidence: [],
        openQuestions: [
          "What fingerprinting entropy, cross-origin linkage, or background observation risk does the API introduce?",
          "Are quantization bounds and consent revocation verified under hostile usage?",
        ],
        requiredFormalReviewers: ["Privacy review"],
      };
    }
    const privacyFindings = (auditResult.findings || []).filter((f) =>
      ["entropy-fingerprinting", "hidden-background-tab", "cross-origin-iframe"].includes(
        f.category,
      ),
    );
    const hasSevere = privacyFindings.some((f) =>
      ["critical", "high", "medium"].includes(String(f.severity || "").toLowerCase()),
    );
    const evidence = (auditResult.matrixResults || [])
      .filter((r) =>
        ["entropy-fingerprinting", "hidden-background-tab", "cross-origin-iframe"].includes(r.id),
      )
      .map((r) => `audit:${r.id} (${r.status}): ${r.summary}`);

    return {
      status: hasSevere ? "contradicted" : "partial",
      reviewState: "pre-review-hypothesis",
      isFormalApproval: false,
      observedEvidence: evidence,
      openQuestions: [
        "Formal privacy review must verify cross-site correlation bounds, data minimization, and revocation UX in real Chromium builds.",
      ],
      requiredFormalReviewers: ["Privacy review"],
    };
  })();

  const securityAndAbuse = (() => {
    const permCheck = extractCheck(dxResult, "setup-permissions-denial");
    if (!auditResult && !permCheck) {
      return {
        status: "unknown",
        reviewState: "pre-review-hypothesis",
        isFormalApproval: false,
        observedEvidence: [],
        openQuestions: [
          "Can a hostile third-party iframe, tight abuse loop, or background script invoke privileged host capabilities?",
          "Are [SecureContext], Permissions-Policy, rate limits, and transient user activation enforced?",
        ],
        requiredFormalReviewers: ["Security review"],
      };
    }
    const evidence = [];
    if (auditResult) {
      evidence.push(
        `audit:summary riskLevel=${auditResult.riskLevel} riskScore=${auditResult.riskScore} findings=${(auditResult.findings || []).length}`,
      );
      for (const f of auditResult.findings || []) {
        evidence.push(`audit:finding [${f.severity}] ${f.category}: ${f.title}`);
      }
    }
    if (permCheck) {
      evidence.push(`dx:setup-permissions-denial (${permCheck.status}): ${permCheck.observed}`);
    }

    const securityFailed =
      auditResult?.riskLevel === "high" ||
      (auditResult?.findings || []).some((f) =>
        ["transport-escape", "missing-user-activation"].includes(f.category),
      ) ||
      permCheck?.status === "fail";

    return {
      status: securityFailed ? "contradicted" : "partial",
      reviewState: "pre-review-hypothesis",
      isFormalApproval: false,
      observedEvidence: evidence,
      openQuestions: [
        "Formal Chromium security & Mojo IPC review is required before moving from prototype to production engine code.",
      ],
      requiredFormalReviewers: ["Security review", "IPC/Mojo security reviewer"],
    };
  })();

  const standardsAndInteroperability = (() => {
    if (!interopResult?.summary) {
      return {
        status: "unknown",
        reviewState: "pre-review-hypothesis",
        isFormalApproval: false,
        observedEvidence: [],
        openQuestions: [
          "Is the WebIDL contract independently implementable without hidden assumptions?",
          "What are current Mozilla, WebKit, and W3C TAG positions and the Baseline interoperability path?",
        ],
        requiredFormalReviewers: ["W3C TAG", "Mozilla/WebKit standards positions", "API Owners"],
      };
    }
    const s = interopResult.summary;
    const hasDivergence = s.divergences > 0 || s.bothFail > 0;
    const evidence = [
      `interop:wpt total=${s.totalTests} bothPass=${s.bothPass} bothFail=${s.bothFail} divergences=${s.divergences}`,
      ...(interopResult.divergences || []).map(
        (d) => `interop:divergence ${d.testId}: ${d.likelySpecGap}`,
      ),
    ];

    return {
      status: hasDivergence ? "contradicted" : "partial",
      reviewState: "pre-review-hypothesis",
      isFormalApproval: false,
      observedEvidence: evidence,
      openQuestions: [
        "Synthetic two-profile WPT checks do not substitute for Mozilla, WebKit, and TAG standards positions.",
      ],
      requiredFormalReviewers: ["W3C TAG", "Mozilla/WebKit standards positions", "API Owners"],
    };
  })();

  const engineeringAndOperations = (() => {
    if (!dxResult && !ergonomicsResult && !auditResult) {
      return {
        status: "unknown",
        reviewState: "pre-review-hypothesis",
        isFormalApproval: false,
        observedEvidence: [],
        openQuestions: [
          "Are teardown, AbortSignal cancellation, error recovery, monitoring, and rollback paths verified?",
          "What are worst-case device CPU/memory/IPC costs across target hardware?",
        ],
        requiredFormalReviewers: ["Engineering / Blink OWNERS", "Operations & Release review"],
      };
    }
    const evidence = [];
    let failed = false;
    for (const id of [
      "first-success",
      "lifecycle-abort-teardown",
      "edge-malformed-input",
      "fallback-graceful-degradation",
    ]) {
      const c = extractCheck(dxResult, id);
      if (c) {
        evidence.push(`dx:${id} (${c.status}): ${c.observed}`);
        if (c.status === "fail") failed = true;
      }
    }
    if (ergonomicsResult?.comparison) {
      evidence.push(
        `ergonomics:bakeoff zeroLeakBoth=${Boolean(ergonomicsResult.comparison.zeroLeakBoth)}`,
      );
      if (ergonomicsResult.comparison.zeroLeakBoth === false) failed = true;
    }
    const rapidProbe = (auditResult?.matrixResults || []).find(
      (r) => r.id === "rapid-abuse-loop",
    );
    if (rapidProbe) {
      evidence.push(`audit:rapid-abuse-loop (${rapidProbe.status}): ${rapidProbe.summary}`);
      if (!rapidProbe.passed) failed = true;
    }

    return {
      status: failed ? "contradicted" : "partial",
      reviewState: "pre-review-hypothesis",
      isFormalApproval: false,
      observedEvidence: evidence,
      openQuestions: [
        "Define rollout kill-switches, UseCounter/guardrail metrics, and cross-OS support matrices before shipping.",
      ],
      requiredFormalReviewers: ["Engineering / Blink OWNERS", "Operations & Release review"],
    };
  })();

  const enterprise = {
    status: "unknown",
    reviewState: "pre-review-hypothesis",
    isFormalApproval: false,
    observedEvidence: [],
    openQuestions: [
      "Can enterprise administrators audit, policy-gate, or disable this capability via Chromium Enterprise Policies?",
      "Is advance notice sufficient for managed environments and compatibility migration?",
    ],
    requiredFormalReviewers: ["Enterprise policy review"],
  };

  const perspectives = {
    accessibility,
    privacyAndDataProtection,
    securityAndAbuse,
    standardsAndInteroperability,
    engineeringAndOperations,
    enterprise,
  };

  // 3. Honest readiness updates across all 10 canonical READINESS_DIMENSIONS.
  function keepExistingOrUnknown(dim) {
    const existing = packet?.readiness?.[dim];
    if (
      existing &&
      ALLOWED_READINESS_STATUSES.includes(existing.status) &&
      existing.status !== "unknown" &&
      Array.isArray(existing.evidenceIds) &&
      existing.evidenceIds.length > 0
    ) {
      return {
        status: existing.status,
        rationale: existing.rationale,
        evidenceIds: [...existing.evidenceIds],
      };
    }
    return {
      status: "unknown",
      rationale: DEFAULT_READINESS_RATIONALES[dim],
      evidenceIds: [],
    };
  }

  const readinessUpdate = {
    problemValidity: keepExistingOrUnknown("problemValidity"),
    endUserImpact: (() => {
      if (!auditResult && !dxResult) return keepExistingOrUnknown("endUserImpact");
      const contradicted =
        privacyAndDataProtection.status === "contradicted" ||
        securityAndAbuse.status === "contradicted";
      return {
        status: contradicted ? "contradicted" : "partial",
        rationale: contradicted
          ? "Observed security, privacy, or consent boundary failures create unmitigated end-user cost or risk."
          : "Consent/visibility checks ran in sandbox; real-device resource cost and user-benefit validation remain open.",
        evidenceIds: [
          ...(auditResult ? ["audit:runBoundaryAudit"] : []),
          ...(dxResult ? ["dx:runDxFrictionCheck"] : []),
        ],
      };
    })(),
    developerDemand: keepExistingOrUnknown("developerDemand"),
    apiErgonomics: (() => {
      if (!dxResult && !ergonomicsResult) return keepExistingOrUnknown("apiErgonomics");
      const ergonomicIds = [
        "discovery-feature-detection",
        "first-success",
        "lifecycle-abort-teardown",
        "cross-api-user-activation",
        "edge-malformed-input",
        "fallback-graceful-degradation",
      ];
      const failedErgonomic = ergonomicIds
        .map((id) => extractCheck(dxResult, id))
        .filter((c) => c && c.status === "fail");
      const leakDetected = ergonomicsResult?.comparison?.zeroLeakBoth === false;
      if (failedErgonomic.length > 0 || leakDetected) {
        return {
          status: "contradicted",
          rationale: `Observed API ergonomics friction in ${failedErgonomic.map((c) => c.id).join(", ") || "ergonomics bake-off"}.`,
          evidenceIds: [
            ...failedErgonomic.map((c) => `dx:${c.id}`),
            ...(leakDetected ? ["ergonomics:leak"] : []),
          ],
        };
      }
      const bothRanClean =
        Boolean(dxResult) &&
        dxResult.denominators?.fail === 0 &&
        dxResult.denominators?.blocked === 0 &&
        Boolean(ergonomicsResult);
      return {
        status: bothRanClean ? "supported" : "partial",
        rationale: bothRanClean
          ? "All 9 DX integration checks and ergonomics A/B bake-off passed with zero leaks."
          : "Prototype ergonomics checks passed in sandbox; broader multi-framework integration remains untested.",
        evidenceIds: [
          ...(dxResult ? ["dx:runDxFrictionCheck"] : []),
          ...(ergonomicsResult ? ["ergonomics:runErgonomicsBakeOff"] : []),
        ],
      };
    })(),
    interoperability: (() => {
      if (!interopResult?.summary) return keepExistingOrUnknown("interoperability");
      const s = interopResult.summary;
      const contradicted = s.divergences > 0 || s.bothFail > 0;
      return {
        status: contradicted ? "contradicted" : "partial",
        rationale: contradicted
          ? `Differential WPT run found ${s.divergences} divergence(s) and ${s.bothFail} mutual failure(s).`
          : `All ${s.bothPass}/${s.totalTests} WPT cases agreed across two profiles; non-Chromium engine positions remain unknown.`,
        evidenceIds: ["interop:runDifferentialInterop"],
      };
    })(),
    accessibilityPrivacySecurity: (() => {
      if (!auditResult && !dxResult) {
        return keepExistingOrUnknown("accessibilityPrivacySecurity");
      }
      const anyContradicted =
        accessibility.status === "contradicted" ||
        privacyAndDataProtection.status === "contradicted" ||
        securityAndAbuse.status === "contradicted";
      return {
        status: anyContradicted ? "contradicted" : "partial",
        rationale: anyContradicted
          ? "Pre-review rehearsal observed unresolved accessibility, privacy, or security boundary failures."
          : "Sandbox probes passed without severe findings; formal accessibility, privacy, and security reviews are still required.",
        evidenceIds: [
          ...(auditResult ? ["audit:runBoundaryAudit"] : []),
          ...(dxResult ? ["dx:runDxFrictionCheck"] : []),
        ],
      };
    })(),
    frameworkServerIntegration: keepExistingOrUnknown("frameworkServerIntegration"),
    docsAndSamples: (() => {
      if (!dxResult) return keepExistingOrUnknown("docsAndSamples");
      const disc = extractCheck(dxResult, "discovery-feature-detection");
      const a11y = extractCheck(dxResult, "cross-api-a11y-media");
      if (disc?.status === "fail" || a11y?.status === "fail") {
        return {
          status: "contradicted",
          rationale: "Discovery or accessibility documentation/sample guidance check failed.",
          evidenceIds: [
            ...(disc?.status === "fail" ? ["dx:discovery-feature-detection"] : []),
            ...(a11y?.status === "fail" ? ["dx:cross-api-a11y-media"] : []),
          ],
        };
      }
      const hasSample = Boolean(String(spec?.sampleTest || "").trim());
      const hasNotes = Boolean(String(spec?.notes || "").trim());
      if (hasSample && hasNotes) {
        return {
          status: "partial",
          rationale: "Runnable prototype sample and notes verified; MDN/BCD and full four-layer documentation are not yet authored.",
          evidenceIds: ["dx:discovery-feature-detection", "dx:first-success"],
        };
      }
      return keepExistingOrUnknown("docsAndSamples");
    })(),
    supportability: keepExistingOrUnknown("supportability"),
    measurement: keepExistingOrUnknown("measurement"),
  };

  return {
    slug,
    mount,
    name,
    status: "pre-review-hypothesis",
    isFormalApproval: false,
    disclaimer:
      "Pre-review rehearsal only. This report organizes observed prototype evidence and open review questions; it does not perform or replace formal accessibility, privacy, security, legal, standards, API Owner, engineering, or enterprise approval.",
    generatedAt,
    benefitCostLedger: {
      endUsers,
      developers,
      implementers,
    },
    perspectives,
    readinessUpdate,
  };
}
