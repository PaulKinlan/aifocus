import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_CONCEALED_CLIPBOARD_TTL_MS,
  NETWORK_INTERFACE_CLASSES,
  NETWORK_PATH_STATUSES,
  createOsContinuityNetworkTransport,
  osContinuityNetworkTransport,
  parseScutilNetworkOutput,
} from "../src/transports/os-continuity-network.js";
import {
  ALLOWED_SECURITY_OPS,
  BLOCKED_SECURITY_OPS,
  SECURITY_DEVICE_COOLDOWN_MS,
  createOsSecurityDevicesTransport,
  osSecurityDevicesTransport,
} from "../src/transports/os-security-devices.js";

const RAW_IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const RAW_IPV6_RE = /(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}|fe80::|::1/i;
const RAW_MAC_RE = /\b(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}\b/;

function assertNoNetworkIdentifiers(payload, forbiddenLiterals = []) {
  const serialized = JSON.stringify(payload);
  assert.equal(RAW_IPV4_RE.test(serialized), false, `Found IPv4 in payload: ${serialized}`);
  assert.equal(RAW_IPV6_RE.test(serialized), false, `Found IPv6 in payload: ${serialized}`);
  assert.equal(RAW_MAC_RE.test(serialized), false, `Found MAC address in payload: ${serialized}`);
  for (const literal of forbiddenLiterals) {
    assert.equal(
      serialized.includes(literal),
      false,
      `Found forbidden literal '${literal}' in payload: ${serialized}`,
    );
  }
}

// ---------------------------------------------------------------------------
// os-continuity-network tests
// ---------------------------------------------------------------------------

test("parseScutilNetworkOutput parses realistic scutil output into strictly coarse attributes with zero IP/MAC/SSID leakage", () => {
  const realisticOutput = [
    "Network information",
    "",
    "IPv4 network interface information",
    "     en0 : flags      : 0x00000005 (IPv4,DNS)",
    "           address    : 192.168.1.42",
    "           bssid      : aa:bb:cc:dd:ee:ff",
    "           SSID: CorpPrivateNet",
    "           hostname   : laptop-corp.internal",
    "           reach      : 0x00000002 (Reachable)",
    "",
    "   REACH : flags 0x00000002 (Reachable)",
    "",
    "IPv6 network interface information",
    "     en0 : flags      : 0x00000006 (IPv6,DNS)",
    "           address    : fe80::1",
    "           reach      : 0x00000002 (Reachable)",
  ].join("\n");

  const parsed = parseScutilNetworkOutput(realisticOutput);
  assert.deepEqual(parsed, {
    status: "satisfied",
    interfaceClass: "wifi",
    isExpensive: false,
    isConstrained: false,
    supportsDns: true,
  });
  assert.deepEqual(Object.keys(parsed).sort(), [
    "interfaceClass",
    "isConstrained",
    "isExpensive",
    "status",
    "supportsDns",
  ]);
  assertNoNetworkIdentifiers(parsed, [
    "192.168.1.42",
    "fe80::1",
    "aa:bb:cc:dd:ee:ff",
    "CorpPrivateNet",
    "laptop-corp.internal",
    "en0",
  ]);

  const cellular = parseScutilNetworkOutput(
    "pdp_ip0 : flags : 0x00000005 (IPv4,DNS)\naddress : 10.12.34.56\nreach : (Reachable)\nLow Data Mode",
  );
  assert.deepEqual(cellular, {
    status: "satisfied",
    interfaceClass: "cellular",
    isExpensive: true,
    isConstrained: true,
    supportsDns: true,
  });
  assertNoNetworkIdentifiers(cellular, ["10.12.34.56", "pdp_ip0"]);

  const ethernet = parseScutilNetworkOutput(
    "en5 : flags : 0x00000005 (IPv4,DNS)\naddress : 192.168.50.9\nreach : (Reachable)",
  );
  assert.deepEqual(ethernet, {
    status: "satisfied",
    interfaceClass: "ethernet",
    isExpensive: false,
    isConstrained: false,
    supportsDns: true,
  });

  const loopback = parseScutilNetworkOutput("lo0 : flags : 0x00000001 (IPv4)\nreach : (Reachable)");
  assert.deepEqual(loopback, {
    status: "satisfied",
    interfaceClass: "loopback",
    isExpensive: false,
    isConstrained: false,
    supportsDns: false,
  });

  const requiresConn = parseScutilNetworkOutput(
    "en0 : reach : 0x00000004 (Connection Required)\nSSID: CorpPrivateNet",
  );
  assert.equal(requiresConn.status, "requiresConnection");
  assertNoNetworkIdentifiers(requiresConn, ["CorpPrivateNet"]);

  const unsatisfied = parseScutilNetworkOutput("No network information available");
  assert.deepEqual(unsatisfied, {
    status: "unsatisfied",
    interfaceClass: "other",
    isExpensive: false,
    isConstrained: false,
    supportsDns: false,
  });

  assert.equal(Object.isFrozen(NETWORK_PATH_STATUSES), true);
  assert.equal(Object.isFrozen(NETWORK_INTERFACE_CLASSES), true);
});

