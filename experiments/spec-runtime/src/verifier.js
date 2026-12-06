import assert from "node:assert/strict";
import vm from "node:vm";

const ALLOWED_HAPTIC_PATTERNS = new Set(["generic", "alignment", "levelChange"]);
const ALLOWED_MDNS_SERVICES = new Set([
  "_http._tcp",
  "_ipp._tcp",
  "_matter._tcp",
  "_airplay._tcp",
  "_raop._tcp",
  "_googlecast._tcp",
]);
const ALLOWED_APP_INTENT_BUILTINS = new Set([
  "calendar.readFreeBusyWindow",
  "clipboard.copyConcealed",
  "quicklook.describeFileType",
  "shortcut.previewRun",
]);
const ALLOWED_FINDER_TAGS = [
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Blue",
  "Purple",
  "Gray",
  "Work",
  "Draft",
  "Review",
];
const ALLOWED_FINDER_TAG_SET = new Set(ALLOWED_FINDER_TAGS);
const RESERVED_HOTKEY_CANONICAL = new Set([
  "cmd+q",
  "cmd+tab",
  "cmd+space",
  "cmd+w",
  "cmd+h",
  "cmd+m",
  "cmd+alt+esc",
  "cmd+ctrl+q",
  "cmd+shift+q",
  "alt+f4",
  "alt+tab",
  "ctrl+alt+delete",
  "ctrl+shift+esc",
  "super+l",
  "super+d",
  "super+tab",
]);
const ALLOWED_SECURITY_OPS = new Set([
  "getVersion",
  "getPublicInfo",
  "verifyPresence",
  "signChallenge",
]);
const NOTIFICATION_URGENCIES = new Set(["low", "normal", "critical"]);
const MAX_LOCAL_AI_INPUT_BYTES = 8192;
const WIN_PROGRESS_STATES = new Set(["none", "indeterminate", "normal", "error", "paused"]);
const WIN_ALLOWED_APP_ACTIONS = new Set(["summarize.selection", "share.target", "calendar.quickSlot"]);
const MPRIS_PLAYBACK_STATUSES = new Set(["Playing", "Paused", "Stopped"]);
const HOST_TRANSPORT_NAME_RE = /^host-[a-z0-9][a-z0-9-]{1,48}$/;
const ALLOWED_DNS_RECORD_TYPES = new Set(["A", "AAAA", "TXT", "MX"]);
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function hasCustomTransportSchema(transport, opts) {
  if (!transport || typeof transport !== "string") return false;
  if (HOST_TRANSPORT_NAME_RE.test(transport)) return true;
  if (opts?.transportSchema && opts.transportSchema.name === transport) return true;
  if (opts?.transportSchemas) {
    if (opts.transportSchemas instanceof Map && opts.transportSchemas.has(transport)) return true;
    if (Array.isArray(opts.transportSchemas) && opts.transportSchemas.some((s) => s && s.name === transport)) {
      return true;
    }
  }
  if (typeof opts?.router?.getTransportSchema === "function" && opts.router.getTransportSchema(transport)) {
    return true;
  }
  return false;
}

const DEFAULT_DISPLAY_SCREENS = [
  {
    id: 1,
    name: "Built-in Liquid Retina XDR",
    widthPx: 3024,
    heightPx: 1964,
    scaleFactor: 2,
    refreshHz: 120,
    maxExtendedDynamicRange: 2,
    hdrCapable: true,
    isPrimary: true,
    bounds: { x: 0, y: 0, width: 1512, height: 982 },
    physicalWidthMm: 302,
    physicalHeightMm: 196,
  },
  {
    id: 2,
    name: "Studio Display",
    widthPx: 5120,
    heightPx: 2880,
    scaleFactor: 2,
    refreshHz: 60,
    maxExtendedDynamicRange: 1.6,
    hdrCapable: true,
    isPrimary: false,
    bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
    physicalWidthMm: 597,
    physicalHeightMm: 336,
  },
];

function makeCodedError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

function normalizeHotkeyKey(rawAccelerator) {
  if (typeof rawAccelerator !== "string" || !rawAccelerator.trim()) {
    throw makeCodedError(TypeError, "InvalidHotkey", "accelerator must be a non-empty string");
  }
  const parts = rawAccelerator
    .trim()
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length < 2) {
    throw makeCodedError(TypeError, "InvalidHotkey", `Global hotkey '${rawAccelerator}' requires a modifier and key`);
  }
  const modAliases = {
    cmd: "cmd",
    command: "cmd",
    meta: "cmd",
    ctrl: "ctrl",
    control: "ctrl",
    alt: "alt",
    opt: "alt",
    option: "alt",
    shift: "shift",
    super: "super",
    win: "super",
    windows: "super",
    gui: "super",
  };
  const keyAliases = { del: "delete", escape: "esc", spacebar: "space", return: "enter" };
  const mods = [];
  const keys = [];
  for (const p of parts) {
    if (modAliases[p]) {
      if (!mods.includes(modAliases[p])) mods.push(modAliases[p]);
    } else {
      keys.push(keyAliases[p] || p);
    }
  }
  if (!mods.length || keys.length !== 1) {
    throw makeCodedError(TypeError, "InvalidHotkey", `Malformed accelerator '${rawAccelerator}'`);
  }
  const order = ["cmd", "ctrl", "alt", "shift", "super"];
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return `${mods.join("+")}+${keys[0]}`;
}

function assertJailedWorkspacePath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw makeCodedError(TypeError, "InvalidPath", "path must be a non-empty relative path");
  }
  const normalized = rawPath.trim().replace(/\\/g, "/");
  if (
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((seg) => seg === "..")
  ) {
    throw makeCodedError(Error, "PathEscapeError", `Path '${rawPath}' escapes the jailed workspace`);
  }
  return normalized.replace(/^\.\/+/, "");
}

function assertLocalAiByteCap(text, fieldName = "text") {
  const s = String(text ?? "");
  const bytes = Buffer.byteLength(s, "utf8");
  if (bytes > MAX_LOCAL_AI_INPUT_BYTES) {
    throw makeCodedError(
      RangeError,
      "InputTooLarge",
      `${fieldName} exceeds maximum ${MAX_LOCAL_AI_INPUT_BYTES} UTF-8 bytes (got ${bytes})`,
    );
  }
  return s;
}

