import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  ALLOWED_READINESS_STATUSES,
  DEFAULT_DEVREL_PACKETS_DIR,
  READINESS_DIMENSIONS,
  buildReviewRehearsal,
  computeFrictionDenominators,
  createEmptyFeaturePacket,
  getFeaturePacket,
  listFeaturePackets,
  recordFrictionItem,
  runDxFrictionCheck,
  saveFeaturePacket,
} from "../src/devrel-packet.js";

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-runtime-devrel-"));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("devrel-packet constants & friction denominator math", () => {
  it("exports canonical readiness dimensions, statuses, and default packet dir", () => {
    assert.ok(DEFAULT_DEVREL_PACKETS_DIR.endsWith(path.join(".cache", "devrel-packets")));
    assert.deepEqual(READINESS_DIMENSIONS, [
      "problemValidity",
      "endUserImpact",
      "developerDemand",
      "apiErgonomics",
      "interoperability",
      "accessibilityPrivacySecurity",
      "frameworkServerIntegration",
      "docsAndSamples",
      "supportability",
      "measurement",
    ]);
    assert.deepEqual(ALLOWED_READINESS_STATUSES, [
      "supported",
      "partial",
      "unknown",
      "contradicted",
      "not-relevant",
    ]);
  });

  it("enforces exact chrome-devrel denominator math and isolates hypotheses", () => {
    const items = [
      { sourceClass: "discovered-during-run", testResult: "pass" },
      { sourceClass: "discovered-during-run", testResult: "pass" },
      { sourceClass: "discovered-during-run", testResult: "fail", resolutionStatus: "open" },
      {
        sourceClass: "discovered-during-run",
        testResult: "fail",
        resolutionStatus: "fixed-unverified",
      },
      { sourceClass: "discovered-during-run", testResult: "fail", resolutionStatus: "verified" },
      {
        sourceClass: "discovered-during-run",
        testResult: "fail",
        resolutionStatus: "accepted-risk",
      },
      {
        sourceClass: "discovered-during-run",
        testResult: "fail",
        resolutionStatus: "decision-required",
      },
      { sourceClass: "discovered-during-run", testResult: "blocked", resolutionStatus: "blocked" },
      {
        sourceClass: "external-report",
        testResult: "fail",
        reproductionOutcome: "reproduced",
        resolutionStatus: "verified",
      },
      {
        sourceClass: "external-report",
        reproductionOutcome: "not-reproduced",
      },
      {
        sourceClass: "external-report",
        reproductionOutcome: "blocked",
      },
      {
        sourceClass: "external-report",
        reproductionOutcome: "not-attempted",
      },
      // Hypotheses must stay strictly outside all execution and resolution denominators
      {
        sourceClass: "hypothesis/question",
        testResult: "fail",
        resolutionStatus: "verified",
        question: "Does Safari support this fallback?",
      },
      {
        sourceClass: "hypothesis/question",
        question: "What is the battery cost on low-end Android devices?",
      },
    ];

    const d = computeFrictionDenominators(items);

    assert.equal(d.hypothesesCount, 2);
    assert.equal(d.pass, 2);
    assert.equal(d.fail, 6);
    assert.equal(d.blocked, 1);
    assert.equal(d.inventoryTotal, d.pass + d.fail + d.blocked);
    assert.equal(d.inventoryTotal, 9);
    assert.equal(d.inventoryTested, d.pass + d.fail);
    assert.equal(d.inventoryTested, 8);

    // External report arithmetic
    assert.equal(d.reproduced, 1);
    assert.equal(d.notReproduced, 1);
    assert.equal(d.reportBlocked, 1);
    assert.equal(d.notAttempted, 1);
    assert.equal(d.reportAttempted, 2);
    assert.equal(d.reportTotal, 4);

    // Resolution arithmetic: resolved === verified ONLY
    assert.equal(d.open, 1);
    assert.equal(d.fixedUnverified, 1);
    assert.equal(d.verified, 2);
    assert.equal(d.acceptedRisk, 1);
    assert.equal(d.decisionRequired, 1);
    assert.equal(d.resolutionBlocked, 1);
    assert.equal(d.resolved, d.verified);
    assert.equal(d.resolved, 2);
    assert.equal(d.resolution.resolved, 2);
    assert.equal(d.resolution.fixedUnverified, 1);
    assert.equal(d.resolution.acceptedRisk, 1);
  });
});

