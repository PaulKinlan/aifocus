import { createModelInstance, resolveProvider, streamModelText, stripCodeFences } from "./llm-bridge.js";
import { verifyDiscoveredApi } from "./verifier.js";

const UNSUPPORTED_TOKENS_RE = /\b(usb|hid|serial|camera|webcam|microphone|mic|audio|filesystem|fs|shell|exec|spawn|process|socket|tcp|udp|midi|nfc|flash|firmware|keychain|clipboard|screencapture|powershell|cmd|dbus|escape)\b/i;

const WANTS_WIN_SHELL_NPU_RE = /\b(win\s*shell\s*npu|win\s*shell|taskbar\s*overlay|jump\s*list|win\s*app\s*actions?|list\s*app\s*actions|invoke\s*app\s*action|npu\s*budget|copilot\s*plus|direct\s*ml|recall\s*excluded\s*clipboard)\b/i;
const WANTS_LINUX_PORTAL_RE = /\b(linux\s*portal|xdg\s*portal|portal\s*capabilities|pipe\s*wire|pipewire|wayland\s*session|mpris|publish\s*mpris)\b/i;
const WANTS_DISPLAY_GEOMETRY_RE = /\b(display\s*geometry|displays?|read\s*displays|multi\s*monitor|hdr\s*capabl\w*|edr|extended\s*dynamic\s*range|screen\s*topology)\b/i;
const WANTS_AUDIO_STATE_RE = /\b(audio\s*state|read\s*audio\s*state|sync\s*mic\s*mute|mic\s*mute\w*|spatial\s*audio|head\s*pose|output\s*route)\b/i;
const WANTS_BIOMETRICS_RE = /\b(biometrics?\w*|verify\s*and\s*sign|attestation|touch\s*id|windows\s*hello|hardware\s*attest\w*)\b/i;
const WANTS_DESKTOP_SHELL_RE = /\b(desktop\s*shell|shell\s*state|dock\s*progress|global\s*hotkey\w*|register\s*global\s*hotkey|unregister\s*global\s*hotkey|native\s*notification\w*|post\s*native\s*notification)\b/i;
const WANTS_LOCAL_AI_VISION_RE = /\b(local\s*ai|local\s*vision|ai\s*vision|analyze\s*text|ocr\s*sample|translate\s*preview|natural\s*language)\b/i;
const WANTS_FILE_WORKSPACE_RE = /\b(file\s*workspace|list\s*workspace|write\s*sample\s*file|finder\s*tags?|set\s*finder\s*tags|describe\s*quick\s*look|move\s*to\s*trash|restore\s*from\s*trash)\b/i;
const WANTS_CONTINUITY_RE = /\b(continuity\w*|network\s*path|read\s*network\s*path|handoff\w*|create\s*handoff\s*activity|copy\s*concealed\s*clipboard|path\s*change)\b/i;
const WANTS_SECURITY_DEVICES_RE = /\b(security\s*devices?|list\s*security\s*devices|request\s*safe\s*operation|security\s*key|hardware\s*token|fido2)\b/i;
const WANTS_ACCELERATOR_RE = /\b(accelerators?|gpu|npu|metal|model\s*budget|memory\s*tier|unified\s*memory)\b/i;
const WANTS_PRESENCE_RE = /\b(presence|focus\s*mode|dnd|do\s*not\s*disturb|idle\s*state|screen\s*lock\w*)\b/i;
const WANTS_MDNS_RE = /\b(mdns|bonjour|local\s*discovery|browse\s*services|list\s*services|watch\s*services|matter|airplay|ipp)\b/i;
const WANTS_APP_INTENTS_RE = /\b(app\s*intents?|shortcuts?|invoke\s*action|list\s*actions|free\s*busy|copy\s*concealed|quick\s*look)\b/i;

