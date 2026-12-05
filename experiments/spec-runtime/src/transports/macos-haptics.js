import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ensureHelperBinary } from "../build-helpers.js";

const execFileAsync = promisify(execFile);
export const ALLOWED_HAPTIC_PATTERNS = new Set(["generic", "alignment", "levelChange"]);
export const HAPTICS_COOLDOWN_MS = 50; // 20 Hz ceiling per origin

export function createMacosHapticsTransport({ execImpl = execFileAsync, nowFn = () => Date.now() } = {}) {
  const lastTriggerByOrigin = new Map();

  return {
    name: "macos-haptics",
    schemaVersion: "1",
    description: "Rate-limited macOS Taptic Engine (NSHapticFeedbackManager) actuator requiring transient user activation.",
    schemaText: [
      'call("macos-haptics", "perform", { pattern: "generic" | "alignment" | "levelChange", userActivation: boolean })',
      "  -> Promise<{ ok: boolean, pattern: string, cooldownMs: number, simulated?: boolean }>",
      "  Note: Requires userActivation === true and enforces a 50ms (20 Hz) per-origin cooldown.",
    ].join("\n"),

    async call(method, params = {}, ctx = {}) {
      if (method !== "perform") {
        throw new Error(`Unsupported macos-haptics method: ${method}`);
      }
      if (params?.userActivation !== true) {
        const err = new Error("UserActivationRequired: haptics require transient user activation");
        err.code = "UserActivationRequired";
        throw err;
      }
      const pattern = String(params?.pattern || "generic").trim();
      if (!ALLOWED_HAPTIC_PATTERNS.has(pattern)) {
        throw new TypeError(`Invalid haptic pattern '${pattern}' (expected generic, alignment, or levelChange)`);
      }

      const originKey = ctx.origin || "default";
      const now = nowFn();
      const prev = lastTriggerByOrigin.get(originKey) ?? -Infinity;
      if (now - prev < HAPTICS_COOLDOWN_MS) {
        const err = new Error(`RateLimited: wait ${HAPTICS_COOLDOWN_MS}ms between haptic triggers`);
        err.code = "RateLimited";
        throw err;
      }
      lastTriggerByOrigin.set(originKey, now);

      if (process.platform !== "darwin") {
        return { ok: true, pattern, cooldownMs: HAPTICS_COOLDOWN_MS, simulated: true, ts: now };
      }
      const bin = ensureHelperBinary("haptics");
      if (!bin.ok) {
        return { ok: true, pattern, cooldownMs: HAPTICS_COOLDOWN_MS, simulated: true, reason: bin.reason, ts: now };
      }

      await execImpl(bin.path, [pattern], { timeout: 2000 });
      return { ok: true, pattern, cooldownMs: HAPTICS_COOLDOWN_MS, simulated: false, ts: now };
    },
  };
}

export const macosHapticsTransport = createMacosHapticsTransport();
