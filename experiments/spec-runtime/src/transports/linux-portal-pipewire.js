import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const PORTAL_INTERFACES = Object.freeze({
  screenCast: "org.freedesktop.portal.ScreenCast",
  globalShortcuts: "org.freedesktop.portal.GlobalShortcuts",
  secret: "org.freedesktop.portal.Secret",
  fileChooser: "org.freedesktop.portal.FileChooser",
  background: "org.freedesktop.portal.Background",
});

export const MPRIS_PLAYBACK_STATUSES = Object.freeze([
  "Playing",
  "Paused",
  "Stopped",
]);

const MPRIS_PLAYBACK_STATUS_SET = new Set(MPRIS_PLAYBACK_STATUSES);
const ALLOWED_SANDBOX_TYPES = new Set(["flatpak", "snap", "host"]);
const ALLOWED_MEDIA_CLASSES = new Set([
  "Audio/Sink",
  "Audio/Source",
  "Audio/Duplex",
  "Audio/Source/Virtual",
  "Video/Source",
  "Video/Sink",
  "Stream/Output/Audio",
  "Stream/Input/Audio",
  "Stream/Output/Video",
  "Stream/Input/Video",
]);
const ALLOWED_COMPOSITOR_TYPES = new Set([
  "mutter",
  "kwin",
  "sway",
  "hyprland",
  "wlroots",
  "weston",
  "x11",
  "simulated-wayland",
  "unknown",
]);

const MAX_MPRIS_TITLE_LENGTH = 128;
const MAX_MPRIS_ARTIST_LENGTH = 128;
const MAX_PIPEWIRE_NODES = 64;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/g;

const SIMULATED_PIPEWIRE_NODES = Object.freeze([
  Object.freeze({
    id: "pw-node-1",
    mediaClass: "Audio/Sink",
    sampleRateHz: 48000,
    quantumFrames: 1024,
    channels: 2,
  }),
  Object.freeze({
    id: "pw-node-2",
    mediaClass: "Audio/Source",
    sampleRateHz: 48000,
    quantumFrames: 512,
    channels: 1,
  }),
  Object.freeze({
    id: "pw-node-3",
    mediaClass: "Video/Source",
    sampleRateHz: null,
    quantumFrames: null,
    channels: null,
  }),
]);

function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

function sanitizeBoundedString(value, maxLength) {
  return String(value ?? "")
    .replace(CONTROL_CHARS_RE, " ")
    .trim()
    .slice(0, maxLength);
}

function detectSandboxType(env = {}) {
  if (typeof env?.FLATPAK_ID === "string" && env.FLATPAK_ID.trim()) {
    return "flatpak";
  }
  if (
    (typeof env?.SNAP === "string" && env.SNAP.trim()) ||
    (typeof env?.SNAP_NAME === "string" && env.SNAP_NAME.trim())
  ) {
    return "snap";
  }
  return "host";
}

function parsePositiveIntOrNull(value, min, max) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    return null;
  }
  return Math.round(n);
}

/**
 * Parse PipeWire `audio.rate` or `node.rate` strings such as "1/48000" or numeric 48000.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
function parsePipeWireRate(raw) {
  if (typeof raw === "string" && raw.includes("/")) {
    const parts = raw.split("/");
    return parsePositiveIntOrNull(parts[1], 8000, 384000);
  }
  return parsePositiveIntOrNull(raw, 8000, 384000);
}

/**
 * Parse PipeWire `node.latency` strings such as "1024/48000" or numeric quantum frames.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
function parsePipeWireQuantum(raw) {
  if (typeof raw === "string" && raw.includes("/")) {
    const parts = raw.split("/");
    return parsePositiveIntOrNull(parts[0], 16, 16384);
  }
  return parsePositiveIntOrNull(raw, 16, 16384);
}

/**
 * Normalize raw `pw-dump` JSON or injected node entries into strictly anonymized
 * PipeWire media graph nodes. Drops all hardware serial numbers, Bluetooth MAC
 * addresses, USB vendor/product IDs, ALSA card names, and device paths.
 *
 * @param {unknown} rawInput
 * @returns {Array<{ id: string, mediaClass: string, sampleRateHz: number|null, quantumFrames: number|null, channels: number|null }>}
 */
