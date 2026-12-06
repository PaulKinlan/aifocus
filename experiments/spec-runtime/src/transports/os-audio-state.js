import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Default deterministic audio state used as the baseline state layer and
 * cross-platform fallback.
 */
export const DEFAULT_AUDIO_STATE = Object.freeze({
  outputRoute: "built-in-speaker",
  inputDevice: "Built-in Microphone",
  micMuted: false,
  spatialAudioSupported: false,
  sampleRateHz: 48000,
  noiseSuppressionActive: false,
});

function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

function classifyOutputRoute(device) {
  const name = String(device?._name || "").toLowerCase();
  const transport = String(device?.coreaudio_device_transport || "").toLowerCase();
  const source = String(device?.coreaudio_output_source || "").toLowerCase();

  if (
    transport.includes("bluetooth") ||
    /\b(airpods|beats|bluetooth|wh-1000|bose)\b/.test(name)
  ) {
    return "bluetooth";
  }
  if (
    source.includes("headphone") ||
    name.includes("headphone") ||
    name.includes("headset")
  ) {
    return "headphones";
  }
  if (transport.includes("usb") || name.includes("usb")) {
    return "usb";
  }
  if (
    transport.includes("hdmi") ||
    transport.includes("displayport") ||
    name.includes("hdmi") ||
    name.includes("displayport")
  ) {
    return "hdmi";
  }
  if (transport.includes("airplay") || name.includes("airplay")) {
    return "airplay";
  }
  if (
    transport.includes("virtual") ||
    transport.includes("aggregate") ||
    /\b(virtual|blackhole|loopback|aggregate|zoom|teams)\b/.test(name)
  ) {
    return "virtual";
  }
  return "built-in-speaker";
}

function detectSpatialSupport(device, outputRoute) {
  const name = String(device?._name || "").toLowerCase();
  if (/\b(airpods|beats|spatial)\b/.test(name)) {
    return true;
  }
  if (outputRoute === "built-in-speaker" && /\b(macbook|imac|studio display)\b/.test(name)) {
    return true;
  }
  return false;
}

function collectAudioDevices(parsed) {
  const root = Array.isArray(parsed?.SPAudioDataType) ? parsed.SPAudioDataType : [];
  const devices = [];
  for (const section of root) {
    if (!section || typeof section !== "object") continue;
    if (Array.isArray(section._items)) {
      for (const item of section._items) {
        if (item && typeof item === "object") devices.push(item);
      }
    } else if (section._name) {
      devices.push(section);
    }
  }
  return devices;
}

/**
 * Parse JSON output from `system_profiler SPAudioDataType -json`.
 *
 * @param {string} stdout
 * @returns {{ ok: boolean, outputRoute?: string, inputDevice?: string, spatialAudioSupported?: boolean, sampleRateHz?: number, noiseSuppressionActive?: boolean }}
 */
export function parseSystemProfilerAudioJson(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return { ok: false };

  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false };
    }

    const devices = collectAudioDevices(parsed);
    if (devices.length === 0) {
      return { ok: false };
    }

    const defaultOutput =
      devices.find((d) => d.coreaudio_default_audio_output_device === "spaudio_yes") ||
      devices.find((d) => d.coreaudio_default_audio_system_device === "spaudio_yes") ||
      devices.find((d) => Number(d.coreaudio_device_output) > 0) ||
      null;

    const defaultInput =
      devices.find((d) => d.coreaudio_default_audio_input_device === "spaudio_yes") ||
      devices.find((d) => Number(d.coreaudio_device_input) > 0) ||
      null;

    const outputRoute = defaultOutput
      ? classifyOutputRoute(defaultOutput)
      : DEFAULT_AUDIO_STATE.outputRoute;

    const inputDevice =
      typeof defaultInput?._name === "string" && defaultInput._name.trim()
        ? defaultInput._name.trim()
        : DEFAULT_AUDIO_STATE.inputDevice;

    const rawRate = Number(
      defaultOutput?.coreaudio_device_srate ?? defaultInput?.coreaudio_device_srate,
    );
    const sampleRateHz =
      Number.isFinite(rawRate) && rawRate > 0 ? Math.round(rawRate) : DEFAULT_AUDIO_STATE.sampleRateHz;

    const spatialAudioSupported = defaultOutput
      ? detectSpatialSupport(defaultOutput, outputRoute)
      : false;

    const inputNameLower = inputDevice.toLowerCase();
    const noiseSuppressionActive =
      inputNameLower.includes("voice isolation") ||
      inputNameLower.includes("noise") ||
      defaultInput?.coreaudio_input_source === "spaudio_internal_microphone";

    return {
      ok: true,
      outputRoute,
      inputDevice,
      spatialAudioSupported,
      sampleRateHz,
      noiseSuppressionActive: Boolean(noiseSuppressionActive),
    };
  } catch {
    return { ok: false };
  }
}

