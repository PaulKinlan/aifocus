import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const NETWORK_PATH_STATUSES = Object.freeze([
  "satisfied",
  "unsatisfied",
  "requiresConnection",
]);

export const NETWORK_INTERFACE_CLASSES = Object.freeze([
  "wifi",
  "ethernet",
  "cellular",
  "loopback",
  "other",
]);

export const DEFAULT_CONCEALED_CLIPBOARD_TTL_MS = 60_000;

const ALLOWED_STATUS_SET = new Set(NETWORK_PATH_STATUSES);
const ALLOWED_INTERFACE_CLASS_SET = new Set(NETWORK_INTERFACE_CLASSES);
const MAX_CONCEALED_CLIPBOARD_TTL_MS = 300_000;
const SAFE_ACTIVITY_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const URL_SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

/**
 * Sanitize a parsed network path object so only strictly allowlisted coarse
 * attributes can survive. No IPv4/IPv6 addresses, MAC addresses, BSSIDs,
 * hostnames, or Wi-Fi SSIDs can pass through.
 *
 * @param {object} candidate
 * @returns {{ status: "satisfied"|"unsatisfied"|"requiresConnection", interfaceClass: "wifi"|"ethernet"|"cellular"|"loopback"|"other", isExpensive: boolean, isConstrained: boolean, supportsDns: boolean }}
 */
function sanitizeCoarseNetworkPath(candidate) {
  const status = ALLOWED_STATUS_SET.has(candidate?.status)
    ? candidate.status
    : "unsatisfied";
  const interfaceClass = ALLOWED_INTERFACE_CLASS_SET.has(candidate?.interfaceClass)
    ? candidate.interfaceClass
    : "other";
  return {
    status,
    interfaceClass,
    isExpensive: Boolean(candidate?.isExpensive),
    isConstrained: Boolean(candidate?.isConstrained),
    supportsDns: Boolean(candidate?.supportsDns),
  };
}

/**
 * Parse macOS `scutil --nwi` or generic network path text into strictly coarse
 * attributes only. Strips all IPv4/IPv6 addresses, MAC addresses, BSSIDs,
 * hostnames, and Wi-Fi SSIDs.
 *
 * @param {string} text
 * @returns {{ status: "satisfied"|"unsatisfied"|"requiresConnection", interfaceClass: "wifi"|"ethernet"|"cellular"|"loopback"|"other", isExpensive: boolean, isConstrained: boolean, supportsDns: boolean }}
 */
