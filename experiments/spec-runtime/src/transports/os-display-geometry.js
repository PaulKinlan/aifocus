import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_HELPER_CANDIDATES = [
  path.join(ROOT, "helpers", "bin", "macos-display"),
  path.join(ROOT, ".cache", "bin", "macos-display"),
];

/**
 * Default deterministic fallback display topology used when no native display
 * helper is available (Linux/Windows or unbuilt macOS helper).
 */
export const DEFAULT_FALLBACK_SCREENS = Object.freeze([
  Object.freeze({
    id: 1,
    name: "Primary Display",
    widthPx: 1920,
    heightPx: 1080,
    scaleFactor: 1,
    refreshHz: 60,
    maxExtendedDynamicRange: 1,
    hdrCapable: false,
    isPrimary: true,
    bounds: Object.freeze({ x: 0, y: 0, width: 1920, height: 1080 }),
    physicalWidthMm: 527,
    physicalHeightMm: 296,
  }),
]);

function toPositiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function toNonNegativeNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toFiniteNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeScreen(raw, index, offsetX) {
  const entry = raw && typeof raw === "object" ? raw : {};
  const scaleFactor = toPositiveNumber(entry.scaleFactor, 1);
  const widthPx = Math.round(toPositiveNumber(entry.widthPx, 1920));
  const heightPx = Math.round(toPositiveNumber(entry.heightPx, 1080));
  const refreshHz = toPositiveNumber(entry.refreshHz, 60);
  const maxExtendedDynamicRange = Math.max(1, toPositiveNumber(entry.maxExtendedDynamicRange, 1));
  const hdrCapable =
    typeof entry.hdrCapable === "boolean"
      ? entry.hdrCapable
      : maxExtendedDynamicRange > 1;
  const logicalWidth = Math.max(1, Math.round(widthPx / scaleFactor));
  const logicalHeight = Math.max(1, Math.round(heightPx / scaleFactor));

  const rawBounds = entry.bounds && typeof entry.bounds === "object" ? entry.bounds : null;
  const bounds = rawBounds
    ? {
        x: Math.round(toFiniteNumber(rawBounds.x, offsetX)),
        y: Math.round(toFiniteNumber(rawBounds.y, 0)),
        width: Math.max(1, Math.round(toPositiveNumber(rawBounds.width, logicalWidth))),
        height: Math.max(1, Math.round(toPositiveNumber(rawBounds.height, logicalHeight))),
      }
    : {
        x: offsetX,
        y: 0,
        width: logicalWidth,
        height: logicalHeight,
      };

  const id =
    typeof entry.id === "number" && Number.isFinite(entry.id)
      ? entry.id
      : typeof entry.id === "string" && entry.id.trim()
        ? entry.id.trim()
        : index + 1;

  const name =
    typeof entry.name === "string" && entry.name.trim()
      ? entry.name.trim()
      : `Display ${id}`;

  return {
    id,
    name,
    widthPx,
    heightPx,
    scaleFactor,
    refreshHz,
    maxExtendedDynamicRange,
    hdrCapable,
    isPrimary: typeof entry.isPrimary === "boolean" ? entry.isPrimary : index === 0,
    bounds,
    physicalWidthMm: toNonNegativeNumber(entry.physicalWidthMm, 0),
    physicalHeightMm: toNonNegativeNumber(entry.physicalHeightMm, 0),
  };
}

function normalizeScreenList(rawScreens) {
  if (!Array.isArray(rawScreens)) return [];
  const screens = [];
  let offsetX = 0;
  for (let i = 0; i < rawScreens.length; i += 1) {
    const screen = normalizeScreen(rawScreens[i], i, offsetX);
    screens.push(screen);
    offsetX = screen.bounds.x + screen.bounds.width;
  }
  return screens;
}

/**
 * Parse single-line JSON printed by the macOS display Swift helper.
 *
 * @param {string} stdout
 * @returns {{ ok: boolean, available: boolean, platform: string, screens: Array<object>, reason?: string }}
 */
export function parseDisplayHelperJson(stdout) {
  const fallback = {
    ok: false,
    available: false,
    platform: "darwin",
    screens: [],
    reason: "invalid-helper-json",
  };

  const text = String(stdout ?? "").trim();
  if (!text) return fallback;

  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }

    const screens = normalizeScreenList(parsed.screens);
    const available =
      typeof parsed.available === "boolean" ? parsed.available : screens.length > 0;
    const platform =
      typeof parsed.platform === "string" && parsed.platform.trim()
        ? parsed.platform.trim()
        : "darwin";

    const result = {
      ok: true,
      available,
      platform,
      screens,
    };
    if (typeof parsed.reason === "string" && parsed.reason.trim()) {
      result.reason = parsed.reason.trim();
    }
    return result;
  } catch {
    return fallback;
  }
}

