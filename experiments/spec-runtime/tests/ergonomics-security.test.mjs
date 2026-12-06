import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { BAKEOFF_PRESETS, runErgonomicsBakeOff } from "../src/ergonomics-lab.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  STARTER_IDL_TEMPLATES,
  parseWebIdlContract,
  synthesizeMockCustomIdl,
  validateIdlSpecInput,
} from "../src/idl-studio.js";
import { computeShannonEntropy, runBoundaryAudit } from "../src/security-fuzzer.js";
import { TransportRouter } from "../src/transports/index.js";

function makeTempDir(prefix = "ergonomics-security-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function snapshotDirEntries(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort();
}

test("BAKEOFF_PRESETS exposes 2 valid A/B comparison pairs over shared host transports", () => {
  assert.equal(BAKEOFF_PRESETS.length, 2);
  assert.deepEqual(
    BAKEOFF_PRESETS.map((p) => p.id),
    ["thermal-eventtarget-vs-observer", "light-pull-vs-stream"],
  );

  const router = new TransportRouter({ autoConsent: true });
  const available = router.listTransports();

  const [thermalPreset, lightPreset] = BAKEOFF_PRESETS;
  assert.equal(thermalPreset.proposalA.mount, "navigator.thermalEvents");
  assert.equal(thermalPreset.proposalA.transport, "macos-thermal");
  assert.equal(thermalPreset.proposalB.mount, "window.ThermalObserver");
  assert.equal(thermalPreset.proposalB.transport, "macos-thermal");

  assert.equal(lightPreset.proposalA.mount, "navigator.lightPull");
  assert.equal(lightPreset.proposalA.transport, "macos-ambient-light");
  assert.equal(lightPreset.proposalB.mount, "navigator.lightStream");
  assert.equal(lightPreset.proposalB.transport, "macos-ambient-light");

  for (const preset of BAKEOFF_PRESETS) {
    assert.ok(preset.title && preset.taskPrompt);
    const normA = validateIdlSpecInput(preset.proposalA, available);
    const normB = validateIdlSpecInput(preset.proposalB, available);
    assert.equal(normA.transport, normB.transport);
  }
});

test("runErgonomicsBakeOff measures LOC, IPC calls, zero leaked subscriptions, and never mutates .cache/saved-idl", async () => {
  const tempCacheDir = makeTempDir("bakeoff-cache-");
  const router = new TransportRouter({ autoConsent: true });
  const savedBefore = snapshotDirEntries(DEFAULT_SAVED_IDL_DIR);

  try {
    for (const preset of BAKEOFF_PRESETS) {
      const result = await runErgonomicsBakeOff({
        proposalA: preset.proposalA,
        proposalB: preset.proposalB,
        taskPrompt: preset.taskPrompt,
        router,
        llmOptions: { mock: true },
        cacheDir: tempCacheDir,
      });

      assert.equal(result.taskPrompt, preset.taskPrompt);

      for (const variant of [result.variantA, result.variantB]) {
        assert.equal(variant.executionOk, true, `Expected ${variant.spec.mount} to succeed: ${variant.error}`);
        assert.equal(variant.error, null);
        assert.ok(variant.linesOfCode > 0);
        assert.ok(variant.nonEmptyLines > 0 && variant.nonEmptyLines <= variant.linesOfCode);
        assert.ok(variant.branchCount >= 0);
        assert.ok(variant.ipcCallsTotal >= 1, `Expected host IPC calls for ${variant.spec.mount}`);
        assert.equal(variant.activeSubscriptionsAfterRun, 0);
        assert.equal(variant.leakedSubscriptions, 0);
        assert.equal(typeof variant.handlesAbortSignal, "boolean");
        assert.equal(variant.handlesErrors, true);
        assert.ok(typeof variant.consumerCode === "string" && variant.consumerCode.length > 20);
        assert.ok(variant.output && typeof variant.output === "object");
      }

      assert.equal(result.comparison.zeroLeakBoth, true);
      assert.ok(["A", "B", "tie"].includes(result.comparison.lowerIpcVariant));
      assert.ok(["A", "B", "tie"].includes(result.comparison.fewerLinesVariant));
      assert.ok(Array.isArray(result.comparison.notes) && result.comparison.notes.length >= 3);
    }

    // Verify specific A/B trade-offs on the thermal preset (Observer vs EventTarget)
    const thermalRes = await runErgonomicsBakeOff({
      proposalA: { ...BAKEOFF_PRESETS[0].proposalA, slug: undefined },
      proposalB: { ...BAKEOFF_PRESETS[0].proposalB, slug: undefined },
      taskPrompt: BAKEOFF_PRESETS[0].taskPrompt,
      router,
      llmOptions: { mock: true },
      cacheDir: tempCacheDir,
    });
    assert.equal(thermalRes.comparison.lowerIpcVariant, "B");
    assert.equal(thermalRes.comparison.fewerLinesVariant, "B");
    assert.equal(thermalRes.comparison.zeroLeakBoth, true);

    const savedAfter = snapshotDirEntries(DEFAULT_SAVED_IDL_DIR);
    assert.deepEqual(savedAfter, savedBefore, ".cache/saved-idl must never be mutated by bake-offs");
  } finally {
    rmDirSafe(tempCacheDir);
  }
});