export function parseScutilNetworkOutput(text) {
  const raw = typeof text === "string" ? text : String(text ?? "");
  const trimmed = raw.trim();
  if (!trimmed) {
    return sanitizeCoarseNetworkPath({
      status: "unsatisfied",
      interfaceClass: "other",
      isExpensive: false,
      isConstrained: false,
      supportsDns: false,
    });
  }

  // Classify coarse status without retaining any address or host tokens.
  const hasExplicitRequires =
    /\bstatus\s*[:=]\s*requiresConnection\b/i.test(trimmed) ||
    /\bConnection\s+Required\b/i.test(trimmed) ||
    /\bOnDemand\b/i.test(trimmed);
  const hasExplicitUnsatisfied =
    /\bstatus\s*[:=]\s*unsatisfied\b/i.test(trimmed) ||
    /\bNo\s+network\s+information\s+available\b/i.test(trimmed);
  const hasExplicitSatisfied = /\bstatus\s*[:=]\s*satisfied\b/i.test(trimmed);
  const hasNotReachable = /\bNot\s+Reachable\b/i.test(trimmed);
  const hasReachable = /(?<!Not\s)\bReachable\b/i.test(trimmed);
  const hasActiveInterfaceFlags = /\bflags\s*:\s*0x[0-9a-f]+\s*\([^)]*(?:IPv4|IPv6|DNS)[^)]*\)/i.test(trimmed);

  let status = "unsatisfied";
  if (hasExplicitRequires) {
    status = "requiresConnection";
  } else if (hasExplicitSatisfied) {
    status = "satisfied";
  } else if (hasExplicitUnsatisfied) {
    status = "unsatisfied";
  } else if (hasReachable || (hasActiveInterfaceFlags && !hasNotReachable)) {
    status = "satisfied";
  } else {
    status = "unsatisfied";
  }

  // Classify coarse interface family only; never echo interface identifiers, SSIDs, or BSSIDs.
  let interfaceClass = "other";
  if (/\b(?:pdp_ip\d*|wwan\d*|cellular|rmnet\d*)\b/i.test(trimmed)) {
    interfaceClass = "cellular";
  } else if (/\b(?:ethernet|eth\d+|usb\s*lan|thunderbolt\s*bridge)\b/i.test(trimmed)) {
    interfaceClass = "ethernet";
  } else if (/\b(?:wi-?fi|wlan\d*|airport|802\.11|ssid|bssid)\b/i.test(trimmed)) {
    interfaceClass = "wifi";
  } else if (/\ben0\b/i.test(trimmed)) {
    interfaceClass = "wifi";
  } else if (/\ben[1-9]\d*\b/i.test(trimmed)) {
    interfaceClass = "ethernet";
  } else if (/\b(?:lo\d*|loopback)\b/i.test(trimmed)) {
    interfaceClass = "loopback";
  }

  let isExpensive = false;
  if (/\bisExpensive\s*[:=]\s*false\b|\bnot\s+expensive\b/i.test(trimmed)) {
    isExpensive = false;
  } else if (
    /\bisExpensive\s*[:=]\s*true\b|\bexpensive\b|\bhotspot\b/i.test(trimmed) ||
    interfaceClass === "cellular"
  ) {
    isExpensive = true;
  }

  let isConstrained = false;
  if (/\bisConstrained\s*[:=]\s*false\b|\bnot\s+constrained\b/i.test(trimmed)) {
    isConstrained = false;
  } else if (/\bisConstrained\s*[:=]\s*true\b|\bconstrained\b|\blow\s+data\s+mode\b/i.test(trimmed)) {
    isConstrained = true;
  }

  let supportsDns = false;
  if (/\bsupportsDns\s*[:=]\s*false\b|\bno\s+dns\b/i.test(trimmed)) {
    supportsDns = false;
  } else if (/\bsupportsDns\s*[:=]\s*true\b|\bDNS\b|\bnameserver\b/i.test(trimmed)) {
    supportsDns = true;
  }

  return sanitizeCoarseNetworkPath({
    status,
    interfaceClass,
    isExpensive,
    isConstrained,
    supportsDns,
  });
}

/**
 * Validate a Handoff webpageUrl allowing only http:, https:, or safe relative URLs.
 *
 * @param {unknown} rawUrl
 * @returns {string}
 */
function validateHandoffWebpageUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw makeError(TypeError, "InvalidUrl", "webpageUrl must be a non-empty string");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed) || trimmed.includes("\\")) {
    throw makeError(TypeError, "InvalidUrl", "webpageUrl contains disallowed characters or is empty");
  }
  if (trimmed.startsWith("//")) {
    throw makeError(TypeError, "InvalidUrl", "Protocol-relative URLs are not permitted for Handoff");
  }

  if (URL_SCHEME_PREFIX_RE.test(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw makeError(TypeError, "InvalidUrl", "Malformed webpageUrl");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw makeError(
        TypeError,
        "InvalidUrl",
        `Disallowed URL scheme '${parsed.protocol}'; only http:, https:, or relative URLs are allowed`,
      );
    }
    return parsed.href;
  }

  // Relative URL: verify it parses cleanly against a synthetic base without changing host.
  try {
    const resolved = new URL(trimmed, "https://relative.invalid/");
    if (resolved.origin !== "https://relative.invalid") {
      throw makeError(TypeError, "InvalidUrl", "Relative webpageUrl must not override host");
    }
  } catch (err) {
    if (err?.code === "InvalidUrl") throw err;
    throw makeError(TypeError, "InvalidUrl", "Malformed relative webpageUrl");
  }
  return trimmed;
}