function buildTopologySnapshot({ available, platform, source, screens, reason, measuredAt }) {
  const normalizedScreens = normalizeScreenList(screens);
  const primary = normalizedScreens.find((s) => s.isPrimary) || normalizedScreens[0] || null;
  const maxExtendedDynamicRange = normalizedScreens.reduce(
    (maxVal, s) => Math.max(maxVal, s.maxExtendedDynamicRange),
    1,
  );
  const hdrCapable = normalizedScreens.some((s) => s.hdrCapable);

  const snapshot = {
    available: Boolean(available),
    platform: String(platform),
    source: String(source),
    screenCount: normalizedScreens.length,
    isMultiMonitor: normalizedScreens.length > 1,
    hdrCapable,
    maxExtendedDynamicRange,
    primaryScreenId: primary ? primary.id : null,
    screens: normalizedScreens,
    measuredAt,
  };
  if (typeof reason === "string" && reason.trim()) {
    snapshot.reason = reason.trim();
  }
  return snapshot;
}

function resolveSubscribeArgs(paramsOrHandler, maybeEmit, maybeSignal) {
  if (typeof paramsOrHandler === "function") {
    return { params: {}, emit: paramsOrHandler, signal: maybeEmit };
  }
  return {
    params: paramsOrHandler && typeof paramsOrHandler === "object" ? paramsOrHandler : {},
    emit: maybeEmit,
    signal: maybeSignal,
  };
}

/**
 * Create a cross-platform OS display geometry and HDR headroom transport.
 *
 * @param {object} [options]
 * @param {Function} [options.execImpl] - Custom async execFile implementation for tests.
 * @param {string} [options.platform] - Platform override (defaults to `process.platform`).
 * @param {string} [options.helperBinPath] - Explicit path to compiled `macos-display` binary.
 * @param {Function} [options.existsSyncImpl] - Custom `fs.existsSync` implementation for tests.
 * @param {object|null} [options.mockState] - Optional deterministic mock display fixture.
 * @param {Function} [options.nowFn] - Clock function returning Unix epoch milliseconds.
 * @param {number} [options.timeoutMs] - Subprocess execution timeout in milliseconds.
 */
