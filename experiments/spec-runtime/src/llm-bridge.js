import { streamText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { verifySynthesizedShim } from "./verifier.js";

export async function streamModelText({
  model,
  instructions,
  messages,
  prompt,
  onReasoningDelta,
  onTextDelta,
}) {
  const result = streamText({
    model,
    instructions,
    ...(messages ? { messages } : { prompt }),
  });

  let fullText = "";
  for await (const part of result.fullStream) {
    if (part.type === "reasoning-delta") {
      onReasoningDelta?.(part.text || "");
    } else if (part.type === "text-delta") {
      const chunk = part.text || "";
      if (chunk) {
        fullText += chunk;
        onTextDelta?.(chunk);
      }
    } else if (part.type === "error") {
      throw part.error instanceof Error ? part.error : new Error(String(part.error));
    }
  }
  if (!fullText) {
    fullText = await result.text;
  }
  return fullText;
}

export const MODEL_CATALOG = {
  google: {
    label: "Google Gemini",
    defaultModel: "gemini-4-hydrogen",
    defaultGoogleApi: "interactions",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
    models: [
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Default: fast coding & agentic)", alias: "hydrogen" },
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon (Frontier reasoning & architecture)", alias: "carbon" },
      { id: "gemini-4-argon", label: "Gemini 4 Argon (Heavy coding & formal logic)", alias: "argon" },
      { id: "gemini-4-neon", label: "Gemini 4 Neon (Deep long-spec analysis)", alias: "neon" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Speed-first workhorse)", alias: "3.8-flash" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Ultra-low latency & free tier)", alias: "flash-lite" },
    ],
  },
  anthropic: {
    label: "Anthropic Claude",
    defaultModel: "claude-sonnet-5-5",
    envKeys: ["ANTHROPIC_API_KEY"],
    models: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (Default: fast coding)", alias: "sonnet" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 (Frontier coding & agents)", alias: "opus" },
      { id: "claude-fable-5-2", label: "Claude Fable 5.2 (Long-horizon reasoning)", alias: "fable" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (Low-latency utility)", alias: "haiku" },
    ],
  },
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-6.1-sol",
    envKeys: ["OPENAI_API_KEY"],
    models: [
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol (Default: balanced coding & agents)", alias: "sol" },
      { id: "gpt-6-astra", label: "GPT-6 Astra (Frontier reasoning & code)", alias: "astra" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra (Fast general & computer use)", alias: "terra" },
      { id: "gpt-6-luna", label: "GPT-6 Luna (High-throughput / low cost)", alias: "luna" },
      { id: "gpt-6-sol", label: "GPT-6 Sol (Previous Sol snapshot)", alias: "gpt-6-sol" },
    ],
  },
  groq: {
    label: "Groq",
    defaultModel: "openai/gpt-oss-120b",
    envKeys: ["GROQ_API_KEY"],
    models: [
      { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B (Default: frontier open-weight)", alias: "gpt-oss-120b" },
      { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B (~1000 tok/s structured code)", alias: "gpt-oss-20b" },
      { id: "qwen/qwen3-32b", label: "Qwen 3 32B", alias: "qwen3-32b" },
      { id: "meta-llama/llama-4-maverick-17b-128e-instruct", label: "Llama 4 Maverick 17B", alias: "llama-4-maverick" },
      { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B Versatile", alias: "llama-3.3-70b" },
    ],
  },
  ollama: {
    label: "Ollama (Local)",
    defaultModel: "qwen3-coder:latest",
    envKeys: ["OLLAMA_BASE_URL"],
    models: [
      { id: "qwen3-coder:latest", label: "Qwen3 Coder (Default local coder)", alias: "qwen3-coder" },
      { id: "qwen2.5-coder:14b", label: "Qwen2.5 Coder 14B" },
      { id: "deepseek-r1:14b", label: "DeepSeek R1 14B" },
    ],
  },
  mock: {
    label: "Offline Deterministic Mock",
    defaultModel: "deterministic-mock-v1",
    envKeys: [],
    models: [
      { id: "deterministic-mock-v1", label: "Deterministic Spec Verifier Synthesizer", alias: "mock" },
    ],
  },
};

export const MODEL_ALIASES = Object.freeze(
  Object.entries(MODEL_CATALOG).reduce((acc, [provider, cfg]) => {
    for (const m of cfg.models) {
      if (m.alias) acc[m.alias.toLowerCase()] = { provider, model: m.id };
    }
    return acc;
  }, {}),
);

export function detectAvailableProviders(env = process.env) {
  return {
    google: Boolean(env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY),
    anthropic: Boolean(env.ANTHROPIC_API_KEY),
    openai: Boolean(env.OPENAI_API_KEY),
    groq: Boolean(env.GROQ_API_KEY),
    ollama: Boolean(env.OLLAMA_BASE_URL),
    mock: true,
  };
}

function inferProviderFromModelId(modelId) {
  const m = String(modelId || "").toLowerCase();
  if (!m) return null;
  if (m.startsWith("gemini-")) return "google";
  if (m.startsWith("claude-")) return "anthropic";
  if (m.startsWith("openai/gpt-oss") || m.startsWith("llama-") || m.startsWith("meta-llama/") || m.startsWith("qwen/")) {
    return "groq";
  }
  if (m.startsWith("gpt-6") || m.startsWith("gpt-5") || m.startsWith("gpt-4") || m.startsWith("o3") || m.startsWith("o4")) {
    return "openai";
  }
  if (m === "deterministic-mock-v1") return "mock";
  return null;
}

function normalizeProviderName(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s === "gemini") return "google";
  return Object.prototype.hasOwnProperty.call(MODEL_CATALOG, s) ? s : "";
}

function resolveGoogleApiMode(opts = {}, env = process.env) {
  const raw = String(opts.googleApi || env.SPEC_GOOGLE_API || "interactions").trim().toLowerCase();
  return raw === "generatecontent" || raw === "generate-content" ? "generateContent" : "interactions";
}

export function resolveProvider(env = process.env, opts = {}) {
  let requestedProvider = normalizeProviderName(opts.provider || env.SPEC_LLM_PROVIDER || "");
  let requestedModel = String(opts.model || env.SPEC_LLM_MODEL || "").trim();

  if (opts.mock === true || requestedProvider === "mock" || requestedModel.toLowerCase() === "mock") {
    return { provider: "mock", model: MODEL_CATALOG.mock.defaultModel, googleApi: null };
  }

  if (requestedModel) {
    const aliasHit = MODEL_ALIASES[requestedModel.toLowerCase()];
    if (aliasHit) {
      requestedModel = aliasHit.model;
      if (!requestedProvider) requestedProvider = aliasHit.provider;
    } else if (!requestedProvider) {
      requestedProvider = inferProviderFromModelId(requestedModel) || "";
    }
  }

  let provider = requestedProvider;
  if (!provider) {
    if (env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY) provider = "google";
    else if (env.ANTHROPIC_API_KEY) provider = "anthropic";
    else if (env.OPENAI_API_KEY) provider = "openai";
    else if (env.GROQ_API_KEY) provider = "groq";
    else if (env.OLLAMA_BASE_URL) provider = "ollama";
    else provider = "mock";
  }

  if (provider === "mock") {
    return { provider: "mock", model: MODEL_CATALOG.mock.defaultModel, googleApi: null };
  }

  const catalogEntry = MODEL_CATALOG[provider];
  const model = requestedModel || catalogEntry.defaultModel;
  const googleApi = provider === "google" ? resolveGoogleApiMode(opts, env) : null;
  return { provider, model, googleApi };
}

export function createModelInstance(config, env = process.env) {
  switch (config.provider) {
    case "google": {
      const apiKey = env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY;
      const google = createGoogleGenerativeAI({ apiKey });
      if (config.googleApi !== "generateContent" && typeof google.interactions === "function") {
        return google.interactions(config.model);
      }
      return google(config.model);
    }
    case "groq":
      return createGroq({ apiKey: env.GROQ_API_KEY })(config.model);
    case "anthropic":
      return createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(config.model);
    case "openai":
      return createOpenAI({ apiKey: env.OPENAI_API_KEY })(config.model);
    case "ollama": {
      const baseURL = String(env.OLLAMA_BASE_URL || "http://127.0.0.1:11434/v1").replace(/\/+$/, "");
      const ollama = createOpenAI({ baseURL, apiKey: env.OLLAMA_API_KEY || "ollama" });
      return typeof ollama.chat === "function" ? ollama.chat(config.model) : ollama(config.model);
    }
    default:
      throw new Error(`Unsupported LLM provider: ${config.provider}`);
  }
}

export function stripCodeFences(raw) {
  const s = String(raw || "").trim();
  const m = /^```(?:js|javascript)?\s*\n([\s\S]*?)\n```\s*$/i.exec(s);
  return m ? m[1].trim() : s;
}

export function synthesizeMock(spec) {
  const mountProp = String(spec.mount || "").replace(/^navigator\./, "") || "capability";

  if (spec.mount === "window.PressureObserver" || /\bPressureObserver\b/.test(String(spec.text || ""))) {
    return `(() => {
  class PressureRecord {
    #source;
    #state;
    #time;
    constructor(source, state, time) {
      this.#source = source;
      this.#state = state;
      this.#time = time;
    }
    get source() { return this.#source; }
    get state() { return this.#state; }
    get time() { return this.#time; }
    toJSON() {
      return { source: this.#source, state: this.#state, time: this.#time };
    }
  }

  class PressureObserver {
    #callback;
    #records = [];
    #observedSources = new Set();
    #unsub = null;

    static get knownSources() {
      return Object.freeze(["cpu"]);
    }

    constructor(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("PressureObserver constructor requires a callback function");
      }
      this.#callback = callback;
    }

    async observe(source, options = {}) {
      if (source !== "cpu") {
        throw new DOMException("Unsupported PressureSource: " + String(source), "NotSupportedError");
      }
      const interval = Number(options?.sampleInterval ?? 1000);
      if (!Number.isFinite(interval) || interval < 0) {
        throw new TypeError("sampleInterval must be a non-negative number");
      }
      this.disconnect();
      this.#observedSources.add("cpu");
      const intervalMs = Math.max(1000, interval);
      this.#unsub = window.__specRuntimeSubscribe("macos-thermal", "watch", { intervalMs }, (snap) => {
        if (!this.#observedSources.has("cpu")) return;
        const state = ["nominal", "fair", "serious", "critical"].includes(snap?.thermalState)
          ? snap.thermalState
          : "nominal";
        const rec = new PressureRecord("cpu", state, performance.now());
        this.#records.push(rec);
        const batch = this.#records.splice(0, this.#records.length);
        try {
          this.#callback(batch, this);
        } catch {}
      });
    }

    unobserve(source) {
      this.#observedSources.delete(source);
      if (this.#observedSources.size === 0) {
        this.disconnect();
      }
    }

    disconnect() {
      this.#observedSources.clear();
      this.#records.length = 0;
      if (this.#unsub) {
        try { this.#unsub(); } catch {}
        this.#unsub = null;
      }
    }

    takeRecords() {
      return this.#records.splice(0, this.#records.length);
    }
  }

  Object.defineProperty(window, "PressureRecord", { value: PressureRecord, configurable: true, enumerable: true, writable: true });
  Object.defineProperty(window, "PressureObserver", { value: PressureObserver, configurable: true, enumerable: true, writable: true });
})();`;
  }

  switch (spec.transport) {
    case "ble-gatt":
      return `(() => {
  const target = new EventTarget();
  let bpm = null;
  let sensorContact = null;
  let rrIntervals = [];
  let deviceName = null;
  let active = false;
  let unsub = null;

  function parseMeasurement(input) {
    const u8 = input instanceof Uint8Array
      ? input
      : ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : input instanceof ArrayBuffer
          ? new Uint8Array(input)
          : new Uint8Array(input || []);
    if (u8.byteLength < 2) throw new TypeError("Heart Rate Measurement payload too short");
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const flags = view.getUint8(0);
    const isUint16 = (flags & 0x01) !== 0;
    const contactSupported = (flags & 0x04) !== 0;
    const contactDetected = (flags & 0x02) !== 0;
    const hasEnergy = (flags & 0x08) !== 0;
    const hasRr = (flags & 0x10) !== 0;

    let offset = 1;
    const parsedBpm = isUint16 ? view.getUint16(offset, true) : view.getUint8(offset);
    offset += isUint16 ? 2 : 1;
    if (hasEnergy) offset += 2;

    const rr = [];
    if (hasRr) {
      while (offset + 1 < view.byteLength) {
        rr.push((view.getUint16(offset, true) / 1024) * 1000);
        offset += 2;
      }
    }
    return {
      bpm: parsedBpm,
      sensorContact: contactSupported ? contactDetected : null,
      rrIntervals: rr,
      rawBytes: Array.from(u8),
    };
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
    active = false;
  }

  async function start(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    const mode = options.mode === "native" ? "native" : "simulator";
    active = true;
    unsub = window.__specRuntimeSubscribe("ble-gatt", "subscribeCharacteristic", {
      serviceUuid: "180D",
      charUuid: "2A37",
      mode,
    }, (pkt) => {
      if (!pkt || typeof pkt !== "object") return;
      if (pkt.event === "error") {
        target.dispatchEvent(new CustomEvent("error", { detail: { message: pkt.message || "BLE error" } }));
        return;
      }
      if (pkt.event === "reading" && Array.isArray(pkt.bytes)) {
        const parsed = parseMeasurement(new Uint8Array(pkt.bytes));
        bpm = parsed.bpm;
        sensorContact = parsed.sensorContact;
        rrIntervals = parsed.rrIntervals;
        deviceName = pkt.deviceName || mode;
        target.dispatchEvent(new CustomEvent("reading", { detail: { ...parsed, deviceName, ts: pkt.ts || Date.now() } }));
      }
    });
    if (options.signal) {
      options.signal.addEventListener("abort", stop, { once: true });
    }
  }

  const api = {
    get bpm() { return bpm; },
    get sensorContact() { return sensorContact; },
    get rrIntervals() { return rrIntervals.slice(); },
    get deviceName() { return deviceName; },
    get active() { return active; },
    parseMeasurement,
    listDevices: (opts = {}) => window.__specRuntimeCall("ble-gatt", "listDevices", opts),
    start,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "macos-haptics":
      return `(() => {
  const VALID = new Set(["generic", "alignment", "levelChange"]);
  let cancelled = false;
  let lastTriggerAt = null;

  async function pulse(pattern = "generic") {
    const clean = String(pattern || "generic");
    if (!VALID.has(clean)) {
      throw new TypeError("Unsupported haptic pattern: " + clean);
    }
    const active = Boolean(window.__specCapturedUserActivation || (navigator.userActivation && navigator.userActivation.isActive));
    const res = await window.__specRuntimeCall("macos-haptics", "perform", {
      pattern: clean,
      userActivation: active,
    });
    lastTriggerAt = res?.ts || Date.now();
    return res;
  }

  function stop() {
    cancelled = true;
  }

  async function playPattern(patterns = [], intervalMs = 80, options = {}) {
    if (!Array.isArray(patterns)) throw new TypeError("patterns must be an array");
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    cancelled = false;
    const onAbort = () => { cancelled = true; };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const results = [];
    const waitMs = Math.max(55, Number(intervalMs) || 80);
    try {
      for (let i = 0; i < patterns.length; i += 1) {
        if (cancelled || options.signal?.aborted) break;
        results.push(await pulse(patterns[i]));
        if (i + 1 < patterns.length && !cancelled) {
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
      return results;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  const api = {
    patterns: ["generic", "alignment", "levelChange"],
    get lastTriggerAt() { return lastTriggerAt; },
    pulse,
    playPattern,
    stop,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "macos-thermal":
      return `(() => {
  const target = new EventTarget();
  let state = "nominal";
  let level = 0;
  let powerSource = "unknown";
  let batteryPercent = null;
  let charging = false;
  let lowPowerMode = false;
  let unsub = null;

  function applySnap(snap) {
    if (!snap || typeof snap !== "object") return snap;
    state = snap.thermalState || "nominal";
    level = Number(snap.thermalLevel || 0);
    powerSource = snap.powerSource || "unknown";
    batteryPercent = snap.batteryPercent ?? null;
    charging = Boolean(snap.charging);
    lowPowerMode = Boolean(snap.lowPowerMode);
    const out = { thermalState: state, thermalLevel: level, powerSource, batteryPercent, charging, lowPowerMode, remaining: snap.remaining || null, measuredAt: snap.measuredAt };
    target.dispatchEvent(new CustomEvent("change", { detail: out }));
    return out;
  }

  async function read() {
    const snap = await window.__specRuntimeCall("macos-thermal", "readSnapshot", {});
    return applySnap(snap);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  async function watch(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    const intervalMs = Math.max(1000, Number(options.intervalMs) || 2000);
    unsub = window.__specRuntimeSubscribe("macos-thermal", "watch", { intervalMs }, applySnap);
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get state() { return state; },
    get level() { return level; },
    get powerSource() { return powerSource; },
    get batteryPercent() { return batteryPercent; },
    get charging() { return charging; },
    get lowPowerMode() { return lowPowerMode; },
    read,
    watch,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "macos-ambient-light":
      return `(() => {
  const target = new EventTarget();
  let illuminance = 180;
  let level = "indoor";
  let brightnessStep = 0.6;
  let unsub = null;

  function applyReading(r) {
    if (!r || typeof r !== "object") return r;
    illuminance = Number(r.luxBucket ?? 180);
    level = String(r.level || "indoor");
    brightnessStep = Number(r.brightnessStep ?? 0.6);
    const out = { illuminance, level, brightnessStep, quantized: true, source: r.source || "host", measuredAt: r.measuredAt || Date.now() };
    target.dispatchEvent(new CustomEvent("reading", { detail: out }));
    return out;
  }

  async function read() {
    const snap = await window.__specRuntimeCall("macos-ambient-light", "readQuantized", {});
    return applyReading(snap);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  async function start(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    const intervalMs = Math.max(1000, Number(options.intervalMs) || 2000);
    unsub = window.__specRuntimeSubscribe("macos-ambient-light", "watch", { intervalMs }, applyReading);
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get illuminance() { return illuminance; },
    get level() { return level; },
    get brightnessStep() { return brightnessStep; },
    get quantized() { return true; },
    read,
    start,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-accelerator":
      return `(() => {
  let tier = "medium";
  let recommendedModelGb = 4;
  let backend = "cpu-only";
  let unifiedMemory = false;
  let platform = "unknown";
  let source = "default";
  let measuredAt = null;

  async function readBudget() {
    const snap = await window.__specRuntimeCall("os-accelerator", "readBudget", {});
    if (snap && typeof snap === "object") {
      tier = String(snap.tier || "medium");
      recommendedModelGb = Number(snap.recommendedModelGb || 4);
      backend = String(snap.backend || "cpu-only");
      unifiedMemory = Boolean(snap.unifiedMemory);
      platform = String(snap.platform || "unknown");
      source = String(snap.source || "host");
      measuredAt = Number(snap.measuredAt || Date.now());
    }
    return {
      tier,
      recommendedModelGb,
      backend,
      unifiedMemory,
      quantized: true,
      platform,
      source,
      measuredAt,
    };
  }

  const api = {
    get tier() { return tier; },
    get recommendedModelGb() { return recommendedModelGb; },
    get backend() { return backend; },
    get unifiedMemory() { return unifiedMemory; },
    get quantized() { return true; },
    get platform() { return platform; },
    get measuredAt() { return measuredAt; },
    readBudget,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-presence":
      return `(() => {
  const target = new EventTarget();
  let state = "active";
  let idleBucket = "active";
  let focusModeActive = false;
  let screenLocked = false;
  let platform = "unknown";
  let measuredAt = null;
  let watching = false;
  let unsub = null;

  function applyState(snap) {
    if (!snap || typeof snap !== "object") return snap;
    state = String(snap.state || "active");
    idleBucket = String(snap.idleBucket || "active");
    focusModeActive = Boolean(snap.focusModeActive);
    screenLocked = Boolean(snap.screenLocked);
    platform = String(snap.platform || "unknown");
    measuredAt = Number(snap.measuredAt || Date.now());
    const out = {
      state,
      idleBucket,
      focusModeActive,
      screenLocked,
      quantized: true,
      platform,
      source: snap.source || "host",
      measuredAt,
    };
    target.dispatchEvent(new CustomEvent("change", { detail: out }));
    return out;
  }

  async function readState() {
    const snap = await window.__specRuntimeCall("os-presence", "readState", {});
    return applyState(snap);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
    watching = false;
  }

  async function watch(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    const intervalMs = Math.max(1000, Number(options.intervalMs) || 2000);
    watching = true;
    unsub = window.__specRuntimeSubscribe("os-presence", "watch", { intervalMs }, applyState);
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get state() { return state; },
    get idleBucket() { return idleBucket; },
    get focusModeActive() { return focusModeActive; },
    get screenLocked() { return screenLocked; },
    get quantized() { return true; },
    get watching() { return watching; },
    readState,
    watch,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-mdns":
      return `(() => {
  const ALLOWED = new Set(["_http._tcp", "_ipp._tcp", "_matter._tcp", "_airplay._tcp", "_raop._tcp", "_googlecast._tcp"]);
  const target = new EventTarget();
  let devices = [];
  let watching = false;
  let unsub = null;

  function normalizeServiceType(raw) {
    const clean = raw === undefined ? "_http._tcp" : String(raw).trim().toLowerCase();
    if (!ALLOWED.has(clean)) {
      throw new TypeError("Disallowed mDNS serviceType: " + clean);
    }
    return clean;
  }

  function applyResult(res) {
    if (!res || typeof res !== "object") return res;
    if (Array.isArray(res.devices)) {
      devices = res.devices.map((d) => ({ ...d, capabilities: Array.isArray(d.capabilities) ? d.capabilities.slice() : [] }));
    }
    const out = {
      mode: res.mode || "simulator",
      serviceType: res.serviceType || "_http._tcp",
      devices: devices.slice(),
      redactedIps: true,
      ts: Number(res.ts || Date.now()),
    };
    target.dispatchEvent(new CustomEvent("discovered", { detail: out }));
    return out;
  }

  async function listServices(options = {}) {
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const serviceType = normalizeServiceType(options?.serviceType);
    const mode = options?.mode === "native" ? "native" : "simulator";
    const res = await window.__specRuntimeCall("os-mdns", "listServices", { serviceType, mode });
    return applyResult(res);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
    watching = false;
  }

  async function watchServices(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const serviceType = normalizeServiceType(options?.serviceType);
    const mode = options?.mode === "native" ? "native" : "simulator";
    const intervalMs = Math.max(250, Number(options?.intervalMs) || 3000);
    stop();
    watching = true;
    unsub = window.__specRuntimeSubscribe("os-mdns", "watchServices", { serviceType, mode, intervalMs }, applyResult);
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get devices() { return devices.slice(); },
    get redactedIps() { return true; },
    get watching() { return watching; },
    listServices,
    watchServices,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-app-intents":
      return `(() => {
  const BUILTINS = new Set([
    "calendar.readFreeBusyWindow",
    "clipboard.copyConcealed",
    "quicklook.describeFileType",
    "shortcut.previewRun",
  ]);
  let lastActionAt = null;
  let actions = [];

  function validateActionId(raw) {
    const clean = typeof raw === "string" ? raw.trim() : "";
    const isSafeShortcut = /^shortcut:[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/.test(clean);
    if (!clean || (!BUILTINS.has(clean) && !isSafeShortcut)) {
      throw new TypeError("ActionNotAllowed: " + clean);
    }
    return clean;
  }

  async function listActions(options = {}) {
    const mode = options?.mode === "simulator" ? "simulator" : "native";
    const res = await window.__specRuntimeCall("os-app-intents", "listActions", { mode });
    if (Array.isArray(res?.actions)) {
      actions = res.actions.slice();
    }
    return res;
  }

  async function invokeAction(actionId, params = {}) {
    const cleanId = validateActionId(actionId);
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const res = await window.__specRuntimeCall("os-app-intents", "invokeAction", {
      actionId: cleanId,
      params: params && typeof params === "object" ? params : {},
      userActivation,
    });
    lastActionAt = Number(res?.ts || Date.now());
    return res;
  }

  const api = {
    get actions() { return actions.slice(); },
    get lastActionAt() { return lastActionAt; },
    listActions,
    invokeAction,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-display-geometry":
      return `(() => {
  const target = new EventTarget();
  let screens = [];
  let screenCount = 0;
  let isMultiMonitor = false;
  let hdrCapable = false;
  let maxExtendedDynamicRange = 1;
  let watching = false;
  let unsub = null;

  function applyTopology(topo) {
    if (!topo || typeof topo !== "object") return topo;
    screens = Array.isArray(topo.screens) ? topo.screens.map((s) => ({ ...s, bounds: s.bounds ? { ...s.bounds } : undefined })) : [];
    screenCount = Number(topo.screenCount ?? screens.length);
    isMultiMonitor = Boolean(topo.isMultiMonitor ?? screenCount > 1);
    hdrCapable = Boolean(topo.hdrCapable);
    maxExtendedDynamicRange = Number(topo.maxExtendedDynamicRange ?? 1);
    const out = {
      available: topo.available !== false,
      platform: topo.platform || "unknown",
      source: topo.source || "host",
      screenCount,
      isMultiMonitor,
      hdrCapable,
      maxExtendedDynamicRange,
      primaryScreenId: topo.primaryScreenId ?? screens[0]?.id ?? null,
      screens: screens.slice(),
      measuredAt: Number(topo.measuredAt || Date.now()),
    };
    target.dispatchEvent(new CustomEvent("change", { detail: out }));
    return out;
  }

  async function readDisplays() {
    const topo = await window.__specRuntimeCall("os-display-geometry", "readDisplays", {});
    return applyTopology(topo);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
    watching = false;
  }

  async function watch(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    watching = true;
    unsub = window.__specRuntimeSubscribe("os-display-geometry", "change", {}, applyTopology);
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get screens() { return screens.slice(); },
    get screenCount() { return screenCount; },
    get isMultiMonitor() { return isMultiMonitor; },
    get hdrCapable() { return hdrCapable; },
    get maxExtendedDynamicRange() { return maxExtendedDynamicRange; },
    get watching() { return watching; },
    readDisplays,
    watch,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-audio-state":
      return `(() => {
  const target = new EventTarget();
  let outputRoute = "built-in-speaker";
  let inputDevice = "Built-in Microphone";
  let micMuted = false;
  let spatialAudioSupported = false;
  let sampleRateHz = 48000;
  let watching = false;
  let unsub = null;
  let unsubHeadPose = null;

  function applyAudio(st) {
    if (!st || typeof st !== "object") return st;
    outputRoute = String(st.outputRoute || "built-in-speaker");
    inputDevice = String(st.inputDevice || "Built-in Microphone");
    micMuted = Boolean(st.micMuted);
    spatialAudioSupported = Boolean(st.spatialAudioSupported);
    sampleRateHz = Number(st.sampleRateHz || 48000);
    const out = {
      ...st,
      outputRoute,
      inputDevice,
      micMuted,
      spatialAudioSupported,
      sampleRateHz,
      measuredAt: Number(st.measuredAt || Date.now()),
    };
    target.dispatchEvent(new CustomEvent("change", { detail: out }));
    return out;
  }

  async function readAudioState() {
    const st = await window.__specRuntimeCall("os-audio-state", "readAudioState", {});
    return applyAudio(st);
  }

  async function syncMicMute(muted) {
    if (typeof muted !== "boolean") throw new TypeError("muted must be a boolean");
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const res = await window.__specRuntimeCall("os-audio-state", "syncMicMute", { muted, userActivation });
    applyAudio(res);
    return res;
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
    if (unsubHeadPose) {
      try { unsubHeadPose(); } catch {}
      unsubHeadPose = null;
    }
    watching = false;
  }

  async function watch(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    watching = true;
    unsub = window.__specRuntimeSubscribe("os-audio-state", "change", {}, applyAudio);
    if (options.headpose) {
      unsubHeadPose = window.__specRuntimeSubscribe("os-audio-state", "headpose", {}, (pose) => {
        target.dispatchEvent(new CustomEvent("headpose", { detail: pose }));
      });
    }
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get outputRoute() { return outputRoute; },
    get inputDevice() { return inputDevice; },
    get micMuted() { return micMuted; },
    get spatialAudioSupported() { return spatialAudioSupported; },
    get sampleRateHz() { return sampleRateHz; },
    get watching() { return watching; },
    readAudioState,
    syncMicMute,
    watch,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-biometrics-attest":
      return `(() => {
  let algorithm = "ES256";
  let hardwareBackedAvailable = false;
  let lastVerifiedAt = null;

  async function getCapabilities() {
    const caps = await window.__specRuntimeCall("os-biometrics-attest", "getCapabilities", {});
    if (caps && typeof caps === "object") {
      algorithm = String(caps.algorithm || "ES256");
      hardwareBackedAvailable = Boolean(caps.hardwareBackedAvailable);
    }
    return caps;
  }

  async function verifyAndSign(challenge, options = {}) {
    if (typeof challenge !== "string" || !challenge.trim()) {
      throw new TypeError("challenge must be a non-empty string");
    }
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const res = await window.__specRuntimeCall("os-biometrics-attest", "verifyAndSign", {
      challenge: challenge.trim(),
      origin: options?.origin,
      userActivation,
    });
    lastVerifiedAt = Number(res?.verifiedAt || Date.now());
    return res;
  }

  const api = {
    get algorithm() { return algorithm; },
    get hardwareBackedAvailable() { return hardwareBackedAvailable; },
    get lastVerifiedAt() { return lastVerifiedAt; },
    getCapabilities,
    verifyAndSign,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-desktop-shell":
      return `(() => {
  const target = new EventTarget();
  let dockProgress = null;
  let badgeLabel = null;
  let registeredHotkeys = [];
  let unsub = null;

  async function getShellState() {
    const st = await window.__specRuntimeCall("os-desktop-shell", "getShellState", {});
    if (st && typeof st === "object") {
      dockProgress = st.dockProgress ?? null;
      badgeLabel = st.badgeLabel ?? null;
      registeredHotkeys = Array.isArray(st.registeredHotkeys) ? st.registeredHotkeys.slice() : [];
    }
    return st;
  }

  async function setDockProgress(progress, badge) {
    const res = await window.__specRuntimeCall("os-desktop-shell", "setDockProgress", { progress, badge });
    dockProgress = res?.dockProgress ?? null;
    badgeLabel = res?.badgeLabel ?? null;
    return res;
  }

  async function registerGlobalHotkey(accelerator, id) {
    return window.__specRuntimeCall("os-desktop-shell", "registerGlobalHotkey", { accelerator, id });
  }

  async function unregisterGlobalHotkey(options = {}) {
    return window.__specRuntimeCall("os-desktop-shell", "unregisterGlobalHotkey", options);
  }

  async function postNativeNotification(options = {}) {
    return window.__specRuntimeCall("os-desktop-shell", "postNativeNotification", options);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  async function watchHotkeys(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    unsub = window.__specRuntimeSubscribe("os-desktop-shell", "hotkey", {}, (evt) => {
      target.dispatchEvent(new CustomEvent("hotkey", { detail: evt }));
    });
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get dockProgress() { return dockProgress; },
    get badgeLabel() { return badgeLabel; },
    get registeredHotkeys() { return registeredHotkeys.slice(); },
    getShellState,
    setDockProgress,
    registerGlobalHotkey,
    unregisterGlobalHotkey,
    postNativeNotification,
    watchHotkeys,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-local-ai-vision":
      return `(() => {
  let backend = "apple-natural-language";
  let maxInputBytes = 8192;

  async function getCapabilities() {
    const caps = await window.__specRuntimeCall("os-local-ai-vision", "getCapabilities", {});
    if (caps && typeof caps === "object") {
      backend = String(caps.backend || backend);
      maxInputBytes = Number(caps.maxInputBytes || 8192);
    }
    return caps;
  }

  async function analyzeText(text, options = {}) {
    const payload = typeof text === "object" && text !== null ? text : { text, task: options?.task };
    return window.__specRuntimeCall("os-local-ai-vision", "analyzeText", payload);
  }

  async function ocrSample(options = {}) {
    return window.__specRuntimeCall("os-local-ai-vision", "ocrSample", options);
  }

  async function translatePreview(options = {}) {
    return window.__specRuntimeCall("os-local-ai-vision", "translatePreview", options);
  }

  const api = {
    get backend() { return backend; },
    get maxInputBytes() { return maxInputBytes; },
    getCapabilities,
    analyzeText,
    ocrSample,
    translatePreview,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-file-workspace":
      return `(() => {
  const target = new EventTarget();
  let files = [];
  let unsub = null;

  async function listWorkspace() {
    const res = await window.__specRuntimeCall("os-file-workspace", "listWorkspace", {});
    if (Array.isArray(res?.files)) files = res.files.slice();
    return res;
  }

  async function writeSampleFile(path, content = "", tags = []) {
    const payload = typeof path === "object" && path !== null ? path : { path, content, tags };
    return window.__specRuntimeCall("os-file-workspace", "writeSampleFile", payload);
  }

  async function setFinderTags(path, tags = []) {
    const payload = typeof path === "object" && path !== null ? path : { path, tags };
    return window.__specRuntimeCall("os-file-workspace", "setFinderTags", payload);
  }

  async function describeQuickLook(path) {
    const payload = typeof path === "object" && path !== null ? path : { path };
    return window.__specRuntimeCall("os-file-workspace", "describeQuickLook", payload);
  }

  async function moveToTrash(path) {
    const payload = typeof path === "object" && path !== null ? path : { path };
    return window.__specRuntimeCall("os-file-workspace", "moveToTrash", payload);
  }

  async function restoreFromTrash(trashIdOrOpts) {
    const payload = typeof trashIdOrOpts === "object" && trashIdOrOpts !== null ? trashIdOrOpts : { trashId: trashIdOrOpts };
    return window.__specRuntimeCall("os-file-workspace", "restoreFromTrash", payload);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  const api = {
    get files() { return files.slice(); },
    listWorkspace,
    writeSampleFile,
    setFinderTags,
    describeQuickLook,
    moveToTrash,
    restoreFromTrash,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-continuity-network":
      return `(() => {
  const target = new EventTarget();
  let status = "satisfied";
  let interfaceClass = "wifi";
  let isExpensive = false;
  let isConstrained = false;
  let unsub = null;

  function applyPath(p) {
    if (!p || typeof p !== "object") return p;
    status = String(p.status || "satisfied");
    interfaceClass = String(p.interfaceClass || "wifi");
    isExpensive = Boolean(p.isExpensive);
    isConstrained = Boolean(p.isConstrained);
    const out = { status, interfaceClass, isExpensive, isConstrained, supportsDns: Boolean(p.supportsDns ?? true) };
    target.dispatchEvent(new CustomEvent("pathchange", { detail: out }));
    return out;
  }

  async function readNetworkPath(options = {}) {
    const res = await window.__specRuntimeCall("os-continuity-network", "readNetworkPath", options);
    return applyPath(res);
  }

  async function createHandoffActivity(options = {}) {
    return window.__specRuntimeCall("os-continuity-network", "createHandoffActivity", options);
  }

  async function copyConcealedClipboard(text, options = {}) {
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const payload = typeof text === "object" && text !== null
      ? { ...text, userActivation }
      : { text, ttlMs: options?.ttlMs, userActivation };
    return window.__specRuntimeCall("os-continuity-network", "copyConcealedClipboard", payload);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  async function watchPath(options = {}) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    unsub = window.__specRuntimeSubscribe("os-continuity-network", "pathChange", { intervalMs: Math.max(1000, Number(options.intervalMs) || 2000) }, applyPath);
    if (options.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get status() { return status; },
    get interfaceClass() { return interfaceClass; },
    get isExpensive() { return isExpensive; },
    get isConstrained() { return isConstrained; },
    readNetworkPath,
    createHandoffActivity,
    copyConcealedClipboard,
    watchPath,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "os-security-devices":
      return `(() => {
  let devices = [];

  async function listSecurityDevices() {
    const res = await window.__specRuntimeCall("os-security-devices", "listSecurityDevices", {});
    if (Array.isArray(res)) devices = res.slice();
    return res;
  }

  async function requestSafeOperation(deviceId, operation, options = {}) {
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const payload = typeof deviceId === "object" && deviceId !== null
      ? { ...deviceId, userActivation }
      : { deviceId, operation, challenge: options?.challenge, userActivation };
    return window.__specRuntimeCall("os-security-devices", "requestSafeOperation", payload);
  }

  const api = {
    get devices() { return devices.slice(); },
    listSecurityDevices,
    requestSafeOperation,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "win-shell-npu":
      return `(() => {
  const target = new EventTarget();
  const VALID_PROGRESS = new Set(["none", "indeterminate", "normal", "error", "paused"]);
  let npuTier = "copilot-plus-40tops";
  let nativePlatform = "win32";
  let simulated = true;
  let unsub = null;

  async function getCapabilities() {
    const caps = await window.__specRuntimeCall("win-shell-npu", "getCapabilities", {});
    if (caps && typeof caps === "object") {
      nativePlatform = String(caps.nativePlatform || "win32");
      simulated = Boolean(caps.simulated);
    }
    return caps;
  }

  async function setTaskbarOverlay(options = {}) {
    const progressState = String(options?.progressState ?? "none");
    if (!VALID_PROGRESS.has(progressState)) {
      throw new TypeError("Invalid progressState: " + progressState);
    }
    return window.__specRuntimeCall("win-shell-npu", "setTaskbarOverlay", {
      progressState,
      progressValue: options?.progressValue ?? null,
      badge: options?.badge ?? "",
    });
  }

  async function setJumpList(tasks = []) {
    const list = Array.isArray(tasks) ? tasks : Array.isArray(tasks?.tasks) ? tasks.tasks : null;
    if (!list) throw new TypeError("tasks must be an array");
    return window.__specRuntimeCall("win-shell-npu", "setJumpList", { tasks: list });
  }

  async function listAppActions() {
    return window.__specRuntimeCall("win-shell-npu", "listAppActions", {});
  }

  async function invokeAppAction(actionId, params = {}) {
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const payload = typeof actionId === "object" && actionId !== null
      ? { ...actionId, userActivation }
      : { actionId, params: params && typeof params === "object" ? params : {}, userActivation };
    return window.__specRuntimeCall("win-shell-npu", "invokeAppAction", payload);
  }

  async function readNpuBudget() {
    const res = await window.__specRuntimeCall("win-shell-npu", "readNpuBudget", {});
    if (res && typeof res === "object") {
      npuTier = String(res.npuTier || npuTier);
      simulated = Boolean(res.simulated);
    }
    return res;
  }

  async function writeRecallExcludedClipboard(text) {
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const payload = typeof text === "object" && text !== null ? { ...text, userActivation } : { text, userActivation };
    return window.__specRuntimeCall("win-shell-npu", "writeRecallExcludedClipboard", payload);
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  async function watchActions(options = {}) {
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    unsub = window.__specRuntimeSubscribe("win-shell-npu", "action", {}, (evt) => {
      target.dispatchEvent(new CustomEvent("action", { detail: evt }));
    });
    if (options?.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get nativePlatform() { return nativePlatform; },
    get simulated() { return simulated; },
    get npuTier() { return npuTier; },
    getCapabilities,
    setTaskbarOverlay,
    setJumpList,
    listAppActions,
    invokeAppAction,
    readNpuBudget,
    writeRecallExcludedClipboard,
    watchActions,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "linux-portal-pipewire":
      return `(() => {
  const target = new EventTarget();
  const VALID_MPRIS = new Set(["Playing", "Paused", "Stopped"]);
  let nativePlatform = "linux";
  let simulated = true;
  let nodes = [];
  let unsub = null;

  async function getPortalCapabilities() {
    const caps = await window.__specRuntimeCall("linux-portal-pipewire", "getPortalCapabilities", {});
    if (caps && typeof caps === "object") {
      nativePlatform = String(caps.nativePlatform || "linux");
      simulated = Boolean(caps.simulated);
    }
    return caps;
  }

  async function listPipeWireNodes() {
    const res = await window.__specRuntimeCall("linux-portal-pipewire", "listPipeWireNodes", {});
    if (Array.isArray(res?.nodes)) nodes = res.nodes.slice();
    return res;
  }

  async function readWaylandSession() {
    return window.__specRuntimeCall("linux-portal-pipewire", "readWaylandSession", {});
  }

  async function publishMprisMetadata(metadata = {}) {
    const playbackStatus = String(metadata?.playbackStatus ?? "");
    if (!VALID_MPRIS.has(playbackStatus)) {
      throw new TypeError("Invalid MPRIS playbackStatus: " + playbackStatus);
    }
    return window.__specRuntimeCall("linux-portal-pipewire", "publishMprisMetadata", {
      title: String(metadata?.title ?? ""),
      artist: String(metadata?.artist ?? ""),
      playbackStatus,
    });
  }

  function stop() {
    if (unsub) {
      try { unsub(); } catch {}
      unsub = null;
    }
  }

  async function watchGraph(options = {}) {
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    stop();
    unsub = window.__specRuntimeSubscribe("linux-portal-pipewire", "graphChange", {}, (evt) => {
      if (Array.isArray(evt?.nodes)) nodes = evt.nodes.slice();
      target.dispatchEvent(new CustomEvent("graphchange", { detail: evt }));
    });
    if (options?.signal) options.signal.addEventListener("abort", stop, { once: true });
  }

  const api = {
    get nativePlatform() { return nativePlatform; },
    get simulated() { return simulated; },
    get nodes() { return nodes.slice(); },
    getPortalCapabilities,
    listPipeWireNodes,
    readWaylandSession,
    publishMprisMetadata,
    watchGraph,
    stop,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true });
})();`;

    case "none":
    case "pure-js":
    case "":
    case undefined:
    case null:
      return synthesizePureSoftwareMock(spec, mountProp);

    default:
      throw new Error(`No mock synthesizer defined for transport '${spec.transport}'`);
  }
}

export function synthesizePureSoftwareMock(spec, mountPropOverride = "") {
  const mount = String(spec?.mount || "");
  const mountProp = mountPropOverride || mount.replace(/^(?:navigator|window)\./, "") || "primitive";
  const slug = String(spec?.slug || "").toLowerCase();
  const text = String(spec?.text || spec?.idl || "");

  if (mount === "navigator.signals" || slug === "tc39-signals" || /\bSignalGraph\b|\btc39-signals\b/i.test(text)) {
    return `(() => {
  let activeObserver = null;
  let batchDepth = 0;
  const pendingEffects = new Set();
  const evaluatingStack = new Set();
  let stateCount = 0;
  let computedCount = 0;
  let effectCount = 0;

  function flushEffects() {
    if (batchDepth > 0) return;
    while (pendingEffects.size > 0) {
      const queue = [...pendingEffects];
      pendingEffects.clear();
      for (const eff of queue) {
        if (!eff.disposed) eff.run();
      }
    }
  }

  function state(initialValue) {
    let value = initialValue;
    const subscribers = new Set();
    stateCount += 1;
    return {
      get() {
        if (activeObserver) {
          subscribers.add(activeObserver);
          activeObserver.deps.add(subscribers);
        }
        return value;
      },
      set(nextValue) {
        if (Object.is(value, nextValue)) return value;
        value = nextValue;
        for (const sub of [...subscribers]) sub.markDirty();
        flushEffects();
        return value;
      },
    };
  }

  function computed(fn) {
    if (typeof fn !== "function") throw new TypeError("computed() requires a function");
    computedCount += 1;
    let cachedValue;
    let dirty = true;
    const subscribers = new Set();
    const node = {
      deps: new Set(),
      markDirty() {
        if (!dirty) {
          dirty = true;
          for (const sub of [...subscribers]) sub.markDirty();
        }
      },
    };
    return {
      get() {
        if (evaluatingStack.has(node)) {
          throw new Error("Signal cycle detected while evaluating computed signal");
        }
        if (activeObserver) {
          subscribers.add(activeObserver);
          activeObserver.deps.add(subscribers);
        }
        if (dirty) {
          for (const depSet of node.deps) depSet.delete(node);
          node.deps.clear();
          const prev = activeObserver;
          activeObserver = node;
          evaluatingStack.add(node);
          try {
            cachedValue = fn();
            dirty = false;
          } finally {
            evaluatingStack.delete(node);
            activeObserver = prev;
          }
        }
        return cachedValue;
      },
    };
  }

  function effect(fn) {
    if (typeof fn !== "function") throw new TypeError("effect() requires a function");
    effectCount += 1;
    const eff = {
      deps: new Set(),
      disposed: false,
      markDirty() {
        if (!eff.disposed) pendingEffects.add(eff);
      },
      run() {
        if (eff.disposed) return;
        for (const depSet of eff.deps) depSet.delete(eff);
        eff.deps.clear();
        const prev = activeObserver;
        activeObserver = eff;
        try {
          fn();
        } finally {
          activeObserver = prev;
        }
      },
    };
    eff.run();
    return () => {
      if (eff.disposed) return;
      eff.disposed = true;
      pendingEffects.delete(eff);
      for (const depSet of eff.deps) depSet.delete(eff);
      eff.deps.clear();
    };
  }

  function batch(fn) {
    if (typeof fn !== "function") throw new TypeError("batch() requires a function");
    batchDepth += 1;
    try {
      return fn();
    } finally {
      batchDepth = Math.max(0, batchDepth - 1);
      flushEffects();
    }
  }

  function getStats() {
    return { states: stateCount, computeds: computedCount, effects: effectCount, batchDepth };
  }

  const api = {
    get stateCount() { return stateCount; },
    get computedCount() { return computedCount; },
    get effectCount() { return effectCount; },
    state,
    computed,
    effect,
    batch,
    getStats,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
  }

  if (mount === "navigator.taskPool" || slug === "task-scheduler-pool" || /\bTaskSchedulerPool\b/i.test(text)) {
    return `(() => {
  const PRIORITY_WEIGHT = { "user-blocking": 0, "user-visible": 1, background: 2 };
  const queue = [];
  let completed = 0;
  let aborted = 0;
  let draining = false;
  let nextSeq = 0;

  function scheduleDrain() {
    if (draining) return;
    draining = true;
    queueMicrotask(async () => {
      try {
        while (queue.length > 0) {
          queue.sort((a, b) => a.weight - b.weight || a.seq - b.seq);
          const item = queue.shift();
          if (!item || item.cancelled) continue;
          if (item.signal?.aborted) {
            aborted += 1;
            item.reject(new DOMException("Aborted", "AbortError"));
            continue;
          }
          try {
            const val = await item.fn();
            completed += 1;
            item.resolve(val);
          } catch (err) {
            item.reject(err);
          }
        }
      } finally {
        draining = false;
        if (queue.length > 0) scheduleDrain();
      }
    });
  }

  function postTask(callback, options = {}) {
    if (typeof callback !== "function") {
      return Promise.reject(new TypeError("postTask() requires a callback function"));
    }
    const priority = options?.priority === undefined ? "user-visible" : String(options.priority);
    if (!Object.prototype.hasOwnProperty.call(PRIORITY_WEIGHT, priority)) {
      return Promise.reject(new TypeError("Invalid task priority: " + priority));
    }
    const signal = options?.signal || null;
    if (signal?.aborted) {
      aborted += 1;
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }
    return new Promise((resolve, reject) => {
      const entry = {
        seq: ++nextSeq,
        weight: PRIORITY_WEIGHT[priority],
        fn: callback,
        signal,
        cancelled: false,
        resolve,
        reject,
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", () => {
          if (entry.cancelled) return;
          entry.cancelled = true;
          const idx = queue.indexOf(entry);
          if (idx >= 0) queue.splice(idx, 1);
          aborted += 1;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      }
      queue.push(entry);
      scheduleDrain();
    });
  }

  function yieldControl() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function getStats() {
    return { queued: queue.length, completed, aborted };
  }

  function stop() {
    while (queue.length > 0) {
      const item = queue.shift();
      item.cancelled = true;
      aborted += 1;
      item.reject(new DOMException("Aborted", "AbortError"));
    }
  }

  const api = {
    get queued() { return queue.length; },
    get completed() { return completed; },
    get aborted() { return aborted; },
    postTask,
    yield: yieldControl,
    getStats,
    stop,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
  }

  if (mount === "navigator.domParts" || slug === "dom-parts-template" || /\bDomPartsTemplate\b/i.test(text)) {
    return `(() => {
  let childParts = 0;
  let attributeParts = 0;
  let commits = 0;

  function createChildNodePart(targetNode) {
    if (!targetNode || typeof targetNode !== "object") {
      throw new TypeError("createChildNodePart() requires a target node object");
    }
    childParts += 1;
    let currentValue = "";
    return {
      get value() { return currentValue; },
      commit(value) {
        commits += 1;
        if (value && typeof value === "object" && typeof targetNode.replaceChildren === "function") {
          targetNode.replaceChildren(value);
          currentValue = value;
          return currentValue;
        }
        const textVal = value === null || value === undefined ? "" : String(value);
        targetNode.textContent = textVal;
        currentValue = textVal;
        return currentValue;
      },
    };
  }

  function createAttributePart(targetNode, attrName) {
    if (!targetNode || typeof targetNode !== "object") {
      throw new TypeError("createAttributePart() requires a target node object");
    }
    const cleanAttr = typeof attrName === "string" ? attrName.trim() : "";
    if (!cleanAttr || !/^[a-z][a-z0-9:-]{0,63}$/i.test(cleanAttr) || /^on/i.test(cleanAttr) || cleanAttr.toLowerCase() === "srcdoc") {
      throw new TypeError("Disallowed or invalid attribute name: " + cleanAttr);
    }
    attributeParts += 1;
    let currentValue = null;
    return {
      get name() { return cleanAttr; },
      get value() { return currentValue; },
      commit(value) {
        commits += 1;
        if (value === null || value === undefined) {
          if (typeof targetNode.removeAttribute === "function") targetNode.removeAttribute(cleanAttr);
          currentValue = null;
          return null;
        }
        const strVal = String(value);
        if (typeof targetNode.setAttribute === "function") targetNode.setAttribute(cleanAttr, strVal);
        currentValue = strVal;
        return strVal;
      },
    };
  }

  function getStats() {
    return { childParts, attributeParts, commits, zeroHtmlSinks: true };
  }

  const api = {
    get childParts() { return childParts; },
    get attributeParts() { return attributeParts; },
    get commits() { return commits; },
    createChildNodePart,
    createAttributePart,
    getStats,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
  }

  if (mount === "navigator.privateTelemetry" || slug === "local-dp-telemetry" || /\bLocalDpTelemetry\b/i.test(text)) {
    return `(() => {
  let maxEpsilon = 2.0;
  let spentEpsilon = 0;
  let recordsCount = 0;
  let seed = 1337;

  function nextSignedNoise(scale) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u = (seed / 0xffffffff) - 0.5;
    const sign = u < 0 ? -1 : 1;
    return -scale * sign * Math.log(Math.max(1e-6, 1 - 2 * Math.abs(u)));
  }

  function configure(options = {}) {
    const nextMax = Number(options?.maxEpsilon ?? 2.0);
    if (!Number.isFinite(nextMax) || nextMax <= 0) {
      throw new RangeError("maxEpsilon must be a positive finite number");
    }
    maxEpsilon = nextMax;
    spentEpsilon = 0;
    recordsCount = 0;
    return getBudget();
  }

  function record(metricName, value, options = {}) {
    const name = typeof metricName === "string" ? metricName.trim() : "";
    if (!name) throw new TypeError("metricName must be a non-empty string");
    const numVal = Number(value);
    if (!Number.isFinite(numVal)) throw new TypeError("value must be a finite number");
    const epsilonCost = Number(options?.epsilonCost ?? 0.5);
    if (!Number.isFinite(epsilonCost) || epsilonCost <= 0) {
      throw new RangeError("epsilonCost must be a positive finite number");
    }
    if (spentEpsilon + epsilonCost > maxEpsilon + 1e-9) {
      const err = new Error("BudgetExceededError: local differential privacy epsilon budget exhausted");
      err.name = "BudgetExceededError";
      err.code = "BudgetExceededError";
      throw err;
    }
    spentEpsilon = Math.round((spentEpsilon + epsilonCost) * 1e6) / 1e6;
    recordsCount += 1;
    const noisedValue = Math.round((numVal + nextSignedNoise(1 / epsilonCost)) * 100) / 100;
    return {
      metricName: name,
      noisedValue,
      epsilonCost,
      remainingEpsilon: Math.max(0, Math.round((maxEpsilon - spentEpsilon) * 1e6) / 1e6),
      quantized: true,
      ts: Date.now(),
    };
  }

  function getBudget() {
    return {
      maxEpsilon,
      spentEpsilon,
      remainingEpsilon: Math.max(0, Math.round((maxEpsilon - spentEpsilon) * 1e6) / 1e6),
      recordsCount,
    };
  }

  function reset() {
    spentEpsilon = 0;
    recordsCount = 0;
    return getBudget();
  }

  const api = {
    get maxEpsilon() { return maxEpsilon; },
    get spentEpsilon() { return spentEpsilon; },
    get remainingEpsilon() { return Math.max(0, Math.round((maxEpsilon - spentEpsilon) * 1e6) / 1e6); },
    get recordsCount() { return recordsCount; },
    configure,
    record,
    getBudget,
    reset,
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
  }

  if (mount === "navigator.modelContext" || slug === "webmcp-tool-context" || /\bModelContext\b/i.test(text)) {
    return `(() => {
  const target = new EventTarget();
  const tools = new Map();

  function validateArgsAgainstSchema(schema, args) {
    if (!schema || typeof schema !== "object") return;
    const input = args && typeof args === "object" ? args : {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!(reqKey in input) || input[reqKey] === undefined) {
          throw new TypeError("Missing required tool argument: " + reqKey);
        }
      }
    }
    if (schema.properties && typeof schema.properties === "object") {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (!(key in input) || input[key] === undefined) continue;
        const expectedType = propSchema?.type;
        if (expectedType === "string" && typeof input[key] !== "string") {
          throw new TypeError("Tool argument '" + key + "' must be a string");
        }
        if (expectedType === "number" && (typeof input[key] !== "number" || !Number.isFinite(input[key]))) {
          throw new TypeError("Tool argument '" + key + "' must be a finite number");
        }
        if (expectedType === "boolean" && typeof input[key] !== "boolean") {
          throw new TypeError("Tool argument '" + key + "' must be a boolean");
        }
      }
    }
  }

  function registerTool(toolDef) {
    if (!toolDef || typeof toolDef !== "object") {
      throw new TypeError("registerTool() requires a tool definition object");
    }
    const name = typeof toolDef.name === "string" ? toolDef.name.trim() : "";
    if (!name || !/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
      throw new TypeError("Invalid tool name: " + name);
    }
    if (typeof toolDef.execute !== "function") {
      throw new TypeError("registerTool() requires an execute function");
    }
    tools.set(name, {
      name,
      description: String(toolDef.description || "").trim(),
      inputSchema: toolDef.inputSchema && typeof toolDef.inputSchema === "object" ? toolDef.inputSchema : { type: "object" },
      execute: toolDef.execute,
    });
    target.dispatchEvent(new CustomEvent("toolschange", { detail: { action: "register", name } }));
    return { name, isPolyfill: true };
  }

  function unregisterTool(name) {
    const clean = String(name || "").trim();
    const removed = tools.delete(clean);
    if (removed) {
      target.dispatchEvent(new CustomEvent("toolschange", { detail: { action: "unregister", name: clean } }));
    }
    return removed;
  }

  function listTools() {
    return [...tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      isPolyfill: true,
    }));
  }

  async function invokeTool(name, args = {}, options = {}) {
    if (options?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const clean = String(name || "").trim();
    const entry = tools.get(clean);
    if (!entry) {
      throw new TypeError("Unknown registered tool: " + clean);
    }
    validateArgsAgainstSchema(entry.inputSchema, args);
    return entry.execute(args && typeof args === "object" ? args : {}, { signal: options?.signal || null });
  }

  function clear() {
    tools.clear();
  }

  const api = {
    get isPolyfill() { return true; },
    get toolCount() { return tools.size; },
    registerTool,
    unregisterTool,
    listTools,
    invokeTool,
    clear,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
  }

  return `(() => {
  const api = {
    isPolyfill: true,
    getState() { return { ok: true, pureJs: true, mount: ${JSON.stringify(mount)} }; },
  };
  Object.defineProperty(navigator, ${JSON.stringify(mountProp)}, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
}

function buildSystemPrompt(spec, transportSchema) {
  const isPureJs = !transportSchema;
  return [
    "You synthesize self-contained browser JavaScript IIFE shims implementing a requested Web API on window.* or navigator.*.",
    "Rules:",
    "1. Return ONLY raw JavaScript code wrapped in an IIFE (() => { ... })(). No markdown fences, no commentary.",
    "2. Never invent Node.js imports, fetch calls to host endpoints, or dynamic eval.",
    isPureJs
      ? "3. Pure browser JavaScript primitive: make ZERO calls to window.__specRuntimeCall or window.__specRuntimeSubscribe."
      : "3. Use ONLY window.__specRuntimeCall(transport, method, params) and window.__specRuntimeSubscribe(transport, method, params, onEvent) for host communication.",
    "4. Always mount the interface cleanly at Target mount using Object.defineProperty(targetObj, leafProp, { value: impl, configurable: true, enumerable: true, writable: true }).",
    "5. Honor AbortSignal cleanly so aborting unsubscribes host streams immediately.",
    "6. Match standard WebIDL validation and TypeError checks strictly.",
    "",
    `Target mount: ${spec.mount}`,
    isPureJs
      ? "Target transport: none (pure browser JavaScript)"
      : `Target transport: ${transportSchema.name} (v${transportSchema.schemaVersion})`,
    "Transport RPC Schema:",
    isPureJs ? "(none — pure browser JavaScript)" : transportSchema.schemaText,
  ].join("\n");
}

export async function synthesizeAndVerify(spec, { router, llmOptions = {}, env = process.env, job = null } = {}) {
  const start = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const isPureSoftware = !spec.transport || spec.transport === "none" || spec.transport === "pure-js";
  const transportSchema = isPureSoftware ? null : router.getTransportSchema(spec.transport);
  if (!isPureSoftware && !transportSchema) {
    throw new Error(`Unknown capability transport: ${spec.transport}`);
  }

  if (providerInfo.provider === "mock") {
    job?.stage("llm-connect", `Synthesizing ${spec.mount} with offline deterministic mock`);
    const code = synthesizeMock(spec);
    job?.stage("streaming", `Streaming deterministic shim for ${spec.mount}`);
    job?.codeDelta(code, 1);
    job?.stage("verify", `Verifying ${spec.mount} inside isolated node:vm sandbox`);
    const verification = await verifySynthesizedShim(spec, code);
    job?.verify(verification, 1);
    if (!verification.ok) {
      throw new Error(`Mock synthesizer verification failed for ${spec.mount}: ${verification.error}`);
    }
    return {
      code,
      provider: providerInfo.provider,
      model: providerInfo.model,
      attempts: 1,
      verification,
      synthesisMs: Date.now() - start,
    };
  }

  const model = createModelInstance(providerInfo, env);
  const instructions = buildSystemPrompt(spec, transportSchema);
  const messages = [
    {
      role: "user",
      content: `Synthesize the browser shim for this ${spec.format} specification:\n\n${spec.text}`,
    },
  ];

  let lastVerification = null;
  let lastCode = "";
  const maxAttempts = 3;
  const apiTag = providerInfo.googleApi ? ` (${providerInfo.googleApi})` : "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) job?.resetAttempt(attempt, maxAttempts);
    job?.stage("llm-connect", `Connecting to ${providerInfo.provider}/${providerInfo.model}${apiTag} (attempt ${attempt}/${maxAttempts})`);

    let seenReasoning = false;
    let seenText = false;
    const raw = await streamModelText({
      model,
      instructions,
      messages,
      onReasoningDelta: (chunk) => {
        if (!seenReasoning && chunk) {
          seenReasoning = true;
          job?.stage("reasoning", `${providerInfo.model} reasoning...`);
        }
        job?.reasoningDelta(chunk, attempt);
      },
      onTextDelta: (chunk) => {
        if (!seenText && chunk) {
          seenText = true;
          job?.stage("streaming", `Streaming JavaScript from ${providerInfo.model}...`);
        }
        job?.codeDelta(chunk, attempt);
      },
    });

    lastCode = stripCodeFences(raw);
    job?.stage("verify", `Verifying ${spec.mount} in isolated node:vm (attempt ${attempt}/${maxAttempts})`);
    lastVerification = await verifySynthesizedShim(spec, lastCode);
    job?.verify(lastVerification, attempt);
    if (lastVerification.ok) {
      return {
        code: lastCode,
        provider: providerInfo.provider,
        model: providerInfo.model,
        attempts: attempt,
        verification: lastVerification,
        synthesisMs: Date.now() - start,
      };
    }
    messages.push(
      { role: "assistant", content: lastCode },
      {
        role: "user",
        content: `Verification failed with:\n${lastVerification.error}\nFix all assertion failures and return only valid raw JS code inside an IIFE.`,
      },
    );
  }

  throw new Error(
    `LLM synthesis (${providerInfo.provider}/${providerInfo.model}) failed verification after ${maxAttempts} attempts: ${lastVerification?.error}`,
  );
}