function splitIdentifierWords(str) {
  return String(str || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ");
}

function sanitizeContextForUnsupportedCheck(raw) {
  return String(raw || "")
    .replace(/_[a-z0-9-]+\._(?:tcp|udp)/gi, " mdnsService ")
    .replace(/\bclipboard\.copyConcealed\b/gi, " appIntentsCopyConcealed ")
    .replace(/\bcopyConcealedClipboard\b/gi, " continuityConcealedCopy ")
    .replace(/\bwriteRecallExcludedClipboard\b/gi, " winRecallExcludedCopy ")
    .replace(/\brecallExcludedClipboard\b/gi, " winRecallExcludedCopy ")
    .replace(/\bcopyConcealed\b/gi, " appIntentsCopyConcealed ")
    .replace(/\bwinShellNpu\b/gi, " winSpecialistNpu ")
    .replace(/\bwinShell\b/gi, " winSpecialist ")
    .replace(/\bdesktopShell\b/gi, " desktopOsIntegration ")
    .replace(/\bgetShellState\b/gi, " getDesktopIntegrationState ")
    .replace(/\baudioState\b/gi, " osSoundRoutingState ")
    .replace(/\breadAudioState\b/gi, " readOsSoundRoutingState ")
    .replace(/\bspatialAudio\w*/gi, " spatialSoundRouting ")
    .replace(/\bsyncMicMute\b/gi, " syncMuteToggle ")
    .replace(/\bmicMuted?\b/gi, " muteToggle ");
}

function buildUnsupportedPlan(request, token, availableNames) {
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

function matchOsTransportPlan(text, request, argShapes, availableNames) {
  if (WANTS_WIN_SHELL_NPU_RE.test(text) && availableNames.has("win-shell-npu")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["win-shell-npu"],
      rationale: "Maps Windows Taskbar overlay, Jump List, allowlisted App Actions, Copilot+ NPU budget, and Recall-excluded clipboard to win-shell-npu.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "WinShellNpuResult"),
      returnShape: "{ nativePlatform: 'win32', simulated, ok?, npuTier?, actions?, excludeFromRecall? }",
      requiresUserActivation: /invoke|clipboard/i.test(text),
      missingCapability: null,
    };
  }

  if (WANTS_LINUX_PORTAL_RE.test(text) && availableNames.has("linux-portal-pipewire")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["linux-portal-pipewire"],
      rationale: "Maps XDG Desktop Portals, anonymized PipeWire media graph nodes, Wayland session capabilities, and MPRIS metadata to linux-portal-pipewire.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "LinuxPortalResult"),
      returnShape: "{ nativePlatform: 'linux', simulated, portals?, nodes?, compositorType?, ok? }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_DISPLAY_GEOMETRY_RE.test(text) && availableNames.has("os-display-geometry")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-display-geometry"],
      rationale: "Maps multi-monitor topology and HDR headroom queries to os-display-geometry.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "DisplayTopology"),
      returnShape: "{ available, screenCount, isMultiMonitor, hdrCapable, maxExtendedDynamicRange, screens, measuredAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_AUDIO_STATE_RE.test(text) && availableNames.has("os-audio-state")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-audio-state"],
      rationale: "Maps OS audio routing, mic-mute sync, and head-pose events to os-audio-state.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "AudioState"),
      returnShape: "{ outputRoute, inputDevice, micMuted, spatialAudioSupported, sampleRateHz, measuredAt }",
      requiresUserActivation: /sync\s*mic\s*mute/i.test(text),
      missingCapability: null,
    };
  }

  if (WANTS_BIOMETRICS_RE.test(text) && availableNames.has("os-biometrics-attest")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-biometrics-attest"],
      rationale: "Maps hardware presence verification and ES256 challenge signing to os-biometrics-attest.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "BiometricAttestation"),
      returnShape: "{ verified, keyId, algorithm, publicKeyJwk, payload, signature, verifiedAt }",
      requiresUserActivation: true,
      missingCapability: null,
    };
  }

  if (WANTS_DESKTOP_SHELL_RE.test(text) && availableNames.has("os-desktop-shell")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-desktop-shell"],
      rationale: "Maps dock progress, allowlisted global hotkeys, and native notifications to os-desktop-shell.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "DesktopShellResult"),
      returnShape: "{ ok, dockProgress?, badgeLabel?, registeredHotkeys?, notification? }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_LOCAL_AI_VISION_RE.test(text) && availableNames.has("os-local-ai-vision")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-local-ai-vision"],
      rationale: "Maps local text analysis, OCR fixtures, and offline translation preview (8192B cap) to os-local-ai-vision.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "LocalVisionResult"),
      returnShape: "{ available, language?, tokenCount?, text?, translatedText?, offline?, measuredAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_FILE_WORKSPACE_RE.test(text) && availableNames.has("os-file-workspace")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-file-workspace"],
      rationale: "Maps jailed workspace file operations, Finder tags, Quick Look metadata, and reversible trash to os-file-workspace.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "WorkspaceResult"),
      returnShape: "{ files?, path?, tags?, trashed?, restored?, previewText? }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_CONTINUITY_RE.test(text) && availableNames.has("os-continuity-network")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-continuity-network"],
      rationale: "Maps coarse network path telemetry (zero IPs/MACs/SSIDs), Handoff envelopes, and concealed clipboard writes to os-continuity-network.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "ContinuityResult"),
      returnShape: "{ status?, interfaceClass?, isExpensive?, activityId?, copied?, concealed? }",
      requiresUserActivation: /copy\s*concealed/i.test(text),
      missingCapability: null,
    };
  }

  if (WANTS_SECURITY_DEVICES_RE.test(text) && availableNames.has("os-security-devices")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-security-devices"],
      rationale: "Maps allowlisted hardware security token inspection and attestation calls to os-security-devices.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "SecurityDeviceResult"),
      returnShape: "Array<SecurityDevice> | { ok, deviceId, operation, status, publicAttestation, timestamp }",
      requiresUserActivation: /request\s*safe\s*operation/i.test(text),
      missingCapability: null,
    };
  }

  if (WANTS_APP_INTENTS_RE.test(text) && availableNames.has("os-app-intents")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-app-intents"],
      rationale: "Maps scoped OS action / Shortcuts calls to allowlisted os-app-intents transport under transient user activation.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "AppIntentResult"),
      returnShape: "{ ok, actionId, actions?, slots?, zeroEventTitles?, concealed?, ts }",
      requiresUserActivation: true,
      missingCapability: null,
    };
  }

  if (WANTS_MDNS_RE.test(text) && availableNames.has("os-mdns")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-mdns"],
      rationale: "Maps local network service discovery calls to allowlisted os-mdns transport with IP/hostname redaction.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "LocalServiceDiscoveryResult"),
      returnShape: "{ mode, serviceType, devices, redactedIps: true, ts }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_ACCELERATOR_RE.test(text) && availableNames.has("os-accelerator")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-accelerator"],
      rationale: "Maps GPU/NPU/memory budget queries to host-quantized os-accelerator coarse memory tiers.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "AcceleratorBudget"),
      returnShape: "{ tier, recommendedModelGb, backend, unifiedMemory, quantized: true, platform, source, measuredAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  if (WANTS_PRESENCE_RE.test(text) && availableNames.has("os-presence")) {
    return {
      status: "matched",
      path: request.path,
      matchedTransports: ["os-presence"],
      rationale: "Maps Focus/DND/idle/lock queries to host-quantized os-presence state snapshots and watch subscriptions.",
      inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "UserPresenceState"),
      returnShape: "{ state, idleBucket, focusModeActive, screenLocked, quantized: true, platform, source, measuredAt }",
      requiresUserActivation: false,
      missingCapability: null,
    };
  }

  return null;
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