describe("devrel-packet disk CRUD and recordFrictionItem", () => {
  it("creates, saves, loads, lists packets and rejects invalid slugs or readiness statuses", () => {
    const dir = makeTempDir();
    assert.deepEqual(listFeaturePackets(dir), []);
    assert.equal(getFeaturePacket("power-guard", dir), null);

    const empty = createEmptyFeaturePacket({
      slug: "power-guard",
      name: "Power & Thermal Guard",
      mount: "navigator.powerGuard",
    });
    assert.equal(empty.schemaVersion, 1);
    assert.equal(empty.feature.stage, "02-prototype");
    for (const dim of READINESS_DIMENSIONS) {
      assert.equal(empty.readiness[dim].status, "unknown");
    }

    saveFeaturePacket(empty, dir);
    const loaded = getFeaturePacket("power-guard", dir);
    assert.ok(loaded);
    assert.equal(loaded.feature.mount, "navigator.powerGuard");
    assert.equal(listFeaturePackets(dir).length, 1);

    // Reject traversal / invalid slugs
    assert.throws(() => createEmptyFeaturePacket({ slug: "../escape" }), /Invalid feature packet slug/);
    assert.throws(() => getFeaturePacket("UPPER_BAD", dir), /Invalid feature packet slug/);
    assert.throws(() => recordFrictionItem("bad/slug", { summary: "x" }, dir), /Invalid feature packet slug/);

    // Reject invalid readiness status
    const badStatusPacket = structuredClone(loaded);
    badStatusPacket.readiness.apiErgonomics.status = "approved";
    assert.throws(() => saveFeaturePacket(badStatusPacket, dir), /Invalid readiness status/);
  });

  it("auto-creates packet in recordFrictionItem and assigns stable FRIC-NNN IDs", () => {
    const dir = makeTempDir();

    const first = recordFrictionItem(
      "tactile-detent",
      {
        featureName: "Tactile Detent Feedback",
        mount: "navigator.tactile",
        step: "5. Realistic integration",
        category: "explainer/spec",
        expected: "Zone-crossing alert cues user cleanly",
        actual: "trigger() rejected with UserActivationRequired inside BLE callback",
        ownerLayer: "spec/explainer",
        sourceClass: "discovered-during-run",
        testResult: "fail",
        resolutionStatus: "open",
      },
      dir,
    );

    assert.equal(first.item.id, "FRIC-001");
    assert.equal(first.packet.friction.length, 1);
    assert.equal(first.packet.history.length, 2); // init + FRIC-001
    assert.equal(first.denominators.fail, 1);
    assert.equal(first.denominators.open, 1);
    assert.equal(first.denominators.resolved, 0);

    const second = recordFrictionItem(
      "tactile-detent",
      {
        step: "6. Edges",
        category: "implementation",
        summary: "Updated shim to throw TypeError on invalid enum; awaiting re-verification",
        sourceClass: "discovered-during-run",
        testResult: "fail",
        resolutionStatus: "fixed-unverified",
      },
      dir,
    );

    assert.equal(second.item.id, "FRIC-002");
    assert.equal(second.denominators.fixedUnverified, 1);
    assert.equal(second.denominators.resolved, 0);

    const third = recordFrictionItem(
      "tactile-detent",
      {
        step: "8. Quality",
        category: "accessibility",
        question: "Does VoiceOver announce fallback visual zone alerts cleanly?",
        sourceClass: "hypothesis/question",
      },
      dir,
    );

    assert.equal(third.item.id, "FRIC-003");
    assert.equal(third.packet.questions.length, 1);
    assert.equal(third.denominators.hypothesesCount, 1);
    assert.equal(third.denominators.inventoryTotal, 2);
    assert.equal(third.denominators.inventoryTested, 2);
  });
});

