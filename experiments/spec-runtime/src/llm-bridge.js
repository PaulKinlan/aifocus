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
    const active = navigator.userActivation ? Boolean(navigator.userActivation.isActive) : false;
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

    default:
      throw new Error(`No mock synthesizer defined for transport '${spec.transport}'`);
  }
}

function buildSystemPrompt(spec, transportSchema) {
  return [
    "You synthesize self-contained browser JavaScript IIFE shims implementing a requested Web API on window.* or navigator.*.",
    "Rules:",
    "1. Return ONLY raw JavaScript code wrapped in an IIFE (() => { ... })(). No markdown fences, no commentary.",
    "2. Never invent Node.js imports, fetch calls to host endpoints, or dynamic eval.",
    "3. Use ONLY window.__specRuntimeCall(transport, method, params) and window.__specRuntimeSubscribe(transport, method, params, onEvent) for host communication.",
    "4. Always mount the interface cleanly at Target mount using Object.defineProperty(targetObj, leafProp, { value: impl, configurable: true, enumerable: true, writable: true }).",
    "5. Honor AbortSignal cleanly so aborting unsubscribes host streams immediately.",
    "6. Match standard WebIDL validation and TypeError checks strictly.",
    "",
    `Target mount: ${spec.mount}`,
    `Target transport: ${transportSchema.name} (v${transportSchema.schemaVersion})`,
    "Transport RPC Schema:",
    transportSchema.schemaText,
  ].join("\n");
}

export async function synthesizeAndVerify(spec, { router, llmOptions = {}, env = process.env, job = null } = {}) {
  const start = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const transportSchema = router.getTransportSchema(spec.transport);
  if (!transportSchema) {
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
