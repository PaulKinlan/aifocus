import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const LUX_BUCKETS = [
  { max: 15, luxBucket: 5, level: "dark" },
  { max: 80, luxBucket: 30, level: "dim" },
  { max: 350, luxBucket: 180, level: "indoor" },
  { max: 1200, luxBucket: 650, level: "bright" },
  { max: Infinity, luxBucket: 2500, level: "sunlight" },
];

export function quantizeLux(rawLux) {
  const n = Number(rawLux);
  const val = Number.isFinite(n) && n >= 0 ? n : 180;
  for (const b of LUX_BUCKETS) {
    if (val < b.max) return { luxBucket: b.luxBucket, level: b.level };
  }
  return { luxBucket: 2500, level: "sunlight" };
}

export function quantizeBrightness(fraction) {
  const n = Number(fraction);
  if (!Number.isFinite(n)) return 0.5;
  const clamped = Math.max(0, Math.min(1, n));
  return Math.round(clamped * 10) / 10;
}

export function parseIoregAmbient(stdout) {
  const text = String(stdout || "");
  const curLux = /"CurrentLux"\s*=\s*(\d+)/.exec(text);
  const ambFixed = /"AmbientBrightness"\s*=\s*(\d+)/g;
  let nonZeroAmbient = null;
  for (const m of text.matchAll(ambFixed)) {
    const raw = Number(m[1]);
    if (raw > 0) nonZeroAmbient = raw / 65536;
  }

  let estimatedLux = 180;
  let source = "default-indoor";
  if (curLux && Number(curLux[1]) > 0) {
    estimatedLux = Number(curLux[1]);
    source = "ioreg-CurrentLux";
  } else if (nonZeroAmbient !== null) {
    // Scaled 16.16 fixed-point ambient brightness -> coarse indoor/bright estimate.
    estimatedLux = nonZeroAmbient * 220;
    source = "ioreg-AmbientBrightness";
  }

  const fbMatch = /"IOMFBBrightnessLevel"\s*=\s*(\d+)/.exec(text);
  const rawBrightness = fbMatch ? Math.min(1, Number(fbMatch[1]) / 6553600) : 0.6;

  return {
    ...quantizeLux(estimatedLux),
    brightnessStep: quantizeBrightness(rawBrightness),
    quantized: true,
    source,
    measuredAt: Date.now(),
  };
}

export function createMacosAmbientLightTransport({ execImpl = execFileAsync } = {}) {
  async function readQuantized() {
    if (process.platform !== "darwin") {
      return {
        ...quantizeLux(180),
        brightnessStep: 0.6,
        quantized: true,
        source: "fallback-non-darwin",
        measuredAt: Date.now(),
      };
    }
    try {
      const { stdout } = await execImpl("ioreg", ["-l", "-w", "0"], {
        timeout: 2500,
        maxBuffer: 8 * 1024 * 1024,
      });
      return parseIoregAmbient(stdout);
    } catch {
      return {
        ...quantizeLux(180),
        brightnessStep: 0.6,
        quantized: true,
        source: "ioreg-fallback",
        measuredAt: Date.now(),
      };
    }
  }

  return {
    name: "macos-ambient-light",
    schemaVersion: "1",
    description: "Host-quantized macOS ambient light & display brightness reader capped to 5 coarse lux buckets.",
    schemaText: [
      'call("macos-ambient-light", "readQuantized", {}) -> Promise<{ luxBucket: 5|30|180|650|2500, level: "dark"|"dim"|"indoor"|"bright"|"sunlight", brightnessStep: number, quantized: true, source: string, measuredAt: number }>',
      'subscribe("macos-ambient-light", "watch", { intervalMs?: number }, (reading) => void) -> () => void (min interval 1000ms)',
      "  Note: Raw sensor integers are quantized inside the host transport before leaving this process.",
    ].join("\n"),

    async call(method) {
      if (method !== "readQuantized") {
        throw new Error(`Unsupported macos-ambient-light method: ${method}`);
      }
      return readQuantized();
    },

    subscribe(method, params = {}, emit, signal) {
      if (method !== "watch") {
        throw new Error(`Unsupported macos-ambient-light subscription: ${method}`);
      }
      const intervalMs = Math.max(1000, Math.min(60_000, Number(params?.intervalMs) || 2000));
      let active = true;
      const poll = async () => {
        if (!active) return;
        try {
          const reading = await readQuantized();
          if (active) emit(reading);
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

export const macosAmbientLightTransport = createMacosAmbientLightTransport();