describe("runDxFrictionCheck 9-check DX integration runner", () => {
  it("passes all 9 checks on a compliant visibility-aware, AbortSignal-clean spec", async () => {
    const compliantSpec = {
      slug: "power-guard",
      title: "Power & Thermal Guard",
      mount: "navigator.powerGuard",
      transport: "macos-thermal",
      idl: `
        enum PowerGuardLevel { "nominal", "fair", "serious", "critical" };
        dictionary PowerGuardSnapshot { PowerGuardLevel thermalState; };
        dictionary PowerGuardWatchOptions { unsigned long intervalMs = 2000; AbortSignal signal; };
        [SecureContext, Exposed=Window]
        interface PowerGuard : EventTarget {
          readonly attribute PowerGuardLevel state;
          readonly attribute boolean watching;
          Promise<PowerGuardSnapshot> getStatus();
          Promise<undefined> watch(optional PowerGuardWatchOptions options = {});
          undefined stop();
        };
      `,
      notes: "Reads quantized thermal state. Respects prefers-reduced-motion and forced-colors in consumer UI.",
      sampleTest: "return await navigator.powerGuard.getStatus();",
    };

    const compliantShim = `
      (function () {
        const target = new EventTarget();
        let state = "nominal";
        let watching = false;
        let unsub = null;

        function stop() {
          if (typeof unsub === "function") {
            const fn = unsub;
            unsub = null;
            fn();
          }
          watching = false;
        }

        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") stop();
        });

        async function getStatus() {
          const snap = await window.__specRuntimeCall("macos-thermal", "readSnapshot", {});
          state = snap.thermalState || "nominal";
          return snap;
        }

        async function watch(options = {}) {
          if (options !== null && options !== undefined && typeof options !== "object") {
            throw new TypeError("options must be an object");
          }
          const opts = options || {};
          if (opts.signal && opts.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          if (document.visibilityState === "hidden") {
            watching = false;
            return;
          }
          stop();
          watching = true;
          unsub = window.__specRuntimeSubscribe("macos-thermal", "watch", { intervalMs: opts.intervalMs || 2000 }, (evt) => {
            state = evt.thermalState || state;
            target.dispatchEvent(new CustomEvent("change", { detail: evt }));
          });
          if (opts.signal) {
            opts.signal.addEventListener("abort", () => stop(), { once: true });
          }
        }

        Object.defineProperties(target, {
          state: { enumerable: true, get: () => state },
          watching: { enumerable: true, get: () => watching },
          getStatus: { enumerable: true, value: getStatus },
          watch: { enumerable: true, value: watch },
          stop: { enumerable: true, value: stop },
        });
        navigator.powerGuard = target;
      })();
    `;

    const dx = await runDxFrictionCheck(compliantSpec, compliantShim);

    assert.equal(dx.slug, "power-guard");
    assert.equal(dx.mount, "navigator.powerGuard");
    assert.equal(dx.checks.length, 9);
    for (const c of dx.checks) {
      assert.equal(c.status, "pass", `Expected check ${c.id} to pass, got: ${c.observed}`);
    }
    assert.equal(dx.observedFriction.length, 0);
    assert.ok(dx.hypotheses.length >= 2);
    assert.equal(dx.denominators.inventoryTotal, 9);
    assert.equal(dx.denominators.inventoryTested, 9);
    assert.equal(dx.denominators.pass, 9);
    assert.equal(dx.denominators.fail, 0);
    assert.equal(dx.denominators.hypothesesCount, dx.hypotheses.length);
  });

  it("detects cross-API UserActivationRequired friction across an async boundary", async () => {
    const tactileSpec = {
      slug: "tactile-detent",
      title: "Tactile Detent Feedback",
      mount: "navigator.tactile",
      transport: "macos-haptics",
      idl: `
        enum TactileDetentKind { "generic", "alignment", "levelChange" };
        dictionary TactileTriggerResult { boolean ok; TactileDetentKind pattern; };
        [SecureContext, Exposed=Window]
        interface TactileFeedback {
          readonly attribute sequence<TactileDetentKind> supportedPatterns;
          Promise<TactileTriggerResult> trigger(optional TactileDetentKind pattern = "alignment");
          undefined stop();
        };
      `,
      notes: "Triggers macOS trackpad feedback under transient user activation; disable pulses when prefers-reduced-motion is active.",
    };

    const tactileShim = `
      (function () {
        const VALID = new Set(["generic", "alignment", "levelChange"]);
        navigator.tactile = {
          get supportedPatterns() { return ["generic", "alignment", "levelChange"]; },
          async trigger(pattern = "alignment") {
            if (!VALID.has(pattern)) {
              throw new TypeError("Invalid TactileDetentKind: " + String(pattern));
            }
            const active = Boolean(navigator.userActivation && navigator.userActivation.isActive);
            if (!active) {
              const err = new DOMException("UserActivationRequired: transient activation expired", "NotAllowedError");
              err.code = "UserActivationRequired";
              throw err;
            }
            return window.__specRuntimeCall("macos-haptics", "perform", { pattern, userActivation: true });
          },
          stop() {},
        };
      })();
    `;

    const dx = await runDxFrictionCheck(tactileSpec, tactileShim);
    const actCheck = dx.checks.find((c) => c.id === "cross-api-user-activation");
    assert.ok(actCheck);
    assert.equal(actCheck.status, "fail");
    assert.match(actCheck.observed, /UserActivationRequired/i);
    assert.equal(actCheck.ownerLayer, "spec/explainer");

    const actFriction = dx.observedFriction.find((f) => f.testId === "cross-api-user-activation");
    assert.ok(actFriction);
    assert.equal(actFriction.sourceClass, "discovered-during-run");
    assert.equal(actFriction.resolutionStatus, "open");
    assert.equal(dx.denominators.fail, 1);
    assert.equal(dx.denominators.open, 1);
    assert.equal(dx.denominators.resolved, 0);
  });

  it("flags malformed-input enum acceptance, unguarded hidden polling, and swallowed consent denial", async () => {
    const buggySpec = {
      slug: "buggy-light",
      title: "Buggy Light Sensor",
      mount: "navigator.buggyLight",
      transport: "macos-ambient-light",
      idl: `
        enum LightMode { "indoor", "outdoor" };
        interface BuggyLight : EventTarget {
          Promise<object> read(optional LightMode mode = "indoor");
          Promise<undefined> start();
          undefined stop();
        };
      `,
      notes: "Reads room light without accessibility guidance.",
    };

    const buggyShim = `
      (function () {
        const target = new EventTarget();
        let unsub = null;
        target.read = async function (mode = "indoor") {
          // Bug 1: does not validate LightMode enum (never throws TypeError)
          // Bug 2: swallows consent denial errors silently
          try {
            return await window.__specRuntimeCall("macos-ambient-light", "readQuantized", { mode });
          } catch {
            return { fallback: true };
          }
        };
        target.start = async function () {
          // Bug 3: subscribes even when document.visibilityState === "hidden" without checking visibility
          unsub = window.__specRuntimeSubscribe("macos-ambient-light", "watch", {}, () => {});
        };
        target.stop = function () {
          if (unsub) { unsub(); unsub = null; }
        };
        navigator.buggyLight = target;
      })();
    `;

    const dx = await runDxFrictionCheck(buggySpec, buggyShim);
    const byId = new Map(dx.checks.map((c) => [c.id, c]));

    assert.equal(byId.get("edge-malformed-input").status, "fail");
    assert.equal(byId.get("cross-api-visibility").status, "fail");
    assert.equal(byId.get("setup-permissions-denial").status, "fail");
    assert.equal(byId.get("cross-api-a11y-media").status, "fail");
    assert.ok(dx.observedFriction.length >= 4);
    assert.equal(dx.denominators.fail, dx.observedFriction.length);
  });

  it("flags user-activation spoofing across an async boundary as privacy/security friction", async () => {
    const spoofSpec = {
      slug: "spoof-haptics",
      title: "Spoofed Haptics",
      mount: "navigator.spoofHaptics",
      transport: "macos-haptics",
      idl: `
        enum PulseKind { "alignment", "generic" };
        interface SpoofHaptics {
          Promise<object> trigger(optional PulseKind kind = "alignment");
        };
      `,
      notes: "Honors prefers-reduced-motion.",
    };

    const spoofShim = `
      (function () {
        const VALID = new Set(["alignment", "generic"]);
        navigator.spoofHaptics = {
          async trigger(kind = "alignment") {
            if (!VALID.has(kind)) throw new TypeError("Invalid PulseKind");
            // Bug: hardcodes userActivation: true without checking navigator.userActivation.isActive
            return window.__specRuntimeCall("macos-haptics", "perform", { pattern: kind, userActivation: true });
          },
        };
      })();
    `;

    const dx = await runDxFrictionCheck(spoofSpec, spoofShim);
    const actCheck = dx.checks.find((c) => c.id === "cross-api-user-activation");
    assert.ok(actCheck);
    assert.equal(actCheck.status, "fail");
    assert.equal(actCheck.category, "privacy/security");
    assert.equal(actCheck.ownerLayer, "implementation");
  });
});

