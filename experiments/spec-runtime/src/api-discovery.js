import { createModelInstance, resolveProvider, streamModelText, stripCodeFences } from "./llm-bridge.js";
import { verifyDiscoveredApi } from "./verifier.js";

const UNSUPPORTED_TOKENS_RE = /\b(usb|hid|serial|camera|webcam|microphone|mic|audio|filesystem|fs|shell|exec|spawn|process|socket|tcp|udp|midi|nfc|flash|firmware|keychain|clipboard|screencapture)\b/i;

function splitIdentifierWords(str) {
  return String(str || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ");
}

function defaultWebIdlForPath(pathStr, argShapes = [], returnType = "object") {
  const leaf = String(pathStr || "invoke").split(".").pop() || "invoke";
  const params = argShapes.map((s, idx) => {
    if (s.kind === "function") return `Function callback${idx}`;
    if (s.kind === "number") return `double arg${idx}`;
    if (s.kind === "string") return `DOMString arg${idx}`;
    if (s.kind === "boolean") return `boolean arg${idx}`;
    if (s.kind === "object") return `optional object options${idx} = {}`;
    if (s.kind === "AbortSignal") return `AbortSignal signal${idx}`;
    return `any arg${idx}`;
  });
  return `interface DynamicCapability {\n  Promise<${returnType}> ${leaf}(${params.join(", ")});\n};`;
}

export function planApiBindingMock(request, availableTransports = []) {
  const availableNames = new Set(availableTransports.map((t) => t.name));
  const combined = `${splitIdentifierWords(request?.path)} ${splitIdentifierWords(request?.callerContext)}`;
  const argShapes = Array.isArray(request?.argShapes) ? request.argShapes : [];

  const unsupportedMatch = UNSUPPORTED_TOKENS_RE.exec(combined);
  if (unsupportedMatch) {
    const token = unsupportedMatch[1].toLowerCase();
    return {
      status: "unsupported",
      path: request.path,
      matchedTransports: [],
      rationale: `Requested capability '${request.path}' references '${token}', which is not backed by any transport in [${[...availableNames].join(", ")}].`,
      inferredWebIdl: null,
      returnShape: null,
      requiresUserActivation: false,
      missingCapability: token,
      suggestedTransport: {
        name: `host-${token}`,
        boundary: "Requires adding an audited transport in src/transports/ with strict parameter validation, origin allowlisting, and explicit user consent.",
      },
    };
  }

  if (/^(math|calc|format|convert|parse|classify)\./i.test(String(request?.path || ""))) {
    return {
      status: "pure-js",
      path: request.path,
      matchedTransports: [],
      rationale: "Pure compute namespace requires no host hardware transport; synthesized as sandbox JavaScript.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "object"),
      returnShape: "{ bpm?, zone?, percentMax?, ok?, computedAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  const wantsThermal = /\b(thermals?|battery|batteries|power|cpu|pressure|fan|throttl\w*|temp|temperatures?|workload)\b/i.test(combined);
  const wantsLight = /\b(lights?|lighting|lux|bright\w*|ambient|room|illumina\w*|theme|contrast|dark)\b/i.test(combined);
  const wantsCompositeEnv = /\b(environment\w*|comfort|device profile|health check|system profile|overview)\b/i.test(combined);
  const wantsHaptics = /\b(haptics?|trackpad|taps?|vibrat\w*|buzz\w*|taptic|feedback|doubletap|pulses?|detent)\b/i.test(combined);
  const wantsBle = /\b(hearts?|heart\s*rate|bpm|ble|gatt|fitness|coros|workout|sensors?|rr)\b/i.test(combined);

  if ((wantsThermal && wantsLight) || wantsCompositeEnv) {
    const transports = ["macos-thermal", "macos-ambient-light"].filter((t) => availableNames.has(t));
    if (transports.length) {
      return {
        status: "matched",
        path: request.path,
        matchedTransports: transports,
        rationale: "Combines host thermal/battery telemetry and quantized ambient-light buckets to compute an environment profile.",
        inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "EnvironmentProfile"),
        returnShape: "{ thermal, ambientLight, recommendedTheme, recommendedFps, composedFrom, measuredAt }",
        requiresUserActivation: false,
        missingCapability: null,
      };
    }
  }

  if (wantsHaptics && availableNames.has("macos-haptics")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["macos-haptics"],
      rationale: "Maps tactile pulse/tap calls to the rate-limited macos-haptics NSHapticFeedbackManager transport under user activation.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "HapticResult"),
      returnShape: "{ ok, pattern, patterns?, cooldownMs, simulated, ts }",
      requiresUserActivation: true,
      missingCapability: null,
    };
  }

  if (wantsBle && availableNames.has("ble-gatt")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["ble-gatt"],
      rationale: "Maps heart-rate/BLE workout invocation to ble-gatt characteristic 0x2A37 notification stream + binary DataView decoder.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "HeartRateStreamOrReading"),
      returnShape: "subscribe -> { stop() } or snapshot -> { bpm, sensorContact, rrIntervals, zone, deviceName, ts }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (wantsThermal && availableNames.has("macos-thermal")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["macos-thermal"],
      rationale: "Maps CPU/battery/thermal queries to read-only macos-thermal snapshots and watch subscriptions.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "ThermalSummary"),
      returnShape: "{ thermalState, thermalLevel, lowPowerMode, powerSource, batteryPercent, charging, recommendation, measuredAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (wantsLight && availableNames.has("macos-ambient-light")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["macos-ambient-light"],
      rationale: "Maps lighting/theme recommendation calls to host-quantized macos-ambient-light lux buckets.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "AmbientLightRecommendation"),
      returnShape: "{ illuminance, level, brightnessStep, quantized: true, recommendedTheme, source, measuredAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  return {
    status: "pure-js",
    path: request.path,
    matchedTransports: [],
    rationale: "No host transport needed; synthesized as self-contained sandbox JavaScript.",
    inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "object"),
    returnShape: "{ ok, result, computedAt }",
    requiresUserActivation: false,
    missingCapability: null,
  };
}