function sanitizePipeWireNodes(rawInput) {
  let items = rawInput;
  if (typeof rawInput === "string") {
    try {
      items = JSON.parse(rawInput);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(items)) {
    return [];
  }

  const sanitized = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;

    // Support both raw `pw-dump` objects (`type: "PipeWire:Interface:Node"`, `info.props`)
    // and pre-shaped node objects from test injectors.
    const isRawPwObject = typeof item.type === "string" || (item.info && typeof item.info === "object");
    if (isRawPwObject && item.type && item.type !== "PipeWire:Interface:Node") {
      continue;
    }

    const props = item?.info?.props || item?.props || item;
    const rawMediaClass =
      typeof props?.["media.class"] === "string"
        ? props["media.class"].trim()
        : typeof item?.mediaClass === "string"
          ? item.mediaClass.trim()
          : "";

    if (!rawMediaClass && isRawPwObject) {
      continue;
    }

    const mediaClass = ALLOWED_MEDIA_CLASSES.has(rawMediaClass)
      ? rawMediaClass
      : "Other/Unknown";

    const sampleRateHz = parsePipeWireRate(
      props?.["audio.rate"] ??
        props?.["node.rate"] ??
        props?.["clock.rate"] ??
        item?.sampleRateHz,
    );
    const quantumFrames = parsePipeWireQuantum(
      props?.["node.latency"] ??
        props?.["clock.quantum"] ??
        item?.quantumFrames,
    );
    const channels = parsePositiveIntOrNull(
      props?.["audio.channels"] ?? item?.channels,
      1,
      32,
    );

    sanitized.push({
      id: `pw-node-${sanitized.length + 1}`,
      mediaClass,
      sampleRateHz,
      quantumFrames,
      channels,
    });

    if (sanitized.length >= MAX_PIPEWIRE_NODES) {
      break;
    }
  }

  return sanitized;
}

function parseGdbusPortalIntrospection(stdout) {
  const text = String(stdout ?? "");
  return {
    screenCast: text.includes(PORTAL_INTERFACES.screenCast),
    globalShortcuts: text.includes(PORTAL_INTERFACES.globalShortcuts),
    secret: text.includes(PORTAL_INTERFACES.secret),
    fileChooser: text.includes(PORTAL_INTERFACES.fileChooser),
    background: text.includes(PORTAL_INTERFACES.background),
  };
}

function detectCompositorType(env = {}) {
  const desktop = String(env?.XDG_CURRENT_DESKTOP ?? "").toLowerCase();
  const sessionType = String(env?.XDG_SESSION_TYPE ?? "").toLowerCase();
  if (env?.HYPRLAND_INSTANCE_SIGNATURE || desktop.includes("hyprland")) return "hyprland";
  if (env?.SWAYSOCK || desktop.includes("sway")) return "sway";
  if (desktop.includes("gnome") || desktop.includes("mutter")) return "mutter";
  if (desktop.includes("kde") || desktop.includes("plasma") || desktop.includes("kwin")) return "kwin";
  if (desktop.includes("weston")) return "weston";
  if (desktop.includes("wlroots") || desktop.includes("river") || desktop.includes("wayfire")) return "wlroots";
  if (sessionType === "x11" && !env?.WAYLAND_DISPLAY) return "x11";
  return "unknown";
}

function parseWaylandInfoOutput(stdout) {
  const text = String(stdout ?? "");
  return {
    colorManagementV1: /\bwp_color_manager_v1\b/.test(text),
    extIdleNotifyV1: /\bext_idle_notifier_v1\b/.test(text),
    fractionalScaleV1: /\bwp_fractional_scale_manager_v1\b/.test(text),
  };
}

/**
 * Create the Linux Platform-Specialist XDG Desktop Portal, PipeWire, Wayland,
 * and MPRIS transport. Uses guarded non-blocking Linux probes (`gdbus`, `pw-dump`,
 * `wayland-info`) when on Linux and falls back to explicit simulation on macOS/Windows.
 *
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {Function} [options.execImpl]
 * @param {Function|object|null} [options.probeImpl]
 * @param {Record<string, string|undefined>} [options.env]
 * @param {Function|null} [options.mprisPublishImpl]
 * @param {Function} [options.nowFn]
 * @param {number} [options.minPollIntervalMs]
 */