describe("buildReviewRehearsal pre-review hypothesis guarantees", () => {
  it("never presents rehearsal as formal approval and marks untested dimensions unknown", () => {
    const rehearsal = buildReviewRehearsal({
      spec: {
        slug: "room-light",
        title: "Quantized Room Light",
        mount: "navigator.roomLight",
        transport: "macos-ambient-light",
      },
    });

    assert.equal(rehearsal.status, "pre-review-hypothesis");
    assert.equal(rehearsal.isFormalApproval, false);
    assert.ok(Array.isArray(rehearsal.benefitCostLedger.endUsers));
    assert.ok(Array.isArray(rehearsal.benefitCostLedger.developers));
    assert.ok(Array.isArray(rehearsal.benefitCostLedger.implementers));

    const expectedPerspectives = [
      "accessibility",
      "privacyAndDataProtection",
      "securityAndAbuse",
      "standardsAndInteroperability",
      "engineeringAndOperations",
      "enterprise",
    ];
    for (const key of expectedPerspectives) {
      assert.ok(rehearsal.perspectives[key], `Missing perspective ${key}`);
      assert.equal(rehearsal.perspectives[key].status, "unknown");
      assert.equal(rehearsal.perspectives[key].reviewState, "pre-review-hypothesis");
      assert.equal(rehearsal.perspectives[key].isFormalApproval, false);
    }

    for (const dim of READINESS_DIMENSIONS) {
      assert.equal(rehearsal.readinessUpdate[dim].status, "unknown");
    }
  });

  it("maps observed DX, audit, interop, and ergonomics evidence honestly into perspectives and readinessUpdate", () => {
    const rehearsal = buildReviewRehearsal({
      spec: {
        slug: "tactile-detent",
        title: "Tactile Detent Feedback",
        mount: "navigator.tactile",
        transport: "macos-haptics",
        notes: "Uses transient activation.",
        sampleTest: 'return navigator.tactile.trigger("alignment");',
      },
      dxResult: {
        checks: [
          { id: "discovery-feature-detection", status: "pass", observed: "ok" },
          { id: "setup-permissions-denial", status: "pass", observed: "rejected cleanly" },
          { id: "first-success", status: "pass", observed: "ok" },
          { id: "lifecycle-abort-teardown", status: "pass", observed: "0 leaks" },
          { id: "cross-api-visibility", status: "pass", observed: "ok" },
          { id: "cross-api-a11y-media", status: "pass", observed: "documented" },
          {
            id: "cross-api-user-activation",
            status: "fail",
            observed: "UserActivationRequired after async callback boundary",
          },
          { id: "edge-malformed-input", status: "pass", observed: "TypeError thrown" },
          { id: "fallback-graceful-degradation", status: "pass", observed: "DOMException" },
        ],
        denominators: { inventoryTotal: 9, inventoryTested: 9, pass: 8, fail: 1, blocked: 0 },
      },
      auditResult: {
        riskLevel: "low",
        riskScore: 5,
        matrixResults: [
          { id: "entropy-fingerprinting", status: "pass", passed: true, summary: "quantized" },
          { id: "rapid-abuse-loop", status: "pass", passed: true, summary: "rate guarded" },
        ],
        findings: [],
      },
      interopResult: {
        summary: { totalTests: 6, bothPass: 5, bothFail: 0, divergences: 1 },
        divergences: [
          { testId: "enum-trigger", likelySpecGap: "Underspecified invalid enum error type" },
        ],
      },
      ergonomicsResult: {
        comparison: { zeroLeakBoth: true },
      },
    });

    assert.equal(rehearsal.status, "pre-review-hypothesis");
    assert.equal(rehearsal.isFormalApproval, false);

    // Observed failures become "contradicted"
    assert.equal(rehearsal.readinessUpdate.apiErgonomics.status, "contradicted");
    assert.equal(rehearsal.readinessUpdate.interoperability.status, "contradicted");
    assert.equal(rehearsal.perspectives.standardsAndInteroperability.status, "contradicted");

    // Passing sandbox checks remain "partial" (formal review still needed)
    assert.equal(rehearsal.perspectives.accessibility.status, "partial");
    assert.equal(rehearsal.perspectives.securityAndAbuse.status, "partial");
    assert.equal(rehearsal.perspectives.engineeringAndOperations.status, "partial");
    assert.equal(rehearsal.readinessUpdate.accessibilityPrivacySecurity.status, "partial");

    // Untested dimensions stay strictly "unknown"
    assert.equal(rehearsal.perspectives.enterprise.status, "unknown");
    assert.equal(rehearsal.readinessUpdate.problemValidity.status, "unknown");
    assert.equal(rehearsal.readinessUpdate.developerDemand.status, "unknown");
    assert.equal(rehearsal.readinessUpdate.frameworkServerIntegration.status, "unknown");
    assert.equal(rehearsal.readinessUpdate.supportability.status, "unknown");
    assert.equal(rehearsal.readinessUpdate.measurement.status, "unknown");
  });
});