const HOST_TRANSPORT_NAME_RE = /^host-[a-z0-9][a-z0-9-]{1,48}$/;

const HOST_STOP_WORDS = new Set([
  "host",
  "api",
  "window",
  "navigator",
  "call",
  "subscribe",
  "promise",
  "object",
  "string",
  "number",
  "boolean",
  "array",
  "void",
  "null",
  "undefined",
  "true",
  "false",
  "async",
  "return",
  "returns",
  "method",
  "methods",
  "args",
  "params",
  "options",
  "opts",
  "data",
  "value",
  "result",
  "error",
  "status",
  "state",
  "info",
  "read",
  "write",
  "get",
  "set",
  "list",
  "check",
  "watch",
  "observe",
  "run",
  "invoke",
  "exec",
  "create",
  "delete",
  "update",
  "start",
  "stop",
  "open",
  "close",
  "send",
  "platform",
  "source",
  "mock",
  "available",
  "measured",
  "measuredat",
  "timestamp",
  "cross",
  "strict",
  "validation",
  "transport",
  "runtime",
  "capability",
  "capabilities",
  "interface",
  "dictionary",
  "exposed",
  "domstring",
  "unsigned",
  "long",
  "double",
  "sequence",
  "optional",
  "required",
  "readonly",
  "attribute",
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "under",
  "for",
  "and",
  "the",
  "are",
  "not",
  "all",
  "any",
  "only",
  "via",
  "per",
]);

function extractMeaningfulTokens(raw) {
  const words = splitIdentifierWords(raw)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !HOST_STOP_WORDS.has(w));
  return new Set(words);
}

