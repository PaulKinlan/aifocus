import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ensureHelperBinary } from "../build-helpers.js";

const execFileAsync = promisify(execFile);

export function parsePmsetBattery(raw) {
  const text = String(raw || "");
  const powerSource = /'AC Power'/i.test(text) ? "ac" : /'Battery Power'/i.test(text) ? "battery" : "unknown";
  const pctMatch = /(\d{1,3})%/.exec(text);
  const batteryPercent = pctMatch ? Math.max(0, Math.min(100, Number(pctMatch[1]))) : null;
  const charging = /\bcharging\b/i.test(text) && !/\bdischarging\b/i.test(text) && !/\bnot charging\b/i.test(text);
  const remMatch = /\b(\d+:\d+)\s+remaining\b/i.exec(text);
  return {
    powerSource,
    batteryPercent,
    charging,
    remaining: remMatch ? remMatch[1] : null,
  };
}

export function createMacosThermalTransport({ execImpl = execFileAsync } = {}) {
  async function readSnapshot() {
    let thermal = { thermalState: "nominal", thermalLevel: 0, lowPowerMode: false };
    let battery = { powerSource: "unknown", batteryPercent: null, charging: false, remaining: null };

    if (process.platform === "darwin") {
      const bin = ensureHelperBinary("thermal");
      const [thermRes, battRes] = await Promise.allSettled([
        bin.ok ? execImpl(bin.path, [], { timeout: 2000 }) : Promise.reject(new Error("no-bin")),
        execImpl("pmset", ["-g", "batt"], { timeout: 2000 }),
      ]);
      if (thermRes.status === "fulfilled") {
        try {
          thermal = JSON.parse(thermRes.value.stdout.trim());
        } catch {}
      }
      if (battRes.status === "fulfilled") {
        battery = parsePmsetBattery(battRes.value.stdout);
      }
    }

    return {
      ...thermal,
      ...battery,
      measuredAt: Date.now(),
    };
  }

  return {
    name: "macos-thermal",
    schemaVersion: "1",
    description: "Read-only macOS thermal pressure (ProcessInfo.thermalState) and battery state (pmset -g batt).",
    schemaText: [
      'call("macos-thermal", "readSnapshot", {}) -> Promise<{ thermalState: "nominal"|"fair"|"serious"|"critical", thermalLevel: 0..3, lowPowerMode: boolean, powerSource: "ac"|"battery"|"unknown", batteryPercent: number|null, charging: boolean, remaining: string|null, measuredAt: number }>',
      'subscribe("macos-thermal", "watch", { intervalMs?: number }, (snap) => void) -> () => void (min interval 1000ms)',
    ].join("\n"),

    async call(method) {
      if (method !== "readSnapshot") {
        throw new Error(`Unsupported macos-thermal method: ${method}`);
      }
      return readSnapshot();
    },

    subscribe(method, params = {}, emit, signal) {
      if (method !== "watch") {
        throw new Error(`Unsupported macos-thermal subscription: ${method}`);
      }
      const intervalMs = Math.max(1000, Math.min(60_000, Number(params?.intervalMs) || 2000));
      let active = true;
      const poll = async () => {
        if (!active) return;
        try {
          const snap = await readSnapshot();
          if (active) emit(snap);
        } catch {}
      };
      poll();
      const timer = setInterval(poll, intervalMs);
      const stop = () => {
        active = false;
        clearInterval(timer);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const macosThermalTransport = createMacosThermalTransport();
