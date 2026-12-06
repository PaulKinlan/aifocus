import assert from "node:assert/strict";
import test from "node:test";

import {
  createOsAcceleratorTransport,
  osAcceleratorTransport,
  parseAcceleratorHelperJson,
  quantizeMemoryTier,
} from "../src/transports/os-accelerator.js";

const GIB = 1024 ** 3;
const ALLOWED_BUDGET_KEYS = [
  "backend",
  "measuredAt",
  "platform",
  "quantized",
  "recommendedModelGb",
  "source",
  "tier",
  "unifiedMemory",
];

function assertStrictPrivacyShape(budget) {
  assert.deepEqual(Object.keys(budget).sort(), ALLOWED_BUDGET_KEYS);
  assert.equal("recommendedWorkingSetBytes" in budget, false);
  assert.equal("physicalMemoryBytes" in budget, false);
  assert.equal("gpuFamily" in budget, false);
  assert.equal("hasMetal" in budget, false);
  assert.equal(budget.quantized, true);
  assert.equal(typeof budget.measuredAt, "number");
}

test("quantizeMemoryTier maps raw byte budgets into 4 coarse tiers", () => {
  // < 6 GiB -> low
  assert.deepEqual(quantizeMemoryTier(0), { tier: "low", recommendedModelGb: 1, quantized: true });
  assert.deepEqual(quantizeMemoryTier(-1024), { tier: "low", recommendedModelGb: 1, quantized: true });
  assert.deepEqual(quantizeMemoryTier(Number.NaN), { tier: "low", recommendedModelGb: 1, quantized: true });
  assert.deepEqual(quantizeMemoryTier(4 * GIB), { tier: "low", recommendedModelGb: 1, quantized: true });
  assert.deepEqual(quantizeMemoryTier(6 * GIB - 1), { tier: "low", recommendedModelGb: 1, quantized: true });

  // 6..15 GiB -> medium
  assert.deepEqual(quantizeMemoryTier(6 * GIB), { tier: "medium", recommendedModelGb: 4, quantized: true });
  assert.deepEqual(quantizeMemoryTier(12 * GIB), { tier: "medium", recommendedModelGb: 4, quantized: true });
  assert.deepEqual(quantizeMemoryTier(15 * GIB), { tier: "medium", recommendedModelGb: 4, quantized: true });
  assert.deepEqual(quantizeMemoryTier(16 * GIB - 1), { tier: "medium", recommendedModelGb: 4, quantized: true });

  // 16..47 GiB -> high
  assert.deepEqual(quantizeMemoryTier(16 * GIB), { tier: "high", recommendedModelGb: 8, quantized: true });
  assert.deepEqual(quantizeMemoryTier(32 * GIB), { tier: "high", recommendedModelGb: 8, quantized: true });
  assert.deepEqual(quantizeMemoryTier(47 * GIB), { tier: "high", recommendedModelGb: 8, quantized: true });
  assert.deepEqual(quantizeMemoryTier(48 * GIB - 1), { tier: "high", recommendedModelGb: 8, quantized: true });

  // >= 48 GiB -> ultra
  assert.deepEqual(quantizeMemoryTier(48 * GIB), { tier: "ultra", recommendedModelGb: 16, quantized: true });
  assert.deepEqual(quantizeMemoryTier(96 * GIB), { tier: "ultra", recommendedModelGb: 16, quantized: true });
});

test("parseAcceleratorHelperJson parses valid JSON and falls back safely on bad output", () => {
  const good = parseAcceleratorHelperJson(
    '{"hasMetal":true,"unifiedMemory":true,"recommendedWorkingSetBytes":25769803776,"physicalMemoryBytes":38654705664,"gpuFamily":"metal3"}\n',
  );
  assert.deepEqual(good, {
    ok: true,
    hasMetal: true,
    unifiedMemory: true,
    recommendedWorkingSetBytes: 24 * GIB,
    physicalMemoryBytes: 36 * GIB,
    gpuFamily: "metal3",
  });

  for (const badInput of ["", "   ", "{broken", "null", "[]", "42", undefined]) {
    const res = parseAcceleratorHelperJson(badInput);
    assert.deepEqual(res, {
      ok: false,
      hasMetal: false,
      unifiedMemory: false,
      recommendedWorkingSetBytes: 0,
      physicalMemoryBytes: 0,
      gpuFamily: "none",
    });
  }
});