export function createLinuxPortalPipewireTransport({
  platform = process.platform,
  execImpl = execFileAsync,
  probeImpl = null,
  env = process.env,
  mprisPublishImpl = null,
  nowFn = () => Date.now(),
  minPollIntervalMs = 200,
} = {}) {
  const nativePlatform = "linux";
  const hostPlatform = String(platform || process.platform);
  const simulated = hostPlatform !== nativePlatform;
  const effectiveMinInterval = Math.max(10, Number(minPollIntervalMs) || 200);

  let lastMprisMetadata = null;

  async function resolveProbe(kind) {
    if (typeof probeImpl === "function") {
      return probeImpl(kind);
    }
    if (probeImpl && typeof probeImpl === "object" && kind in probeImpl) {
      return probeImpl[kind];
    }
    return undefined;
  }

  async function getPortalCapabilities() {
    if (simulated) {
      return {
        available: true,
        nativePlatform,
        hostPlatform,
        simulated: true,
        sandboxType: detectSandboxType(env),
        portals: {
          screenCast: true,
          globalShortcuts: true,
          secret: true,
          fileChooser: true,
          background: true,
        },
      };
    }

    const injected = await resolveProbe("portals");
    if (injected && typeof injected === "object") {
      const sandboxType = ALLOWED_SANDBOX_TYPES.has(injected.sandboxType)
        ? injected.sandboxType
        : detectSandboxType(env);
      const p = injected.portals || injected;
      return {
        available: true,
        nativePlatform,
        hostPlatform,
        simulated: false,
        sandboxType,
        portals: {
          screenCast: Boolean(p.screenCast),
          globalShortcuts: Boolean(p.globalShortcuts),
          secret: Boolean(p.secret),
          fileChooser: Boolean(p.fileChooser),
          background: Boolean(p.background),
        },
      };
    }

    let portals = {
      screenCast: false,
      globalShortcuts: false,
      secret: false,
      fileChooser: false,
      background: false,
    };

    try {
      const res = await execImpl(
        "gdbus",
        [
          "introspect",
          "--session",
          "--dest",
          "org.freedesktop.portal.Desktop",
          "--object-path",
          "/org/freedesktop/portal/desktop",
        ],
        { timeout: 1500, maxBuffer: 1024 * 1024 },
      );
      const stdout = typeof res === "string" ? res : res?.stdout || "";
      portals = parseGdbusPortalIntrospection(stdout);
    } catch {
      // Non-blocking fallback when gdbus or the portal daemon is unavailable.
    }

    return {
      available: true,
      nativePlatform,
      hostPlatform,
      simulated: false,
      sandboxType: detectSandboxType(env),
      portals,
    };
  }

  async function listPipeWireNodes() {
    if (simulated) {
      return {
        nativePlatform,
        hostPlatform,
        simulated: true,
        nodes: SIMULATED_PIPEWIRE_NODES.map((n) => ({ ...n })),
        ts: nowFn(),
      };
    }

    const injected = await resolveProbe("pipeWireNodes");
    if (injected !== undefined) {
      return {
        nativePlatform,
        hostPlatform,
        simulated: false,
        nodes: sanitizePipeWireNodes(injected),
        ts: nowFn(),
      };
    }

    try {
      const res = await execImpl("pw-dump", [], {
        timeout: 1500,
        maxBuffer: 4 * 1024 * 1024,
      });
      const stdout = typeof res === "string" ? res : res?.stdout || "";
      return {
        nativePlatform,
        hostPlatform,
        simulated: false,
        nodes: sanitizePipeWireNodes(stdout),
        ts: nowFn(),
      };
    } catch {
      return {
        nativePlatform,
        hostPlatform,
        simulated: false,
        nodes: [],
        ts: nowFn(),
      };
    }
  }

  async function readWaylandSession() {
    if (simulated) {
      return {
        compositorType: "simulated-wayland",
        colorManagementV1: true,
        extIdleNotifyV1: true,
        fractionalScaleV1: true,
        nativePlatform,
        hostPlatform,
        simulated: true,
      };
    }

    const injected = await resolveProbe("waylandSession");
    if (injected && typeof injected === "object") {
      const compositorType = ALLOWED_COMPOSITOR_TYPES.has(injected.compositorType)
        ? injected.compositorType
        : detectCompositorType(env);
      return {
        compositorType,
        colorManagementV1: Boolean(injected.colorManagementV1),
        extIdleNotifyV1: Boolean(injected.extIdleNotifyV1),
        fractionalScaleV1: Boolean(injected.fractionalScaleV1),
        nativePlatform,
        hostPlatform,
        simulated: false,
      };
    }

    const compositorType = detectCompositorType(env);
    let protocols = {
      colorManagementV1: false,
      extIdleNotifyV1: false,
      fractionalScaleV1: false,
    };

    if (compositorType !== "x11") {
      try {
        const res = await execImpl("wayland-info", [], {
          timeout: 1500,
          maxBuffer: 2 * 1024 * 1024,
        });
        const stdout = typeof res === "string" ? res : res?.stdout || "";
        protocols = parseWaylandInfoOutput(stdout);
      } catch {
        // Non-blocking fallback when wayland-info is absent.
      }
    }

    return {
      compositorType,
      ...protocols,
      nativePlatform,
      hostPlatform,
      simulated: false,
    };
  }

  async function publishMprisMetadata(args = {}) {
    const playbackStatus = args?.playbackStatus;
    if (typeof playbackStatus !== "string" || !MPRIS_PLAYBACK_STATUS_SET.has(playbackStatus)) {
      throw makeError(
        TypeError,
        "InvalidPlaybackStatus",
        `playbackStatus must be one of: ${MPRIS_PLAYBACK_STATUSES.join(", ")}`,
      );
    }

    if (args?.title !== undefined && typeof args.title !== "string") {
      throw makeError(TypeError, "InvalidMprisMetadata", "title must be a string");
    }
    if (args?.artist !== undefined && typeof args.artist !== "string") {
      throw makeError(TypeError, "InvalidMprisMetadata", "artist must be a string");
    }

    const title = sanitizeBoundedString(args?.title ?? "", MAX_MPRIS_TITLE_LENGTH);
    const artist = sanitizeBoundedString(args?.artist ?? "", MAX_MPRIS_ARTIST_LENGTH);
    const metadata = { title, artist, playbackStatus };
    const ts = nowFn();

    // Zero shell execution: publish solely in-process or via an injected non-shell callback.
    if (typeof mprisPublishImpl === "function") {
      await mprisPublishImpl({ ...metadata });
    }
    lastMprisMetadata = metadata;

    return {
      ok: true,
      published: true,
      interfaceName: "org.mpris.MediaPlayer2.Player",
      metadata: { ...metadata },
      nativePlatform,
      hostPlatform,
      simulated,
      ts,
    };
  }

  return {
    name: "linux-portal-pipewire",
    nativePlatform,
    schemaVersion: 1,
    description:
      "Linux platform-specialist transport for XDG Desktop Portals, anonymized PipeWire media graph nodes, Wayland session capabilities, and shell-free MPRIS metadata publishing.",
    schemaText: [
      `Native platform: ${nativePlatform} (explicit cross-host simulation on non-Linux hosts)`,
      `PORTAL_INTERFACES: ${Object.values(PORTAL_INTERFACES).join(", ")}`,
      `MPRIS_PLAYBACK_STATUSES: ${MPRIS_PLAYBACK_STATUSES.join(", ")}`,
      'call("linux-portal-pipewire", "getPortalCapabilities", {}) -> Promise<{ available: true, nativePlatform: "linux", hostPlatform: string, simulated: boolean, sandboxType: "flatpak"|"snap"|"host", portals: { screenCast, globalShortcuts, secret, fileChooser, background } }>',
      'call("linux-portal-pipewire", "listPipeWireNodes", {}) -> Promise<{ nativePlatform: "linux", hostPlatform: string, simulated: boolean, nodes: Array<{ id, mediaClass, sampleRateHz, quantumFrames, channels }>, ts: number }>',
      'call("linux-portal-pipewire", "readWaylandSession", {}) -> Promise<{ compositorType: string, colorManagementV1: boolean, extIdleNotifyV1: boolean, fractionalScaleV1: boolean, nativePlatform: "linux", hostPlatform: string, simulated: boolean }>',
      'call("linux-portal-pipewire", "publishMprisMetadata", { title?: string, artist?: string, playbackStatus: "Playing"|"Paused"|"Stopped" }) -> Promise<object>',
      'subscribe("linux-portal-pipewire", "graphChange", [params], (event) => void, [signal]) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "getPortalCapabilities") {
        return getPortalCapabilities();
      }
      if (method === "listPipeWireNodes") {
        return listPipeWireNodes();
      }
      if (method === "readWaylandSession") {
        return readWaylandSession();
      }
      if (method === "publishMprisMetadata") {
        return publishMprisMetadata(args);
      }
      throw new Error(`Unsupported linux-portal-pipewire method: ${method}`);
    },

    subscribe(method, paramsOrHandler = {}, emitOrSignal, maybeSignal) {
      if (method !== "graphChange") {
        throw new Error(`Unsupported linux-portal-pipewire subscription: ${method}`);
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
        throw makeError(TypeError, "InvalidHandler", "graphChange subscription requires a handler function");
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
          const snapshot = await listPipeWireNodes();
          if (!active) return;
          const sig = JSON.stringify(snapshot.nodes);
          if (emitAll || sig !== lastSignature) {
            lastSignature = sig;
            emit({
              type: "graphChange",
              nodes: snapshot.nodes,
              nativePlatform,
              hostPlatform,
              simulated,
              ts: snapshot.ts,
            });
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

export const linuxPortalPipewireTransport = createLinuxPortalPipewireTransport();
export default linuxPortalPipewireTransport;