export function createOsDisplayGeometryTransport({
  execImpl,
  platform = process.platform,
  helperBinPath,
  existsSyncImpl,
  mockState = null,
  nowFn = () => Date.now(),
  timeoutMs = 2000,
} = {}) {
  const hasCustomExec = typeof execImpl === "function";
  const runExec = hasCustomExec ? execImpl : execFileAsync;
  const checkExists = typeof existsSyncImpl === "function" ? existsSyncImpl : fs.existsSync;
  const candidateBins = helperBinPath ? [helperBinPath] : DEFAULT_HELPER_CANDIDATES;
  const effectiveTimeoutMs = Math.max(100, Number(timeoutMs) || 2000);

  let activeMockState = mockState ? { ...mockState } : null;
  const changeListeners = new Set();

  function resolveHelperBinary() {
    for (const candidate of candidateBins) {
      if (checkExists(candidate)) {
        return candidate;
      }
    }
    if (hasCustomExec && typeof existsSyncImpl !== "function") {
      return candidateBins[0];
    }
    return null;
  }

  function buildMockSnapshot(state) {
    const screens = Array.isArray(state.screens) ? state.screens : DEFAULT_FALLBACK_SCREENS;
    const available = typeof state.available === "boolean" ? state.available : screens.length > 0;
    return buildTopologySnapshot({
      available,
      platform: state.platform || platform,
      source: state.source || "mock-fixture",
      screens,
      reason: state.reason,
      measuredAt: nowFn(),
    });
  }

  function emitChangeSnapshot(snapshot) {
    for (const listener of [...changeListeners]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate listener exceptions so remaining subscribers still receive updates.
      }
    }
  }

  async function readDisplays() {
    if (activeMockState) {
      return buildMockSnapshot(activeMockState);
    }

    if (platform === "darwin") {
      const binPath = resolveHelperBinary();
      if (binPath) {
        try {
          const res = await runExec(binPath, [], {
            timeout: effectiveTimeoutMs,
            maxBuffer: 1024 * 1024,
          });
          const stdout = typeof res === "string" ? res : res?.stdout ?? "";
          const parsed = parseDisplayHelperJson(stdout);
          if (parsed.ok) {
            return buildTopologySnapshot({
              available: parsed.available,
              platform: parsed.platform,
              source: "macos-display-helper",
              screens: parsed.screens,
              reason: parsed.reason,
              measuredAt: nowFn(),
            });
          }
        } catch {
          // Fall through cleanly to deterministic fallback topology.
        }
      }

      return buildTopologySnapshot({
        available: true,
        platform: "darwin",
        source: "darwin-fallback",
        screens: DEFAULT_FALLBACK_SCREENS,
        measuredAt: nowFn(),
      });
    }

    return buildTopologySnapshot({
      available: true,
      platform,
      source: `${platform}-fallback`,
      screens: DEFAULT_FALLBACK_SCREENS,
      measuredAt: nowFn(),
    });
  }

  function setMockState(nextState) {
    if (nextState === null || nextState === undefined) {
      activeMockState = null;
      const cleared = buildTopologySnapshot({
        available: true,
        platform,
        source: `${platform}-fallback`,
        screens: DEFAULT_FALLBACK_SCREENS,
        measuredAt: nowFn(),
      });
      emitChangeSnapshot(cleared);
      return cleared;
    }

    if (typeof nextState !== "object" || Array.isArray(nextState)) {
      const err = new TypeError("InvalidArgument: mockState must be an object or null");
      err.code = "InvalidArgument";
      throw err;
    }

    activeMockState = { ...nextState };
    const snapshot = buildMockSnapshot(activeMockState);
    emitChangeSnapshot(snapshot);
    return snapshot;
  }

  return {
    name: "os-display-geometry",
    schemaVersion: 1,
    description:
      "Cross-platform OS display topology and HDR headroom transport exposing multi-monitor bounds, scale factors, refresh rates, and EDR capabilities.",
    schemaText: [
      'call("os-display-geometry", "readDisplays", {}) -> Promise<{ available: boolean, platform: string, source: string, screenCount: number, isMultiMonitor: boolean, hdrCapable: boolean, maxExtendedDynamicRange: number, primaryScreenId: number|string|null, screens: Array<{ id, name, widthPx, heightPx, scaleFactor, refreshHz, maxExtendedDynamicRange, hdrCapable, isPrimary, bounds: { x, y, width, height }, physicalWidthMm, physicalHeightMm }>, measuredAt: number, reason?: string }>',
      'call("os-display-geometry", "setMockState", { screens: Array<object>, available?: boolean, reason?: string } | null) -> Promise<DisplayTopology>',
      'subscribe("os-display-geometry", "change", (topology) => void) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "readDisplays") {
        return readDisplays();
      }
      if (method === "setMockState") {
        return setMockState(args);
      }
      throw new Error(`Unsupported os-display-geometry method: ${method}`);
    },

    subscribe(event, paramsOrHandler, maybeEmit, maybeSignal) {
      if (event !== "change") {
        throw new Error(`Unsupported os-display-geometry subscription: ${event}`);
      }
      const { params, emit, signal } = resolveSubscribeArgs(paramsOrHandler, maybeEmit, maybeSignal);
      if (typeof emit !== "function") {
        throw new TypeError("os-display-geometry subscribe requires a handler function");
      }
      if (signal?.aborted) {
        return () => {};
      }

      let active = true;
      const wrapped = (snapshot) => {
        if (active) emit(snapshot);
      };
      changeListeners.add(wrapped);

      let pollTimer = null;
      const rawInterval = Number(params?.intervalMs);
      if (Number.isFinite(rawInterval) && rawInterval > 0) {
        const intervalMs = Math.max(1000, Math.min(60_000, rawInterval));
        let lastKey = null;
        let inFlight = false;
        const poll = async () => {
          if (!active || inFlight) return;
          inFlight = true;
          try {
            const snap = await readDisplays();
            const key = JSON.stringify(snap.screens);
            if (active && lastKey !== null && key !== lastKey) {
              emit(snap);
            }
            lastKey = key;
          } catch {
            // Ignore transient poll errors.
          } finally {
            inFlight = false;
          }
        };
        poll();
        pollTimer = setInterval(poll, intervalMs);
        pollTimer.unref?.();
      }

      const stop = () => {
        if (!active) return;
        active = false;
        changeListeners.delete(wrapped);
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        signal?.removeEventListener("abort", stop);
      };

      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const osDisplayGeometryTransport = createOsDisplayGeometryTransport();
export default osDisplayGeometryTransport;
