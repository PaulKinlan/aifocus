import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const IDLE_BUCKETS = [
  { max: 60, idleBucket: "active" },
  { max: 300, idleBucket: "1-5m" },
  { max: 900, idleBucket: "5-15m" },
  { max: Infinity, idleBucket: "15m+" },
];

export function quantizeIdleSeconds(sec) {
  const n = Number(sec);
  const val = Number.isFinite(n) && n >= 0 ? n : 0;
  for (const bucket of IDLE_BUCKETS) {
    if (val < bucket.max) {
      return { idleBucket: bucket.idleBucket, quantized: true };
    }
  }
  return { idleBucket: "15m+", quantized: true };
}

function resolvePresenceState({ idleBucket, focusModeActive, screenLocked }) {
  if (screenLocked) return "locked";
  if (focusModeActive) return "dnd";
  if (idleBucket !== "active") return "idle";
  return "active";
}

export function parseMacosPresenceOutput({ hidOutput = "", sessionLocked = false, dndActive = false } = {}) {
  const text = String(hidOutput || "");
  const match = /(?:"HIDIdleTime"|\bHIDIdleTime)\s*=\s*(\d+)/.exec(text);
  const idleSeconds = match ? Number(match[1]) / 1e9 : 0;
  const { idleBucket } = quantizeIdleSeconds(idleSeconds);
  const screenLocked = Boolean(sessionLocked);
  const focusModeActive = Boolean(dndActive);

  return {
    state: resolvePresenceState({ idleBucket, focusModeActive, screenLocked }),
    idleBucket,
    focusModeActive,
    screenLocked,
    quantized: true,
  };
}

function parseMacosRootLocked(rootOutput) {
  const text = String(rootOutput || "");
  if (/"?CGSSessionScreenIsLocked"?\s*=\s*(?:1|Yes|true)\b/i.test(text)) {
    return true;
  }
  if (/"?IOConsoleLocked"?\s*=\s*(?:1|Yes|true)\b/i.test(text)) {
    return true;
  }
  return false;
}

function parseMacosAssertionsDnd(jsonText) {
  const parsed = JSON.parse(String(jsonText || ""));
  const entries = Array.isArray(parsed?.data) ? parsed.data : [];
  for (const entry of entries) {
    if (Array.isArray(entry?.storeAssertionRecords) && entry.storeAssertionRecords.length > 0) {
      return true;
    }
  }
  return false;
}

function parseLinuxPresenceOutput({
  loginctlOutput = "",
  idleOutput = "",
  screensaverOutput = "",
  dndOutput = "",
} = {}) {
  const loginText = String(loginctlOutput || "");
  const idleText = String(idleOutput || "");
  const ssText = String(screensaverOutput || "");
  const dndText = String(dndOutput || "");

  const lockedFromLogin = /^\s*LockedHint\s*=\s*(?:yes|true|1)\s*$/im.test(loginText);
  const lockedFromScreensaver = /\(\s*true\s*,?\s*\)/i.test(ssText);
  const screenLocked = lockedFromLogin || lockedFromScreensaver;

  const focusModeActive = /\(\s*<?\s*true\s*>?\s*,?\s*\)/i.test(dndText);

  const idleMsMatch = /\(\s*(?:uint64\s+)?(\d+)\s*,?\s*\)/i.exec(idleText);
  let idleSeconds = 0;
  if (idleMsMatch) {
    idleSeconds = Number(idleMsMatch[1]) / 1000;
  } else if (/^\s*IdleHint\s*=\s*(?:yes|true|1)\s*$/im.test(loginText)) {
    idleSeconds = 60;
  }

  const { idleBucket } = quantizeIdleSeconds(idleSeconds);

  return {
    state: resolvePresenceState({ idleBucket, focusModeActive, screenLocked }),
    idleBucket,
    focusModeActive,
    screenLocked,
    quantized: true,
  };
}