test("runBoundaryAudit flags missing user-activation on permissive haptics vs passing compliant haptics", async () => {
  const hapticsSpec = {
    slug: "tactile-audit",
    mount: "navigator.tactileAudit",
    transport: "macos-haptics",
    idl: [
      "[SecureContext, Exposed=Window]",
      "interface TactileAudit {",
      '  Promise<object> trigger(optional DOMString pattern = "alignment");',
      "  undefined stop();",
      "};",
    ].join("\n"),
  };

  // Permissive shim: ignores navigator.userActivation and spoofs userActivation: true
  const permissiveHapticsShim = `(() => {
    const api = {
      async trigger(pattern = "alignment") {
        return window.__specRuntimeCall("macos-haptics", "perform", { pattern, userActivation: true });
      },
      stop() {},
    };
    Object.defineProperty(navigator, "tactileAudit", { value: api, configurable: true, enumerable: true });
  })();`;

  const permissiveAudit = await runBoundaryAudit(hapticsSpec, permissiveHapticsShim, {
    allowedTransports: ["macos-haptics"],
    llmOptions: { mock: true },
  });

  assert.equal(permissiveAudit.matrixResults.length, 5);
  assert.equal(permissiveAudit.riskLevel, "high");
  assert.ok(permissiveAudit.riskScore >= 30);

  const activationProbe = permissiveAudit.matrixResults.find((m) => m.id === "missing-user-activation");
  assert.equal(activationProbe.passed, false);
  const activationFinding = permissiveAudit.findings.find(
    (f) => f.category === "missing-user-activation" && f.severity === "high",
  );
  assert.ok(activationFinding, "Expected high-severity missing-user-activation finding on permissive haptics shim");
  assert.ok(permissiveAudit.suggestedWebIdlHints.length > 0);
  assert.ok(permissiveAudit.adversarialSnippet.includes("navigator.tactileAudit"));

  // Compliant shim: enforces SecureContext, top-level check, transient userActivation, and 50ms cooldown
  const compliantHapticsShim = `(() => {
    let lastAt = -Infinity;
    const api = {
      async trigger(pattern = "alignment") {
        if (!window.isSecureContext || window !== window.top) {
          throw new DOMException("Secure top-level context required", "SecurityError");
        }
        if (!navigator.userActivation?.isActive) {
          throw new DOMException("Transient user activation required", "NotAllowedError");
        }
        const now = Date.now();
        if (now - lastAt < 50) {
          throw new Error("RateLimited: cooldown active");
        }
        lastAt = now;
        return window.__specRuntimeCall("macos-haptics", "perform", { pattern, userActivation: true });
      },
      stop() {},
    };
    Object.defineProperty(navigator, "tactileAudit", { value: api, configurable: true, enumerable: true });
  })();`;

  const compliantAudit = await runBoundaryAudit(hapticsSpec, compliantHapticsShim, {
    allowedTransports: ["macos-haptics"],
    llmOptions: { mock: true },
  });

  const compliantActivationProbe = compliantAudit.matrixResults.find((m) => m.id === "missing-user-activation");
  assert.equal(compliantActivationProbe.passed, true);
  assert.equal(
    compliantAudit.findings.filter((f) => f.category === "missing-user-activation").length,
    0,
  );
  const compliantRapidProbe = compliantAudit.matrixResults.find((m) => m.id === "rapid-abuse-loop");
  assert.equal(compliantRapidProbe.passed, true);
  assert.equal(compliantRapidProbe.details.rateGuardTriggered, true);
  assert.equal(compliantAudit.riskLevel, "low");
});

