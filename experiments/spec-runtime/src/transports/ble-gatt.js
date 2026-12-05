import { execFile, spawn } from "node:child_process";
import readline from "node:readline";
import { promisify } from "node:util";
import { ensureHelperBinary } from "../build-helpers.js";

const execFileAsync = promisify(execFile);
const HEX_UUID_RE = /^(?:[0-9a-f]{4}|[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function assertHexUuid(value, label = "UUID") {
  const clean = String(value ?? "").trim().replace(/^0x/i, "");
  if (!HEX_UUID_RE.test(clean)) {
    throw new TypeError(`${label} must be a 16-bit, 32-bit, or 128-bit hex UUID`);
  }
  return clean.toUpperCase();
}

/**
 * Generate one spec-accurate Bluetooth SIG Heart Rate Measurement (0x2A37) packet:
 *   - Flag bit 0 (0x01): 0 = uint8 BPM, 1 = uint16 LE BPM
 *   - Flag bits 1..2 (0x06): sensor contact supported & detected
 *   - Flag bit 4 (0x10): RR-Interval present (uint16 LE in 1/1024 seconds)
 */
export function buildSimulatedHeartRatePacket(tick = 0) {
  const bpm = Math.round(74 + Math.sin(tick / 4) * 14 + ((tick % 5) - 2));
  const useUint16 = tick % 7 === 6; // Exercise both 8-bit and 16-bit GATT 0x2A37 paths.
  const rrUnits = Math.round((60 / bpm) * 1024);

  if (useUint16) {
    const flags = 0x17; // uint16 BPM (bit 0) + contact detected (bits 1-2) + RR-interval (bit 4)
    return [
      flags,
      bpm & 0xff,
      (bpm >> 8) & 0xff,
      rrUnits & 0xff,
      (rrUnits >> 8) & 0xff,
    ];
  }
  const flags = 0x16; // uint8 BPM + contact detected + RR-interval
  return [flags, bpm & 0xff, rrUnits & 0xff, (rrUnits >> 8) & 0xff];
}

export const bleGattTransport = {
  name: "ble-gatt",
  schemaVersion: "1",
  description: "Consented Bluetooth Low Energy GATT read/notify byte pipe (plus deterministic raw 0x2A37 simulator).",
  schemaText: [
    'call("ble-gatt", "listDevices", { mode?: "simulator" | "native" }) -> Promise<{ mode, devices: Array<{ id, name, rssi }> }>',
    'subscribe("ble-gatt", "subscribeCharacteristic", { serviceUuid: string, charUuid: string, mode?: "simulator" | "native" }, (pkt) => void) -> () => void',
    '  pkt = { event: "reading" | "state" | "connected" | "error", deviceName?, bytes?: number[], ts?: number, state?, message? }',
  ].join("\n"),

  async call(method, params = {}) {
    if (method !== "listDevices") {
      throw new Error(`Unsupported ble-gatt method: ${method}`);
    }
    const mode = params?.mode === "native" ? "native" : "simulator";
    if (mode === "simulator") {
      return {
        mode: "simulator",
        state: "poweredOn",
        devices: [
          {
            id: "sim-coros-hrm-01",
            name: "Coros HR Simulator (0x180D)",
            rssi: -52,
          },
        ],
      };
    }

    const bin = ensureHelperBinary("ble-gatt");
    if (!bin.ok) {
      return { mode: "native", state: "unavailable", error: bin.reason, devices: [] };
    }
    try {
      const { stdout } = await execFileAsync(bin.path, ["--scan-only"], { timeout: 6000 });
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      const devices = [];
      let state = "unknown";
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.event === "state") state = msg.state;
        if (msg.event === "device") devices.push({ id: msg.id, name: msg.name, rssi: msg.rssi });
      }
      return { mode: "native", state, devices };
    } catch (err) {
      return { mode: "native", state: "error", error: String(err?.message || err), devices: [] };
    }
  },

  subscribe(method, params = {}, emit, signal) {
    if (method !== "subscribeCharacteristic") {
      throw new Error(`Unsupported ble-gatt subscription: ${method}`);
    }
    const serviceUuid = assertHexUuid(params?.serviceUuid || "180D", "serviceUuid");
    const charUuid = assertHexUuid(params?.charUuid || "2A37", "charUuid");
    const mode = params?.mode === "native" ? "native" : "simulator";

    if (mode === "simulator") {
      let tick = 0;
      const sendSample = () => {
        emit({
          event: "reading",
          mode: "simulator",
          deviceName: "Coros HR Simulator",
          serviceUuid,
          charUuid,
          bytes: buildSimulatedHeartRatePacket(tick++),
          ts: Date.now(),
        });
      };
      sendSample();
      const timer = setInterval(sendSample, 1000);
      const stop = () => clearInterval(timer);
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    }

    const bin = ensureHelperBinary("ble-gatt");
    if (!bin.ok) {
      emit({ event: "error", message: bin.reason });
      return () => {};
    }

    const child = spawn(bin.path, ["--service", serviceUuid, "--char", charUuid], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      try {
        emit(JSON.parse(line));
      } catch {
        // Ignore partial non-JSON lines.
      }
    });
    child.stderr.on("data", (chunk) => {
      const msg = String(chunk).trim();
      if (msg) emit({ event: "error", message: msg.slice(0, 300) });
    });
    child.on("exit", (code) => {
      if (code && code !== 0 && !signal?.aborted) {
        emit({ event: "error", message: `ble-gatt helper exited (${code})` });
      }
    });
    const stop = () => {
      rl.close();
      if (!child.killed) child.kill("SIGTERM");
    };
    signal?.addEventListener("abort", stop, { once: true });
    return stop;
  },
};