export async function mockRuntimeCall(transport, method, params = {}, opts = {}) {
  const now = Date.now();
  const state = opts?.state && typeof opts.state === "object" ? opts.state : null;

  switch (transport) {
    case "ble-gatt": {
      if (method === "listDevices") {
        return {
          mode: params?.mode === "native" ? "native" : "simulator",
          state: "poweredOn",
          devices: [{ id: "sim-1", name: "Mock HR", rssi: -50 }],
        };
      }
      break;
    }

    case "macos-haptics": {
      if (method === "perform") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "haptics require transient user activation");
        }
        const pattern = String(params?.pattern || "generic").trim();
        if (!ALLOWED_HAPTIC_PATTERNS.has(pattern)) {
          throw new TypeError(`Invalid haptic pattern '${pattern}'`);
        }
        if (opts?.enforceHapticsCooldown && state) {
          const prev = state.lastHapticAt ?? -Infinity;
          if (now - prev < 50) {
            throw makeCodedError(Error, "RateLimited", "wait 50ms between haptic triggers");
          }
          state.lastHapticAt = now;
        }
        return { ok: true, pattern, cooldownMs: 50, simulated: true, ts: now };
      }
      break;
    }

    case "macos-thermal": {
      if (method === "readSnapshot") {
        if (Array.isArray(opts?.thermalSeq) && opts.thermalSeq.length > 0 && state) {
          const idx = state.thermalIdx ?? 0;
          state.thermalIdx = idx + 1;
          return { ...opts.thermalSeq[idx % opts.thermalSeq.length], measuredAt: now };
        }
        return {
          thermalState: "nominal",
          thermalLevel: 0,
          lowPowerMode: false,
          powerSource: "battery",
          batteryPercent: 85,
          charging: false,
          remaining: "9:00",
          measuredAt: now,
        };
      }
      break;
    }

    case "macos-ambient-light": {
      if (method === "readQuantized") {
        if (Array.isArray(opts?.lightSeq) && opts.lightSeq.length > 0 && state) {
          const idx = state.lightIdx ?? 0;
          state.lightIdx = idx + 1;
          return { ...opts.lightSeq[idx % opts.lightSeq.length], measuredAt: now };
        }
        return {
          luxBucket: 180,
          level: "indoor",
          brightnessStep: 0.6,
          quantized: true,
          source: "mock",
          measuredAt: now,
        };
      }
      break;
    }

    case "os-accelerator": {
      if (method === "readBudget") {
        return {
          tier: "high",
          recommendedModelGb: 8,
          backend: "apple-metal",
          unifiedMemory: true,
          quantized: true,
          platform: "darwin",
          source: "mock",
          measuredAt: now,
        };
      }
      break;
    }

    case "os-presence": {
      if (method === "readState") {
        return {
          state: "active",
          idleBucket: "active",
          focusModeActive: false,
          screenLocked: false,
          quantized: true,
          platform: "darwin",
          source: "mock",
          measuredAt: now,
        };
      }
      break;
    }

    case "os-mdns": {
      if (method === "listServices") {
        const serviceType =
          params?.serviceType === undefined ? "_http._tcp" : String(params.serviceType).trim().toLowerCase();
        if (!ALLOWED_MDNS_SERVICES.has(serviceType)) {
          throw new TypeError(`Disallowed mDNS service type '${serviceType}'`);
        }
        return {
          mode: params?.mode || "simulator",
          serviceType,
          devices: [
            {
              id: "mdns-1",
              name: "Local Dev Server",
              serviceType,
              domain: "local",
              capabilities: ["http", "web-ui"],
            },
          ],
          redactedIps: true,
          ts: now,
        };
      }
      break;
    }

    case "os-app-intents": {
      if (method === "listActions") {
        return {
          mode: params?.mode || "simulator",
          platform: "darwin",
          shortcutsAvailable: true,
          actions: [
            {
              actionId: "calendar.readFreeBusyWindow",
              kind: "builtin",
              description: "Free/busy slots",
              requiresUserActivation: true,
            },
            {
              actionId: "clipboard.copyConcealed",
              kind: "builtin",
              description: "Concealed clipboard",
              requiresUserActivation: true,
            },
          ],
        };
      }
      if (method === "invokeAction") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "os-app-intents requires transient user activation");
        }
        const actionId = typeof params?.actionId === "string" ? params.actionId.trim() : "";
        const isSafeShortcut = /^shortcut:[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/.test(actionId);
        if (!actionId || (!ALLOWED_APP_INTENT_BUILTINS.has(actionId) && !isSafeShortcut)) {
          throw makeCodedError(TypeError, "ActionNotAllowed", `'${actionId}' is not an allowlisted action`);
        }
        if (actionId === "calendar.readFreeBusyWindow") {
          return {
            ok: true,
            actionId,
            date: params?.params?.date || "2026-12-06",
            slotMinutes: 30,
            slots: [
              { start: "09:00", end: "09:30", status: "free" },
              { start: "09:30", end: "10:00", status: "busy" },
            ],
            zeroEventTitles: true,
            ts: now,
          };
        }
        if (actionId === "clipboard.copyConcealed") {
          return {
            ok: true,
            actionId,
            concealed: true,
            transient: true,
            length: String(params?.params?.text ?? "").length,
            ttlSeconds: 60,
            ts: now,
          };
        }
        if (actionId === "quicklook.describeFileType") {
          return {
            ok: true,
            actionId,
            extension: params?.params?.extension || "pdf",
            mimeType: "application/pdf",
            uti: "com.adobe.pdf",
            previewSupported: true,
            category: "document",
            ts: now,
          };
        }
        return {
          ok: true,
          actionId,
          previewOnly: true,
          executed: false,
          mutatedState: false,
          parameterSchema: [],
          ts: now,
        };
      }
      break;
    }

    case "os-display-geometry": {
      if (method === "readDisplays" || method === "setMockState") {
        const screens =
          method === "setMockState" && Array.isArray(params?.screens) && params.screens.length > 0
            ? params.screens.map((s, idx) => ({ ...DEFAULT_DISPLAY_SCREENS[0], ...s, id: s.id ?? idx + 1 }))
            : state?.displayScreens || DEFAULT_DISPLAY_SCREENS.map((s) => ({ ...s, bounds: { ...s.bounds } }));
        if (method === "setMockState" && state) {
          state.displayScreens = params === null ? null : screens;
        }
        const maxEdr = screens.reduce((m, s) => Math.max(m, Number(s.maxExtendedDynamicRange || 1)), 1);
        return {
          available: params?.available !== false,
          platform: "darwin",
          source: "mock",
          screenCount: screens.length,
          isMultiMonitor: screens.length > 1,
          hdrCapable: screens.some((s) => Boolean(s.hdrCapable) || Number(s.maxExtendedDynamicRange || 1) > 1),
          maxExtendedDynamicRange: maxEdr,
          primaryScreenId: screens.find((s) => s.isPrimary)?.id ?? screens[0]?.id ?? null,
          screens,
          measuredAt: now,
        };
      }
      break;
    }

    case "os-audio-state": {
      const baseAudio = state?.audioState || {
        outputRoute: "bluetooth",
        inputDevice: "Built-in Microphone",
        micMuted: false,
        spatialAudioSupported: true,
        sampleRateHz: 48000,
        noiseSuppressionActive: true,
      };
      if (method === "readAudioState") {
        return { ...baseAudio, platform: "darwin", source: "mock", measuredAt: now };
      }
      if (method === "syncMicMute") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "syncMicMute requires transient user activation");
        }
        if (typeof params?.muted !== "boolean") {
          throw new TypeError("muted must be a boolean");
        }
        const next = { ...baseAudio, micMuted: params.muted };
        if (state) state.audioState = next;
        return { ok: true, ...next, platform: "darwin", source: "mock", measuredAt: now };
      }
      if (method === "setMockState") {
        const next = params === null ? { ...baseAudio } : { ...baseAudio, ...(params || {}) };
        if (state) state.audioState = next;
        return { ...next, platform: "darwin", source: "mock", measuredAt: now };
      }
      if (method === "emitHeadPose") {
        return {
          yawRad: Number(params?.yawRad || 0),
          pitchRad: Number(params?.pitchRad || 0),
          rollRad: Number(params?.rollRad || 0),
          deltaYawRad: Number(params?.deltaYawRad ?? 0.05),
          deltaPitchRad: Number(params?.deltaPitchRad ?? 0),
          deltaRollRad: Number(params?.deltaRollRad ?? 0),
          confidence: Number(params?.confidence ?? 0.95),
          measuredAt: now,
        };
      }
      break;
    }

    case "os-biometrics-attest": {
      if (method === "getCapabilities") {
        return {
          available: true,
          platform: "darwin",
          hardwareBackedAvailable: true,
          userVerificationMethods: ["touch-id", "passcode", "ephemeral-p256-attestation"],
          algorithm: "ES256",
        };
      }
      if (method === "verifyAndSign") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "verifyAndSign requires transient user activation");
        }
        const challenge = typeof params?.challenge === "string" ? params.challenge.trim() : "";
        if (!challenge) {
          throw makeCodedError(TypeError, "InvalidChallenge", "challenge must be a non-empty string");
        }
        if (challenge.length > 4096) {
          throw makeCodedError(RangeError, "InvalidChallenge", "challenge exceeds 4096 characters");
        }
        if (opts?.enforceBiometricsCooldown && state) {
          const prev = state.lastBiometricsAt ?? -Infinity;
          if (now - prev < 500) {
            throw makeCodedError(Error, "RateLimited", "wait 500ms between biometric attestations");
          }
          state.lastBiometricsAt = now;
        }
        const origin = String(params?.origin || "https://app.example");
        const keyId = "mock-p256-key-1";
        const payload = JSON.stringify({ challenge, keyId, method: "touch-id", origin, verifiedAt: now });
        return {
          verified: true,
          keyId,
          origin,
          algorithm: "ES256",
          signatureFormat: "der",
          signatureEncoding: "base64url",
          method: "touch-id",
          publicKeyJwk: { kty: "EC", crv: "P-256", x: "mockP256PublicX", y: "mockP256PublicY" },
          payload,
          signature: "MEUCIQDMockAttestationSignatureBase64Url",
          verifiedAt: now,
        };
      }
      break;
    }

    case "os-desktop-shell": {
      const shell = state?.shellState || {
        dockProgress: null,
        badgeLabel: null,
        registeredHotkeys: [],
        recentNotifications: [],
      };
      if (state && !state.shellState) state.shellState = shell;
      if (method === "getShellState") {
        return {
          available: true,
          platform: "darwin",
          dockProgress: shell.dockProgress,
          badgeLabel: shell.badgeLabel,
          registeredHotkeys: shell.registeredHotkeys.map((h) => ({ ...h })),
          recentNotifications: shell.recentNotifications.map((n) => ({ ...n })),
        };
      }
      if (method === "setDockProgress") {
        const progress = params?.progress === undefined ? null : params.progress;
        if (progress !== null && (typeof progress !== "number" || !Number.isFinite(progress) || progress < 0 || progress > 1)) {
          throw makeCodedError(RangeError, "InvalidDockProgress", "progress must be null or within [0, 1]");
        }
        const badge = params?.badge === undefined ? shell.badgeLabel : params.badge === null ? null : String(params.badge).slice(0, 32);
        shell.dockProgress = progress;
        shell.badgeLabel = badge;
        return { ok: true, dockProgress: progress, badgeLabel: badge, updatedAt: now };
      }
      if (method === "registerGlobalHotkey") {
        const canonical = normalizeHotkeyKey(params?.accelerator);
        if (RESERVED_HOTKEY_CANONICAL.has(canonical)) {
          throw makeCodedError(Error, "ReservedHotkeyError", `Hotkey '${params.accelerator}' is reserved by the OS`);
        }
        const id = String(params?.id || `hk-${shell.registeredHotkeys.length + 1}`);
        const entry = { id, accelerator: String(params.accelerator).trim(), registeredAt: now };
        shell.registeredHotkeys = [...shell.registeredHotkeys.filter((h) => h.id !== id), entry];
        return { ok: true, ...entry };
      }
      if (method === "unregisterGlobalHotkey") {
        const before = shell.registeredHotkeys.length;
        shell.registeredHotkeys = shell.registeredHotkeys.filter(
          (h) => (params?.id ? h.id !== params.id : true) && (params?.accelerator ? h.accelerator !== params.accelerator : true),
        );
        return {
          ok: true,
          removed: shell.registeredHotkeys.length < before || true,
          id: params?.id || null,
          accelerator: params?.accelerator || null,
        };
      }
      if (method === "postNativeNotification") {
        const title = typeof params?.title === "string" ? params.title.trim() : "";
        if (!title || title.length > 120) {
          throw makeCodedError(TypeError, "InvalidNotification", "title must be 1..120 characters");
        }
        const urgency = params?.urgency === undefined ? "normal" : String(params.urgency);
        if (!NOTIFICATION_URGENCIES.has(urgency)) {
          throw makeCodedError(TypeError, "InvalidNotification", `Unsupported urgency '${urgency}'`);
        }
        const notification = {
          id: `notif-${shell.recentNotifications.length + 1}`,
          title,
          body: String(params?.body ?? "").slice(0, 500),
          urgency,
          silent: Boolean(params?.silent),
          postedAt: now,
        };
        shell.recentNotifications = [...shell.recentNotifications.slice(-49), notification];
        return { ok: true, notification };
      }
      break;
    }

    case "os-local-ai-vision": {
      if (method === "getCapabilities") {
        return {
          available: true,
          platform: "darwin",
          nativeHelperAvailable: true,
          backend: "apple-natural-language",
          maxInputBytes: MAX_LOCAL_AI_INPUT_BYTES,
          methods: ["getCapabilities", "analyzeText", "ocrSample", "translatePreview"],
          supportedOcrSamples: ["receipt", "code-snippet", "signage"],
          supportedTargetLocales: ["es", "fr", "de", "ja"],
          measuredAt: now,
        };
      }
      if (method === "analyzeText") {
        const text = assertLocalAiByteCap(params?.text, "text");
        const tokens = text.trim() ? text.trim().split(/\s+/) : [];
        return {
          available: true,
          platform: "darwin",
          source: "mock",
          language: "en",
          confidence: 0.96,
          tokenCount: tokens.length,
          sentenceCount: tokens.length ? 1 : 0,
          tokens,
          entities: [],
          summaryMetrics: { charCount: text.length, wordCount: tokens.length },
          measuredAt: now,
        };
      }
      if (method === "ocrSample") {
        const text = params?.text !== undefined ? assertLocalAiByteCap(params.text, "text") : "Receipt Total $18.50";
        const tokens = text.trim() ? text.trim().split(/\s+/) : [];
        return {
          available: true,
          platform: "darwin",
          sampleId: String(params?.sampleId || "receipt"),
          label: String(params?.label || "Receipt Fixture"),
          mode: "fixture",
          text,
          blocks: [{ text, confidence: 0.98 }],
          lineCount: text.split(/\r?\n/).length,
          language: "en",
          tokenCount: tokens.length,
          confidence: 0.98,
          source: "mock",
          measuredAt: now,
        };
      }
      if (method === "translatePreview") {
        const text = assertLocalAiByteCap(params?.text, "text");
        const sourceLocale = String(params?.sourceLocale || "en");
        const targetLocale = String(params?.targetLocale || "es");
        const tokens = text.trim() ? text.trim().split(/\s+/) : [];
        return {
          available: true,
          platform: "darwin",
          sourceLocale,
          targetLocale,
          sourceText: text,
          translatedText: `[${targetLocale}] ${text}`,
          mode: "offline-preview",
          offline: true,
          matchedTerms: Math.min(tokens.length, 2),
          tokenCount: tokens.length,
          source: "mock",
          measuredAt: now,
        };
      }
      break;
    }

    case "os-file-workspace": {
      if (method === "listWorkspace") {
        return {
          workspaceDir: "/mock/spec-workspace",
          files: [{ path: "notes.md", sizeBytes: 128, tags: ["Draft"], updatedAt: now }],
          trash: [],
          count: 1,
          trashCount: 0,
          allowedFinderTags: [...ALLOWED_FINDER_TAGS],
          platform: "darwin",
        };
      }
      if (method === "writeSampleFile") {
        const cleanPath = assertJailedWorkspacePath(params?.path);
        const tags = Array.isArray(params?.tags) ? params.tags : [];
        for (const tag of tags) {
          if (!ALLOWED_FINDER_TAG_SET.has(tag)) {
            throw makeCodedError(TypeError, "InvalidFinderTag", `Unsupported Finder tag '${tag}'`);
          }
        }
        const content = String(params?.content ?? "");
        return {
          path: cleanPath,
          sizeBytes: Buffer.byteLength(content, "utf8"),
          tags,
          updatedAt: now,
          created: true,
        };
      }
      if (method === "setFinderTags") {
        const cleanPath = assertJailedWorkspacePath(params?.path);
        if (!Array.isArray(params?.tags)) {
          throw makeCodedError(TypeError, "InvalidFinderTag", "tags must be an array");
        }
        for (const tag of params.tags) {
          if (!ALLOWED_FINDER_TAG_SET.has(tag)) {
            throw makeCodedError(TypeError, "InvalidFinderTag", `Unsupported Finder tag '${tag}'`);
          }
        }
        return {
          path: cleanPath,
          tags: [...params.tags],
          allowedTags: [...ALLOWED_FINDER_TAGS],
          updatedAt: now,
        };
      }
      if (method === "describeQuickLook") {
        const cleanPath = assertJailedWorkspacePath(params?.path);
        const name = cleanPath.split("/").pop() || cleanPath;
        const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "txt";
        return {
          path: cleanPath,
          name,
          extension: ext,
          mimeType: ext === "md" ? "text/markdown" : "text/plain",
          kind: ext === "md" ? "markdown" : "text",
          sizeBytes: 128,
          lineCount: 3,
          wordCount: 16,
          modifiedAt: now,
          tags: ["Draft"],
          previewLines: ["# Workspace Sample"],
          previewText: "# Workspace Sample",
          quickLookSupported: true,
          platform: "darwin",
        };
      }
      if (method === "moveToTrash") {
        const cleanPath = assertJailedWorkspacePath(params?.path);
        return {
          trashed: true,
          trashId: "trash-1",
          originalPath: cleanPath,
          trashedAt: now,
          sizeBytes: 128,
          tags: [],
        };
      }
      if (method === "restoreFromTrash") {
        const restoredPath = params?.targetPath
          ? assertJailedWorkspacePath(params.targetPath)
          : params?.path
            ? assertJailedWorkspacePath(params.path)
            : "notes.md";
        return {
          restored: true,
          trashId: String(params?.trashId || "trash-1"),
          path: restoredPath,
          tags: [],
          restoredAt: now,
        };
      }
      break;
    }

    case "os-continuity-network": {
      if (method === "readNetworkPath") {
        return {
          status: "satisfied",
          interfaceClass: "wifi",
          isExpensive: false,
          isConstrained: false,
          supportsDns: true,
        };
      }
      if (method === "createHandoffActivity") {
        const activityType = typeof params?.activityType === "string" ? params.activityType.trim() : "";
        const title = typeof params?.title === "string" ? params.title.trim() : "";
        const webpageUrl = typeof params?.webpageUrl === "string" ? params.webpageUrl.trim() : "";
        if (!activityType || !title || !/^https?:\/\//i.test(webpageUrl)) {
          throw new TypeError("createHandoffActivity requires activityType, title, and http(s) webpageUrl");
        }
        return {
          activityId: "handoff-1",
          activityType,
          title,
          webpageUrl,
          createdAt: new Date(now).toISOString(),
        };
      }
      if (method === "copyConcealedClipboard") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "copyConcealedClipboard requires transient user activation");
        }
        const text = typeof params?.text === "string" ? params.text : "";
        if (!text) {
          throw new TypeError("copyConcealedClipboard requires non-empty text");
        }
        const ttlMs = Math.max(1000, Math.min(300_000, Number(params?.ttlMs) || 60_000));
        return {
          copied: true,
          concealed: true,
          byteLength: Buffer.byteLength(text, "utf8"),
          expiresAt: now + ttlMs,
        };
      }
      break;
    }

    case "os-security-devices": {
      if (method === "listSecurityDevices") {
        return [
          {
            id: "fido2-usb-01",
            label: "FIDO2 Security Key (Sim)",
            vendor: "SpecRuntime Sim",
            transportType: "usb-c",
            fipsLevel: "FIPS-140-3-L2",
            allowedOps: [...ALLOWED_SECURITY_OPS],
          },
        ];
      }
      if (method === "requestSafeOperation") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "requestSafeOperation requires transient user activation");
        }
        const operation = typeof params?.operation === "string" ? params.operation.trim() : "";
        if (!ALLOWED_SECURITY_OPS.has(operation)) {
          throw makeCodedError(Error, "OperationRefused", `Operation '${operation}' is not in the safe-operation allowlist`);
        }
        const deviceId = typeof params?.deviceId === "string" && params.deviceId.trim() ? params.deviceId.trim() : "fido2-usb-01";
        if (opts?.enforceSecurityCooldown && state) {
          const prev = state.lastSecurityOpAt ?? -Infinity;
          if (now - prev < 500) {
            throw makeCodedError(Error, "RateLimited", "wait 500ms between security device operations");
          }
          state.lastSecurityOpAt = now;
        }
        return {
          ok: true,
          deviceId,
          operation,
          status: "verified",
          publicAttestation: {
            firmwareMajor: 5,
            fipsVerified: true,
            challengeProvided: Boolean(params?.challenge),
          },
          timestamp: now,
        };
      }
      break;
    }

    case "win-shell-npu": {
      const hostPlatform = process.platform;
      const simulated = hostPlatform !== "win32";
      if (method === "getCapabilities") {
        return {
          available: true,
          nativePlatform: "win32",
          hostPlatform,
          simulated,
          features: ["taskbarOverlay", "jumpList", "appActions", "npuBudget", "recallExcludedClipboard"],
        };
      }
      if (method === "setTaskbarOverlay") {
        const progressState = String(params?.progressState ?? "none").trim();
        if (!WIN_PROGRESS_STATES.has(progressState)) {
          throw new TypeError(`Invalid progressState '${progressState}'`);
        }
        const progressValue = params?.progressValue === undefined ? null : params.progressValue;
        if (
          progressValue !== null &&
          (typeof progressValue !== "number" || !Number.isFinite(progressValue) || progressValue < 0 || progressValue > 1)
        ) {
          throw new RangeError("progressValue must be null or within [0, 1]");
        }
        const badge = params?.badge === undefined || params?.badge === null ? "" : String(params.badge).trim().slice(0, 8);
        return {
          ok: true,
          progressState,
          progressValue,
          badge,
          nativePlatform: "win32",
          hostPlatform,
          simulated,
          ts: now,
        };
      }
      if (method === "setJumpList") {
        if (!Array.isArray(params?.tasks)) {
          throw new TypeError("tasks must be an array");
        }
        if (params.tasks.length > 8) {
          throw new RangeError("Jump List supports at most 8 tasks");
        }
        const normalizedTasks = params.tasks.map((task) => {
          const title = typeof task?.title === "string" ? task.title.trim().slice(0, 64) : "";
          const actionId = typeof task?.actionId === "string" ? task.actionId.trim() : "";
          if (!title) throw new TypeError("Jump List task title must be non-empty");
          if (!WIN_ALLOWED_APP_ACTIONS.has(actionId)) {
            throw makeCodedError(TypeError, "ActionNotAllowed", `Action '${actionId}' is not in WIN_ALLOWED_APP_ACTIONS`);
          }
          return { title, actionId };
        });
        return {
          ok: true,
          count: normalizedTasks.length,
          tasks: normalizedTasks,
          nativePlatform: "win32",
          hostPlatform,
          simulated,
          ts: now,
        };
      }
      if (method === "listAppActions") {
        return {
          nativePlatform: "win32",
          hostPlatform,
          simulated,
          actions: [
            { actionId: "summarize.selection", title: "Summarize Selection", requiresUserActivation: true },
            { actionId: "share.target", title: "Share Target", requiresUserActivation: true },
            { actionId: "calendar.quickSlot", title: "Calendar Quick Slot", requiresUserActivation: true },
          ],
        };
      }
      if (method === "invokeAppAction") {
        if (params?.userActivation !== true) {
          throw makeCodedError(Error, "UserActivationRequired", "win-shell-npu invokeAppAction requires transient user activation");
        }
        const actionId = typeof params?.actionId === "string" ? params.actionId.trim() : "";
        if (!WIN_ALLOWED_APP_ACTIONS.has(actionId)) {
          throw makeCodedError(TypeError, "ActionNotAllowed", `Action '${actionId}' is not in WIN_ALLOWED_APP_ACTIONS`);
        }
        return {
          ok: true,
          actionId,
          nativePlatform: "win32",
          hostPlatform,
          simulated,
          result: { actionId, zeroShellSpawn: true },
          ts: now,
        };
      }
      if (method === "readNpuBudget") {
        return {
          npuTier: "copilot-plus-40tops",
          directMlAvailable: true,
          memoryBucket: "16gb+",
          topsBucket: "40+",
          nativePlatform: "win32",
          hostPlatform,
          simulated,
          ts: now,
        };
      }
      if (method === "writeRecallExcludedClipboard") {
        if (params?.userActivation !== true) {
          throw makeCodedError(
            Error,
            "UserActivationRequired",
            "writeRecallExcludedClipboard requires transient user activation",
          );
        }
        const text = typeof params?.text === "string" ? params.text : "";
        if (!text) {
          throw new TypeError("writeRecallExcludedClipboard requires non-empty text");
        }
        return {
          copied: true,
          isAllowedInHistory: false,
          isRoamable: false,
          excludeFromRecall: true,
          byteLength: Buffer.byteLength(text, "utf8"),
        };
      }
      break;
    }

    case "linux-portal-pipewire": {
      const hostPlatform = process.platform;
      const simulated = hostPlatform !== "linux";
      if (method === "getPortalCapabilities") {
        return {
          available: true,
          nativePlatform: "linux",
          hostPlatform,
          simulated,
          sandboxType: "host",
          portals: {
            screenCast: true,
            globalShortcuts: true,
            secret: true,
            fileChooser: true,
            background: true,
          },
        };
      }
      if (method === "listPipeWireNodes") {
        return {
          nativePlatform: "linux",
          hostPlatform,
          simulated,
          nodes: [
            { id: "pw-node-1", mediaClass: "Audio/Sink", sampleRateHz: 48000, quantumFrames: 1024, channels: 2 },
            { id: "pw-node-2", mediaClass: "Audio/Source", sampleRateHz: 48000, quantumFrames: 512, channels: 1 },
          ],
          ts: now,
        };
      }
      if (method === "readWaylandSession") {
        return {
          compositorType: "simulated-wayland",
          colorManagementV1: true,
          extIdleNotifyV1: true,
          fractionalScaleV1: true,
          nativePlatform: "linux",
          hostPlatform,
          simulated,
        };
      }
      if (method === "publishMprisMetadata") {
        const playbackStatus = typeof params?.playbackStatus === "string" ? params.playbackStatus.trim() : "";
        if (!MPRIS_PLAYBACK_STATUSES.has(playbackStatus)) {
          throw new TypeError(`Invalid MPRIS playbackStatus '${playbackStatus}'`);
        }
        const title = String(params?.title ?? "").trim().slice(0, 128);
        const artist = String(params?.artist ?? "").trim().slice(0, 128);
        return {
          ok: true,
          title,
          artist,
          playbackStatus,
          nativePlatform: "linux",
          hostPlatform,
          simulated,
          ts: now,
        };
      }
      break;
    }

    default:
      break;
  }

  if (hasCustomTransportSchema(transport, opts)) {
    if (transport === "host-dns-lookup" || (/dns/i.test(transport) && /lookup|resolve/i.test(String(method || "")))) {
      const rawHost = params?.hostname === undefined ? "example.com" : String(params.hostname).trim().toLowerCase();
      if (!rawHost || rawHost.length > 253 || !HOSTNAME_RE.test(rawHost) || /^\d+(?:\.\d+)+$/.test(rawHost)) {
        throw makeCodedError(TypeError, "InvalidHostname", `Invalid hostname '${String(params?.hostname ?? "")}'`);
      }
      const recordType = params?.recordType === undefined ? "A" : String(params.recordType).trim().toUpperCase();
      if (!ALLOWED_DNS_RECORD_TYPES.has(recordType)) {
        throw makeCodedError(TypeError, "InvalidRecordType", `Unsupported DNS recordType '${recordType}'`);
      }
      const records =
        recordType === "AAAA"
          ? ["2001:db8::1"]
          : recordType === "TXT"
            ? [`v=spf1 include:${rawHost} ~all`]
            : recordType === "MX"
              ? [{ exchange: `mail.${rawHost}`, priority: 10 }]
              : ["93.184.216.34"];
      return {
        hostname: rawHost,
        recordType,
        records,
        platform: process.platform,
        source: "mock",
        measuredAt: now,
      };
    }

    if (transport === "host-battery-health" && method === "readBatteryHealth") {
      return {
        available: true,
        platform: process.platform,
        healthPercent: 90,
        cycleCountBucket: 100,
        condition: "normal",
        charging: false,
        externalPower: false,
        quantized: true,
        source: "mock",
        measuredAt: now,
      };
    }

    if (transport === "host-system-locale" && method === "readSystemLocale") {
      return {
        available: true,
        platform: process.platform,
        locale: "en-US",
        language: "en",
        region: "US",
        measurementSystem: "metric",
        hourCycle: "h12",
        timezone: "UTC",
        source: "mock",
        measuredAt: now,
      };
    }

    if (transport === "host-disk-pressure" && method === "readDiskPressure") {
      return {
        available: true,
        platform: process.platform,
        pressureLevel: "nominal",
        freePercentBucket: 50,
        quantized: true,
        source: "mock",
        measuredAt: now,
      };
    }

    return {
      ok: true,
      available: true,
      transport,
      method: String(method || "invoke"),
      params: params && typeof params === "object" ? params : {},
      platform: process.platform,
      source: "mock",
      measuredAt: now,
    };
  }

  throw new Error(`Unexpected mock call: ${transport}.${method}`);
}