test("createOsAcceleratorTransport mocks darwin Swift helper JSON and strips raw byte counts", async () => {
  const calls = [];
  const transport = createOsAcceleratorTransport({
    platform: "darwin",
    helperBinPath: "/mock/bin/macos-accelerator",
    execImpl: async (file, argv, opts) => {
      calls.push({ file, argv, opts });
      return {
        stdout: JSON.stringify({
          hasMetal: true,
          unifiedMemory: true,
          recommendedWorkingSetBytes: 24 * GIB,
          physicalMemoryBytes: 36 * GIB,
          gpuFamily: "metal3",
        }),
      };
    },
  });

  assert.equal(transport.name, "os-accelerator");
  assert.equal(transport.schemaVersion, 1);
  assert.match(transport.description, /quantized/i);
  assert.match(transport.schemaText, /readBudget/);

  const budget = await transport.call("readBudget", {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "/mock/bin/macos-accelerator");
  assert.deepEqual(calls[0].argv, []);

  assert.equal(budget.tier, "high");
  assert.equal(budget.recommendedModelGb, 8);
  assert.equal(budget.backend, "apple-metal");
  assert.equal(budget.unifiedMemory, true);
  assert.equal(budget.platform, "darwin");
  assert.equal(budget.source, "macos-accelerator-helper");
  assertStrictPrivacyShape(budget);

  // Ultra tier via darwin helper
  const ultraTransport = createOsAcceleratorTransport({
    platform: "darwin",
    execImpl: async () => ({
      stdout: JSON.stringify({
        hasMetal: true,
        unifiedMemory: true,
        recommendedWorkingSetBytes: 64 * GIB,
        physicalMemoryBytes: 96 * GIB,
        gpuFamily: "metal3",
      }),
    }),
  });
  const ultra = await ultraTransport.call("readBudget", {});
  assert.equal(ultra.tier, "ultra");
  assert.equal(ultra.recommendedModelGb, 16);
  assert.equal(ultra.unifiedMemory, true);
  assertStrictPrivacyShape(ultra);

  // Darwin fallback when helper binary does not exist
  const missingHelperTransport = createOsAcceleratorTransport({
    platform: "darwin",
    helperBinPath: "/nonexistent/path/macos-accelerator-does-not-exist",
    arch: "arm64",
    totalmemImpl: () => 16 * GIB,
  });
  const fallbackBudget = await missingHelperTransport.call("readBudget", {});
  assert.equal(fallbackBudget.tier, "high");
  assert.equal(fallbackBudget.recommendedModelGb, 8);
  assert.equal(fallbackBudget.backend, "apple-metal");
  assert.equal(fallbackBudget.unifiedMemory, true);
  assert.equal(fallbackBudget.source, "darwin-os-totalmem-fallback");
  assertStrictPrivacyShape(fallbackBudget);

  // Darwin fallback when helper throws or prints invalid JSON
  const brokenHelperTransport = createOsAcceleratorTransport({
    platform: "darwin",
    execImpl: async () => ({ stdout: "corrupt-json" }),
    totalmemImpl: () => 8 * GIB,
    arch: "x64",
  });
  const brokenBudget = await brokenHelperTransport.call("readBudget", {});
  assert.equal(brokenBudget.tier, "medium");
  assert.equal(brokenBudget.recommendedModelGb, 4);
  assert.equal(brokenBudget.backend, "apple-metal");
  assert.equal(brokenBudget.unifiedMemory, false);
  assert.equal(brokenBudget.source, "darwin-os-totalmem-fallback");
  assertStrictPrivacyShape(brokenBudget);
});

test("createOsAcceleratorTransport supports linux and win32 fallbacks cleanly", async () => {
  // Linux with DRM GPU node -> vulkan
  const linuxVulkan = createOsAcceleratorTransport({
    platform: "linux",
    readdirSyncImpl: () => ["card0", "renderD128", "version"],
    totalmemImpl: () => 32 * GIB,
  });
  const vkBudget = await linuxVulkan.call("readBudget", {});
  assert.equal(vkBudget.tier, "high");
  assert.equal(vkBudget.recommendedModelGb, 8);
  assert.equal(vkBudget.backend, "vulkan");
  assert.equal(vkBudget.unifiedMemory, false);
  assert.equal(vkBudget.platform, "linux");
  assert.equal(vkBudget.source, "linux-sysfs-drm");
  assertStrictPrivacyShape(vkBudget);

  // Linux without DRM devices -> cpu-only
  const linuxCpu = createOsAcceleratorTransport({
    platform: "linux",
    readdirSyncImpl: () => {
      throw new Error("ENOENT");
    },
    totalmemImpl: () => 4 * GIB,
  });
  const cpuBudget = await linuxCpu.call("readBudget", {});
  assert.equal(cpuBudget.tier, "low");
  assert.equal(cpuBudget.recommendedModelGb, 1);
  assert.equal(cpuBudget.backend, "cpu-only");
  assert.equal(cpuBudget.unifiedMemory, false);
  assert.equal(cpuBudget.platform, "linux");
  assert.equal(cpuBudget.source, "linux-os-totalmem");
  assertStrictPrivacyShape(cpuBudget);

  // Win32 -> dx12
  const win32Transport = createOsAcceleratorTransport({
    platform: "win32",
    totalmemImpl: () => 64 * GIB,
  });
  const winBudget = await win32Transport.call("readBudget", {});
  assert.equal(winBudget.tier, "ultra");
  assert.equal(winBudget.recommendedModelGb, 16);
  assert.equal(winBudget.backend, "dx12");
  assert.equal(winBudget.unifiedMemory, false);
  assert.equal(winBudget.platform, "win32");
  assert.equal(winBudget.source, "win32-os-totalmem");
  assertStrictPrivacyShape(winBudget);
});

test("createOsAcceleratorTransport rejects unknown methods", async () => {
  await assert.rejects(
    () => osAcceleratorTransport.call("readRawMemory", {}),
    /Unsupported os-accelerator method: readRawMemory/,
  );
});

test("live host osAcceleratorTransport.call('readBudget', {}) returns quantized budget without raw bytes", async () => {
  const live = await osAcceleratorTransport.call("readBudget", {});
  assert.ok(["low", "medium", "high", "ultra"].includes(live.tier));
  assert.ok([1, 4, 8, 16].includes(live.recommendedModelGb));
  assert.ok(["apple-metal", "vulkan", "dx12", "cpu-only"].includes(live.backend));
  assert.equal(typeof live.unifiedMemory, "boolean");
  assert.equal(live.platform, process.platform);
  assert.equal(typeof live.source, "string");
  assertStrictPrivacyShape(live);
});