/**
 * Create the OS Continuity & coarse Network Path transport.
 *
 * @param {object} [options]
 * @param {Function} [options.execImpl]
 * @param {string} [options.platform]
 * @param {Function} [options.nowFn]
 * @param {Function} [options.idFn]
 * @param {Function} [options.clipboardWriteImpl]
 * @param {Function} [options.handoffWriteImpl]
 * @param {number} [options.minPollIntervalMs]
 */
export function createOsContinuityNetworkTransport({
  execImpl = execFileAsync,
  platform = process.platform,
  nowFn = () => Date.now(),
  idFn = () => `handoff-${crypto.randomUUID()}`,
  clipboardWriteImpl = null,
  handoffWriteImpl = null,
  minPollIntervalMs = 200,
} = {}) {
  const effectiveMinInterval = Math.max(10, Number(minPollIntervalMs) || 200);

  async function readNetworkPath(args = {}) {
    if (typeof args?.mockOutput === "string") {
      return sanitizeCoarseNetworkPath(parseScutilNetworkOutput(args.mockOutput));
    }
    if (args?.mode === "simulator") {
      return sanitizeCoarseNetworkPath({
        status: "satisfied",
        interfaceClass: "wifi",
        isExpensive: false,
        isConstrained: false,
        supportsDns: true,
      });
    }

    if (platform === "darwin") {
      try {
        const result = await execImpl("scutil", ["--nwi"], {
          timeout: 2000,
          maxBuffer: 1024 * 1024,
        });
        const stdout = typeof result === "string" ? result : result?.stdout || "";
        return sanitizeCoarseNetworkPath(parseScutilNetworkOutput(stdout));
      } catch {
        return sanitizeCoarseNetworkPath({
          status: "unsatisfied",
          interfaceClass: "other",
          isExpensive: false,
          isConstrained: false,
          supportsDns: false,
        });
      }
    }

    return sanitizeCoarseNetworkPath({
      status: "unsatisfied",
      interfaceClass: "other",
      isExpensive: false,
      isConstrained: false,
      supportsDns: false,
    });
  }

  async function createHandoffActivity(args = {}) {
    const rawType = typeof args?.activityType === "string" ? args.activityType.trim() : "";
    if (!rawType || !SAFE_ACTIVITY_TYPE_RE.test(rawType)) {
      throw makeError(
        TypeError,
        "InvalidActivityType",
        "activityType must match reverse-DNS or identifier characters (1-128 chars)",
      );
    }

    const rawTitle = typeof args?.title === "string" ? args.title.trim() : "";
    if (!rawTitle || CONTROL_CHARS_RE.test(rawTitle) || rawTitle.length > 256) {
      throw makeError(
        TypeError,
        "InvalidTitle",
        "title must be a non-empty string up to 256 characters without control characters",
      );
    }

    const webpageUrl = validateHandoffWebpageUrl(args?.webpageUrl);
    const envelope = {
      activityId: String(idFn()),
      activityType: rawType,
      title: rawTitle,
      webpageUrl,
      createdAt: new Date(nowFn()).toISOString(),
    };

    if (typeof handoffWriteImpl === "function") {
      await handoffWriteImpl({ ...envelope });
    }

    return envelope;
  }

  async function copyConcealedClipboard(args = {}) {
    if (args?.userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "copyConcealedClipboard requires transient user activation (userActivation === true)",
      );
    }

    if (typeof args?.text !== "string" || args.text.length === 0) {
      throw makeError(
        TypeError,
        "InvalidClipboardText",
        "copyConcealedClipboard requires a non-empty text string",
      );
    }

    let ttlMs = DEFAULT_CONCEALED_CLIPBOARD_TTL_MS;
    if (args?.ttlMs !== undefined) {
      const parsedTtl = Number(args.ttlMs);
      if (!Number.isFinite(parsedTtl) || parsedTtl <= 0) {
        throw makeError(RangeError, "InvalidTtl", "ttlMs must be a positive finite number");
      }
      ttlMs = Math.min(MAX_CONCEALED_CLIPBOARD_TTL_MS, Math.floor(parsedTtl));
    }

    const byteLength = Buffer.byteLength(args.text, "utf8");
    const now = nowFn();
    const expiresAt = now + ttlMs;

    if (typeof clipboardWriteImpl === "function") {
      // Strictly write-only sink; ignore any return value so prior clipboard state can never leak.
      await clipboardWriteImpl({ text: args.text, concealed: true, ttlMs, expiresAt });
    }

    return {
      copied: true,
      concealed: true,
      byteLength,
      expiresAt,
    };
  }

  return {
    name: "os-continuity-network",
    schemaVersion: 1,
    description:
      "Coarse OS network path monitor, Handoff activity envelope writer, and write-only concealed clipboard helper.",
    schemaText: [
      'call("os-continuity-network", "readNetworkPath", { mode?: "native" | "simulator", mockOutput?: string })',
      '  -> Promise<{ status: "satisfied"|"unsatisfied"|"requiresConnection", interfaceClass: "wifi"|"ethernet"|"cellular"|"loopback"|"other", isExpensive: boolean, isConstrained: boolean, supportsDns: boolean }>',
      'call("os-continuity-network", "createHandoffActivity", { activityType: string, title: string, webpageUrl: string })',
      "  -> Promise<{ activityId: string, activityType: string, title: string, webpageUrl: string, createdAt: string }>",
      'call("os-continuity-network", "copyConcealedClipboard", { text: string, userActivation: boolean, ttlMs?: number })',
      "  -> Promise<{ copied: true, concealed: true, byteLength: number, expiresAt: number }>",
      'subscribe("os-continuity-network", "pathChange", { intervalMs?: number }, (reading) => void) -> () => void',
      "  Note: IPv4/IPv6 addresses, MAC addresses, BSSIDs, hostnames, Wi-Fi SSIDs, and prior clipboard contents are never returned.",
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "readNetworkPath") {
        return readNetworkPath(args);
      }
      if (method === "createHandoffActivity") {
        return createHandoffActivity(args);
      }
      if (method === "copyConcealedClipboard") {
        return copyConcealedClipboard(args);
      }
      throw new Error(`Unsupported os-continuity-network method: ${method}`);
    },

    subscribe(method, paramsOrHandler = {}, emitOrSignal, maybeSignal) {
      if (method !== "pathChange") {
        throw new Error(`Unsupported os-continuity-network subscription: ${method}`);
      }

      let params = {};
      let emit = emitOrSignal;
      let signal = maybeSignal;
      if (typeof paramsOrHandler === "function") {
        emit = paramsOrHandler;
        signal = emitOrSignal;
      } else {
        params = paramsOrHandler || {};
      }

      if (typeof emit !== "function") {
        throw makeError(TypeError, "InvalidHandler", "pathChange subscription requires a handler function");
      }

      if (signal?.aborted) {
        return () => {};
      }

      const rawInterval = Number(params?.intervalMs);
      const intervalMs = Number.isFinite(rawInterval)
        ? Math.max(effectiveMinInterval, Math.min(60_000, rawInterval))
        : Math.max(effectiveMinInterval, 2000);
      const emitAll = params?.emitAll === true;

      let active = true;
      let inFlight = false;
      let lastSignature = null;

      const poll = async () => {
        if (!active || inFlight) return;
        inFlight = true;
        try {
          const reading = await readNetworkPath(params);
          if (!active) return;
          const sig = `${reading.status}|${reading.interfaceClass}|${reading.isExpensive}|${reading.isConstrained}|${reading.supportsDns}`;
          if (emitAll || sig !== lastSignature) {
            lastSignature = sig;
            emit(reading);
          }
        } catch {
          // Ignore transient probe errors during polling.
        } finally {
          inFlight = false;
        }
      };

      poll();
      const timer = setInterval(poll, intervalMs);
      const stop = () => {
        if (!active) return;
        active = false;
        clearInterval(timer);
        signal?.removeEventListener("abort", stop);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const osContinuityNetworkTransport = createOsContinuityNetworkTransport();
export default osContinuityNetworkTransport;
