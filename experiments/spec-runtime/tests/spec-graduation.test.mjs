import assert from "node:assert/strict";
import test from "node:test";

import {
  STARTER_IDL_TEMPLATES,
  parseWebIdlContract,
  synthesizeCustomIdl,
  validateIdlSpecInput,
} from "../src/idl-studio.js";
import { crystallizeDesirePaths, generateEngineScaffolds } from "../src/spec-graduation.js";
import { TransportRouter } from "../src/transports/index.js";

const ANTHROPOMORPHIC_RE = /\b(brain|thinks|believes|knows|understands|wants|learns|remembers)\b/i;

function makeRouter() {
  return new TransportRouter({ autoConsent: true });
}

test("crystallizeDesirePaths throws on empty or invalid discoveredCalls input", async () => {
  await assert.rejects(() => crystallizeDesirePaths([]), /non-empty array/i);
  await assert.rejects(() => crystallizeDesirePaths(null), /non-empty array/i);
  await assert.rejects(() => crystallizeDesirePaths([{ path: "   " }]), /non-empty path/i);
});

test("crystallizeDesirePaths clusters shared-prefix single-transport calls with EventTarget, dictionary, and AbortSignal", async () => {
  const router = makeRouter();
  const discoveredCalls = [
    {
      path: "system.getThermalSummary",
      argShapes: [],
      callerContext: "const snap = await window.api.system.getThermalSummary();",
      plan: {
        status: "matched",
        path: "system.getThermalSummary",
        matchedTransports: ["macos-thermal"],
        rationale: "Maps thermal queries to read-only macos-thermal snapshots.",
        returnShape: "{ thermalState, thermalLevel, lowPowerMode, powerSource, batteryPercent, charging, recommendation, measuredAt }",
      },
    },
    {
      path: "system.watchThermal",
      argShapes: [
        { kind: "function", name: "onUpdate", arity: 1 },
        {
          kind: "object",
          keys: ["intervalMs", "signal"],
          sample: { intervalMs: 1500, signal: "[AbortSignal]" },
        },
      ],
      callerContext:
        "const ac = new AbortController(); await window.api.system.watchThermal(onUpdate, { intervalMs: 1500, signal: ac.signal });",
      plan: {
        status: "matched",
        path: "system.watchThermal",
        matchedTransports: ["macos-thermal"],
        rationale: "Subscribes to polled macos-thermal updates.",
      },
    },
  ];

  const spec = await crystallizeDesirePaths(discoveredCalls, {
    router,
    llmOptions: { mock: true },
  });

  assert.equal(spec.slug, "system");
  assert.equal(spec.mount, "navigator.system");
  assert.equal(spec.transport, "macos-thermal");
  assert.deepEqual(spec.sourcePaths, ["system.getThermalSummary", "system.watchThermal"]);
  assert.equal(spec.provider, "mock");
  assert.equal(spec.refinedByLlm, false);

  const validated = validateIdlSpecInput(spec, router.listTransports());
  assert.equal(validated.slug, spec.slug);
  assert.equal(validated.mount, spec.mount);
  assert.equal(validated.transport, "macos-thermal");

  const contract = parseWebIdlContract(spec.idl, spec.mount);
  assert.equal(contract.inheritsEventTarget, true);
  assert.ok(contract.dictionaries.some((d) => /WatchThermalOptions$/.test(d.name)));
  const watchDict = contract.dictionaries.find((d) => /WatchThermalOptions$/.test(d.name));
  assert.ok(watchDict.fields.some((f) => f.name === "intervalMs" && f.type === "unsigned long"));
  assert.ok(watchDict.fields.some((f) => f.name === "signal" && f.type === "AbortSignal"));

  const methodNames = contract.methods.map((m) => m.name);
  assert.ok(methodNames.includes("getThermalSummary"));
  assert.ok(methodNames.includes("watchThermal"));
  assert.equal(contract.methods.find((m) => m.name === "getThermalSummary").returnsPromise, true);
  assert.equal(contract.methods.find((m) => m.name === "watchThermal").returnsPromise, true);

  assert.match(spec.idl, /interface System : EventTarget/);
  assert.match(spec.idl, /AbortSignal/);
  assert.match(spec.notes, /macos-thermal/);
  assert.match(spec.sampleTest, /navigator\.system\.getThermalSummary/);
  assert.match(spec.sampleTest, /navigator\.system\.watchThermal/);
  assert.match(spec.explainerMarkdown, /## Motivation/);
  assert.match(spec.explainerMarkdown, /## Security and Privacy Boundaries/);
  assert.match(spec.explainerMarkdown, /window\.api\.system\.getThermalSummary/);
  assert.doesNotMatch(spec.notes, ANTHROPOMORPHIC_RE);
  assert.doesNotMatch(spec.explainerMarkdown, ANTHROPOMORPHIC_RE);

  // Verify the crystallized spec can be synthesized and verified in mock mode end-to-end.
  const synth = await synthesizeCustomIdl(spec, {
    router,
    llmOptions: { mock: true },
    useCache: false,
  });
  assert.equal(synth.verification.ok, true);
});

test("crystallizeDesirePaths infers enums from repeated string samples and known domain vocabularies", async () => {
  const router = makeRouter();
  const discoveredCalls = [
    {
      path: "haptics.tap",
      argShapes: [{ kind: "string", sample: "alignment" }],
      callerContext: 'await window.api.haptics.tap("alignment");',
    },
    {
      path: "haptics.playSequence",
      argShapes: [
        { kind: "array", sample: ["generic", "levelChange"] },
        { kind: "object", keys: ["intervalMs", "mode"], sample: { intervalMs: 80, mode: "crisp" } },
      ],
      callerContext: 'await window.api.haptics.playSequence(["generic", "levelChange"], { intervalMs: 80, mode: "crisp" });',
    },
    {
      path: "haptics.playSequence",
      argShapes: [
        { kind: "array", sample: ["alignment"] },
        { kind: "object", keys: ["intervalMs", "mode"], sample: { intervalMs: 120, mode: "soft" } },
      ],
      callerContext: 'await window.api.haptics.playSequence(["alignment"], { intervalMs: 120, mode: "soft" });',
    },
  ];

  const spec = await crystallizeDesirePaths(discoveredCalls, {
    router,
    llmOptions: { mock: true },
  });

  assert.equal(spec.slug, "haptics");
  assert.equal(spec.mount, "navigator.haptics");
  assert.equal(spec.transport, "macos-haptics");
  assert.deepEqual(spec.sourcePaths, ["haptics.tap", "haptics.playSequence"]);

  const validated = validateIdlSpecInput(spec, router.listTransports());
  assert.equal(validated.transport, "macos-haptics");

  const contract = parseWebIdlContract(spec.idl, spec.mount);
  const hapticEnum = contract.enums.find((e) => e.name === "HapticPattern");
  assert.ok(hapticEnum);
  assert.deepEqual(hapticEnum.values, ["generic", "alignment", "levelChange"]);

  const modeEnum = contract.enums.find((e) => e.values.includes("crisp") && e.values.includes("soft"));
  assert.ok(modeEnum, "Expected custom enum inferred from repeated string samples 'crisp' and 'soft'");
});

test("crystallizeDesirePaths handles composed multi-transport calls, mixed namespaces, and leaf collisions", async () => {
  const router = makeRouter();
  const discoveredCalls = [
    {
      path: "thermal.read",
      argShapes: [],
      plan: { status: "matched", matchedTransports: ["macos-thermal"] },
    },
    {
      path: "light.read",
      argShapes: [],
      plan: { status: "matched", matchedTransports: ["macos-ambient-light"] },
    },
    {
      path: "environment.getProfile",
      argShapes: [{ kind: "AbortSignal" }],
      plan: {
        status: "matched",
        matchedTransports: ["macos-thermal", "macos-ambient-light"],
      },
    },
  ];

  const spec = await crystallizeDesirePaths(discoveredCalls, {
    slug: "device-environment",
    title: "Device Environment Profile",
    mount: "window.deviceEnvironment",
    router,
    llmOptions: { mock: true },
  });

  assert.equal(spec.slug, "device-environment");
  assert.equal(spec.title, "Device Environment Profile");
  assert.equal(spec.mount, "window.deviceEnvironment");
  assert.equal(spec.transport, "macos-thermal,macos-ambient-light");
  assert.deepEqual(spec.sourcePaths, ["thermal.read", "light.read", "environment.getProfile"]);

  const validated = validateIdlSpecInput(spec, router.listTransports());
  assert.equal(validated.transport, "macos-thermal,macos-ambient-light");

  const contract = parseWebIdlContract(spec.idl, spec.mount);
  const names = contract.methods.map((m) => m.name);
  assert.ok(names.includes("thermalRead"), `Expected disambiguated thermalRead in ${names.join(", ")}`);
  assert.ok(names.includes("lightRead"), `Expected disambiguated lightRead in ${names.join(", ")}`);
  assert.ok(names.includes("getProfile"), `Expected getProfile in ${names.join(", ")}`);
  assert.match(spec.idl, /optional AbortSignal signal/);
});

test("crystallizeDesirePaths handles window.api.__inspect().materialized shape, pure-js calls, forbidden mount segments, and router == null", async () => {
  const materializedCalls = [
    {
      path: "open.computeZone",
      callCount: 4,
      plan: {
        status: "pure-js",
        path: "open.computeZone",
        matchedTransports: [],
        inferredWebIdl: "interface DynamicCapability {\n  Promise<object> computeZone(double arg0, optional object options1 = {});\n};",
        returnShape: "{ bpm, zone, percentMax, computedAt }",
      },
      provenance: { provider: "mock", model: "deterministic-mock-v1" },
      code: "(() => {})();",
    },
  ];

  // router == null must still pass validateIdlSpecInput(..., []) cleanly and avoid forbidden mount 'navigator.open'.
  const spec = await crystallizeDesirePaths(materializedCalls, {
    router: null,
    llmOptions: { mock: true },
  });

  assert.equal(spec.mount, "navigator.openApi");
  assert.equal(spec.transport, "pure-js");
  assert.deepEqual(spec.sourcePaths, ["open.computeZone"]);

  const validated = validateIdlSpecInput(spec, []);
  assert.equal(validated.mount, "navigator.openApi");
  assert.equal(validated.transport, "pure-js");

  const contract = parseWebIdlContract(spec.idl, spec.mount);
  assert.ok(contract.methods.some((m) => m.name === "computeZone" && m.returnsPromise));
  assert.ok(contract.dictionaries.some((d) => d.name.endsWith("ComputeZoneOptions")));
  assert.ok(contract.dictionaries.some((d) => d.name.endsWith("ComputeZoneResult")));
});

test("crystallizeDesirePaths supports live LLM refinement and falls back deterministically on invalid LLM output", async () => {
  const router = makeRouter();
  const calls = [
    {
      path: "room.readLight",
      argShapes: [],
      plan: { status: "matched", matchedTransports: ["macos-ambient-light"] },
    },
  ];

  // 1) Successful live refinement
  const refined = await crystallizeDesirePaths(calls, {
    router,
    env: { OPENAI_API_KEY: "test-key" },
    llmOptions: { provider: "openai", model: "gpt-6.1-sol" },
    createModelImpl: () => ({ fakeModel: true }),
    streamModelTextImpl: async () =>
      JSON.stringify({
        slug: "room-lighting",
        title: "Room Lighting Reader",
        mount: "navigator.roomLighting",
        idl: [
          'enum RoomLightLevel { "dark", "dim", "indoor", "bright", "sunlight" };',
          "dictionary RoomLightSnapshot { double illuminance; RoomLightLevel level; boolean quantized; };",
          "[Exposed=Window, SecureContext]",
          "interface RoomLighting { Promise<RoomLightSnapshot> readLight(); };",
        ].join("\n"),
        notes: "Refined quantized ambient light interface using macos-ambient-light.",
        sampleTest: "const reading = await navigator.roomLighting.readLight();\nreturn reading;",
        explainerMarkdown: "# Room Lighting Reader\n\nQuantized ambient light API.",
      }),
  });

  assert.equal(refined.refinedByLlm, true);
  assert.equal(refined.slug, "room-lighting");
  assert.equal(refined.mount, "navigator.roomLighting");
  assert.equal(refined.transport, "macos-ambient-light");
  validateIdlSpecInput(refined, router.listTransports());

  // 2) Deterministic fallback when LLM output fails validation (bad mount / broken JSON / invalid IDL)
  const fallback = await crystallizeDesirePaths(calls, {
    router,
    env: { OPENAI_API_KEY: "test-key" },
    llmOptions: { provider: "openai", model: "gpt-6.1-sol" },
    createModelImpl: () => ({ fakeModel: true }),
    streamModelTextImpl: async () =>
      JSON.stringify({
        slug: "INVALID SLUG!!!",
        mount: "navigator.__proto__",
        idl: "not valid webidl at all",
      }),
  });

  assert.equal(fallback.refinedByLlm, false);
  assert.ok(fallback.fallbackReason);
  assert.equal(fallback.slug, "room");
  assert.equal(fallback.mount, "navigator.room");
  assert.equal(fallback.transport, "macos-ambient-light");
  validateIdlSpecInput(fallback, router.listTransports());
});

test("generateEngineScaffolds produces all 4 browser targets and 8 expected files for single-transport specs", () => {
  const router = makeRouter();
  const powerGuard = STARTER_IDL_TEMPLATES.find((t) => t.slug === "power-guard");
  assert.ok(powerGuard);

  const bundle = generateEngineScaffolds(powerGuard, { router });
  assert.equal(bundle.slug, "power-guard");
  assert.equal(bundle.mount, "navigator.powerGuard");
  assert.equal(bundle.interfaceName, "PowerGuard");
  assert.deepEqual(bundle.resolvedTransports, ["macos-thermal"]);
  assert.equal(bundle.files.length, 8);

  const targets = new Set(bundle.files.map((f) => f.target));
  assert.deepEqual([...targets].sort(), ["blink", "ladybird", "tinybrowser", "wpt"]);

  const byPath = new Map(bundle.files.map((f) => [f.path, f]));

  // 1) Blink WebIDL
  const blinkIdl = byPath.get("third_party/blink/renderer/modules/power_guard/power_guard.idl");
  assert.ok(blinkIdl, "Expected Blink IDL file");
  assert.equal(blinkIdl.target, "blink");
  assert.equal(blinkIdl.language, "webidl");
  assert.match(blinkIdl.content, /\[Exposed=Window, SecureContext, RuntimeEnabled=PowerGuard\]/);
  assert.match(blinkIdl.content, /CallWith=ScriptState/);
  assert.match(blinkIdl.content, /RaisesException/);
  assert.match(blinkIdl.content, /enum PowerGuardLevel/);
  assert.match(blinkIdl.content, /enum PowerSourceKind/);
  assert.match(blinkIdl.content, /dictionary PowerGuardSnapshot/);
  assert.match(blinkIdl.content, /dictionary PowerGuardWatchOptions/);
  assert.match(blinkIdl.content, /interface PowerGuard : EventTarget/);
  assert.match(blinkIdl.content, /readonly attribute PowerGuardLevel state;/);
  assert.match(blinkIdl.content, /Promise<PowerGuardSnapshot> getStatus\(\);/);
  assert.match(blinkIdl.content, /Promise<undefined> watch\(optional PowerGuardWatchOptions options = \{\}\);/);
  assert.match(blinkIdl.content, /partial interface Navigator/);

  // 2) Blink Mojom
  const mojom = byPath.get("third_party/blink/public/mojom/power_guard/power_guard.mojom");
  assert.ok(mojom, "Expected Blink Mojom file");
  assert.equal(mojom.target, "blink");
  assert.match(mojom.content, /^module blink\.mojom;/m);
  assert.match(mojom.content, /struct ThermalSnapshot/);
  assert.match(mojom.content, /ReadThermalSnapshot\(\) => \(ThermalSnapshot snapshot\);/);
  assert.match(mojom.content, /WatchThermal\(uint32 interval_ms/);
  assert.match(mojom.content, /interface PowerGuardService/);

  // 3) Blink RuntimeEnabledFeatures JSON5
  const refJson5 = byPath.get("third_party/blink/renderer/platform/runtime_enabled_features.json5");
  assert.ok(refJson5, "Expected Blink runtime_enabled_features.json5 entry");
  assert.equal(refJson5.target, "blink");
  assert.match(refJson5.content, /name:\s*"PowerGuard"/);
  assert.match(refJson5.content, /status:\s*"experimental"/);

  // 4) WPT idlharness
  const wptIdl = byPath.get("third_party/blink/web_tests/external/wpt/power-guard/idlharness.https.window.js");
  assert.ok(wptIdl, "Expected WPT idlharness file");
  assert.equal(wptIdl.target, "wpt");
  assert.match(wptIdl.content, /META: script=\/resources\/idlharness\.js/);
  assert.match(wptIdl.content, /new IdlArray\(\)/);
  assert.match(wptIdl.content, /PowerGuard/);

  // 5) WPT functional
  const wptFunc = byPath.get("third_party/blink/web_tests/external/wpt/power-guard/functional.https.window.js");
  assert.ok(wptFunc, "Expected WPT functional test file");
  assert.equal(wptFunc.target, "wpt");
  assert.match(wptFunc.content, /navigator\.powerGuard/);
  assert.match(wptFunc.content, /promise_rejects_dom\(t, 'AbortError'/);
  assert.match(wptFunc.content, /EventTarget\.addEventListener/);

  // 6) Ladybird LibWeb IDL
  const lbIdl = byPath.get("Libraries/LibWeb/PowerGuard/PowerGuard.idl");
  assert.ok(lbIdl, "Expected Ladybird LibWeb IDL file");
  assert.equal(lbIdl.target, "ladybird");
  assert.match(lbIdl.content, /#import <DOM\/EventTarget\.idl>/);
  assert.match(lbIdl.content, /interface PowerGuard : EventTarget/);

  // 7) Ladybird LibWeb C++
  const lbCpp = byPath.get("Libraries/LibWeb/PowerGuard/PowerGuard.cpp");
  assert.ok(lbCpp, "Expected Ladybird LibWeb C++ file");
  assert.equal(lbCpp.target, "ladybird");
  assert.match(lbCpp.content, /namespace Web::PowerGuard/);
  assert.match(lbCpp.content, /\/\/ 1\. Let realm be this's relevant realm\./);
  assert.match(lbCpp.content, /\/\/ 2\. Let promise be a new promise created in realm\./);
  assert.match(lbCpp.content, /\/\/ AD-HOC:.*macos-thermal/);

  // 8) TinyBrowser Rust + QuickJS-ng
  const tbRs = byPath.get("crates/tinybrowser-js/src/bindings/power_guard.rs");
  assert.ok(tbRs, "Expected TinyBrowser Rust binding file");
  assert.equal(tbRs.target, "tinybrowser");
  assert.equal(tbRs.language, "rust");
  assert.match(tbRs.content, /pub trait PowerGuardHostBridge: Send \+ Sync/);
  assert.match(tbRs.content, /fn read_thermal_snapshot/);
  assert.match(tbRs.content, /pub fn register_power_guard/);
  assert.match(tbRs.content, /@tinybrowser\/wasm/);
  assert.match(tbRs.content, /target_arch = "wasm32"/);

  for (const file of bundle.files) {
    assert.ok(file.description && file.description.length > 5);
    assert.ok(file.content && file.content.length > 20);
    assert.doesNotMatch(file.content, ANTHROPOMORPHIC_RE);
  }
});

test("generateEngineScaffolds handles composed multi-transport specs, pure-js specs, and router == null cleanly", async () => {
  const router = makeRouter();

  // 1) Composed multi-transport crystallized spec
  const composedSpec = await crystallizeDesirePaths(
    [
      {
        path: "comfort.getEnvironment",
        argShapes: [],
        plan: { status: "matched", matchedTransports: ["macos-thermal", "macos-ambient-light"] },
      },
      {
        path: "comfort.nudge",
        argShapes: [{ kind: "string", sample: "alignment" }],
        plan: { status: "matched", matchedTransports: ["macos-haptics"] },
      },
    ],
    { router, llmOptions: { mock: true } },
  );

  // Call generateEngineScaffolds with router == null to verify clean handling without throwing!
  const composedBundle = generateEngineScaffolds(composedSpec, { router: null });
  assert.deepEqual(composedBundle.resolvedTransports, [
    "macos-thermal",
    "macos-ambient-light",
    "macos-haptics",
  ]);
  const mojom = composedBundle.files.find((f) => f.path.endsWith(".mojom"));
  assert.match(mojom.content, /ReadThermalSnapshot/);
  assert.match(mojom.content, /ReadQuantizedLight/);
  assert.match(mojom.content, /PerformHaptic/);

  const rust = composedBundle.files.find((f) => f.path.endsWith(".rs"));
  assert.match(rust.content, /fn read_thermal_snapshot/);
  assert.match(rust.content, /fn read_quantized_light/);
  assert.match(rust.content, /fn perform_haptic/);

  // 2) Pure-JS template with router == null
  const focusTimer = STARTER_IDL_TEMPLATES.find((t) => t.slug === "focus-timer");
  const pureBundle = generateEngineScaffolds(focusTimer);
  assert.equal(pureBundle.interfaceName, "FocusTimer");
  assert.deepEqual(pureBundle.resolvedTransports, []);
  const pureMojom = pureBundle.files.find((f) => f.path.endsWith(".mojom"));
  assert.match(pureMojom.content, /pure-js/);
  assert.match(pureMojom.content, /No privileged browser-process OS\/hardware verbs/);
  const pureLbCpp = pureBundle.files.find((f) => f.path.endsWith(".cpp"));
  assert.match(pureLbCpp.content, /\/\/ AD-HOC:.*pure-js/);

  // 3) BLE GATT template verifies ble-gatt narrowed verbs
  const hrSensor = STARTER_IDL_TEMPLATES.find((t) => t.slug === "hr-sensor");
  const bleBundle = generateEngineScaffolds(hrSensor, { router });
  const bleMojom = bleBundle.files.find((f) => f.path.endsWith(".mojom"));
  assert.match(bleMojom.content, /ListGattDevices/);
  assert.match(bleMojom.content, /SubscribeGattCharacteristic/);
  const bleRust = bleBundle.files.find((f) => f.path.endsWith(".rs"));
  assert.match(bleRust.content, /fn list_gatt_devices/);
  assert.match(bleRust.content, /fn subscribe_gatt_characteristic/);
});

test("generateEngineScaffolds respects constructor interfaces on window.* and explicit overrides", () => {
  const spec = {
    slug: "pressure-observer",
    title: "Compute Pressure Observer",
    mount: "window.PressureObserver",
    transport: "auto",
    idl: [
      'enum PressureState { "nominal", "fair", "serious", "critical" };',
      "[Exposed=Window, SecureContext]",
      "interface PressureObserver {",
      "  constructor(Function callback);",
      "  Promise<undefined> observe(DOMString source);",
      "  undefined disconnect();",
      "};",
    ].join("\n"),
  };

  const bundle = generateEngineScaffolds(spec, {
    router: null,
    resolvedTransports: ["macos-thermal"],
  });

  assert.equal(bundle.interfaceName, "PressureObserver");
  assert.deepEqual(bundle.resolvedTransports, ["macos-thermal"]);
  const blinkIdl = bundle.files.find((f) => f.path === "third_party/blink/renderer/modules/pressure_observer/pressure_observer.idl");
  assert.ok(blinkIdl);
  assert.match(blinkIdl.content, /constructor\(Function callback\);/);
  assert.doesNotMatch(blinkIdl.content, /partial interface Navigator/);

  const wptFunc = bundle.files.find((f) => f.path.endsWith("functional.https.window.js"));
  assert.match(wptFunc.content, /typeof window\.PressureObserver, 'function'/);
});