function extractTransportCallMethods(schema) {
  const methods = [];
  if (Array.isArray(schema?.methods)) {
    for (const m of schema.methods) {
      if (typeof m === "string" && m.trim() && !methods.includes(m.trim())) {
        methods.push(m.trim());
      }
    }
  }
  const text = String(schema?.schemaText || "");
  for (const m of text.matchAll(/call\s*\(\s*["'][^"']+["']\s*,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']/g)) {
    if (!methods.includes(m[1])) methods.push(m[1]);
  }
  return methods;
}

function matchDynamicHostTransportPlan(text, request, argShapes, availableTransports = [], { pathOnly = false } = {}) {
  const hostTransports = (Array.isArray(availableTransports) ? availableTransports : []).filter(
    (t) => t && typeof t.name === "string" && HOST_TRANSPORT_NAME_RE.test(t.name),
  );
  if (!hostTransports.length) return null;

  const pathWords = splitIdentifierWords(request?.path);
  const dnsTransport = hostTransports.find((t) => t.name === "host-dns-lookup");
  if (dnsTransport) {
    const wantsDnsOnPath =
      /\bdns\b/i.test(pathWords) ||
      (/\bnetwork\b/i.test(pathWords) && /\b(?:lookup|resolve)\b/i.test(pathWords));
    const wantsDnsInContext =
      !pathOnly && /\bdns\b/i.test(text) && /\b(?:lookup|resolve|record|hostname|domain)\b/i.test(text);
    if (wantsDnsOnPath || wantsDnsInContext) {
      return {
        status: "matched",
        path: request.path,
        matchedTransports: ["host-dns-lookup"],
        hostTransportMethod: "lookup",
        rationale:
          "Maps DNS hostname record lookup to dynamically registered host-dns-lookup transport.",
        inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "DnsLookupResult"),
        returnShape: "{ hostname, recordType, records, platform, source, measuredAt }",
        requiresUserActivation: false,
        missingCapability: null,
      };
    }
  }

  const reqTokens = extractMeaningfulTokens(text);
  if (reqTokens.size === 0) return null;

  const leaf = String(request?.path || "").split(".").pop() || "";
  const leafTokens = extractMeaningfulTokens(leaf);

  let best = null;
  let bestScore = 0;

  for (const t of hostTransports) {
    const slugTokens = extractMeaningfulTokens(t.name.replace(/^host-/, ""));
    const rpcMethods = extractTransportCallMethods(t);
    const methodTokens = extractMeaningfulTokens(rpcMethods.join(" "));
    const descTokens = extractMeaningfulTokens(`${t.description || ""} ${t.schemaText || ""}`);

    let score = 0;
    let slugHits = 0;
    let methodHits = 0;
    let descHits = 0;

    for (const tok of reqTokens) {
      if (slugTokens.has(tok)) {
        score += 4;
        slugHits += 1;
      } else if (methodTokens.has(tok)) {
        score += 3;
        methodHits += 1;
      } else if (descTokens.has(tok)) {
        score += 1;
        descHits += 1;
      }
    }

    const strongEnough =
      (slugTokens.size === 1 && slugHits >= 1) ||
      slugHits >= 2 ||
      (slugHits >= 1 && (methodHits >= 1 || descHits >= 1)) ||
      (methodHits >= 1 && score >= 4);

    if (strongEnough && score > bestScore) {
      bestScore = score;
      best = { transport: t, rpcMethods };
    }
  }

  if (!best) return null;

  let chosenMethod = leaf || "invoke";
  if (best.rpcMethods.includes(leaf)) {
    chosenMethod = leaf;
  } else if (best.rpcMethods.length === 1) {
    chosenMethod = best.rpcMethods[0];
  } else if (best.rpcMethods.length > 1) {
    const overlapMethod = best.rpcMethods.find((m) => {
      const mt = extractMeaningfulTokens(m);
      for (const tok of leafTokens) {
        if (mt.has(tok)) return true;
      }
      return false;
    });
    chosenMethod = overlapMethod || best.rpcMethods[0];
  }

  return {
    status: "matched",
    path: request.path,
    matchedTransports: [best.transport.name],
    hostTransportMethod: chosenMethod,
    rationale: `Maps '${request.path}' to dynamically registered runtime host transport '${best.transport.name}' (${best.transport.description || chosenMethod}).`,
    inferredWebIdl: defaultWebIdlForPath(request.path, argShapes, "object"),
    returnShape: "{ ok?, available?, platform, source, measuredAt }",
    requiresUserActivation: /userActivation/i.test(String(best.transport.schemaText || "")),
    missingCapability: null,
  };
}

function matchCoreTransportPlan(text, request, argShapes, availableNames) {
  const wantsThermal = /\b(thermals?|battery|batteries|power|cpu|pressure|fan|throttl\w*|temp|temperatures?|workload)\b/i.test(text);
  const wantsLight = /\b(lights?|lighting|lux|bright\w*|ambient|room|illumina\w*|theme|contrast|dark)\b/i.test(text);
  const wantsCompositeEnv = /\b(environment\w*|comfort|device profile|health check|system profile|overview)\b/i.test(text);
  const wantsHaptics = /\b(haptics?|trackpad|taps?|vibrat\w*|buzz\w*|taptic|feedback|doubletap|pulses?|detent)\b/i.test(text);
  const wantsBle = /\b(hearts?|heart\s*rate|bpm|ble|gatt|fitness|coros|workout|sensors?|rr)\b/i.test(text);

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

  return null;
}

export function planApiBindingMock(request, availableTransports = []) {
  const availableNames = new Set(availableTransports.map((t) => t.name));
  const pathWords = splitIdentifierWords(request?.path);
  const sanitizedContextWords = splitIdentifierWords(sanitizeContextForUnsupportedCheck(request?.callerContext));
  const combined = `${pathWords} ${sanitizedContextWords}`;
  const argShapes = Array.isArray(request?.argShapes) ? request.argShapes : [];

  // 1. Refuse explicit unsafe capabilities on the call path itself.
  const pathWithoutSafeCopy = splitIdentifierWords(sanitizeContextForUnsupportedCheck(request?.path));
  const pathUnsupported = UNSUPPORTED_TOKENS_RE.exec(pathWithoutSafeCopy);
  if (pathUnsupported) {
    return buildUnsupportedPlan(request, pathUnsupported[1].toLowerCase(), availableNames);
  }

  // 2. Explicit pure-JS compute namespaces require no host transport.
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

  // 3. Check dynamically registered host-* transports on the call path before OS/core fallbacks.
  const directHostMatch = matchDynamicHostTransportPlan(pathWords, request, argShapes, availableTransports, {
    pathOnly: true,
  });
  if (directHostMatch) {
    return directHostMatch;
  }

  // 4. Path-only OS transport match.
  const directOsMatch = matchOsTransportPlan(pathWords, request, argShapes, availableNames);
  if (directOsMatch) {
    return directOsMatch;
  }

  // 5. Path-only core transport match before checking sibling calls in callerContext.
  const directCoreMatch = matchCoreTransportPlan(pathWords, request, argShapes, availableNames);
  if (directCoreMatch) {
    return directCoreMatch;
  }

  // 6. Combined unsupported token check (with combined host-* override).
  const unsupportedMatch = UNSUPPORTED_TOKENS_RE.exec(combined);
  if (unsupportedMatch) {
    const contextHostMatch = matchDynamicHostTransportPlan(combined, request, argShapes, availableTransports, {
      pathOnly: false,
    });
    if (contextHostMatch) {
      return contextHostMatch;
    }
    return buildUnsupportedPlan(request, unsupportedMatch[1].toLowerCase(), availableNames);
  }

  // 7. Combined OS transport match.
  const contextOsMatch = matchOsTransportPlan(combined, request, argShapes, availableNames);
  if (contextOsMatch) {
    return contextOsMatch;
  }

  // 8. Combined core transport match.
  const contextCoreMatch = matchCoreTransportPlan(combined, request, argShapes, availableNames);
  if (contextCoreMatch) {
    return contextCoreMatch;
  }

  // 9. Combined dynamic host-* fallback.
  const fallbackHostMatch = matchDynamicHostTransportPlan(combined, request, argShapes, availableTransports, {
    pathOnly: false,
  });
  if (fallbackHostMatch) {
    return fallbackHostMatch;
  }

  // 10. Default pure-js plan.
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

  if (transports.includes("os-accelerator")) {
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function() {
    const budget = await window.__specRuntimeCall("os-accelerator", "readBudget", {});
    return {
      tier: String(budget?.tier || "medium"),
      recommendedModelGb: Number(budget?.recommendedModelGb || 4),
      backend: String(budget?.backend || "cpu-only"),
      unifiedMemory: Boolean(budget?.unifiedMemory),
      quantized: true,
      platform: String(budget?.platform || "unknown"),
      source: String(budget?.source || "host"),
      measuredAt: Number(budget?.measuredAt || Date.now()),
    };
  };
})();`;
  }

  if (transports.includes("os-presence")) {
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a) && typeof a.aborted !== "boolean") || {};
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;

    if (cb) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let active = true;
      const intervalMs = Math.max(1000, Number(opts.intervalMs) || 2000);
      const unsub = window.__specRuntimeSubscribe("os-presence", "watch", { intervalMs }, (reading) => {
        if (active) cb(reading);
      });
      const stop = () => {
        if (!active) return;
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", stop, { once: true });
      }
      return { ok: true, stop };
    }

    return window.__specRuntimeCall("os-presence", "readState", {});
  };
})();`;
  }

  if (transports.includes("os-mdns")) {
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    const strArg = args.find((a) => typeof a === "string") || null;
    const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a) && typeof a.aborted !== "boolean") || {};
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;
    const serviceType = opts.serviceType ?? strArg ?? "_http._tcp";
    const mode = opts.mode === "native" ? "native" : "simulator";

    if (cb) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let active = true;
      const intervalMs = Math.max(250, Number(opts.intervalMs) || 3000);
      const unsub = window.__specRuntimeSubscribe("os-mdns", "watchServices", { serviceType, mode, intervalMs }, (evt) => {
        if (active) cb(evt);
      });
      const stop = () => {
        if (!active) return;
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", stop, { once: true });
      }
      return { ok: true, serviceType, mode, stop };
    }

    return window.__specRuntimeCall("os-mdns", "listServices", { serviceType, mode });
  };
})();`;
  }

  if (transports.includes("os-app-intents")) {
    const pathWords = splitIdentifierWords(request.path);
    const wantsList =
      /\b(list|actions|discover|enumerate)\b/i.test(pathWords) &&
      !/\b(invoke|run|call|execute|trigger|copy|free\s*busy|quick\s*look|preview)\b/i.test(pathWords);
    const defaultActionId = /copy\s*concealed/i.test(pathWords)
      ? "clipboard.copyConcealed"
      : /quick\s*look/i.test(pathWords)
        ? "quicklook.describeFileType"
        : /preview/i.test(pathWords)
          ? "shortcut.previewRun"
          : "calendar.readFreeBusyWindow";

    return `(() => {
  const wantsList = ${JSON.stringify(wantsList)};
  const defaultActionId = ${JSON.stringify(defaultActionId)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (wantsList) {
      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};
      const mode = opts.mode === "simulator" ? "simulator" : "native";
      return window.__specRuntimeCall("os-app-intents", "listActions", { mode });
    }
    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    let actionId = defaultActionId;
    let params = {};
    if (typeof args[0] === "string") {
      if (defaultActionId === "clipboard.copyConcealed" && !args[0].includes(".") && !args[0].startsWith("shortcut:")) {
        params = { text: args[0], ...(args[1] && typeof args[1] === "object" ? args[1] : {}) };
      } else {
        actionId = args[0];
        params = args[1] && typeof args[1] === "object" ? args[1] : {};
      }
    } else if (args[0] && typeof args[0] === "object") {
      if (typeof args[0].actionId === "string") {
        actionId = args[0].actionId;
        params = args[0].params && typeof args[0].params === "object" ? args[0].params : {};
      } else {
        params = args[0];
      }
    }
    return window.__specRuntimeCall("os-app-intents", "invokeAction", {
      actionId,
      params,
      userActivation,
    });
  };
})();`;
  }

  if (transports.includes("os-display-geometry")) {
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a) && typeof a.aborted !== "boolean") || {};
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;
    if (cb) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let active = true;
      const unsub = window.__specRuntimeSubscribe("os-display-geometry", "change", {}, (topo) => {
        if (active) cb(topo);
      });
      const stop = () => {
        if (!active) return;
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") signal.addEventListener("abort", stop, { once: true });
      return { ok: true, stop };
    }
    return window.__specRuntimeCall("os-display-geometry", "readDisplays", {});
  };
})();`;
  }

  if (transports.includes("os-audio-state")) {
    const pathWords = splitIdentifierWords(request.path);
    const wantsMute = /\b(sync\s*mic\s*mute|mic\s*mute|mute)\b/i.test(pathWords);
    const wantsHeadpose = /\bhead\s*pose\b/i.test(pathWords);
    return `(() => {
  const wantsMute = ${JSON.stringify(wantsMute)};
  const wantsHeadpose = ${JSON.stringify(wantsHeadpose)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a) && typeof a.aborted !== "boolean") || {};
    const signal = args.find((a) => a && typeof a === "object" && typeof a.aborted === "boolean" && typeof a.addEventListener === "function") || opts.signal || null;
    if (cb) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let active = true;
      const channel = wantsHeadpose ? "headpose" : "change";
      const unsub = window.__specRuntimeSubscribe("os-audio-state", channel, {}, (evt) => {
        if (active) cb(evt);
      });
      const stop = () => {
        if (!active) return;
        active = false;
        try { unsub(); } catch {}
      };
      if (signal && typeof signal.addEventListener === "function") signal.addEventListener("abort", stop, { once: true });
      return { ok: true, stop };
    }
    if (wantsMute) {
      const muted = typeof args[0] === "boolean" ? args[0] : Boolean(args[0]?.muted ?? true);
      const userActivation =
        typeof args[0] === "object" && args[0] !== null && typeof args[0].userActivation === "boolean"
          ? args[0].userActivation
          : Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
      return window.__specRuntimeCall("os-audio-state", "syncMicMute", { muted, userActivation });
    }
    return window.__specRuntimeCall("os-audio-state", "readAudioState", {});
  };
})();`;
  }

  if (transports.includes("os-biometrics-attest")) {
    const pathWords = splitIdentifierWords(request.path);
    const wantsCaps = /\b(capabilit|available|supported)\b/i.test(pathWords);
    return `(() => {
  const wantsCaps = ${JSON.stringify(wantsCaps)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (wantsCaps) {
      return window.__specRuntimeCall("os-biometrics-attest", "getCapabilities", {});
    }
    const userActivation =
      typeof args[0] === "object" && args[0] !== null && typeof args[0].userActivation === "boolean"
        ? args[0].userActivation
        : Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const challenge =
      typeof args[0] === "string"
        ? args[0]
        : typeof args[0]?.challenge === "string"
          ? args[0].challenge
          : "spec-challenge-1";
    const origin = typeof args[0]?.origin === "string" ? args[0].origin : undefined;
    return window.__specRuntimeCall("os-biometrics-attest", "verifyAndSign", { challenge, origin, userActivation });
  };
})();`;
  }

  if (transports.includes("os-desktop-shell")) {
    const pathWords = splitIdentifierWords(request.path);
    const methodKind = /\bdock\s*progress\b/i.test(pathWords)
      ? "setDockProgress"
      : /\bunregister\b/i.test(pathWords)
        ? "unregisterGlobalHotkey"
        : /\bhotkey\b/i.test(pathWords)
          ? "registerGlobalHotkey"
          : /\bnotif/i.test(pathWords)
            ? "postNativeNotification"
            : "getShellState";
    return `(() => {
  const methodKind = ${JSON.stringify(methodKind)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (methodKind === "setDockProgress") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { progress: args[0] ?? 0.5, badge: args[1] };
      return window.__specRuntimeCall("os-desktop-shell", "setDockProgress", payload);
    }
    if (methodKind === "registerGlobalHotkey") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { accelerator: typeof args[0] === "string" ? args[0] : "Cmd+Shift+K", id: args[1] };
      return window.__specRuntimeCall("os-desktop-shell", "registerGlobalHotkey", payload);
    }
    if (methodKind === "unregisterGlobalHotkey") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { id: args[0] };
      return window.__specRuntimeCall("os-desktop-shell", "unregisterGlobalHotkey", payload);
    }
    if (methodKind === "postNativeNotification") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { title: String(args[0] || "Notification"), body: String(args[1] || "") };
      return window.__specRuntimeCall("os-desktop-shell", "postNativeNotification", payload);
    }
    return window.__specRuntimeCall("os-desktop-shell", "getShellState", {});
  };
})();`;
  }

  if (transports.includes("os-local-ai-vision")) {
    const pathWords = splitIdentifierWords(request.path);
    const methodKind = /\bocr\b/i.test(pathWords)
      ? "ocrSample"
      : /\btranslat/i.test(pathWords)
        ? "translatePreview"
        : /\banalyz/i.test(pathWords)
          ? "analyzeText"
          : "getCapabilities";
    return `(() => {
  const methodKind = ${JSON.stringify(methodKind)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (methodKind === "analyzeText") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { text: String(args[0] ?? "Sample text") };
      return window.__specRuntimeCall("os-local-ai-vision", "analyzeText", payload);
    }
    if (methodKind === "ocrSample") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { sampleId: typeof args[0] === "string" ? args[0] : "receipt" };
      return window.__specRuntimeCall("os-local-ai-vision", "ocrSample", payload);
    }
    if (methodKind === "translatePreview") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { text: String(args[0] ?? "Hello"), targetLocale: String(args[1] || "es") };
      return window.__specRuntimeCall("os-local-ai-vision", "translatePreview", payload);
    }
    return window.__specRuntimeCall("os-local-ai-vision", "getCapabilities", {});
  };
})();`;
  }

  if (transports.includes("os-file-workspace")) {
    const pathWords = splitIdentifierWords(request.path);
    const methodKind = /\bwrite\b/i.test(pathWords)
      ? "writeSampleFile"
      : /\btag/i.test(pathWords)
        ? "setFinderTags"
        : /\bquick\s*look\b/i.test(pathWords)
          ? "describeQuickLook"
          : /\brestore\b/i.test(pathWords)
            ? "restoreFromTrash"
            : /\btrash\b/i.test(pathWords)
              ? "moveToTrash"
              : "listWorkspace";
    return `(() => {
  const methodKind = ${JSON.stringify(methodKind)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (methodKind === "writeSampleFile") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: String(args[0] || "sample.md"), content: String(args[1] ?? ""), tags: args[2] };
      return window.__specRuntimeCall("os-file-workspace", "writeSampleFile", payload);
    }
    if (methodKind === "setFinderTags") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: String(args[0] || "notes.md"), tags: Array.isArray(args[1]) ? args[1] : ["Draft"] };
      return window.__specRuntimeCall("os-file-workspace", "setFinderTags", payload);
    }
    if (methodKind === "describeQuickLook") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: String(args[0] || "notes.md") };
      return window.__specRuntimeCall("os-file-workspace", "describeQuickLook", payload);
    }
    if (methodKind === "moveToTrash") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: String(args[0] || "notes.md") };
      return window.__specRuntimeCall("os-file-workspace", "moveToTrash", payload);
    }
    if (methodKind === "restoreFromTrash") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { trashId: String(args[0] || "trash-1") };
      return window.__specRuntimeCall("os-file-workspace", "restoreFromTrash", payload);
    }
    return window.__specRuntimeCall("os-file-workspace", "listWorkspace", {});
  };
})();`;
  }

  if (transports.includes("os-continuity-network")) {
    const pathWords = splitIdentifierWords(request.path);
    const methodKind = /\bhandoff\b/i.test(pathWords)
      ? "createHandoffActivity"
      : /\bcopy\s*concealed\b/i.test(pathWords)
        ? "copyConcealedClipboard"
        : "readNetworkPath";
    return `(() => {
  const methodKind = ${JSON.stringify(methodKind)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    if (cb) {
      let active = true;
      const unsub = window.__specRuntimeSubscribe("os-continuity-network", "pathChange", { intervalMs: 2000 }, (p) => {
        if (active) cb(p);
      });
      return { ok: true, stop: () => { active = false; try { unsub(); } catch {} } };
    }
    if (methodKind === "createHandoffActivity") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { activityType: "dev.spec-runtime.view", title: String(args[0] || "Spec Session"), webpageUrl: String(args[1] || "https://example.com") };
      return window.__specRuntimeCall("os-continuity-network", "createHandoffActivity", payload);
    }
    if (methodKind === "copyConcealedClipboard") {
      const userActivation =
        typeof args[0] === "object" && args[0] !== null && typeof args[0].userActivation === "boolean"
          ? args[0].userActivation
          : Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
      const payload = typeof args[0] === "object" && args[0] !== null ? { ...args[0], userActivation } : { text: String(args[0] || "concealed-token"), userActivation };
      return window.__specRuntimeCall("os-continuity-network", "copyConcealedClipboard", payload);
    }
    return window.__specRuntimeCall("os-continuity-network", "readNetworkPath", args[0] && typeof args[0] === "object" ? args[0] : {});
  };
})();`;
  }

  if (transports.includes("os-security-devices")) {
    const pathWords = splitIdentifierWords(request.path);
    const wantsList = /\b(list|discover|enumerate)\b/i.test(pathWords) && !/\brequest|safe|operation\b/i.test(pathWords);
    return `(() => {
  const wantsList = ${JSON.stringify(wantsList)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    if (wantsList) {
      return window.__specRuntimeCall("os-security-devices", "listSecurityDevices", {});
    }
    const userActivation =
      typeof args[0] === "object" && args[0] !== null && typeof args[0].userActivation === "boolean"
        ? args[0].userActivation
        : Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    const payload = typeof args[0] === "object" && args[0] !== null
      ? { ...args[0], userActivation }
      : { deviceId: String(args[0] || "fido2-usb-01"), operation: String(args[1] || "getVersion"), userActivation };
    return window.__specRuntimeCall("os-security-devices", "requestSafeOperation", payload);
  };
})();`;
  }

  if (transports.includes("win-shell-npu")) {
    const pathWords = splitIdentifierWords(request.path);
    const methodKind = /\btaskbar\s*overlay\b/i.test(pathWords)
      ? "setTaskbarOverlay"
      : /\bjump\s*list\b/i.test(pathWords)
        ? "setJumpList"
        : /\blist\s*app\s*actions?\b/i.test(pathWords)
          ? "listAppActions"
          : /\binvoke\s*app\s*action\b/i.test(pathWords)
            ? "invokeAppAction"
            : /\bnpu\s*budget\b|\bcopilot\b|\bdirect\s*ml\b/i.test(pathWords)
              ? "readNpuBudget"
              : /\brecall\s*excluded\b|\bclipboard\b/i.test(pathWords)
                ? "writeRecallExcludedClipboard"
                : "getCapabilities";
    return `(() => {
  const methodKind = ${JSON.stringify(methodKind)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    if (cb) {
      let active = true;
      const unsub = window.__specRuntimeSubscribe("win-shell-npu", "action", {}, (evt) => {
        if (active) cb(evt);
      });
      return { ok: true, stop: () => { active = false; try { unsub(); } catch {} } };
    }
    const userActivation =
      typeof args[0] === "object" && args[0] !== null && typeof args[0].userActivation === "boolean"
        ? args[0].userActivation
        : Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);
    if (methodKind === "setTaskbarOverlay") {
      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { progressState: String(args[0] || "normal"), progressValue: args[1] ?? 0.5, badge: args[2] ?? "" };
      return window.__specRuntimeCall("win-shell-npu", "setTaskbarOverlay", payload);
    }
    if (methodKind === "setJumpList") {
      const payload = Array.isArray(args[0]) ? { tasks: args[0] } : (args[0] && typeof args[0] === "object" ? args[0] : { tasks: [] });
      return window.__specRuntimeCall("win-shell-npu", "setJumpList", payload);
    }
    if (methodKind === "listAppActions") {
      return window.__specRuntimeCall("win-shell-npu", "listAppActions", {});
    }
    if (methodKind === "invokeAppAction") {
      const payload = typeof args[0] === "object" && args[0] !== null
        ? { ...args[0], userActivation }
        : { actionId: String(args[0] || "summarize.selection"), params: args[1] && typeof args[1] === "object" ? args[1] : {}, userActivation };
      return window.__specRuntimeCall("win-shell-npu", "invokeAppAction", payload);
    }
    if (methodKind === "readNpuBudget") {
      return window.__specRuntimeCall("win-shell-npu", "readNpuBudget", {});
    }
    if (methodKind === "writeRecallExcludedClipboard") {
      const payload = typeof args[0] === "object" && args[0] !== null
        ? { ...args[0], userActivation }
        : { text: String(args[0] || "otp-token"), userActivation };
      return window.__specRuntimeCall("win-shell-npu", "writeRecallExcludedClipboard", payload);
    }
    return window.__specRuntimeCall("win-shell-npu", "getCapabilities", {});
  };
})();`;
  }

  if (transports.includes("linux-portal-pipewire")) {
    const pathWords = splitIdentifierWords(request.path);
    const methodKind = /\bpipe\s*wire\b|\bpipewire\b|\bnodes?\b/i.test(pathWords)
      ? "listPipeWireNodes"
      : /\bwayland\b/i.test(pathWords)
        ? "readWaylandSession"
        : /\bmpris\b/i.test(pathWords)
          ? "publishMprisMetadata"
          : "getPortalCapabilities";
    return `(() => {
  const methodKind = ${JSON.stringify(methodKind)};
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    if (cb) {
      let active = true;
      const unsub = window.__specRuntimeSubscribe("linux-portal-pipewire", "graphChange", {}, (evt) => {
        if (active) cb(evt);
      });
      return { ok: true, stop: () => { active = false; try { unsub(); } catch {} } };
    }
    if (methodKind === "listPipeWireNodes") {
      return window.__specRuntimeCall("linux-portal-pipewire", "listPipeWireNodes", {});
    }
    if (methodKind === "readWaylandSession") {
      return window.__specRuntimeCall("linux-portal-pipewire", "readWaylandSession", {});
    }
    if (methodKind === "publishMprisMetadata") {
      const payload = typeof args[0] === "object" && args[0] !== null
        ? args[0]
        : { title: String(args[0] || "Track"), artist: String(args[1] || "Artist"), playbackStatus: String(args[2] || "Playing") };
      return window.__specRuntimeCall("linux-portal-pipewire", "publishMprisMetadata", payload);
    }
    return window.__specRuntimeCall("linux-portal-pipewire", "getPortalCapabilities", {});
  };
})();`;
  }

  if (transports.includes("host-dns-lookup")) {
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const params = typeof args[0] === "string"
      ? { hostname: args[0], ...(typeof args[1] === "string" ? { recordType: args[1] } : (args[1] && typeof args[1] === "object" ? args[1] : {})) }
      : (args[0] && typeof args[0] === "object" ? args[0] : {});
    return window.__specRuntimeCall("host-dns-lookup", "lookup", params);
  };
})();`;
  }

  const dynamicHostTransport = transports.find((t) => typeof t === "string" && HOST_TRANSPORT_NAME_RE.test(t));
  if (dynamicHostTransport) {
    const leaf = String(request?.path || "invoke").split(".").pop() || "invoke";
    const rpcMethod = typeof plan?.hostTransportMethod === "string" && plan.hostTransportMethod.trim()
      ? plan.hostTransportMethod.trim()
      : leaf;
    return `(() => {
  window.__specInstalledApis[${pathKey}] = async function(...args) {
    const cb = args.find((a) => typeof a === "function") || null;
    if (cb) {
      let active = true;
      const unsub = window.__specRuntimeSubscribe(${JSON.stringify(dynamicHostTransport)}, "watch", {}, (evt) => {
        if (active) cb(evt);
      });
      return { ok: true, stop: () => { active = false; try { unsub(); } catch {} } };
    }
    const params = typeof args[0] === "object" && args[0] !== null && !Array.isArray(args[0])
      ? args[0]
      : (typeof args[0] === "string"
          ? { value: args[0], ...(args[1] && typeof args[1] === "object" ? args[1] : {}) }
          : (args.length ? { args } : {}));
    return window.__specRuntimeCall(${JSON.stringify(dynamicHostTransport)}, ${JSON.stringify(rpcMethod)}, params);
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
    const verification = await verifyDiscoveredApi(request, plan, code, { router });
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
    "3. For ALL user-activation-gated host transport calls — macos-haptics (perform, playPattern), os-audio-state (syncMicMute), os-app-intents (invokeAction), os-biometrics-attest (verifyAndSign), os-continuity-network (copyConcealedClipboard), os-security-devices (requestSafeOperation), and win-shell-npu (invokeAppAction, writeRecallExcludedClipboard) — forward userActivation: Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive) unless the caller explicitly passed { userActivation: false }.",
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
    lastVerification = await verifyDiscoveredApi(request, plan, lastCode, { router });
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