function normalizeAudioFields(raw, base = DEFAULT_AUDIO_STATE) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawRate = Number(src.sampleRateHz);
  return {
    outputRoute:
      typeof src.outputRoute === "string" && src.outputRoute.trim()
        ? src.outputRoute.trim()
        : base.outputRoute,
    inputDevice:
      typeof src.inputDevice === "string" && src.inputDevice.trim()
        ? src.inputDevice.trim()
        : base.inputDevice,
    micMuted: typeof src.micMuted === "boolean" ? src.micMuted : base.micMuted,
    spatialAudioSupported:
      typeof src.spatialAudioSupported === "boolean"
        ? src.spatialAudioSupported
        : base.spatialAudioSupported,
    sampleRateHz: Number.isFinite(rawRate) && rawRate > 0 ? Math.round(rawRate) : base.sampleRateHz,
    noiseSuppressionActive:
      typeof src.noiseSuppressionActive === "boolean"
        ? src.noiseSuppressionActive
        : base.noiseSuppressionActive,
  };
}

function normalizeHeadPoseDelta(raw, now) {
  const src = raw && typeof raw === "object" ? raw : {};
  const toFinite = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const rawConfidence = Number(src.confidence);
  const confidence = Number.isFinite(rawConfidence)
    ? Math.max(0, Math.min(1, rawConfidence))
    : 1;

  return {
    yawRad: toFinite(src.yawRad ?? src.yaw ?? 0),
    pitchRad: toFinite(src.pitchRad ?? src.pitch ?? 0),
    rollRad: toFinite(src.rollRad ?? src.roll ?? 0),
    deltaYawRad: toFinite(src.deltaYawRad ?? src.deltaYaw ?? src.yawRad ?? src.yaw ?? 0),
    deltaPitchRad: toFinite(src.deltaPitchRad ?? src.deltaPitch ?? src.pitchRad ?? src.pitch ?? 0),
    deltaRollRad: toFinite(src.deltaRollRad ?? src.deltaRoll ?? src.rollRad ?? src.roll ?? 0),
    confidence,
    timestamp: Number.isFinite(Number(src.timestamp)) ? Number(src.timestamp) : now,
  };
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
 * Create an OS audio routing, mic-mute synchronization, and spatial head-pose transport.
 *
 * @param {object} [options]
 * @param {Function} [options.execImpl] - Custom async execFile implementation for tests.
 * @param {string} [options.platform] - Platform override (defaults to `process.platform`).
 * @param {boolean} [options.probeSystem] - Whether to run best-effort `system_profiler` on darwin.
 * @param {object|null} [options.initialState] - Optional initial deterministic audio state.
 * @param {object|null} [options.mockState] - Optional mock audio fixture (disables OS probing).
 * @param {Function} [options.nowFn] - Clock function returning Unix epoch milliseconds.
 * @param {number} [options.timeoutMs] - Subprocess timeout in milliseconds (default 1500ms).
 */
export function createOsAudioStateTransport({
  execImpl,
  platform = process.platform,
  probeSystem = true,
  initialState = null,
  mockState = null,
  nowFn = () => Date.now(),
  timeoutMs = 1500,
} = {}) {
  const hasCustomExec = typeof execImpl === "function";
  const runExec = hasCustomExec ? execImpl : execFileAsync;
  const effectiveTimeoutMs = Math.max(100, Math.min(5000, Number(timeoutMs) || 1500));

  let useMockOnly = Boolean(mockState);
  let state = normalizeAudioFields(mockState || initialState || DEFAULT_AUDIO_STATE);
  let lastSource = mockState ? "mock-fixture" : `${platform}-state`;

  const changeListeners = new Set();
  const headPoseListeners = new Set();

  function snapshot(source = lastSource) {
    return {
      outputRoute: state.outputRoute,
      inputDevice: state.inputDevice,
      micMuted: state.micMuted,
      spatialAudioSupported: state.spatialAudioSupported,
      sampleRateHz: state.sampleRateHz,
      noiseSuppressionActive: state.noiseSuppressionActive,
      platform: String(platform),
      source: String(source),
      measuredAt: nowFn(),
    };
  }

  function dispatch(listeners, payload) {
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch {
        // Isolate listener exceptions so remaining subscribers still receive events.
      }
    }
  }

  async function probeDarwinSystemProfiler() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
    timer.unref?.();

    try {
      const res = await runExec("system_profiler", ["SPAudioDataType", "-json"], {
        timeout: effectiveTimeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        signal: controller.signal,
      });
      const stdout = typeof res === "string" ? res : res?.stdout ?? "";
      return parseSystemProfilerAudioJson(stdout);
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async function readAudioState() {
    if (!useMockOnly && probeSystem && platform === "darwin") {
      const probed = await probeDarwinSystemProfiler();
      if (probed.ok) {
        state = normalizeAudioFields(
          {
            outputRoute: probed.outputRoute,
            inputDevice: probed.inputDevice,
            spatialAudioSupported: probed.spatialAudioSupported,
            sampleRateHz: probed.sampleRateHz,
            noiseSuppressionActive: probed.noiseSuppressionActive,
            // Preserve synced micMuted across hardware probes.
            micMuted: state.micMuted,
          },
          state,
        );
        lastSource = "darwin-system-profiler";
        return snapshot(lastSource);
      }
      lastSource = "darwin-fallback";
      return snapshot(lastSource);
    }

    return snapshot(useMockOnly ? "mock-fixture" : `${platform}-fallback`);
  }

  function syncMicMute(args = {}) {
    if (args?.userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "os-audio-state syncMicMute requires transient user activation (userActivation === true)",
      );
    }
    if (typeof args?.muted !== "boolean") {
      throw makeError(
        TypeError,
        "InvalidArgument",
        "os-audio-state syncMicMute requires a boolean 'muted' argument",
      );
    }

    state = {
      ...state,
      micMuted: args.muted,
    };
    const next = snapshot(useMockOnly ? "mock-fixture" : `${platform}-mic-sync`);
    dispatch(changeListeners, next);
    return {
      ok: true,
      ...next,
    };
  }

  function setMockState(nextState) {
    if (nextState === null || nextState === undefined) {
      useMockOnly = false;
      state = normalizeAudioFields(DEFAULT_AUDIO_STATE);
      lastSource = `${platform}-fallback`;
      const snap = snapshot(lastSource);
      dispatch(changeListeners, snap);
      return snap;
    }

    if (typeof nextState !== "object" || Array.isArray(nextState)) {
      throw makeError(TypeError, "InvalidArgument", "mockState must be an object or null");
    }

    useMockOnly = true;
    state = normalizeAudioFields(nextState, state);
    lastSource = "mock-fixture";
    const snap = snapshot(lastSource);
    dispatch(changeListeners, snap);
    return snap;
  }

  function emitHeadPose(delta = {}) {
    const normalized = normalizeHeadPoseDelta(delta, nowFn());
    dispatch(headPoseListeners, normalized);
    return normalized;
  }

  return {
    name: "os-audio-state",
    schemaVersion: 1,
    description:
      "Cross-platform OS audio routing, user-activation-gated mic-mute sync, and spatial audio head-pose delta event transport.",
    schemaText: [
      'call("os-audio-state", "readAudioState", {}) -> Promise<{ outputRoute: string, inputDevice: string, micMuted: boolean, spatialAudioSupported: boolean, sampleRateHz: number, noiseSuppressionActive: boolean, platform: string, source: string, measuredAt: number }>',
      'call("os-audio-state", "syncMicMute", { muted: boolean, userActivation: boolean }) -> Promise<{ ok: true, micMuted: boolean, outputRoute: string, inputDevice: string, spatialAudioSupported: boolean, sampleRateHz: number, noiseSuppressionActive: boolean, platform: string, source: string, measuredAt: number }> (throws UserActivationRequired unless userActivation === true)',
      'call("os-audio-state", "setMockState", object | null) -> Promise<AudioState>',
      'call("os-audio-state", "emitHeadPose", { yawRad?: number, pitchRad?: number, rollRad?: number, deltaYawRad?: number, deltaPitchRad?: number, deltaRollRad?: number, confidence?: number }) -> Promise<HeadPoseDelta>',
      'subscribe("os-audio-state", "change", (state) => void) -> () => void',
      'subscribe("os-audio-state", "headpose", (poseDelta) => void) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "readAudioState") {
        return readAudioState();
      }
      if (method === "syncMicMute") {
        return syncMicMute(args);
      }
      if (method === "setMockState") {
        return setMockState(args);
      }
      if (method === "emitHeadPose") {
        return emitHeadPose(args);
      }
      throw new Error(`Unsupported os-audio-state method: ${method}`);
    },

    subscribe(event, paramsOrHandler, maybeEmit, maybeSignal) {
      if (event !== "change" && event !== "headpose") {
        throw new Error(`Unsupported os-audio-state subscription: ${event}`);
      }
      const { emit, signal } = resolveSubscribeArgs(paramsOrHandler, maybeEmit, maybeSignal);
      if (typeof emit !== "function") {
        throw new TypeError("os-audio-state subscribe requires a handler function");
      }
      if (signal?.aborted) {
        return () => {};
      }

      const targetSet = event === "headpose" ? headPoseListeners : changeListeners;
      let active = true;
      const wrapped = (payload) => {
        if (active) emit(payload);
      };
      targetSet.add(wrapped);

      const stop = () => {
        if (!active) return;
        active = false;
        targetSet.delete(wrapped);
        signal?.removeEventListener("abort", stop);
      };

      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const osAudioStateTransport = createOsAudioStateTransport();
export default osAudioStateTransport;