export function createOsPresenceTransport({
  execImpl = execFileAsync,
  platform = process.platform,
  readFileImpl,
} = {}) {
  const allowAssertionsFileProbe = typeof readFileImpl === "function" || execImpl === execFileAsync;
  const readFile = typeof readFileImpl === "function" ? readFileImpl : fs.promises.readFile;

  async function probeMacosDnd() {
    if (allowAssertionsFileProbe) {
      try {
        const assertionsPath = path.join(os.homedir(), "Library", "DoNotDisturb", "DB", "Assertions.json");
        const raw = await readFile(assertionsPath, "utf8");
        return { ok: true, active: parseMacosAssertionsDnd(raw), via: "assertions" };
      } catch {
        // Expected under macOS TCC (EPERM) or missing file (ENOENT); fall through to defaults.
      }
    }

    try {
      const { stdout } = await execImpl(
        "defaults",
        ["read", "com.apple.notificationcenterui", "doNotDisturb"],
        { timeout: 1500 },
      );
      const val = String(stdout || "").trim().toLowerCase();
      return { ok: true, active: val === "1" || val === "true", via: "defaults" };
    } catch {
      return { ok: false, active: false, via: "none" };
    }
  }

  async function readDarwinState() {
    const [hidRes, rootRes, dndRes] = await Promise.allSettled([
      execImpl("ioreg", ["-r", "-c", "IOHIDSystem", "-d", "1"], {
        timeout: 2000,
        maxBuffer: 2 * 1024 * 1024,
      }),
      execImpl("ioreg", ["-n", "Root", "-d", "1"], {
        timeout: 2000,
        maxBuffer: 4 * 1024 * 1024,
      }),
      probeMacosDnd(),
    ]);

    const hidOk = hidRes.status === "fulfilled";
    const rootOk = rootRes.status === "fulfilled";
    const dndOk = dndRes.status === "fulfilled" && dndRes.value.ok;

    const hidOutput = hidOk ? hidRes.value.stdout : "";
    const sessionLocked = rootOk ? parseMacosRootLocked(rootRes.value.stdout) : false;
    const dndActive = dndOk ? dndRes.value.active : false;

    const parsed = parseMacosPresenceOutput({ hidOutput, sessionLocked, dndActive });
    const source = hidOk || rootOk ? "darwin-ioreg" : dndOk ? `darwin-${dndRes.value.via}` : "darwin-fallback";

    return {
      ...parsed,
      platform: "darwin",
      source,
      measuredAt: Date.now(),
    };
  }

  async function readLinuxState() {
    const [loginRes, idleRes, ssRes, dndRes] = await Promise.allSettled([
      execImpl("loginctl", ["show-session", "auto", "-p", "LockedHint", "-p", "IdleHint"], {
        timeout: 2000,
      }),
      execImpl(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.gnome.Mutter.IdleMonitor",
          "--object-path",
          "/org/gnome/Mutter/IdleMonitor/Core",
          "--method",
          "org.gnome.Mutter.IdleMonitor.GetIdletime",
        ],
        { timeout: 2000 },
      ),
      execImpl(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.ScreenSaver",
          "--object-path",
          "/org/freedesktop/ScreenSaver",
          "--method",
          "org.freedesktop.ScreenSaver.GetActive",
        ],
        { timeout: 2000 },
      ),
      execImpl(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.Notifications",
          "--object-path",
          "/org/freedesktop/Notifications",
          "--method",
          "org.freedesktop.DBus.Properties.Get",
          "org.freedesktop.Notifications",
          "Inhibited",
        ],
        { timeout: 2000 },
      ),
    ]);

    const loginOk = loginRes.status === "fulfilled";
    const gdbusOk = idleRes.status === "fulfilled" || ssRes.status === "fulfilled" || dndRes.status === "fulfilled";

    const parsed = parseLinuxPresenceOutput({
      loginctlOutput: loginOk ? loginRes.value.stdout : "",
      idleOutput: idleRes.status === "fulfilled" ? idleRes.value.stdout : "",
      screensaverOutput: ssRes.status === "fulfilled" ? ssRes.value.stdout : "",
      dndOutput: dndRes.status === "fulfilled" ? dndRes.value.stdout : "",
    });

    const source =
      loginOk && gdbusOk
        ? "linux-loginctl+gdbus"
        : loginOk
          ? "linux-loginctl"
          : gdbusOk
            ? "linux-gdbus"
            : "linux-fallback";

    return {
      ...parsed,
      platform: "linux",
      source,
      measuredAt: Date.now(),
    };
  }

  async function readState() {
    if (platform === "darwin") {
      return readDarwinState();
    }
    if (platform === "linux") {
      return readLinuxState();
    }
    return {
      state: "active",
      idleBucket: "active",
      focusModeActive: false,
      screenLocked: false,
      quantized: true,
      platform,
      source: `fallback-${platform}`,
      measuredAt: Date.now(),
    };
  }

  return {
    name: "os-presence",
    schemaVersion: 1,
    description:
      "Cross-platform OS presence reader exposing screen lock, Focus/DND state, and 4 coarse quantized idle buckets.",
    schemaText: [
      'call("os-presence", "readState", {}) -> Promise<{ state: "locked"|"dnd"|"idle"|"active", idleBucket: "active"|"1-5m"|"5-15m"|"15m+", focusModeActive: boolean, screenLocked: boolean, quantized: true, platform: string, source: string, measuredAt: number }>',
      'subscribe("os-presence", "watch", { intervalMs?: number }, (reading) => void) -> () => void (min interval 1000ms)',
      "  Note: Raw HID idle nanoseconds, focus titles, and app bundle IDs never leave the host transport.",
    ].join("\n"),

    async call(method) {
      if (method !== "readState") {
        throw new Error(`Unsupported os-presence method: ${method}`);
      }
      return readState();
    },

    subscribe(method, params = {}, emit, signal) {
      if (method !== "watch") {
        throw new Error(`Unsupported os-presence subscription: ${method}`);
      }
      if (signal?.aborted) {
        return () => {};
      }
      const rawInterval = Number(params?.intervalMs);
      const intervalMs = Number.isFinite(rawInterval)
        ? Math.max(1000, Math.min(60_000, rawInterval))
        : 2000;

      let active = true;
      let inFlight = false;
      const poll = async () => {
        if (!active || inFlight) return;
        inFlight = true;
        try {
          const reading = await readState();
          if (active) emit(reading);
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

export const osPresenceTransport = createOsPresenceTransport();
export default osPresenceTransport;
