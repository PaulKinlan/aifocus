import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_HELPER_BIN = path.join(ROOT, ".cache", "bin", "macos-accelerator");
const GIB = 1024 ** 3;

export const MEMORY_TIERS = [
  { maxGib: 6, tier: "low", recommendedModelGb: 1 },
  { maxGib: 16, tier: "medium", recommendedModelGb: 4 },
  { maxGib: 48, tier: "high", recommendedModelGb: 8 },
  { maxGib: Infinity, tier: "ultra", recommendedModelGb: 16 },
];

export function quantizeMemoryTier(bytes) {
  const n = Number(bytes);
  const gib = Number.isFinite(n) && n > 0 ? n / GIB : 0;
  for (const bucket of MEMORY_TIERS) {
    if (gib < bucket.maxGib) {
      return {
        tier: bucket.tier,
        recommendedModelGb: bucket.recommendedModelGb,
        quantized: true,
      };
    }
  }
  return { tier: "ultra", recommendedModelGb: 16, quantized: true };
}

export function parseAcceleratorHelperJson(stdout) {
  const fallback = {
    ok: false,
    hasMetal: false,
    unifiedMemory: false,
    recommendedWorkingSetBytes: 0,
    physicalMemoryBytes: 0,
    gpuFamily: "none",
  };

  const text = String(stdout ?? "").trim();
  if (!text) return fallback;

  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }
    const workingSet = Number(parsed.recommendedWorkingSetBytes);
    const physicalMem = Number(parsed.physicalMemoryBytes);
    const gpuFamily =
      typeof parsed.gpuFamily === "string" && parsed.gpuFamily.trim()
        ? parsed.gpuFamily.trim()
        : "none";

    return {
      ok: true,
      hasMetal: Boolean(parsed.hasMetal),
      unifiedMemory: Boolean(parsed.unifiedMemory),
      recommendedWorkingSetBytes: Number.isFinite(workingSet) && workingSet > 0 ? workingSet : 0,
      physicalMemoryBytes: Number.isFinite(physicalMem) && physicalMem > 0 ? physicalMem : 0,
      gpuFamily,
    };
  } catch {
    return fallback;
  }
}

function buildQuantizedBudget({ bytes, backend, unifiedMemory, platform, source }) {
  const { tier, recommendedModelGb } = quantizeMemoryTier(bytes);
  return {
    tier,
    recommendedModelGb,
    backend,
    unifiedMemory: Boolean(unifiedMemory),
    quantized: true,
    platform: String(platform),
    source,
    measuredAt: Date.now(),
  };
}

function hasLinuxDrmDevice(readdirSyncImpl) {
  try {
    const entries = readdirSyncImpl("/sys/class/drm");
    return Array.isArray(entries) && entries.some((entry) => /^(renderD\d+|card\d+)$/.test(String(entry)));
  } catch {
    return false;
  }
}

export function createOsAcceleratorTransport({
  execImpl,
  platform = process.platform,
  helperBinPath,
  arch = process.arch,
  totalmemImpl = os.totalmem,
  existsSyncImpl,
  readdirSyncImpl = fs.readdirSync,
} = {}) {
  const hasCustomExec = typeof execImpl === "function";
  const runExec = hasCustomExec ? execImpl : execFileAsync;
  const resolvedBinPath = helperBinPath || DEFAULT_HELPER_BIN;

  async function readBudget() {
    if (platform === "darwin") {
      const canRunHelper = hasCustomExec
        ? typeof existsSyncImpl === "function"
          ? existsSyncImpl(resolvedBinPath)
          : true
        : (existsSyncImpl || fs.existsSync)(resolvedBinPath);

      if (canRunHelper) {
        try {
          const { stdout } = await runExec(resolvedBinPath, [], { timeout: 2000 });
          const parsed = parseAcceleratorHelperJson(stdout);
          if (parsed.ok) {
            const budgetBytes =
              parsed.recommendedWorkingSetBytes > 0
                ? parsed.recommendedWorkingSetBytes
                : parsed.physicalMemoryBytes > 0
                  ? parsed.physicalMemoryBytes
                  : totalmemImpl();
            return buildQuantizedBudget({
              bytes: budgetBytes,
              backend: parsed.hasMetal ? "apple-metal" : "cpu-only",
              unifiedMemory: parsed.unifiedMemory,
              platform,
              source: "macos-accelerator-helper",
            });
          }
        } catch {
          // Fall through cleanly to os.totalmem() fallback.
        }
      }

      return buildQuantizedBudget({
        bytes: totalmemImpl(),
        backend: "apple-metal",
        unifiedMemory: arch === "arm64",
        platform,
        source: "darwin-os-totalmem-fallback",
      });
    }

    if (platform === "linux") {
      const drmPresent = hasLinuxDrmDevice(readdirSyncImpl);
      return buildQuantizedBudget({
        bytes: totalmemImpl(),
        backend: drmPresent ? "vulkan" : "cpu-only",
        unifiedMemory: false,
        platform,
        source: drmPresent ? "linux-sysfs-drm" : "linux-os-totalmem",
      });
    }

    if (platform === "win32") {
      return buildQuantizedBudget({
        bytes: totalmemImpl(),
        backend: "dx12",
        unifiedMemory: false,
        platform,
        source: "win32-os-totalmem",
      });
    }

    return buildQuantizedBudget({
      bytes: totalmemImpl(),
      backend: "cpu-only",
      unifiedMemory: false,
      platform,
      source: "os-totalmem-fallback",
    });
  }

  return {
    name: "os-accelerator",
    schemaVersion: 1,
    description:
      "Cross-platform host-quantized GPU/NPU and unified-memory budget probe capped to 4 coarse tiers without exposing raw byte counts or hardware identifiers.",
    schemaText: [
      'call("os-accelerator", "readBudget", {}) -> Promise<{ tier: "low"|"medium"|"high"|"ultra", recommendedModelGb: 1|4|8|16, backend: "apple-metal"|"vulkan"|"dx12"|"cpu-only", unifiedMemory: boolean, quantized: true, platform: string, source: string, measuredAt: number }>',
      "  Note: Raw GPU working-set and physical memory byte counts are quantized inside the host transport before leaving this process.",
    ].join("\n"),

    async call(method) {
      if (method !== "readBudget") {
        throw new Error(`Unsupported os-accelerator method: ${method}`);
      }
      return readBudget();
    },
  };
}

export const osAcceleratorTransport = createOsAcceleratorTransport();