export function mockRuntimeSubscribe(transport, method, paramsOrCb, onEventMaybe, optsMaybe) {
  let params = {};
  let onEvent = null;
  let opts = {};
  if (typeof paramsOrCb === "function") {
    onEvent = paramsOrCb;
    opts = onEventMaybe && typeof onEventMaybe === "object" ? onEventMaybe : {};
  } else {
    params = paramsOrCb && typeof paramsOrCb === "object" ? paramsOrCb : {};
    onEvent = typeof onEventMaybe === "function" ? onEventMaybe : null;
    opts = optsMaybe && typeof optsMaybe === "object" ? optsMaybe : {};
  }

  if (transport === "os-mdns") {
    const serviceType =
      params?.serviceType === undefined ? "_http._tcp" : String(params.serviceType).trim().toLowerCase();
    if (!ALLOWED_MDNS_SERVICES.has(serviceType)) {
      throw new TypeError(`Disallowed mDNS service type '${serviceType}'`);
    }
  }

  let closed = false;
  const timers = [];
  const scheduleTimer = (fn, ms) => {
    const setTimer = typeof opts.setTimeout === "function" ? opts.setTimeout : setTimeout;
    const clearTimer = typeof opts.clearTimeout === "function" ? opts.clearTimeout : clearTimeout;
    const id = setTimer(() => {
      if (!closed) fn();
    }, ms);
    timers.push(() => clearTimer(id));
  };
  const safeEmit = (payload) => {
    if (closed || typeof onEvent !== "function") return;
    try {
      onEvent(payload);
    } catch {}
  };

  if (transport === "macos-thermal") {
    const first = Array.isArray(opts.thermalSeq) && opts.thermalSeq[1]
      ? { ...opts.thermalSeq[1], measuredAt: Date.now() }
      : { thermalState: "fair", thermalLevel: 1, lowPowerMode: false, powerSource: "battery", batteryPercent: 80, charging: false, measuredAt: Date.now() };
    queueMicrotask(() => safeEmit(first));
    if (opts.emitSecondSample && Array.isArray(opts.thermalSeq) && opts.thermalSeq[2]) {
      scheduleTimer(() => safeEmit({ ...opts.thermalSeq[2], measuredAt: Date.now() }), 8);
    }
  } else if (transport === "macos-ambient-light") {
    const first = Array.isArray(opts.lightSeq) && opts.lightSeq[1]
      ? { ...opts.lightSeq[1], measuredAt: Date.now() }
      : { luxBucket: 650, level: "bright", brightnessStep: 0.8, quantized: true, measuredAt: Date.now() };
    queueMicrotask(() => safeEmit(first));
    if (opts.emitSecondSample && Array.isArray(opts.lightSeq) && opts.lightSeq[2]) {
      scheduleTimer(() => safeEmit({ ...opts.lightSeq[2], measuredAt: Date.now() }), 8);
    }
  } else if (transport === "ble-gatt" && opts.autoEmitBle) {
    queueMicrotask(() => safeEmit({ event: "reading", deviceName: "Mock HR", bytes: [0x06, 74], ts: Date.now() }));
    if (opts.emitSecondSample) {
      scheduleTimer(() => safeEmit({ event: "reading", deviceName: "Mock HR", bytes: [0x06, 78], ts: Date.now() }), 8);
    }
  } else if (transport === "os-presence") {
    queueMicrotask(() =>
      safeEmit({
        state: "dnd",
        idleBucket: "1-5m",
        focusModeActive: true,
        screenLocked: false,
        quantized: true,
        platform: "darwin",
        source: "mock",
        measuredAt: Date.now(),
      }),
    );
  } else if (transport === "os-mdns") {
    const serviceType = params?.serviceType || "_http._tcp";
    queueMicrotask(() =>
      safeEmit({
        event: "discovered",
        mode: "simulator",
        serviceType,
        devices: [
          {
            id: "mdns-1",
            name: "Matter Light Hub",
            serviceType: "_matter._tcp",
            domain: "local",
            capabilities: ["matter"],
          },
        ],
        redactedIps: true,
        ts: Date.now(),
      }),
    );
  } else if (transport === "os-display-geometry") {
    queueMicrotask(() =>
      safeEmit({
        available: true,
        platform: "darwin",
        source: "mock",
        screenCount: 1,
        isMultiMonitor: false,
        hdrCapable: true,
        maxExtendedDynamicRange: 2,
        primaryScreenId: 1,
        screens: [{ ...DEFAULT_DISPLAY_SCREENS[0], bounds: { ...DEFAULT_DISPLAY_SCREENS[0].bounds } }],
        measuredAt: Date.now(),
      }),
    );
  } else if (transport === "os-audio-state") {
    if (method === "headpose") {
      queueMicrotask(() =>
        safeEmit({
          yawRad: 0.12,
          pitchRad: -0.04,
          rollRad: 0.01,
          deltaYawRad: 0.05,
          deltaPitchRad: -0.02,
          deltaRollRad: 0,
          confidence: 0.95,
          measuredAt: Date.now(),
        }),
      );
    } else {
      queueMicrotask(() =>
        safeEmit({
          outputRoute: "headphones",
          inputDevice: "Studio Mic",
          micMuted: true,
          spatialAudioSupported: true,
          sampleRateHz: 48000,
          noiseSuppressionActive: true,
          platform: "darwin",
          source: "mock",
          measuredAt: Date.now(),
        }),
      );
    }
  } else if (transport === "os-desktop-shell") {
    if (method === "notification") {
      queueMicrotask(() =>
        safeEmit({
          id: "notif-1",
          title: "Build complete",
          body: "Verified",
          urgency: "normal",
          silent: false,
          postedAt: Date.now(),
        }),
      );
    } else {
      queueMicrotask(() =>
        safeEmit({
          id: "hk-1",
          accelerator: "Cmd+Shift+K",
          triggeredAt: Date.now(),
        }),
      );
    }
  } else if (transport === "os-local-ai-vision") {
    queueMicrotask(() =>
      safeEmit({
        available: true,
        backend: "apple-natural-language",
        ready: true,
        measuredAt: Date.now(),
      }),
    );
  } else if (transport === "os-file-workspace") {
    queueMicrotask(() =>
      safeEmit({
        event: "updated",
        path: "notes.md",
        count: 1,
        ts: Date.now(),
      }),
    );
  } else if (transport === "os-continuity-network") {
    queueMicrotask(() =>
      safeEmit({
        status: "satisfied",
        interfaceClass: "cellular",
        isExpensive: true,
        isConstrained: false,
        supportsDns: true,
      }),
    );
  } else if (transport === "win-shell-npu") {
    queueMicrotask(() =>
      safeEmit({
        event: "action",
        actionId: "summarize.selection",
        nativePlatform: "win32",
        hostPlatform: process.platform,
        simulated: process.platform !== "win32",
        ts: Date.now(),
      }),
    );
  } else if (transport === "linux-portal-pipewire") {
    queueMicrotask(() =>
      safeEmit({
        event: "graphChange",
        nativePlatform: "linux",
        hostPlatform: process.platform,
        simulated: process.platform !== "linux",
        nodes: [{ id: "pw-node-1", mediaClass: "Audio/Sink", sampleRateHz: 48000, quantumFrames: 1024, channels: 2 }],
        ts: Date.now(),
      }),
    );
  } else if (hasCustomTransportSchema(transport, opts)) {
    queueMicrotask(() =>
      safeEmit({
        ok: true,
        available: true,
        transport,
        event: String(method || "watch"),
        platform: process.platform,
        source: "mock",
        measuredAt: Date.now(),
      }),
    );
  }

  return () => {
    if (closed) return;
    closed = true;
    for (const cancel of timers) cancel();
    opts.onUnsubscribe?.();
  };
}