export function synthesizeDiscoveredApiMock(request, plan) {
  const pathKey = JSON.stringify(request.path);
  const transports = plan.matchedTransports || [];

  if (transports.includes("macos-thermal") && transports.includes("macos-ambient-light")) {
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const [thermal, light] = await Promise.all([
      window.__specRuntimeCall("macos-thermal", "readSnapshot", {}),
      window.__specRuntimeCall("macos-ambient-light", "readQuantized", {}),
    ]);
    const level = Number(thermal?.thermalLevel || 0);
    const recommendedFps = level >= 2 ? 30 : thermal?.lowPowerMode ? 45 : 60;
    const recommendedTheme = light?.level === "dark" || light?.level === "dim" ? "dark" : "light";
    return {
      thermal,
      ambientLight: light,
      recommendedTheme,
      recommendedFps,
      composedFrom: ["macos-thermal", "macos-ambient-light"],
      measuredAt: Date.now(),
    };
  };
})();`;
  }

  if (transports.includes("macos-haptics")) {
    return `(() => {
  const VALID = new Set(["generic", "alignment", "levelChange"]);
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const first = args[0];
    if (Array.isArray(first)) {
      const waitMs = Math.max(55, Number(args[1]) || 80);
      const opts = args[2] && typeof args[2] === "object" ? args[2] : {};
      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const results = [];
      for (let i = 0; i < first.length; i += 1) {
        if (opts.signal?.aborted) break;
        const p = VALID.has(first[i]) ? first[i] : "generic";
        if (i > 0) await new Promise((r) => setTimeout(r, waitMs));
        if (opts.signal?.aborted) break;
        results.push(await window.__specRuntimeCall("macos-haptics", "perform", { pattern: p, userActivation }));
      }
      return { ok: true, count: results.length, results, ts: Date.now() };
    }
    const candidate = typeof first === "string" ? first : (typeof first?.pattern === "string" ? first.pattern : "alignment");
    const pattern = VALID.has(candidate) ? candidate : "alignment";
    return window.__specRuntimeCall("macos-haptics", "perform", { pattern, userActivation });
  };
})();`;
  }

  if (transports.includes("ble-gatt")) {
    return `(() => {
  function decodeHrPacket(bytes, deviceName) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (u8.byteLength < 2) return null;
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const flags = view.getUint8(0);
    const isUint16 = (flags & 0x01) !== 0;
    const contactSupported = (flags & 0x04) !== 0;
    const sensorContact = contactSupported ? (flags & 0x02) !== 0 : null;
    let offset = 1;
    const bpm = isUint16 ? view.getUint16(offset, true) : view.getUint8(offset);
    offset += isUint16 ? 2 : 1;
    if ((flags & 0x08) !== 0 && offset + 2 <= view.byteLength) offset += 2;
    const rrIntervals = [];
    if ((flags & 0x10) !== 0) {
      while (offset + 2 <= view.byteLength) {
        rrIntervals.push(Math.round((view.getUint16(offset, true) / 1024) * 10000) / 10);
        offset += 2;
      }
    }
    const zone = bpm < 110 ? "easy" : bpm < 140 ? "aerobic" : bpm < 165 ? "threshold" : "max";
    return {
      bpm,
      sensorContact,
      rrIntervals,
      rawBytes: Array.from(u8),
      zone,
      deviceName: deviceName || "HR Sensor",
      ts: Date.now(),
    };
  }

  const wantsList = /\\b(list|scan|devices)\\b/i.test(${JSON.stringify(splitIdentifierWords(request.path))});

  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a) && typeof a.aborted !== "boolean") || {};
    const mode = opts.mode === "native" ? "native" : "simulator";
    if (wantsList) {
      return window.__specRuntimeCall("ble-gatt", "listDevices", { mode });
    }
    const cb = args.find((a) => typeof a === "function") || null;
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;

    if (cb) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let active = true;
      const unsub = window.__specRuntimeSubscribe("ble-gatt", "subscribeCharacteristic", { serviceUuid: "180D", charUuid: "2A37", mode }, (pkt) => {
        if (!active || pkt?.event !== "reading" || !pkt.bytes) return;
        const reading = decodeHrPacket(pkt.bytes, pkt.deviceName);
        if (reading) cb(reading);
      });
      const stop = () => {
        if (!active) return;
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", stop, { once: true });
      }
      return { ok: true, mode, stop };
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let unsub = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { unsub?.(); } catch {}
        reject(new Error("Timed out waiting for BLE 0x2A37 packet"));
      }, 2500);
      unsub = window.__specRuntimeSubscribe("ble-gatt", "subscribeCharacteristic", { serviceUuid: "180D", charUuid: "2A37", mode }, (pkt) => {
        if (settled || pkt?.event !== "reading" || !pkt.bytes) return;
        const reading = decodeHrPacket(pkt.bytes, pkt.deviceName);
        if (reading) {
          settled = true;
          clearTimeout(timer);
          try { unsub?.(); } catch {}
          resolve(reading);
        }
      });
    });
  };
})();`;
  }

  if (transports.includes("macos-thermal")) {
    return `(() => {
  function enrich(snap) {
    const level = Number(snap?.thermalLevel || 0);
    const recommendation = level === 0 ? "full-speed" : level === 1 ? "reduce-effects" : level === 2 ? "throttle-heavy" : "pause-background";
    return { ...snap, recommendation };
  }

  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    const opts = args.find((a) => a && typeof a === "object" && typeof a.aborted !== "boolean") || {};
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;

    if (cb) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let active = true;
      const unsub = window.__specRuntimeSubscribe("macos-thermal", "watch", { intervalMs: Math.max(1000, Number(opts.intervalMs) || 2000) }, (snap) => {
        if (active) cb(enrich(snap));
      });
      const stop = () => {
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", stop, { once: true });
      }
      return { ok: true, stop };
    }

    const snap = await window.__specRuntimeCall("macos-thermal", "readSnapshot", {});
    return enrich(snap);
  };
})();`;
  }

  if (transports.includes("macos-ambient-light")) {
    return `(() => {
  function enrichLight(r) {
    const level = String(r?.level || "indoor");
    const recommendedTheme = level === "dark" || level === "dim" ? "dark-high-contrast" : level === "bright" || level === "sunlight" ? "light-sunlight" : "light-standard";
    return {
      illuminance: Number(r?.luxBucket ?? 180),
      level,
      brightnessStep: Number(r?.brightnessStep ?? 0.6),
      quantized: true,
      recommendedTheme,
      source: r?.source || "host",
      measuredAt: r?.measuredAt || Date.now(),
    };
  }

  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    const opts = args.find((a) => a && typeof a === "object" && typeof a.aborted !== "boolean") || {};
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;
    if (cb) {
      let active = true;
      const unsub = window.__specRuntimeSubscribe("macos-ambient-light", "watch", { intervalMs: Math.max(1000, Number(opts.intervalMs) || 2000) }, (r) => {
        if (active) cb(enrichLight(r));
      });
      const stop = () => {
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", stop, { once: true });
      }
      return { ok: true, stop };
    }
    const snap = await window.__specRuntimeCall("macos-ambient-light", "readQuantized", {});
    return enrichLight(snap);
  };
})();`;
  }

  return `(() => {
  const pathName = ${pathKey};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (/zone|bpm/i.test(pathName) && typeof args[0] === "number") {
      const bpm = args[0];
      const maxHr = typeof args[1] === "number" ? args[1] : 190;
      const pct = Math.round((bpm / maxHr) * 100);
      const zone = pct < 60 ? "recovery" : pct < 70 ? "easy" : pct < 80 ? "aerobic" : pct < 90 ? "threshold" : "anaerobic";
      return { bpm, maxHr, percentMax: pct, zone, computedAt: Date.now() };
    }
    return { ok: true, path: pathName, args, pureJs: true, computedAt: Date.now() };
  };
})();`;
}

function parseJsonObject(raw) {
  const clean = String(raw || "").trim().replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  return JSON.parse(clean);
}

export async function discoverApi({ request, router, llmOptions = {}, env = process.env, job = null } = {}) {
  const start = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const availableTransports = router.listTransportSchemas();

  if (providerInfo.provider === "mock") {
    job?.stage("plan", `Planning host transport bindings for window.api.${request.path}`);
    const plan = planApiBindingMock(request, availableTransports);
    job?.plan(plan);
    if (plan.status === "unsupported") {
      job?.stage("refused", plan.rationale);
      return {
        status: "unsupported",
        plan,
        error: plan.rationale,
        provider: providerInfo.provider,
        model: providerInfo.model,
        attempts: 1,
        synthesisMs: Date.now() - start,
      };
    }

    job?.stage("streaming", `Streaming deterministic binding for window.api.${request.path}`);
    const code = synthesizeDiscoveredApiMock(request, plan);
    job?.codeDelta(code, 1);
    job?.stage("verify", `Verifying Binding Plan & sandbox execution for window.api.${request.path}`);
    const verification = await verifyDiscoveredApi(request, plan, code);
    job?.verify(verification, 1);
    if (!verification.ok) {
      throw new Error(`Mock API discovery verification failed for ${request.path}: ${verification.error}`);
    }
    return {
      status: "materialized",
      plan,
      code,
      verification,
      provider: providerInfo.provider,
      model: providerInfo.model,
      attempts: 1,
      synthesisMs: Date.now() - start,
    };
  }

  const model = createModelInstance(providerInfo, env);
  const transportCatalog = availableTransports
    .map((t) => `- ${t.name} (v${t.schemaVersion}): ${t.description}\n  Schema: ${t.schemaText}`)
    .join("\n");

  const apiTag = providerInfo.googleApi ? ` (${providerInfo.googleApi})` : "";
  job?.stage("plan", `Planning host bindings for window.api.${request.path} via ${providerInfo.provider}/${providerInfo.model}${apiTag}...`);

  let seenPlanReasoning = false;
  const planText = await streamModelText({
    model,
    instructions: [
      "You are the Binding Planner for an Interceptium capability runtime.",
      "Given an unknown window.api.* call site, decide which pre-audited host transports (if any) can safely satisfy it.",
      "ONLY select transport names from the catalog below. NEVER invent new host transport names.",
      "If the call requests unbridged hardware or OS capabilities (e.g. USB, HID, filesystem, camera, microphone, shell, sockets), return status='unsupported'.",
      "Return ONLY valid JSON with keys: status ('matched'|'pure-js'|'unsupported'), path, matchedTransports (string[]), rationale, inferredWebIdl (string|null), returnShape (string|null), requiresUserActivation (boolean), missingCapability (string|null).",
      "",
      "Available Host Transports:",
      transportCatalog,
    ].join("\n"),
    prompt: JSON.stringify(request, null, 2),
    onReasoningDelta: (chunk) => {
      if (!seenPlanReasoning && chunk) {
        seenPlanReasoning = true;
        job?.stage("reasoning", `${providerInfo.model} planning bindings...`);
      }
      job?.reasoningDelta(chunk, 1);
    },
  });

  const plan = parseJsonObject(planText);
  const validNames = new Set(router.listTransports());
  plan.matchedTransports = Array.isArray(plan.matchedTransports) ? plan.matchedTransports : [];
  for (const name of plan.matchedTransports) {
    if (!validNames.has(name)) {
      throw new Error(`Binding planner referenced unknown transport '${name}'`);
    }
  }
  job?.plan(plan);

  if (plan.status === "unsupported") {
    const errMsg = plan.rationale || `Capability '${request.path}' cannot be satisfied by available host transports.`;
    job?.stage("refused", errMsg);
    return {
      status: "unsupported",
      plan,
      error: errMsg,
      provider: providerInfo.provider,
      model: providerInfo.model,
      attempts: 1,
      synthesisMs: Date.now() - start,
    };
  }

  const matchedSchemas = plan.matchedTransports
    .map((n) => router.getTransportSchema(n))
    .filter(Boolean)
    .map((t) => `[${t.name} v${t.schemaVersion}]\n${t.schemaText}`)
    .join("\n\n");

  const messages = [
    {
      role: "user",
      content: JSON.stringify({ request, plan }, null, 2),
    },
  ];
  const synthInstructions = [
    "You synthesize one browser JavaScript function inside an IIFE for window.__specInstalledApis.",
    `Register the function via: window.__specInstalledApis[${JSON.stringify(request.path)}] = async function(...args) { ... };`,
    "Rules:",
    "1. Return ONLY raw JavaScript code inside (() => { ... })(). No markdown fences.",
    "2. Only invoke transports in plan.matchedTransports via window.__specRuntimeCall / window.__specRuntimeSubscribe.",
    "3. For macos-haptics, read Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive) as userActivation.",
    "4. If any arg is a callback function and the transport streams events, return { stop } and honor AbortSignal.",
    "5. Inspect request.callerContext carefully (which includes the page author <script> around the call site): match every property name, callback parameter shape, options property, AbortSignal, and return value expected by the caller.",
    "6. For ble-gatt readings, include rawBytes: Array.from(u8) alongside bpm, sensorContact, rrIntervals, and deviceName.",
    "7. For macos-haptics sequences where args[0] is an array of patterns, delay Math.max(55, Number(args[1]) || 80) ms between pulses and honor options?.signal AbortSignal.",
    "",
    "Approved Transport Schemas:",
    matchedSchemas || "(none - pure JavaScript only)",
  ].join("\n");

  let lastCode = "";
  let lastVerification = null;
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) job?.resetAttempt(attempt, maxAttempts);
    job?.stage("llm-connect", `Synthesizing window.api.${request.path} via ${providerInfo.provider}/${providerInfo.model}${apiTag} (attempt ${attempt}/${maxAttempts})`);

    let seenReasoning = false;
    let seenText = false;
    const raw = await streamModelText({
      model,
      instructions: synthInstructions,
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
          job?.stage("streaming", `Streaming window.api.${request.path} JS from ${providerInfo.model}...`);
        }
        job?.codeDelta(chunk, attempt);
      },
    });

    lastCode = stripCodeFences(raw);
    job?.stage("verify", `Verifying window.api.${request.path} in node:vm (attempt ${attempt}/${maxAttempts})`);
    lastVerification = await verifyDiscoveredApi(request, plan, lastCode);
    job?.verify(lastVerification, attempt);
    if (lastVerification.ok) {
      return {
        status: "materialized",
        plan,
        code: lastCode,
        verification: lastVerification,
        provider: providerInfo.provider,
        model: providerInfo.model,
        attempts: attempt,
        synthesisMs: Date.now() - start,
      };
    }
    messages.push(
      { role: "assistant", content: lastCode },
      { role: "user", content: `Verification failed:\n${lastVerification.error}\nFix and return only raw JS inside (() => { ... })().` },
    );
  }

  throw new Error(
    `LLM API discovery (${providerInfo.provider}/${providerInfo.model}) failed verification after ${maxAttempts} attempts: ${lastVerification?.error}`,
  );
}