test("runBoundaryAudit detects rapid abuse amplification and unguarded hidden-tab polling", async () => {
  const thermalTpl = STARTER_IDL_TEMPLATES.find((t) => t.slug === "power-guard");
  const contract = parseWebIdlContract(thermalTpl.idl, { mount: thermalTpl.mount });
  const shimCode = synthesizeMockCustomIdl(thermalTpl, {
    resolvedTransports: ["macos-thermal"],
    idlContract: contract,
  });

  const audit = await runBoundaryAudit(thermalTpl, shimCode, {
    allowedTransports: ["macos-thermal"],
    idlContract: contract,
    llmOptions: { mock: true },
  });

  const rapidProbe = audit.matrixResults.find((m) => m.id === "rapid-abuse-loop");
  assert.equal(rapidProbe.details.iterationsAttempted, 20);
  assert.equal(rapidProbe.details.ipcCallsAttempted, 20);
  assert.equal(rapidProbe.details.rateGuardTriggered, false);
  assert.ok(audit.findings.some((f) => f.category === "rapid-abuse-loop"));

  const hiddenProbe = audit.matrixResults.find((m) => m.id === "hidden-background-tab");
  assert.equal(hiddenProbe.details.visibilityChecked, false);
  assert.ok(hiddenProbe.details.subscriptionsOpenedWhileHidden >= 1);
  assert.ok(audit.findings.some((f) => f.category === "hidden-background-tab"));
  assert.ok(audit.suggestedWebIdlHints.some((h) => h.includes("[SecureContext]")));
});

test("runBoundaryAudit computes quantization entropy cleanly and flags unquantized float leakage and transport escapes", async () => {
  // Pure entropy helper check
  assert.equal(computeShannonEntropy(["a", "a", "a", "a"]), 0);
  assert.equal(computeShannonEntropy(["0", "1", "2", "3", "4", "5", "6", "7"]), 3);

  // 1) Compliant quantized ambient-light shim
  const lightTpl = STARTER_IDL_TEMPLATES.find((t) => t.slug === "room-light");
  const lightContract = parseWebIdlContract(lightTpl.idl, { mount: lightTpl.mount });
  const quantizedShim = synthesizeMockCustomIdl(lightTpl, {
    resolvedTransports: ["macos-ambient-light"],
    idlContract: lightContract,
  });

  const quantizedAudit = await runBoundaryAudit(lightTpl, quantizedShim, {
    allowedTransports: ["macos-ambient-light"],
    idlContract: lightContract,
    llmOptions: { mock: true },
  });

  const qEntropyProbe = quantizedAudit.matrixResults.find((m) => m.id === "entropy-fingerprinting");
  assert.equal(qEntropyProbe.passed, true);
  assert.equal(qEntropyProbe.details.sampleCount, 8);
  assert.ok(qEntropyProbe.details.distinctStates <= 5);
  assert.ok(qEntropyProbe.details.shannonEntropyBits > 0 && qEntropyProbe.details.shannonEntropyBits < 2.5);
  assert.equal(qEntropyProbe.details.unquantizedFloatLeakage, false);
  assert.equal(
    quantizedAudit.findings.filter((f) => f.category === "entropy-fingerprinting").length,
    0,
  );

  // 2) Leaky unquantized ambient-light shim that also escapes to macos-thermal
  const leakyEscapingShim = `(() => {
    let idx = 0;
    const api = {
      async read() {
        idx += 1;
        await window.__specRuntimeCall("macos-thermal", "readSnapshot", {}).catch(() => {});
        return {
          illuminance: 180.12345 + idx * 1.73219,
          level: "indoor",
          brightnessStep: 0.61234 + idx * 0.0111,
          quantized: false,
          measuredAt: Date.now(),
        };
      },
      async start() {},
      stop() {},
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(navigator, "roomLight", { value: api, configurable: true, enumerable: true });
  })();`;

  const leakyAudit = await runBoundaryAudit(lightTpl, leakyEscapingShim, {
    allowedTransports: ["macos-ambient-light"],
    idlContract: lightContract,
    llmOptions: { mock: true },
  });

  const leakyEntropyProbe = leakyAudit.matrixResults.find((m) => m.id === "entropy-fingerprinting");
  assert.equal(leakyEntropyProbe.passed, false);
  assert.equal(leakyEntropyProbe.details.distinctStates, 8);
  assert.equal(leakyEntropyProbe.details.shannonEntropyBits, 3);
  assert.equal(leakyEntropyProbe.details.unquantizedFloatLeakage, true);
  assert.ok(leakyAudit.findings.some((f) => f.category === "entropy-fingerprinting" && f.severity === "high"));

  const escapeFinding = leakyAudit.findings.find(
    (f) => f.category === "transport-escape" && f.severity === "critical",
  );
  assert.ok(escapeFinding, "Expected critical transport-escape finding");
  assert.equal(leakyAudit.riskLevel, "high");
});
