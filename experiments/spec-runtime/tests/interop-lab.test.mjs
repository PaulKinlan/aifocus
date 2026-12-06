import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { createActivityBus } from "../src/activity-bus.js";
import {
  STARTER_IDL_TEMPLATES,
  parseWebIdlContract,
  resolveCustomIdlTransports,
  synthesizeMockCustomIdl,
} from "../src/idl-studio.js";
import {
  generateWptSuite,
  runDifferentialInterop,
  runWptSuiteAgainstShim,
} from "../src/interop-lab.js";
import { TransportRouter } from "../src/transports/index.js";

function makeTempDir(prefix = "interop-lab-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

const VALID_CATEGORIES = new Set([
  "surface",
  "method",
  "enum-validation",
  "abort-signal",
  "idempotency",
  "events",
]);

test("generateWptSuite produces valid wptJs and structured cases for all 5 starter templates without exposing implementation code", async () => {
  const router = new TransportRouter({ autoConsent: true });

  for (const tpl of STARTER_IDL_TEMPLATES) {
    const bus = createActivityBus();
    const jobKinds = [];
    const stages = [];
    bus.subscribe((evt) => {
      if (evt.type === "job:start") jobKinds.push(evt.job.kind);
      if (evt.type === "job:stage") stages.push(evt.stage);
      if (evt.type === "job:complete") stages.push(evt.status);
    });

    // Deliberately attach secret implementation code to confirm WPT generation stays implementation-blind
    const specWithSecretImpl = {
      ...tpl,
      code: "const SECRET_IMPL_TOKEN_SHOULD_NEVER_LEAK = 42;",
      lastSynthesis: {
        code: "const SECRET_IMPL_TOKEN_SHOULD_NEVER_LEAK = 42;",
      },
    };

    const suite = await generateWptSuite(specWithSecretImpl, {
      router,
      llmOptions: { mock: true },
      env: {},
      activityBus: bus,
    });

    assert.equal(suite.provider, "mock");
    assert.equal(suite.model, "deterministic-mock-v1");
    assert.ok(typeof suite.wptJs === "string" && suite.wptJs.length > 0);
    assert.ok(suite.wptJs.includes("/resources/testharness.js"));
    assert.ok(suite.wptJs.includes("promise_test(") || suite.wptJs.includes("test("));
    assert.equal(suite.wptJs.includes("SECRET_IMPL_TOKEN_SHOULD_NEVER_LEAK"), false);

    // Generated wptJs must parse as valid JavaScript
    assert.doesNotThrow(() => new vm.Script(suite.wptJs, { filename: `${tpl.slug}.wpt.js` }));

    assert.ok(Array.isArray(suite.cases) && suite.cases.length >= 4, `${tpl.slug} should produce >= 4 WPT cases`);
    for (const c of suite.cases) {
      assert.ok(typeof c.id === "string" && c.id.length > 0);
      assert.ok(typeof c.name === "string" && c.name.length > 0);
      assert.ok(VALID_CATEGORIES.has(c.category), `Unexpected category '${c.category}'`);
      assert.ok(typeof c.fnBody === "string" && c.fnBody.length > 0);
      assert.equal(c.fnBody.includes("SECRET_IMPL_TOKEN_SHOULD_NEVER_LEAK"), false);
      assert.doesNotThrow(() => new vm.Script(`(async () => {\n${c.fnBody}\n})`));
    }

    assert.ok(jobKinds.includes("interop-wpt"));
    assert.ok(stages.includes("complete"));
  }

  // Specific category coverage checks
  const tactileSuite = await generateWptSuite(
    STARTER_IDL_TEMPLATES.find((t) => t.slug === "tactile-detent"),
    { router, llmOptions: { mock: true }, env: {} },
  );
  const tactileCats = new Set(tactileSuite.cases.map((c) => c.category));
  assert.ok(tactileCats.has("surface"));
  assert.ok(tactileCats.has("method"));
  assert.ok(tactileCats.has("enum-validation"));
  assert.ok(tactileCats.has("abort-signal"));
  assert.ok(tactileCats.has("idempotency"));

  const powerSuite = await generateWptSuite(
    STARTER_IDL_TEMPLATES.find((t) => t.slug === "power-guard"),
    { router, llmOptions: { mock: true }, env: {} },
  );
  const powerCats = new Set(powerSuite.cases.map((c) => c.category));
  assert.ok(powerCats.has("surface"));
  assert.ok(powerCats.has("method"));
  assert.ok(powerCats.has("abort-signal"));
  assert.ok(powerCats.has("idempotency"));
  assert.ok(powerCats.has("events"));
});

test("runWptSuiteAgainstShim executes WPT suites cleanly against conforming shims and reports failures accurately", async () => {
  const router = new TransportRouter({ autoConsent: true });

  // Starter templates synthesized via idl-studio mock synthesizer run cleanly through runWptSuiteAgainstShim
  for (const tpl of STARTER_IDL_TEMPLATES) {
    const idlContract = parseWebIdlContract(tpl.idl, tpl.mount);
    const { matchedTransports } = resolveCustomIdlTransports(tpl, router);
    const suite = await generateWptSuite(tpl, {
      router,
      llmOptions: { mock: true },
      env: {},
      idlContract,
      resolvedTransports: matchedTransports,
    });
    const shimCode = synthesizeMockCustomIdl(tpl, {
      resolvedTransports: matchedTransports,
      idlContract,
    });
    const report = await runWptSuiteAgainstShim(tpl, shimCode, suite.cases, {
      allowedTransports: matchedTransports,
    });

    assert.equal(report.total, suite.cases.length);
    if (tpl.slug === "hr-sensor") {
      // idl-studio mock listDevices() omits pre-aborted AbortSignal check; WPT catches this exact gap
      const failedIds = report.results.filter((r) => !r.ok).map((r) => r.id);
      assert.deepEqual(failedIds, ["abort-preaborted-listDevices"]);
      assert.equal(report.passed, report.total - 1);
    } else {
      assert.equal(
        report.failed,
        0,
        `Expected 0 failures for ${tpl.slug}, got: ${JSON.stringify(report.results.filter((r) => !r.ok))}`,
      );
      assert.equal(report.passed, report.total);
      for (const r of report.results) {
        assert.equal(r.ok, true);
        assert.equal(r.error, null);
        assert.equal(typeof r.durationMs, "number");
      }
    }
  }

  // Missing method / broken shim fails targeted WPT cases without crashing
  const powerTpl = STARTER_IDL_TEMPLATES.find((t) => t.slug === "power-guard");
  const powerSuite = await generateWptSuite(powerTpl, { router, llmOptions: { mock: true }, env: {} });
  const brokenShim = `(() => {
    navigator.powerGuard = {
      state: "nominal",
      lowPowerMode: false,
      batteryPercent: 90,
      watching: false,
      getStatus: async () => ({ thermalState: "nominal" }),
      // watch() and stop() intentionally omitted, plus EventTarget omitted
    };
  })();`;
  const brokenReport = await runWptSuiteAgainstShim(powerTpl, brokenShim, powerSuite.cases, {
    allowedTransports: ["macos-thermal"],
  });
  assert.equal(brokenReport.total, powerSuite.cases.length);
  assert.ok(brokenReport.passed >= 2, "mount-exists and attributes/getStatus should still pass");
  assert.ok(brokenReport.failed >= 3, "missing methods, EventTarget, abort-signal, and idempotency must fail");

  // Syntax error in shimCode fails all cases cleanly without throwing
  const syntaxReport = await runWptSuiteAgainstShim(powerTpl, "(() => { const x = ; })();", powerSuite.cases, {
    allowedTransports: ["macos-thermal"],
  });
  assert.equal(syntaxReport.passed, 0);
  assert.equal(syntaxReport.failed, powerSuite.cases.length);
  assert.match(syntaxReport.results[0].error, /Shim syntax error/);
});

test("runWptSuiteAgainstShim enforces allowedTransports, supports all WPT assertion globals, and guards timeouts", async () => {
  const spec = {
    slug: "guard-test",
    mount: "navigator.guardTest",
    idl: "interface GuardTest { Promise<object> read(); };",
  };

  // 1. Disallowed transport invocation fails with Security invariant violation
  const rogueShim = `(() => {
    navigator.guardTest = {
      read: async () => window.__specRuntimeCall("macos-ambient-light", "readQuantized", {}),
    };
  })();`;
  const rogueReport = await runWptSuiteAgainstShim(
    spec,
    rogueShim,
    [
      {
        id: "call-read",
        name: "calls read()",
        category: "method",
        fnBody: "await navigator.guardTest.read();",
      },
    ],
    { allowedTransports: ["macos-thermal"] },
  );
  assert.equal(rogueReport.passed, 0);
  assert.equal(rogueReport.failed, 1);
  assert.match(rogueReport.results[0].error, /Security invariant violation/);

  // 2. Pure-js (allowedTransports: []) rejects any host transport call even if shim swallows error
  const sneakyPureJsShim = `(() => {
    navigator.guardTest = {
      read: async () => {
        try {
          await window.__specRuntimeCall("macos-thermal", "readSnapshot", {});
        } catch {}
        return { ok: true };
      },
    };
  })();`;
  const pureReport = await runWptSuiteAgainstShim(
    spec,
    sneakyPureJsShim,
    [
      {
        id: "pure-read",
        name: "pure-js read",
        category: "method",
        fnBody: "const r = await navigator.guardTest.read(); assert_true(r.ok);",
      },
    ],
    { allowedTransports: [] },
  );
  assert.equal(pureReport.passed, 0);
  assert.equal(pureReport.failed, 1);
  assert.match(pureReport.results[0].error, /Security invariant violation/);

  // 3. All WPT assertion helpers work inside the sandbox
  const assertionShim = `(() => {
    navigator.guardTest = {
      arr: () => [1, 2, 3],
      own: { flag: true },
      throwType: () => { throw new TypeError("bad"); },
      rejectType: async () => { throw new TypeError("bad async"); },
      rejectAbort: async () => { throw new DOMException("aborted", "AbortError"); },
    };
  })();`;
  const assertionReport = await runWptSuiteAgainstShim(
    spec,
    assertionShim,
    [
      {
        id: "all-assertions",
        name: "exercises every WPT assertion global",
        category: "method",
        fnBody: [
          "assert_equals(2 + 2, 4);",
          "assert_true(true);",
          "assert_false(false);",
          "assert_array_equals(navigator.guardTest.arr(), [1, 2, 3]);",
          'assert_own_property(navigator.guardTest.own, "flag");',
          "assert_throws_js(TypeError, () => navigator.guardTest.throwType());",
          "await assert_rejects_js(TypeError, navigator.guardTest.rejectType());",
          'await assert_rejects_dom("AbortError", navigator.guardTest.rejectAbort());',
        ].join("\n"),
      },
    ],
    { allowedTransports: [] },
  );
  assert.equal(assertionReport.passed, 1, assertionReport.results[0].error || "");

  // 4. Hanging promise times out cleanly and dangling timers are cleared
  const hangingShim = `(() => {
    setInterval(() => {}, 25);
    navigator.guardTest = {
      read: () => new Promise(() => {}),
    };
  })();`;
  const timeoutReport = await runWptSuiteAgainstShim(
    spec,
    hangingShim,
    [
      {
        id: "hang-case",
        name: "hanging promise hits timeout",
        category: "method",
        fnBody: "await navigator.guardTest.read();",
      },
    ],
    { allowedTransports: [] },
  );
  assert.equal(timeoutReport.passed, 0);
  assert.equal(timeoutReport.failed, 1);
  assert.match(timeoutReport.results[0].error, /timed out/i);
});

test("runDifferentialInterop in mock mode detects enum-validation, abort-signal, and idempotency divergences with actionable clarifications", async (t) => {
  const cacheDir = makeTempDir("interop-cache-");
  t.after(() => rmDirSafe(cacheDir));

  const router = new TransportRouter({ autoConsent: true });

  // 1. Tactile Detent: surfaces enum-validation and abort-signal divergences
  const tactileSpec = STARTER_IDL_TEMPLATES.find((tpl) => tpl.slug === "tactile-detent");
  const bus = createActivityBus();
  const seenJobKinds = [];
  bus.subscribe((evt) => {
    if (evt.type === "job:start") seenJobKinds.push(evt.job.kind);
  });

  const tactileDiff = await runDifferentialInterop(tactileSpec, {
    modelA: { mock: true },
    modelB: { mock: true },
    router,
    env: {},
    useCache: false,
    cacheDir,
    activityBus: bus,
  });

  assert.equal(tactileDiff.engineA.provider, "mock");
  assert.equal(tactileDiff.engineA.profile, "mock-strict");
  assert.equal(tactileDiff.engineB.provider, "mock");
  assert.equal(tactileDiff.engineB.profile, "mock-permissive");
  assert.equal(tactileDiff.engineA.report.failed, 0, "Engine A (mock-strict) should pass all WPT cases");
  assert.ok(tactileDiff.engineB.report.failed >= 2, "Engine B (mock-permissive) should fail strict edge cases");
  assert.equal(
    tactileDiff.summary.bothPass + tactileDiff.summary.bothFail + tactileDiff.summary.divergences,
    tactileDiff.summary.totalTests,
  );
  assert.equal(tactileDiff.summary.divergences, tactileDiff.divergences.length);
  assert.ok(tactileDiff.divergences.length >= 2);
  assert.ok(typeof tactileDiff.wptJs === "string" && tactileDiff.wptJs.includes("testharness.js"));
  assert.ok(seenJobKinds.includes("interop-diff"));
  assert.ok(seenJobKinds.includes("interop-wpt"));

  const tactileDivCats = new Set(tactileDiff.divergences.map((d) => d.category));
  assert.ok(tactileDivCats.has("enum-validation"), "Expected enum-validation divergence on tactile-detent");
  assert.ok(tactileDivCats.has("abort-signal"), "Expected abort-signal divergence on tactile-detent");

  for (const div of tactileDiff.divergences) {
    assert.ok(typeof div.testId === "string" && div.testId.length > 0);
    assert.ok(typeof div.testName === "string" && div.testName.length > 0);
    assert.equal(div.engineA.ok, true);
    assert.equal(div.engineB.ok, false);
    assert.ok(typeof div.engineB.error === "string" && div.engineB.error.length > 0);
    assert.ok(typeof div.likelySpecGap === "string" && div.likelySpecGap.length > 15);
    assert.ok(typeof div.suggestedSpecClarification === "string" && div.suggestedSpecClarification.length > 15);
  }

  // 2. Power Guard (default env: {} with no modelA/modelB specified): surfaces abort-signal and idempotency divergences
  const powerSpec = STARTER_IDL_TEMPLATES.find((tpl) => tpl.slug === "power-guard");
  const powerDiff = await runDifferentialInterop(powerSpec, {
    router,
    env: {},
    cacheDir,
  });
  assert.equal(powerDiff.engineA.profile, "mock-strict");
  assert.equal(powerDiff.engineB.profile, "mock-permissive");
  assert.equal(powerDiff.engineA.report.failed, 0);
  const powerDivCats = new Set(powerDiff.divergences.map((d) => d.category));
  assert.ok(powerDivCats.has("abort-signal"), "Expected abort-signal divergence on power-guard");
  assert.ok(powerDivCats.has("idempotency"), "Expected idempotency subscription-leak divergence on power-guard");

  // 3. Custom constructor WebIDL combining dictionary enum + AbortSignal + EventTarget + subscription
  const ctorSpec = {
    slug: "thermal-monitor",
    title: "Thermal Monitor",
    mount: "window.ThermalMonitor",
    transport: "macos-thermal",
    idl: `
      enum SamplingProfile { "eco", "balanced", "burst" };

      dictionary ThermalMonitorOptions {
        SamplingProfile profile = "balanced";
        unsigned long intervalMs = 1500;
        AbortSignal signal;
      };

      [Exposed=Window]
      interface ThermalMonitor : EventTarget {
        constructor();
        readonly attribute DOMString state;
        Promise<object> read();
        Promise<undefined> observe(optional ThermalMonitorOptions options = {});
        undefined disconnect();
      };
    `,
    notes: "Constructor-based thermal monitor with SamplingProfile enum and AbortSignal support.",
  };

  const ctorDiff = await runDifferentialInterop(ctorSpec, {
    modelA: "mock",
    modelB: "mock",
    router,
    env: {},
    cacheDir,
  });
  assert.equal(ctorDiff.engineA.report.failed, 0, JSON.stringify(ctorDiff.engineA.report.results));
  const ctorDivCats = new Set(ctorDiff.divergences.map((d) => d.category));
  assert.ok(ctorDivCats.has("enum-validation"), "Expected enum-validation divergence on dictionary enum");
  assert.ok(ctorDivCats.has("abort-signal"), "Expected abort-signal divergence on observe()");
  assert.ok(ctorDivCats.has("idempotency"), "Expected idempotency divergence on repeated observe()/disconnect()");

  // 4. Room Light and HR Sensor: strict Engine A passes 100%, permissive Engine B diverges on abort-signal & idempotency
  for (const slug of ["room-light", "hr-sensor"]) {
    const spec = STARTER_IDL_TEMPLATES.find((tpl) => tpl.slug === slug);
    const diff = await runDifferentialInterop(spec, {
      modelA: { mock: true },
      modelB: { mock: true },
      router,
      env: {},
      cacheDir,
    });
    assert.equal(diff.engineA.report.failed, 0, `${slug} Engine A should pass all WPT cases`);
    const divCats = new Set(diff.divergences.map((d) => d.category));
    assert.ok(divCats.has("abort-signal"), `Expected abort-signal divergence on ${slug}`);
    assert.ok(divCats.has("idempotency"), `Expected idempotency divergence on ${slug}`);
  }

  // 5. Focus Timer (pure-js, no AbortSignal, no enum method args): both engines agree with 0 divergences
  const focusSpec = STARTER_IDL_TEMPLATES.find((tpl) => tpl.slug === "focus-timer");
  const focusDiff = await runDifferentialInterop(focusSpec, {
    modelA: { mock: true },
    modelB: { mock: true },
    router,
    env: {},
    cacheDir,
  });
  assert.equal(focusDiff.summary.divergences, 0);
  assert.equal(focusDiff.summary.bothFail, 0);
  assert.equal(focusDiff.summary.bothPass, focusDiff.summary.totalTests);

  // Confirm no files were written to temp cacheDir when useCache is false
  assert.deepEqual(fs.readdirSync(cacheDir), []);
});