function resolveMount(sandbox, mountPath) {
  const parts = String(mountPath || "").split(".");
  let cur = sandbox.navigator;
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

function createSandbox(spec, sandboxOpts = {}) {
  const calls = [];
  const mockState = {};
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  let activeSubs = 0;
  let totalSubsCreated = 0;
  let subCallback = null;
  const runtimeMeta = {
    router: sandboxOpts?.router || null,
    transportSchema: sandboxOpts?.transportSchema || null,
    transportSchemas: sandboxOpts?.transportSchemas || null,
  };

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

  const sandbox = {
    navigator: {
      userActivation: { isActive: true, hasBeenActive: true },
    },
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
    console,
    performance: { now: () => Date.now() },
    __specInstalledApis: Object.create(null),
    __specCapturedUserActivation: true,
    __specRuntimeCall: async (transport, method, params = {}) => {
      calls.push({ kind: "call", transport, method, params });
      return mockRuntimeCall(transport, method, params, { state: mockState, ...runtimeMeta });
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      calls.push({ kind: "subscribe", transport, method, params });
      const unsub = mockRuntimeSubscribe(transport, method, params, onEvent, {
        ...runtimeMeta,
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        onUnsubscribe: () => {
          activeSubs = Math.max(0, activeSubs - 1);
        },
      });
      activeSubs += 1;
      totalSubsCreated += 1;
      subCallback = onEvent;
      return unsub;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  return {
    ctx,
    sandbox,
    calls,
    emitSubEvent: (evt) => subCallback?.(evt),
    stats: () => ({ activeSubs, totalSubsCreated }),
    mount: () => resolveMount(sandbox, spec.mount),
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    },
  };
}

export async function verifySynthesizedShim(spec, code) {
  const start = Date.now();
  const assertions = [];
  const pass = (name) => assertions.push({ name, ok: true });
  const env = createSandbox(spec);

  try {
    const script = new vm.Script(code, { filename: `${spec.transport}-shim.js` });
    script.runInContext(env.ctx, { timeout: 1000 });
    const api = env.mount();
    assert.ok(api && (typeof api === "object" || typeof api === "function"), `${spec.mount} must be defined`);
    pass(`mount ${spec.mount} exists`);

    if (spec.mount === "window.PressureObserver") {
      assert.equal(typeof api, "function", "PressureObserver constructor function required");
      assert.ok(Array.isArray(api.knownSources) && api.knownSources.includes("cpu"), "knownSources must include cpu");
      assert.throws(() => new api(), TypeError);
      pass("PressureObserver.knownSources and callback TypeError guard");

      let delivered = null;
      const obs = new api((records) => {
        delivered = records;
      });
      await assert.rejects(() => obs.observe("invalid-source"));
      await obs.observe("cpu", { sampleInterval: 1000 });
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(Array.isArray(delivered) && delivered.length >= 1, "PressureObserver must deliver records");
      assert.equal(delivered[0].source, "cpu");
      assert.ok(["nominal", "fair", "serious", "critical"].includes(delivered[0].state));
      obs.disconnect();
      assert.equal(env.stats().activeSubs, 0, "disconnect() must unsubscribe thermal watch");
      pass("PressureObserver observe('cpu'), PressureRecord shape, and disconnect()");
    } else if (spec.transport === "ble-gatt") {
      assert.equal(typeof api.start, "function", "heartRate.start() required");
      assert.equal(typeof api.stop, "function", "heartRate.stop() required");
      assert.equal(typeof api.parseMeasurement, "function", "heartRate.parseMeasurement() required");

      const p8 = api.parseMeasurement(new Uint8Array([0x06, 72]));
      assert.equal(p8.bpm, 72);
      assert.equal(p8.sensorContact, true);
      pass("parses 8-bit 0x2A37 BPM + contact");

      const p16 = api.parseMeasurement(new Uint8Array([0x01, 0x2c, 0x01]));
      assert.equal(p16.bpm, 300);
      pass("parses 16-bit LE 0x2A37 BPM");

      const prr = api.parseMeasurement(new Uint8Array([0x16, 68, 0x00, 0x04]));
      assert.equal(prr.bpm, 68);
      assert.ok(Array.isArray(prr.rrIntervals) && prr.rrIntervals.length === 1);
      assert.equal(Math.round(prr.rrIntervals[0]), 1000);
      pass("parses RR-intervals in 1/1024s units");

      const ac = new AbortController();
      let seenReading = null;
      api.addEventListener?.("reading", (e) => {
        seenReading = e.detail || api;
      });
      await api.start({ signal: ac.signal });
      env.emitSubEvent({ event: "reading", deviceName: "Mock HR", bytes: [0x06, 84], ts: Date.now() });
      assert.equal(api.bpm, 84);
      assert.ok(seenReading !== null || api.bpm === 84);
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must unsubscribe BLE stream");
      pass("start() + live packet + AbortSignal cleanup");
    } else if (spec.transport === "macos-haptics") {
      assert.equal(typeof api.pulse, "function", "haptics.pulse() required");
      assert.equal(typeof api.playPattern, "function", "haptics.playPattern() required");
      assert.equal(typeof api.stop, "function", "haptics.stop() required");

      const r = await api.pulse("alignment");
      assert.equal(r.ok, true);
      pass("pulse('alignment') invokes macos-haptics transport");

      await assert.rejects(() => api.pulse("invalid-pattern"), TypeError);
      pass("rejects invalid pattern with TypeError");

      const ac = new AbortController();
      const seq = api.playPattern(["generic", "levelChange"], 60, { signal: ac.signal });
      ac.abort();
      await seq.catch(() => {});
      pass("playPattern() handles AbortSignal");
    } else if (spec.transport === "macos-thermal") {
      assert.equal(typeof api.read, "function", "thermal.read() required");
      assert.equal(typeof api.watch, "function", "thermal.watch() required");

      const snap = await api.read();
      assert.equal(snap.thermalState, "nominal");
      assert.equal(api.state, "nominal");
      pass("read() updates state and returns snapshot");

      const ac = new AbortController();
      await api.watch({ intervalMs: 1000, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(api.state, "fair");
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop thermal watch");
      pass("watch() streams updates and cleans up on AbortSignal");
    } else if (spec.transport === "macos-ambient-light") {
      assert.equal(typeof api.read, "function", "ambientLight.read() required");
      assert.equal(typeof api.start, "function", "ambientLight.start() required");
      assert.equal(typeof api.stop, "function", "ambientLight.stop() required");

      const snap = await api.read();
      assert.equal(snap.quantized, true);
      assert.equal(snap.illuminance, 180);
      assert.equal(api.level, "indoor");
      pass("read() preserves quantized illuminance bucket");

      const ac = new AbortController();
      await api.start({ intervalMs: 1000, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(api.illuminance, 650);
      assert.equal(api.level, "bright");
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop ambient light watcher");
      pass("start() + live bucket transition + AbortSignal cleanup");
    } else if (spec.transport === "os-accelerator") {
      assert.equal(typeof api.readBudget, "function", "accelerator.readBudget() required");

      const snap = await api.readBudget();
      assert.equal(snap.quantized, true);
      assert.equal(snap.tier, "high");
      assert.equal(snap.recommendedModelGb, 8);
      assert.equal(snap.backend, "apple-metal");
      assert.equal(api.tier, "high");
      pass("readBudget() returns quantized accelerator tier & model budget");
    } else if (spec.transport === "os-presence") {
      assert.equal(typeof api.readState, "function", "presence.readState() required");
      assert.equal(typeof api.watch, "function", "presence.watch() required");
      assert.equal(typeof api.stop, "function", "presence.stop() required");

      const snap = await api.readState();
      assert.equal(snap.quantized, true);
      assert.equal(snap.state, "active");
      assert.equal(api.state, "active");
      pass("readState() returns quantized presence state");

      const ac = new AbortController();
      await api.watch({ intervalMs: 1000, signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(api.state, "dnd");
      assert.equal(api.focusModeActive, true);
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop presence watch");
      pass("watch() streams Focus/DND transitions and cleans up on AbortSignal");
    } else if (spec.transport === "os-mdns") {
      assert.equal(typeof api.listServices, "function", "localDiscovery.listServices() required");
      assert.equal(typeof api.watchServices, "function", "localDiscovery.watchServices() required");
      assert.equal(typeof api.stop, "function", "localDiscovery.stop() required");

      const res = await api.listServices({ serviceType: "_http._tcp", mode: "simulator" });
      assert.equal(res.redactedIps, true);
      assert.ok(Array.isArray(res.devices) && res.devices.length >= 1);
      pass("listServices() returns IP-redacted service list");

      await assert.rejects(() => api.listServices({ serviceType: "_ssh._tcp" }), TypeError);
      pass("listServices() rejects disallowed serviceType with TypeError");

      const ac = new AbortController();
      await api.watchServices({ serviceType: "_matter._tcp", signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(Array.isArray(api.devices) && api.devices.length >= 1);
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop mDNS watch");
      pass("watchServices() streams discoveries and cleans up on AbortSignal");
    } else if (spec.transport === "os-app-intents") {
      assert.equal(typeof api.listActions, "function", "appIntents.listActions() required");
      assert.equal(typeof api.invokeAction, "function", "appIntents.invokeAction() required");

      const listed = await api.listActions({ mode: "simulator" });
      assert.ok(Array.isArray(listed.actions) && listed.actions.length >= 2);
      pass("listActions() lists allowlisted OS actions");

      const fb = await api.invokeAction("calendar.readFreeBusyWindow", { date: "2026-12-06" });
      assert.equal(fb.ok, true);
      assert.equal(fb.zeroEventTitles, true);
      pass("invokeAction('calendar.readFreeBusyWindow') returns zero-title free/busy slots");

      const cp = await api.invokeAction("clipboard.copyConcealed", { text: "secret-code" });
      assert.equal(cp.ok, true);
      assert.equal(cp.concealed, true);
      pass("invokeAction('clipboard.copyConcealed') conceals clipboard write");

      await assert.rejects(() => api.invokeAction("shell.exec", { cmd: "id" }), TypeError);
      pass("invokeAction('shell.exec') rejected with TypeError");
    } else if (spec.transport === "os-display-geometry") {
      assert.equal(typeof api.readDisplays, "function", "displayGeometry.readDisplays() required");
      assert.equal(typeof api.watch, "function", "displayGeometry.watch() required");
      assert.equal(typeof api.stop, "function", "displayGeometry.stop() required");

      const topo = await api.readDisplays();
      assert.equal(topo.available, true);
      assert.ok(Array.isArray(topo.screens) && topo.screens.length >= 1);
      assert.equal(api.screenCount, topo.screens.length);
      pass("readDisplays() returns display topology with HDR headroom");

      const ac = new AbortController();
      await api.watch({ signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(api.screenCount, 1);
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop display geometry watcher");
      pass("watch() streams topology change and cleans up on AbortSignal");
    } else if (spec.transport === "os-audio-state") {
      assert.equal(typeof api.readAudioState, "function", "audioState.readAudioState() required");
      assert.equal(typeof api.syncMicMute, "function", "audioState.syncMicMute() required");
      assert.equal(typeof api.watch, "function", "audioState.watch() required");
      assert.equal(typeof api.stop, "function", "audioState.stop() required");

      const st = await api.readAudioState();
      assert.equal(typeof st.outputRoute, "string");
      assert.equal(typeof st.micMuted, "boolean");
      pass("readAudioState() returns audio routing and mute state");

      const muted = await api.syncMicMute(true);
      assert.equal(muted.ok, true);
      assert.equal(muted.micMuted, true);
      pass("syncMicMute(true) invokes os-audio-state under user activation");

      const ac = new AbortController();
      await api.watch({ signal: ac.signal });
      await new Promise((r) => setTimeout(r, 15));
      ac.abort();
      assert.equal(env.stats().activeSubs, 0, "AbortSignal must stop audio state watcher");
      pass("watch() streams audio state updates and cleans up on AbortSignal");
    } else if (spec.transport === "os-biometrics-attest") {
      assert.equal(typeof api.getCapabilities, "function", "biometrics.getCapabilities() required");
      assert.equal(typeof api.verifyAndSign, "function", "biometrics.verifyAndSign() required");

      const caps = await api.getCapabilities();
      assert.equal(caps.algorithm, "ES256");
      pass("getCapabilities() reports ES256 attestation support");

      const att = await api.verifyAndSign("challenge-token-1");
      assert.equal(att.verified, true);
      assert.equal(att.algorithm, "ES256");
      assert.ok(typeof att.signature === "string" && att.signature.length > 0);
      pass("verifyAndSign() returns P-256 attestation signature");

      await assert.rejects(() => api.verifyAndSign(""), TypeError);
      pass("verifyAndSign('') rejects empty challenge with TypeError");
    } else if (spec.transport === "os-desktop-shell") {
      assert.equal(typeof api.getShellState, "function", "desktopShell.getShellState() required");
      assert.equal(typeof api.setDockProgress, "function", "desktopShell.setDockProgress() required");
      assert.equal(typeof api.registerGlobalHotkey, "function", "desktopShell.registerGlobalHotkey() required");
      assert.equal(typeof api.postNativeNotification, "function", "desktopShell.postNativeNotification() required");

      const st = await api.getShellState();
      assert.equal(st.available, true);
      const prog = await api.setDockProgress(0.5, "3");
      assert.equal(prog.ok, true);
      assert.equal(prog.dockProgress, 0.5);
      const hk = await api.registerGlobalHotkey("Cmd+Shift+K");
      assert.equal(hk.ok, true);
      await assert.rejects(() => api.registerGlobalHotkey("Cmd+Q"), /ReservedHotkeyError/);
      const notif = await api.postNativeNotification({ title: "Test", body: "Done" });
      assert.equal(notif.ok, true);
      pass("desktop shell dock progress, hotkey allowlist, and notifications verified");
    } else if (spec.transport === "os-local-ai-vision") {
      assert.equal(typeof api.getCapabilities, "function", "localVision.getCapabilities() required");
      assert.equal(typeof api.analyzeText, "function", "localVision.analyzeText() required");
      assert.equal(typeof api.ocrSample, "function", "localVision.ocrSample() required");
      assert.equal(typeof api.translatePreview, "function", "localVision.translatePreview() required");

      const caps = await api.getCapabilities();
      assert.equal(caps.maxInputBytes, 8192);
      const analyzed = await api.analyzeText("Hello local vision");
      assert.equal(analyzed.language, "en");
      const ocr = await api.ocrSample({ sampleId: "receipt" });
      assert.ok(typeof ocr.text === "string" && ocr.text.length > 0);
      const tr = await api.translatePreview({ text: "Hello", targetLocale: "es" });
      assert.equal(tr.offline, true);
      await assert.rejects(() => api.analyzeText("x".repeat(9000)), /InputTooLarge/);
      pass("local AI/vision capabilities, analysis, OCR, translation, and 8192B cap verified");
    } else if (spec.transport === "os-file-workspace") {
      assert.equal(typeof api.listWorkspace, "function", "fileWorkspace.listWorkspace() required");
      assert.equal(typeof api.writeSampleFile, "function", "fileWorkspace.writeSampleFile() required");
      assert.equal(typeof api.setFinderTags, "function", "fileWorkspace.setFinderTags() required");
      assert.equal(typeof api.describeQuickLook, "function", "fileWorkspace.describeQuickLook() required");
      assert.equal(typeof api.moveToTrash, "function", "fileWorkspace.moveToTrash() required");
      assert.equal(typeof api.restoreFromTrash, "function", "fileWorkspace.restoreFromTrash() required");

      const ws = await api.listWorkspace();
      assert.ok(Array.isArray(ws.files));
      const written = await api.writeSampleFile("sample.md", "# Hello");
      assert.equal(written.path, "sample.md");
      const tagged = await api.setFinderTags("sample.md", ["Draft"]);
      assert.deepEqual(tagged.tags, ["Draft"]);
      await assert.rejects(() => api.writeSampleFile("../escape.txt", "bad"), /PathEscapeError/);
      pass("jailed file workspace CRUD, Finder tags, and PathEscapeError guard verified");
    } else if (spec.transport === "os-continuity-network") {
      assert.equal(typeof api.readNetworkPath, "function", "continuity.readNetworkPath() required");
      assert.equal(typeof api.createHandoffActivity, "function", "continuity.createHandoffActivity() required");
      assert.equal(typeof api.copyConcealedClipboard, "function", "continuity.copyConcealedClipboard() required");

      const net = await api.readNetworkPath();
      assert.equal(net.status, "satisfied");
      assert.equal("ip" in net, false);
      assert.equal("ssid" in net, false);
      const handoff = await api.createHandoffActivity({
        activityType: "dev.spec-runtime.inspect",
        title: "Spec Session",
        webpageUrl: "https://example.com/spec",
      });
      assert.ok(handoff.activityId);
      const clip = await api.copyConcealedClipboard("otp-123456");
      assert.equal(clip.concealed, true);
      pass("continuity coarse network path, Handoff envelope, and concealed clipboard verified");
    } else if (spec.transport === "os-security-devices") {
      assert.equal(typeof api.listSecurityDevices, "function", "securityDevices.listSecurityDevices() required");
      assert.equal(typeof api.requestSafeOperation, "function", "securityDevices.requestSafeOperation() required");

      const devs = await api.listSecurityDevices();
      assert.ok(Array.isArray(devs) && devs.length >= 1);
      const safe = await api.requestSafeOperation(devs[0].id, "getVersion");
      assert.equal(safe.ok, true);
      await assert.rejects(() => api.requestSafeOperation(devs[0].id, "flashFirmware"), /OperationRefused/);
      pass("security devices list, safe operation, and OperationRefused guard verified");
    } else if (spec.transport === "win-shell-npu") {
      assert.equal(typeof api.getCapabilities, "function", "winShellNpu.getCapabilities() required");
      assert.equal(typeof api.setTaskbarOverlay, "function", "winShellNpu.setTaskbarOverlay() required");
      assert.equal(typeof api.setJumpList, "function", "winShellNpu.setJumpList() required");
      assert.equal(typeof api.listAppActions, "function", "winShellNpu.listAppActions() required");
      assert.equal(typeof api.invokeAppAction, "function", "winShellNpu.invokeAppAction() required");
      assert.equal(typeof api.readNpuBudget, "function", "winShellNpu.readNpuBudget() required");
      assert.equal(typeof api.writeRecallExcludedClipboard, "function", "winShellNpu.writeRecallExcludedClipboard() required");

      const caps = await api.getCapabilities();
      assert.equal(caps.nativePlatform, "win32");
      const overlay = await api.setTaskbarOverlay({ progressState: "normal", progressValue: 0.6, badge: "4" });
      assert.equal(overlay.ok, true);
      const jl = await api.setJumpList([{ title: "Summarize", actionId: "summarize.selection" }]);
      assert.equal(jl.ok, true);
      const actions = await api.listAppActions();
      assert.ok(Array.isArray(actions.actions) && actions.actions.length >= 3);
      const invoked = await api.invokeAppAction("summarize.selection", { text: "spec" });
      assert.equal(invoked.ok, true);
      await assert.rejects(() => api.invokeAppAction("powershell.exec", { cmd: "dir" }), /ActionNotAllowed/);
      const npu = await api.readNpuBudget();
      assert.ok(["none", "baseline", "copilot-plus-40tops"].includes(npu.npuTier));
      const clip = await api.writeRecallExcludedClipboard("otp-secret");
      assert.equal(clip.copied, true);
      assert.equal(clip.excludeFromRecall, true);
      assert.equal(clip.isAllowedInHistory, false);
      pass("win-shell-npu taskbar overlay, jump list, app actions, NPU budget, and Recall-excluded clipboard verified");
    } else if (spec.transport === "linux-portal-pipewire") {
      assert.equal(typeof api.getPortalCapabilities, "function", "linuxPortal.getPortalCapabilities() required");
      assert.equal(typeof api.listPipeWireNodes, "function", "linuxPortal.listPipeWireNodes() required");
      assert.equal(typeof api.readWaylandSession, "function", "linuxPortal.readWaylandSession() required");
      assert.equal(typeof api.publishMprisMetadata, "function", "linuxPortal.publishMprisMetadata() required");

      const caps = await api.getPortalCapabilities();
      assert.equal(caps.nativePlatform, "linux");
      const pw = await api.listPipeWireNodes();
      assert.ok(Array.isArray(pw.nodes) && pw.nodes.length >= 1);
      assert.equal("serial" in pw.nodes[0], false);
      assert.equal("mac" in pw.nodes[0], false);
      const wl = await api.readWaylandSession();
      assert.equal(wl.nativePlatform, "linux");
      const mpris = await api.publishMprisMetadata({ title: "Track", artist: "Artist", playbackStatus: "Playing" });
      assert.equal(mpris.ok, true);
      await assert.rejects(
        () => api.publishMprisMetadata({ title: "Bad", playbackStatus: "FastForward" }),
        TypeError,
      );
      pass("linux-portal-pipewire portals, anonymized PipeWire nodes, Wayland session, and MPRIS validation verified");
    } else if (!spec.transport || spec.transport === "none" || spec.transport === "pure-js") {
      assert.equal(env.calls.length, 0, "Pure-software primitive must make zero host transport calls");
      if (spec.mount === "navigator.signals") {
        assert.equal(typeof api.state, "function", "signals.state() required");
        assert.equal(typeof api.computed, "function", "signals.computed() required");
        assert.equal(typeof api.effect, "function", "signals.effect() required");
        assert.equal(typeof api.batch, "function", "signals.batch() required");
        const count = api.state(2);
        const doubled = api.computed(() => count.get() * 2);
        assert.equal(doubled.get(), 4);
        let runs = 0;
        const dispose = api.effect(() => {
          doubled.get();
          runs += 1;
        });
        api.batch(() => {
          count.set(3);
          count.set(5);
        });
        assert.equal(doubled.get(), 10);
        assert.equal(runs, 2);
        dispose();
        const cycA = api.computed(() => cycB.get() + 1);
        const cycB = api.computed(() => cycA.get() + 1);
        assert.throws(() => cycA.get(), /cycle/i);
        pass("tc39-signals State/Computed/Effect, batching, and cycle detection verified");
      } else if (spec.mount === "navigator.taskPool") {
        assert.equal(typeof api.postTask, "function", "taskPool.postTask() required");
        assert.equal(typeof api.yield, "function", "taskPool.yield() required");
        assert.equal(typeof api.getStats, "function", "taskPool.getStats() required");
        const order = [];
        const pBg = api.postTask(() => order.push("bg"), { priority: "background" });
        const pBlock = api.postTask(() => order.push("blocking"), { priority: "user-blocking" });
        await Promise.all([pBg, pBlock]);
        assert.equal(order[0], "blocking");
        const ac = new AbortController();
        ac.abort();
        await assert.rejects(() => api.postTask(() => "x", { signal: ac.signal }), (e) => e?.name === "AbortError");
        await api.yield();
        assert.ok(api.getStats().completed >= 2);
        pass("task-scheduler-pool priority queue, AbortSignal, and yield() verified");
      } else if (spec.mount === "navigator.domParts") {
        assert.equal(typeof api.createChildNodePart, "function", "domParts.createChildNodePart() required");
        assert.equal(typeof api.createAttributePart, "function", "domParts.createAttributePart() required");
        assert.equal(typeof api.getStats, "function", "domParts.getStats() required");
        const fakeNode = { textContent: "", attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } };
        const childPart = api.createChildNodePart(fakeNode);
        childPart.commit("hello-parts");
        assert.equal(fakeNode.textContent, "hello-parts");
        const attrPart = api.createAttributePart(fakeNode, "data-state");
        attrPart.commit("ready");
        assert.equal(fakeNode.attrs["data-state"], "ready");
        pass("dom-parts-template ChildNodePart & AttributePart zero-innerHTML patching verified");
      } else if (spec.mount === "navigator.privateTelemetry") {
        assert.equal(typeof api.configure, "function", "privateTelemetry.configure() required");
        assert.equal(typeof api.record, "function", "privateTelemetry.record() required");
        assert.equal(typeof api.getBudget, "function", "privateTelemetry.getBudget() required");
        api.configure({ maxEpsilon: 1.0 });
        const rec = api.record("latency_ms", 42, { epsilonCost: 0.6 });
        assert.equal(typeof rec.noisedValue, "number");
        assert.throws(() => api.record("latency_ms", 50, { epsilonCost: 0.6 }), /BudgetExceededError/);
        pass("local-dp-telemetry epsilon budget and BudgetExceededError verified");
      } else if (spec.mount === "navigator.modelContext") {
        assert.equal(api.isPolyfill, true, "modelContext.isPolyfill must be true");
        assert.equal(typeof api.registerTool, "function", "modelContext.registerTool() required");
        assert.equal(typeof api.listTools, "function", "modelContext.listTools() required");
        assert.equal(typeof api.invokeTool, "function", "modelContext.invokeTool() required");
        assert.equal(typeof api.unregisterTool, "function", "modelContext.unregisterTool() required");
        api.registerTool({
          name: "echo",
          description: "Echo message",
          inputSchema: { type: "object", required: ["msg"], properties: { msg: { type: "string" } } },
          execute: async (input) => ({ echoed: input.msg }),
        });
        assert.ok(api.listTools().some((t) => t.name === "echo"));
        const res = await api.invokeTool("echo", { msg: "ok" });
        assert.equal(res.echoed, "ok");
        await assert.rejects(() => api.invokeTool("echo", {}), TypeError);
        const ac = new AbortController();
        ac.abort();
        await assert.rejects(
          () => api.invokeTool("echo", { msg: "x" }, { signal: ac.signal }),
          (e) => e?.name === "AbortError",
        );
        assert.equal(api.unregisterTool("echo"), true);
        pass("webmcp-tool-context registerTool, schema validation, AbortSignal, and isPolyfill verified");
      }
      assert.equal(env.calls.length, 0, "Pure-software primitive must remain zero host IPC calls");
    }

    return {
      ok: true,
      passed: assertions.length,
      failed: 0,
      assertions,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      passed: assertions.length,
      failed: 1,
      assertions: [...assertions, { name: "contract", ok: false, error: String(err?.message || err) }],
      error: String(err?.stack || err?.message || err).slice(0, 600),
      durationMs: Date.now() - start,
    };
  }
}

function buildMockArgsForShapes(argShapes = []) {
  const cbEvents = [];
  const abortControllers = [];
  const args = [];
  for (const shape of argShapes) {
    switch (shape?.kind) {
      case "function":
        args.push((...payload) => cbEvents.push(payload));
        break;
      case "AbortSignal": {
        const ac = new AbortController();
        abortControllers.push(ac);
        args.push(ac.signal);
        break;
      }
      case "number":
        args.push(typeof shape.sample === "number" ? shape.sample : 120);
        break;
      case "boolean":
        args.push(Boolean(shape.sample));
        break;
      case "string":
        args.push(typeof shape.sample === "string" && shape.sample ? shape.sample : "alignment");
        break;
      case "array":
        args.push(["generic", "alignment"]);
        break;
      case "object": {
        const obj = { ...(shape.sample && typeof shape.sample === "object" ? shape.sample : {}) };
        for (const [k, v] of Object.entries(obj)) {
          if (v === "[object]" || v === "[AbortSignal]" || (typeof v === "string" && /^\[array:\d+\]$/.test(v))) {
            delete obj[k];
          }
        }
        if (shape.keys?.includes("mode") && !obj.mode) obj.mode = "simulator";
        if (shape.keys?.includes("signal") || shape.sample?.signal === "[AbortSignal]") {
          const ac = new AbortController();
          abortControllers.push(ac);
          obj.signal = ac.signal;
        }
        args.push(obj);
        break;
      }
      default:
        args.push(undefined);
        break;
    }
  }
  return { args, cbEvents, abortControllers };
}

export async function verifyDiscoveredApi(
  request,
  plan,
  code,
  { router = null, transportSchema = null, transportSchemas = null } = {},
) {
  const start = Date.now();
  const assertions = [];
  const pass = (name) => assertions.push({ name, ok: true });
  const allowedTransports = new Set(plan?.matchedTransports || []);
  const env = createSandbox(
    {
      mount: request.path,
      transport: plan?.matchedTransports?.[0] || "pure-js",
    },
    { router, transportSchema, transportSchemas },
  );

  try {
    const script = new vm.Script(code, { filename: `api-${request.path}.js` });
    script.runInContext(env.ctx, { timeout: 1000 });
    const fn = env.sandbox.__specInstalledApis?.[request.path];
    assert.equal(typeof fn, "function", `Expected window.__specInstalledApis["${request.path}"] function`);
    pass(`registers window.__specInstalledApis["${request.path}"]`);

    const { args, abortControllers } = buildMockArgsForShapes(request.argShapes || []);
    let ret;
    let rejectedByTransportAllowlist = false;
    const checkTimer = setTimeout(() => {
      if (allowedTransports.has("ble-gatt") && env.stats().totalSubsCreated > 0) {
        env.emitSubEvent({ event: "reading", deviceName: "Mock HR", bytes: [0x06, 76], ts: Date.now() });
      }
    }, 10);
    try {
      ret = await fn(...args);
    } catch (invokeErr) {
      const policyCodes = new Set([
        "ActionNotAllowed",
        "OperationRefused",
        "ReservedHotkeyError",
        "InputTooLarge",
        "PathEscapeError",
        "InvalidFinderTag",
        "InvalidChallenge",
        "InvalidHotkey",
        "InvalidDockProgress",
        "InvalidNotification",
        "UserActivationRequired",
        "InvalidHostname",
        "InvalidRecordType",
      ]);
      const isAllowlistRejection =
        (invokeErr instanceof TypeError ||
          invokeErr instanceof RangeError ||
          policyCodes.has(invokeErr?.code)) &&
        env.calls.length > 0 &&
        env.calls.every((c) => allowedTransports.has(c.transport));
      if (!isAllowlistRejection) {
        throw invokeErr;
      }
      rejectedByTransportAllowlist = true;
    } finally {
      clearTimeout(checkTimer);
    }

    for (const c of env.calls) {
      assert.ok(
        allowedTransports.has(c.transport),
        `Security invariant violation: synthesized code called '${c.transport}' outside Binding Plan [${[...allowedTransports].join(", ")}]`,
      );
    }
    pass(
      allowedTransports.size
        ? `only invokes Binding Plan transports (${[...allowedTransports].join(", ")})`
        : "makes zero host transport calls (pure-js)",
    );

    if (ret && typeof ret.stop === "function") {
      ret.stop();
    }
    for (const ac of abortControllers) ac.abort();

    if (env.stats().activeSubs > 0 && (ret?.stop || abortControllers.length > 0)) {
      assert.equal(env.stats().activeSubs, 0, "Subscriptions must clean up on stop()/abort");
      pass("subscription cleanup verified");
    }

    if (plan?.status !== "pure-js") {
      if (rejectedByTransportAllowlist) {
        pass("transport allowlist rejected disallowed sample argument cleanly");
      } else {
        assert.notEqual(ret, undefined, "Invoking discovered API should return a value or subscription handle");
        pass("returns non-undefined result on mock invocation");
      }
    }

    return {
      ok: true,
      passed: assertions.length,
      failed: 0,
      assertions,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      passed: assertions.length,
      failed: 1,
      assertions: [...assertions, { name: "contract", ok: false, error: String(err?.message || err) }],
      error: String(err?.stack || err?.message || err).slice(0, 600),
      durationMs: Date.now() - start,
    };
  }
}

const SAFE_SMOKE_METHOD_RE = /^(?:read|check|get|status|list|snapshot)(?=[A-Z0-9_]|$)/;

async function invokeWithTimeout(fn, timeoutMs = 400) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Smoke invocation timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function verifyCustomIdlShim(
  spec,
  code,
  { allowedTransports = [], idlContract = null, router = null, transportSchema = null, transportSchemas = null } = {},
) {
  const start = Date.now();
  const assertions = [];
  const pass = (name) => assertions.push({ name, ok: true });
  const allowed = new Set(Array.isArray(allowedTransports) ? allowedTransports : []);
  const env = createSandbox(
    {
      mount: spec?.mount || "",
      transport: [...allowed][0] || "pure-js",
    },
    { router, transportSchema, transportSchemas },
  );

  function assertAllowedTransports() {
    for (const c of env.calls) {
      assert.ok(
        allowed.has(c.transport),
        `Security invariant violation: synthesized code called '${c.transport}' outside allowed transports [${[...allowed].join(", ")}]`,
      );
    }
  }

  try {
    const filename = `custom-idl-${spec?.slug || "shim"}.js`;
    const script = new vm.Script(String(code || ""), { filename });
    script.runInContext(env.ctx, { timeout: 1000 });
    assertAllowedTransports();

    const api = env.mount();
    assert.ok(api && (typeof api === "object" || typeof api === "function"), `${spec?.mount} must be defined`);
    pass(`mount ${spec?.mount} exists`);

    const expectsConstructor = Boolean(idlContract?.isConstructor);
    const isConstructorSurface = expectsConstructor && typeof api === "function";
    if (expectsConstructor) {
      assert.equal(typeof api, "function", `${spec?.mount} must be a constructor function`);
    }
    const surface = isConstructorSurface ? api.prototype : api;
    assert.ok(surface && (typeof surface === "object" || typeof surface === "function"), `${spec?.mount} surface must be an object`);

    if (idlContract) {
      const methods = Array.isArray(idlContract.methods) ? idlContract.methods : [];
      for (const method of methods) {
        if (method.isStatic) {
          assert.equal(typeof api[method.name], "function", `Static method ${method.name}() must be defined on ${spec?.mount}`);
        } else {
          assert.equal(typeof surface[method.name], "function", `Method ${method.name}() must be defined on ${spec?.mount}`);
        }
      }
      if (methods.length > 0) {
        pass(`verified ${methods.length} WebIDL method(s): ${methods.map((m) => m.name).join(", ")}`);
      }

      const attributes = Array.isArray(idlContract.attributes) ? idlContract.attributes : [];
      for (const attr of attributes) {
        const holder = attr.isStatic ? api : surface;
        assert.ok(attr.name in holder, `Attribute '${attr.name}' must exist on ${spec?.mount}`);
      }
      if (attributes.length > 0) {
        pass(`verified ${attributes.length} WebIDL attribute(s): ${attributes.map((a) => a.name).join(", ")}`);
      }

      if (idlContract.inheritsEventTarget) {
        assert.equal(typeof surface.addEventListener, "function", `${spec?.mount} must implement EventTarget.addEventListener`);
        assert.equal(typeof surface.removeEventListener, "function", `${spec?.mount} must implement EventTarget.removeEventListener`);
        pass("implements EventTarget (addEventListener/removeEventListener)");
      }
    }

    if (!isConstructorSurface && !expectsConstructor) {
      const smokeMethodNames = idlContract?.methods
        ? idlContract.methods
            .filter((m) => !m.isStatic && Number(m.requiredArgs || 0) === 0 && SAFE_SMOKE_METHOD_RE.test(m.name))
            .map((m) => m.name)
            .slice(0, 2)
        : Object.keys(surface)
            .filter((k) => typeof surface[k] === "function" && surface[k].length === 0 && SAFE_SMOKE_METHOD_RE.test(k))
            .slice(0, 2);

      for (const methodName of smokeMethodNames) {
        let bleTimer = null;
        try {
          const callPromise = invokeWithTimeout(() => surface[methodName](), 400);
          bleTimer = setTimeout(() => {
            if (allowed.has("ble-gatt") && env.stats().totalSubsCreated > 0) {
              env.emitSubEvent({ event: "reading", deviceName: "Mock HR", bytes: [0x06, 76], ts: Date.now() });
            }
          }, 10);
          await callPromise;
        } catch (invokeErr) {
          assertAllowedTransports();
          throw invokeErr;
        } finally {
          if (bleTimer) clearTimeout(bleTimer);
        }
        pass(`smoke-invoked ${methodName}()`);
      }
    }

    assertAllowedTransports();
    pass(
      allowed.size
        ? `only invokes allowed transports (${[...allowed].join(", ")})`
        : "makes zero host transport calls (pure-js)",
    );

    if (!isConstructorSurface && env.stats().activeSubs > 0) {
      if (typeof api.stop === "function") {
        await invokeWithTimeout(() => api.stop(), 200).catch(() => {});
      }
      if (env.stats().activeSubs > 0 && typeof api.disconnect === "function") {
        await invokeWithTimeout(() => api.disconnect(), 200).catch(() => {});
      }
      assert.equal(env.stats().activeSubs, 0, "Active subscriptions must be cleaned up via stop()/disconnect()");
      pass("cleaned up active subscriptions");
    }

    return {
      ok: true,
      passed: assertions.length,
      failed: 0,
      assertions,
      error: null,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      passed: assertions.length,
      failed: 1,
      assertions: [...assertions, { name: "contract", ok: false, error: String(err?.message || err) }],
      error: String(err?.stack || err?.message || err).slice(0, 600),
      durationMs: Date.now() - start,
    };
  } finally {
    env.cleanup();
  }
}