test("os-continuity-network readNetworkPath invokes guarded scutil --nwi on darwin and strips all sensitive tokens", async () => {
  assert.equal(osContinuityNetworkTransport.name, "os-continuity-network");
  assert.equal(osContinuityNetworkTransport.schemaVersion, 1);

  const calls = [];
  const transport = createOsContinuityNetworkTransport({
    platform: "darwin",
    execImpl: async (cmd, argv) => {
      calls.push({ cmd, argv });
      return {
        stdout: [
          "IPv4 network interface information",
          "  en0 : flags : 0x00000005 (IPv4,DNS)",
          "        address : 192.168.1.42",
          "        mac     : aa:bb:cc:dd:ee:ff",
          "        SSID: CorpPrivateNet",
          "        reach   : 0x00000002 (Reachable)",
          "IPv6: fe80::1",
        ].join("\n"),
      };
    },
  });

  const reading = await transport.call("readNetworkPath", {});
  assert.deepEqual(calls, [{ cmd: "scutil", argv: ["--nwi"] }]);
  assert.deepEqual(reading, {
    status: "satisfied",
    interfaceClass: "wifi",
    isExpensive: false,
    isConstrained: false,
    supportsDns: true,
  });
  assertNoNetworkIdentifiers(reading, [
    "192.168.1.42",
    "fe80::1",
    "aa:bb:cc:dd:ee:ff",
    "CorpPrivateNet",
  ]);

  // Fallback on scutil failure must stay coarse and leak no error details.
  const failingTransport = createOsContinuityNetworkTransport({
    platform: "darwin",
    execImpl: async () => {
      throw new Error("scutil failed on host 192.168.1.42");
    },
  });
  const fallback = await failingTransport.call("readNetworkPath", {});
  assert.deepEqual(fallback, {
    status: "unsatisfied",
    interfaceClass: "other",
    isExpensive: false,
    isConstrained: false,
    supportsDns: false,
  });
  assertNoNetworkIdentifiers(fallback, ["192.168.1.42"]);
});

test("os-continuity-network subscribe('pathChange', handler) emits coarse changes and cleans up on unsubscribe", async () => {
  let step = 0;
  const outputs = [
    "en0 : flags : 0x00000005 (IPv4,DNS)\naddress : 192.168.1.42\nSSID: CorpPrivateNet\nreach : (Reachable)",
    "pdp_ip0 : flags : 0x00000005 (IPv4,DNS)\naddress : 10.0.0.7\nreach : (Reachable)\nConstrained",
    "No network information available",
  ];

  const transport = createOsContinuityNetworkTransport({
    platform: "darwin",
    minPollIntervalMs: 15,
    execImpl: async () => {
      const idx = Math.min(step, outputs.length - 1);
      step += 1;
      return { stdout: outputs[idx] };
    },
  });

  const directEvents = [];
  const unsubscribeDirect = transport.subscribe("pathChange", (reading) => {
    directEvents.push(reading);
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  unsubscribeDirect();
  assert.equal(directEvents.length >= 1, true);
  assert.equal(directEvents[0].interfaceClass, "wifi");
  assertNoNetworkIdentifiers(directEvents, ["192.168.1.42", "CorpPrivateNet"]);

  // Reset and verify router-style 4-arg subscribe with fast interval, change emission, and cleanup.
  step = 0;
  const events = [];
  const unsubscribe = transport.subscribe(
    "pathChange",
    { intervalMs: 20 },
    (reading) => events.push(reading),
  );

  await new Promise((resolve) => setTimeout(resolve, 75));
  unsubscribe();
  const countAtStop = events.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(events.length, countAtStop, "No events should fire after unsubscribe()");
  assert.equal(events.length >= 2, true);
  assert.equal(events[0].interfaceClass, "wifi");
  assert.equal(events[1].interfaceClass, "cellular");
  assert.equal(events[1].isExpensive, true);
  assert.equal(events[1].isConstrained, true);
  assertNoNetworkIdentifiers(events, ["192.168.1.42", "10.0.0.7", "CorpPrivateNet"]);

  assert.throws(() => transport.subscribe("unknownTopic", () => {}), /Unsupported os-continuity-network subscription/);
});

test("os-continuity-network createHandoffActivity validates URL schemes and writes Continuity envelope", async () => {
  const written = [];
  const fixedNow = Date.UTC(2026, 11, 6, 12, 45, 0);
  const transport = createOsContinuityNetworkTransport({
    nowFn: () => fixedNow,
    idFn: () => "handoff-test-001",
    handoffWriteImpl: (env) => written.push(env),
  });

  const httpsEnv = await transport.call("createHandoffActivity", {
    activityType: "com.example.spec-runtime.reading",
    title: "Web Spec Runtime Notes",
    webpageUrl: "https://example.com/specs/continuity?tab=1",
  });
  assert.deepEqual(httpsEnv, {
    activityId: "handoff-test-001",
    activityType: "com.example.spec-runtime.reading",
    title: "Web Spec Runtime Notes",
    webpageUrl: "https://example.com/specs/continuity?tab=1",
    createdAt: "2026-12-06T12:45:00.000Z",
  });
  assert.equal(written.length, 1);

  const relativeEnv = await transport.call("createHandoffActivity", {
    activityType: "com.example.spec-runtime.demo",
    title: "Local Demo",
    webpageUrl: "/experiments/spec-runtime/demo.html",
  });
  assert.equal(relativeEnv.webpageUrl, "/experiments/spec-runtime/demo.html");

  const httpEnv = await transport.call("createHandoffActivity", {
    activityType: "com.example.spec-runtime.local",
    title: "Local HTTP Preview",
    webpageUrl: "http://localhost:8080/preview",
  });
  assert.equal(httpEnv.webpageUrl, "http://localhost:8080/preview");

  for (const badUrl of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://files.example.com/a",
    "vbscript:msgbox(1)",
    "//evil.example.com/phish",
    "https://example.com/\ninjected",
    "",
  ]) {
    await assert.rejects(
      () =>
        transport.call("createHandoffActivity", {
          activityType: "com.example.spec-runtime.bad",
          title: "Bad URL Test",
          webpageUrl: badUrl,
        }),
      (err) => err instanceof TypeError && err.code === "InvalidUrl",
      `Expected InvalidUrl rejection for '${badUrl}'`,
    );
  }
});

test("os-continuity-network copyConcealedClipboard enforces userActivation and returns write-only receipt with zero prior-clipboard leakage", async () => {
  const priorClipboardPayload = "PRIOR_CLIPBOARD_SAMPLE_999";
  const newPayload = "otp-code-482910";
  const sinkWrites = [];
  const fixedNow = 1_796_560_000_000;

  const transport = createOsContinuityNetworkTransport({
    nowFn: () => fixedNow,
    clipboardWriteImpl: async (payload) => {
      sinkWrites.push(payload);
      // Even if a misbehaving native hook returned prior clipboard text, transport must drop it.
      return { previousText: priorClipboardPayload };
    },
  });

  await assert.rejects(
    () => transport.call("copyConcealedClipboard", { text: newPayload }),
    (err) => err.code === "UserActivationRequired",
  );
  await assert.rejects(
    () => transport.call("copyConcealedClipboard", { text: newPayload, userActivation: false }),
    (err) => err.code === "UserActivationRequired",
  );
  await assert.rejects(
    () => transport.call("copyConcealedClipboard", { text: "", userActivation: true }),
    (err) => err.code === "InvalidClipboardText",
  );
  await assert.rejects(
    () => transport.call("copyConcealedClipboard", { text: newPayload, userActivation: true, ttlMs: -5 }),
    (err) => err.code === "InvalidTtl",
  );

  const defaultReceipt = await transport.call("copyConcealedClipboard", {
    text: newPayload,
    userActivation: true,
  });
  assert.deepEqual(defaultReceipt, {
    copied: true,
    concealed: true,
    byteLength: Buffer.byteLength(newPayload, "utf8"),
    expiresAt: fixedNow + DEFAULT_CONCEALED_CLIPBOARD_TTL_MS,
  });
  const serialized = JSON.stringify(defaultReceipt);
  assert.equal(serialized.includes(priorClipboardPayload), false);
  assert.equal(serialized.includes(newPayload), false);
  assert.equal(sinkWrites.length, 1);

  const customTtlReceipt = await transport.call("copyConcealedClipboard", {
    text: "🔐-token",
    userActivation: true,
    ttlMs: 15_000,
  });
  assert.equal(customTtlReceipt.byteLength, Buffer.byteLength("🔐-token", "utf8"));
  assert.equal(customTtlReceipt.expiresAt, fixedNow + 15_000);
});

// ---------------------------------------------------------------------------
// os-security-devices tests
// ---------------------------------------------------------------------------

test("os-security-devices exports frozen allowlist/blocklist and lists benign descriptors", async () => {
  assert.equal(osSecurityDevicesTransport.name, "os-security-devices");
  assert.equal(osSecurityDevicesTransport.schemaVersion, 1);
  assert.equal(SECURITY_DEVICE_COOLDOWN_MS, 500);
  assert.equal(Object.isFrozen(ALLOWED_SECURITY_OPS), true);
  assert.equal(Object.isFrozen(BLOCKED_SECURITY_OPS), true);
  assert.deepEqual(ALLOWED_SECURITY_OPS, [
    "getVersion",
    "getPublicInfo",
    "verifyPresence",
    "signChallenge",
  ]);
  assert.deepEqual(BLOCKED_SECURITY_OPS, [
    "flashFirmware",
    "dumpSecrets",
    "readPrivateKey",
    "eraseDevice",
    "bypassPin",
    "rawApdu",
  ]);

  const devices = await osSecurityDevicesTransport.call("listSecurityDevices", {});
  assert.equal(Array.isArray(devices), true);
  assert.equal(devices.length >= 1, true);
  for (const dev of devices) {
    assert.deepEqual(Object.keys(dev).sort(), [
      "allowedOps",
      "fipsLevel",
      "id",
      "label",
      "transportType",
      "vendor",
    ]);
    assert.deepEqual(dev.allowedOps, ALLOWED_SECURITY_OPS);
  }
});

test("os-security-devices requestSafeOperation refuses blocked and unknown operations with OperationRefused", async () => {
  const transport = createOsSecurityDevicesTransport({ nowFn: () => 10_000 });
  const [device] = await transport.call("listSecurityDevices", {});

  for (const blockedOp of [...BLOCKED_SECURITY_OPS, "unknownOp", "exportPrivateKey", ""]) {
    await assert.rejects(
      () =>
        transport.call("requestSafeOperation", {
          deviceId: device.id,
          operation: blockedOp,
          userActivation: true,
        }),
      (err) => err.code === "OperationRefused",
      `Expected OperationRefused for '${blockedOp}'`,
    );
  }
});

test("os-security-devices requestSafeOperation enforces userActivation, per-device cooldown, and succeeds on allowed ops", async () => {
  let now = 50_000;
  const transport = createOsSecurityDevicesTransport({
    cooldownMs: 500,
    nowFn: () => now,
  });
  const devices = await transport.call("listSecurityDevices", {});
  const primary = devices[0];
  const secondary = devices[1];

  // Missing or false userActivation throws UserActivationRequired.
  await assert.rejects(
    () =>
      transport.call("requestSafeOperation", {
        deviceId: primary.id,
        operation: "getVersion",
      }),
    (err) => err.code === "UserActivationRequired",
  );
  await assert.rejects(
    () =>
      transport.call("requestSafeOperation", {
        deviceId: primary.id,
        operation: "getVersion",
        userActivation: false,
      }),
    (err) => err.code === "UserActivationRequired",
  );

  // Unknown deviceId throws DeviceNotFound.
  await assert.rejects(
    () =>
      transport.call("requestSafeOperation", {
        deviceId: "nonexistent-key",
        operation: "getVersion",
        userActivation: true,
      }),
    (err) => err.code === "DeviceNotFound",
  );

  // Allowed op 1: getVersion succeeds.
  const ver = await transport.call("requestSafeOperation", {
    deviceId: primary.id,
    operation: "getVersion",
    userActivation: true,
  });
  assert.equal(ver.ok, true);
  assert.equal(ver.deviceId, primary.id);
  assert.equal(ver.operation, "getVersion");
  assert.equal(ver.status, "ready");
  assert.equal(ver.timestamp, 50_000);
  assert.equal(typeof ver.publicAttestation, "object");

  // Rapid burst on same device within 500ms throws CooldownActive.
  now += 200;
  await assert.rejects(
    () =>
      transport.call("requestSafeOperation", {
        deviceId: primary.id,
        operation: "getPublicInfo",
        userActivation: true,
      }),
    (err) => err.code === "CooldownActive",
  );

  // Cooldown is per-device: secondary device still succeeds immediately.
  const secInfo = await transport.call("requestSafeOperation", {
    deviceId: secondary.id,
    operation: "getPublicInfo",
    userActivation: true,
  });
  assert.equal(secInfo.ok, true);
  assert.equal(secInfo.deviceId, secondary.id);
  assert.equal(secInfo.operation, "getPublicInfo");

  // After cooldown window elapses (>= 500ms), primary device succeeds again.
  now += 350;
  const presence = await transport.call("requestSafeOperation", {
    deviceId: primary.id,
    operation: "verifyPresence",
    userActivation: true,
  });
  assert.equal(presence.ok, true);
  assert.equal(presence.operation, "verifyPresence");
  assert.equal(presence.status, "user-present");
  assert.equal(presence.publicAttestation.userPresent, true);

  // signChallenge requires a non-empty challenge and returns public attestation without leaking secrets.
  now += 600;
  await assert.rejects(
    () =>
      transport.call("requestSafeOperation", {
        deviceId: primary.id,
        operation: "signChallenge",
        challenge: "",
        userActivation: true,
      }),
    (err) => err.code === "InvalidChallenge",
  );

  const signed = await transport.call("requestSafeOperation", {
    deviceId: primary.id,
    operation: "signChallenge",
    challenge: "nonce-2026-12-06",
    userActivation: true,
  });
  assert.equal(signed.ok, true);
  assert.equal(signed.deviceId, primary.id);
  assert.equal(signed.operation, "signChallenge");
  assert.equal(signed.status, "signed");
  assert.match(signed.publicAttestation.challengeSha256, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(signed).toLowerCase().includes("privatekey"), false);
});
