import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  BIOMETRICS_ALGORITHM,
  BIOMETRICS_COOLDOWN_MS,
  canonicalizeAttestationPayload,
  createOsBiometricsAttestTransport,
} from "../src/transports/os-biometrics-attest.js";
import {
  MAX_NOTIFICATION_BODY_LEN,
  MAX_NOTIFICATION_TITLE_LEN,
  RESERVED_OS_HOTKEYS,
  createOsDesktopShellTransport,
  isReservedHotkey,
  normalizeAccelerator,
  simulateHotkeyPress,
} from "../src/transports/os-desktop-shell.js";

function collectAllKeys(value, seen = new Set()) {
  if (!value || typeof value !== "object") return [];
  if (seen.has(value)) return [];
  seen.add(value);
  const keys = [];
  for (const key of Object.keys(value)) {
    keys.push(key);
    keys.push(...collectAllKeys(value[key], seen));
  }
  return keys;
}

test("os-biometrics-attest: getCapabilities reports ES256 and platform capabilities", async () => {
  const transport = createOsBiometricsAttestTransport({ platform: "darwin" });
  assert.equal(transport.name, "os-biometrics-attest");
  assert.equal(BIOMETRICS_ALGORITHM, "ES256");
  assert.equal(BIOMETRICS_COOLDOWN_MS, 500);

  const caps = await transport.call("getCapabilities", {});
  assert.equal(caps.available, true);
  assert.equal(caps.platform, "darwin");
  assert.equal(caps.hardwareBackedAvailable, true);
  assert.equal(caps.algorithm, "ES256");
  assert.ok(Array.isArray(caps.userVerificationMethods));
  assert.ok(caps.userVerificationMethods.length > 0);
});

test("os-biometrics-attest: P-256 signature verifies via crypto.verify with zero private key leakage", async () => {
  let now = 1_700_000_000_000;
  const transport = createOsBiometricsAttestTransport({
    platform: "darwin",
    nowFn: () => now,
  });

  const res = await transport.call("verifyAndSign", {
    challenge: "nonce-abc-123",
    origin: "https://app.example.test/page",
    userActivation: true,
  });

  assert.equal(res.verified, true);
  assert.equal(res.algorithm, "ES256");
  assert.equal(res.origin, "https://app.example.test");
  assert.equal(res.verifiedAt, now);
  assert.equal(typeof res.keyId, "string");
  assert.ok(res.keyId.length > 0);
  assert.equal(res.publicKeyJwk.kty, "EC");
  assert.equal(res.publicKeyJwk.crv, "P-256");
  assert.equal(typeof res.publicKeyJwk.x, "string");
  assert.equal(typeof res.publicKeyJwk.y, "string");

  // Assert zero private key / secret fields or PEM leakage in response and transport surface.
  const allResponseKeys = collectAllKeys(res);
  for (const forbidden of ["d", "privateKey", "privateKeyPem", "privateKeyJwk", "secret", "pkcs8"]) {
    assert.ok(!allResponseKeys.includes(forbidden), `response must not expose '${forbidden}'`);
  }
  assert.equal(Object.prototype.hasOwnProperty.call(res.publicKeyJwk, "d"), false);
  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes("PRIVATE KEY"), "response must not contain PEM private key markers");
  assert.equal("originKeypairs" in transport, false);
  assert.equal("privateKey" in transport, false);

  // Verify canonical payload structure and deterministic serialization.
  const parsedPayload = JSON.parse(res.payload);
  assert.deepEqual(parsedPayload, {
    challenge: "nonce-abc-123",
    keyId: res.keyId,
    method: res.method,
    origin: "https://app.example.test",
    verifiedAt: now,
  });
  assert.equal(
    res.payload,
    canonicalizeAttestationPayload({
      challenge: "nonce-abc-123",
      origin: "https://app.example.test",
      keyId: res.keyId,
      verifiedAt: now,
      method: res.method,
    }),
  );

  // Verify signature using publicKeyJwk via node:crypto.
  const publicKey = crypto.createPublicKey({ key: res.publicKeyJwk, format: "jwk" });
  const verifiedOk = crypto.verify(
    "sha256",
    Buffer.from(res.payload, "utf8"),
    publicKey,
    Buffer.from(res.signature, "base64url"),
  );
  assert.equal(verifiedOk, true);

  // Tampered payload must fail verification.
  const tamperedOk = crypto.verify(
    "sha256",
    Buffer.from(`${res.payload} `, "utf8"),
    publicKey,
    Buffer.from(res.signature, "base64url"),
  );
  assert.equal(tamperedOk, false);
});

test("os-biometrics-attest: enforces userActivation, valid challenge, and 500ms per-origin cooldown", async () => {
  let now = 10_000;
  const transport = createOsBiometricsAttestTransport({
    platform: "darwin",
    nowFn: () => now,
  });

  // Missing or false userActivation must reject.
  await assert.rejects(
    () =>
      transport.call("verifyAndSign", {
        challenge: "challenge-1",
        origin: "https://origin-a.test",
      }),
    (err) => err.code === "UserActivationRequired",
  );
  await assert.rejects(
    () =>
      transport.call("verifyAndSign", {
        challenge: "challenge-1",
        origin: "https://origin-a.test",
        userActivation: false,
      }),
    (err) => err.code === "UserActivationRequired",
  );

  // Missing or empty challenge must reject.
  await assert.rejects(
    () =>
      transport.call("verifyAndSign", {
        origin: "https://origin-a.test",
        userActivation: true,
      }),
    (err) => err.code === "InvalidChallenge",
  );
  await assert.rejects(
    () =>
      transport.call("verifyAndSign", {
        challenge: "   ",
        origin: "https://origin-a.test",
        userActivation: true,
      }),
    (err) => err.code === "InvalidChallenge",
  );

  // First valid call for origin-a succeeds.
  const firstA = await transport.call("verifyAndSign", {
    challenge: "challenge-a1",
    origin: "https://origin-a.test",
    userActivation: true,
  });
  assert.equal(firstA.verified, true);

  // Repeat call for origin-a within 500ms must reject with CooldownActive.
  now += 499;
  await assert.rejects(
    () =>
      transport.call("verifyAndSign", {
        challenge: "challenge-a2",
        origin: "https://origin-a.test",
        userActivation: true,
      }),
    (err) => err.code === "CooldownActive",
  );

  // Distinct origin-b is NOT blocked by origin-a's cooldown and uses its own keypair.
  const firstB = await transport.call("verifyAndSign", {
    challenge: "challenge-b1",
    origin: "https://origin-b.test",
    userActivation: true,
  });
  assert.equal(firstB.verified, true);
  assert.notEqual(firstB.keyId, firstA.keyId);

  // Cross-origin key must not verify origin-a's signature.
  const keyB = crypto.createPublicKey({ key: firstB.publicKeyJwk, format: "jwk" });
  assert.equal(
    crypto.verify(
      "sha256",
      Buffer.from(firstA.payload, "utf8"),
      keyB,
      Buffer.from(firstA.signature, "base64url"),
    ),
    false,
  );

  // After full 500ms cooldown for origin-a, retry succeeds and reuses origin-a's keyId.
  now += 1;
  const secondA = await transport.call("verifyAndSign", {
    challenge: "challenge-a3",
    origin: "https://origin-a.test",
    userActivation: true,
  });
  assert.equal(secondA.verified, true);
  assert.equal(secondA.keyId, firstA.keyId);
});

test("os-desktop-shell: rejects RESERVED_OS_HOTKEYS case-insensitively across aliases", async () => {
  const transport = createOsDesktopShellTransport({ platform: "darwin" });
  assert.equal(transport.name, "os-desktop-shell");
  assert.ok(RESERVED_OS_HOTKEYS.includes("Cmd+Q"));
  assert.ok(RESERVED_OS_HOTKEYS.includes("Cmd+Space"));
  assert.ok(RESERVED_OS_HOTKEYS.includes("Alt+F4"));
  assert.ok(RESERVED_OS_HOTKEYS.includes("Ctrl+Alt+Delete"));
  assert.ok(RESERVED_OS_HOTKEYS.includes("Super+L"));

  assert.equal(normalizeAccelerator("command+q"), "Cmd+Q");
  assert.equal(normalizeAccelerator("meta+space"), "Cmd+Space");
  assert.equal(normalizeAccelerator("alt+ctrl+del"), "Ctrl+Alt+Delete");
  assert.equal(isReservedHotkey("command+q"), true);
  assert.equal(isReservedHotkey("Cmd+Shift+K"), false);

  const reservedVariants = [
    "command+q",
    "Meta+Q",
    "Cmd+Space",
    "cmd+tab",
    "Cmd+W",
    "Cmd+H",
    "Ctrl+Alt+Delete",
    "ctrl+alt+del",
    "alt+ctrl+delete",
    "Alt+F4",
    "super+l",
  ];

  for (const accelerator of reservedVariants) {
    await assert.rejects(
      () => transport.call("registerGlobalHotkey", { accelerator, id: `try_${accelerator}` }),
      (err) => err.code === "ReservedHotkeyError",
      `expected ReservedHotkeyError for '${accelerator}'`,
    );
  }
});

test("os-desktop-shell: hotkey registration, limits, simulated trigger, unregister, and subscription cleanup", async () => {
  let now = 50_000;
  const transport = createOsDesktopShellTransport({
    platform: "darwin",
    nowFn: () => now,
    maxHotkeys: 2,
  });

  // Missing accelerator rejected.
  await assert.rejects(
    () => transport.call("registerGlobalHotkey", { id: "missing-accel" }),
    (err) => err.code === "InvalidHotkey",
  );

  // Register valid hotkey with alias normalization.
  const reg1 = await transport.call("registerGlobalHotkey", {
    accelerator: "command+shift+k",
    id: "quick-capture",
  });
  assert.equal(reg1.ok, true);
  assert.equal(reg1.id, "quick-capture");
  assert.equal(reg1.accelerator, "Cmd+Shift+K");

  // Duplicate id rejected.
  await assert.rejects(
    () => transport.call("registerGlobalHotkey", { accelerator: "Ctrl+Shift+J", id: "quick-capture" }),
    (err) => err.code === "DuplicateHotkeyId",
  );

  // Duplicate normalized accelerator rejected.
  await assert.rejects(
    () => transport.call("registerGlobalHotkey", { accelerator: "Shift+Meta+k", id: "other-id" }),
    (err) => err.code === "DuplicateHotkeyAccelerator",
  );

  // Register second hotkey up to cap, then third exceeds cap.
  const reg2 = await transport.call("registerGlobalHotkey", {
    accelerator: "Ctrl+Shift+P",
    id: "palette",
  });
  assert.equal(reg2.accelerator, "Ctrl+Shift+P");

  await assert.rejects(
    () => transport.call("registerGlobalHotkey", { accelerator: "Ctrl+Shift+M", id: "over-cap" }),
    (err) => err.code === "HotkeyLimitExceeded",
  );

  // Subscribe with direct handler and router-style AbortSignal.
  const directEvents = [];
  const unsubDirect = transport.subscribe("hotkey", (ev) => directEvents.push(ev));

  const controller = new AbortController();
  const routerEvents = [];
  transport.subscribe("hotkey", { id: "quick-capture" }, (ev) => routerEvents.push(ev), controller.signal);

  now += 100;
  const triggerRes = simulateHotkeyPress(transport, "meta+shift+k");
  assert.equal(triggerRes.triggered, true);
  assert.equal(triggerRes.deliveredTo, 2);
  assert.equal(directEvents.length, 1);
  assert.equal(directEvents[0].id, "quick-capture");
  assert.equal(directEvents[0].accelerator, "Cmd+Shift+K");
  assert.equal(routerEvents.length, 1);

  // Unsubscribe direct handler and abort router subscription.
  unsubDirect();
  controller.abort();

  const afterUnsub = transport.simulateHotkeyPress({ id: "quick-capture" });
  assert.equal(afterUnsub.triggered, true);
  assert.equal(afterUnsub.deliveredTo, 0);
  assert.equal(directEvents.length, 1);
  assert.equal(routerEvents.length, 1);

  // Unregister by id and by accelerator.
  const unreg1 = await transport.call("unregisterGlobalHotkey", { id: "quick-capture" });
  assert.equal(unreg1.removed, true);
  const unreg2 = await transport.call("unregisterGlobalHotkey", { accelerator: "ctrl+shift+p" });
  assert.equal(unreg2.removed, true);

  const afterUnreg = simulateHotkeyPress(transport, "quick-capture");
  assert.equal(afterUnreg.triggered, false);

  const state = await transport.call("getShellState", {});
  assert.equal(state.registeredHotkeys.length, 0);
});

test("os-desktop-shell: setDockProgress range validation and postNativeNotification validation + events", async () => {
  let now = 90_000;
  const transport = createOsDesktopShellTransport({
    platform: "linux",
    nowFn: () => now,
  });

  // Valid dock progress values & badge updates.
  const p0 = await transport.call("setDockProgress", { progress: 0, badge: "3" });
  assert.equal(p0.dockProgress, 0);
  assert.equal(p0.badgeLabel, "3");

  const pMid = await transport.call("setDockProgress", { progress: 0.75 });
  assert.equal(pMid.dockProgress, 0.75);
  assert.equal(pMid.badgeLabel, "3");

  const pNull = await transport.call("setDockProgress", { progress: null, badge: null });
  assert.equal(pNull.dockProgress, null);
  assert.equal(pNull.badgeLabel, null);

  // Invalid progress values must throw RangeError.
  for (const bad of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY, "0.5", {}]) {
    await assert.rejects(
      () => transport.call("setDockProgress", { progress: bad }),
      (err) => err instanceof RangeError,
      `expected RangeError for progress=${String(bad)}`,
    );
  }

  // Notification subscription & valid delivery.
  const received = [];
  const unsubNotif = transport.subscribe("notification", (ev) => received.push(ev));

  const shellLikeTitle = "Build $(rm -rf /) `done`;";
  const posted = await transport.call("postNativeNotification", {
    title: shellLikeTitle,
    body: "Completed 42 checks.",
    urgency: "low",
    silent: true,
  });
  assert.equal(posted.ok, true);
  assert.equal(posted.notification.title, shellLikeTitle);
  assert.equal(posted.notification.urgency, "low");
  assert.equal(posted.notification.silent, true);
  assert.equal(received.length, 1);
  assert.equal(received[0].title, shellLikeTitle);

  unsubNotif();
  await transport.call("postNativeNotification", { title: "Second notice" });
  assert.equal(received.length, 1);

  const state = await transport.call("getShellState", {});
  assert.equal(state.available, true);
  assert.equal(state.platform, "linux");
  assert.equal(state.recentNotifications.length, 2);

  // Notification validation failures.
  await assert.rejects(
    () => transport.call("postNativeNotification", { title: "" }),
    (err) => err.code === "InvalidNotification",
  );
  await assert.rejects(
    () => transport.call("postNativeNotification", { title: "   " }),
    (err) => err.code === "InvalidNotification",
  );
  await assert.rejects(
    () =>
      transport.call("postNativeNotification", {
        title: "x".repeat(MAX_NOTIFICATION_TITLE_LEN + 1),
      }),
    (err) => err.code === "InvalidNotification",
  );
  await assert.rejects(
    () =>
      transport.call("postNativeNotification", {
        title: "Valid title",
        body: "b".repeat(MAX_NOTIFICATION_BODY_LEN + 1),
      }),
    (err) => err.code === "InvalidNotification",
  );
  await assert.rejects(
    () =>
      transport.call("postNativeNotification", {
        title: "Valid title",
        urgency: "urgent-now",
      }),
    (err) => err.code === "InvalidNotification",
  );
});

test("os-desktop-shell: CmdOrCtrl resolves per platform and preserves reserved hotkey checks", async () => {
  assert.equal(normalizeAccelerator("CmdOrCtrl+Shift+D", { platform: "darwin" }), "Cmd+Shift+D");
  assert.equal(normalizeAccelerator("CmdOrCtrl+Shift+D", { platform: "linux" }), "Ctrl+Shift+D");
  assert.equal(normalizeAccelerator("cmdorctrl+shift+d", { platform: "win32" }), "Ctrl+Shift+D");
  assert.equal(isReservedHotkey("CmdOrCtrl+Q", { platform: "darwin" }), true);
  assert.equal(isReservedHotkey("CmdOrCtrl+Alt+Delete", { platform: "linux" }), true);

  const darwinTransport = createOsDesktopShellTransport({ platform: "darwin" });
  const regDarwin = await darwinTransport.call("registerGlobalHotkey", {
    accelerator: "CmdOrCtrl+Shift+D",
    id: "desk-toggle",
  });
  assert.equal(regDarwin.ok, true);
  assert.equal(regDarwin.accelerator, "Cmd+Shift+D");

  await assert.rejects(
    () => darwinTransport.call("registerGlobalHotkey", { accelerator: "CmdOrCtrl+Q", id: "quit-attempt" }),
    (err) => err.code === "ReservedHotkeyError",
  );

  const linuxTransport = createOsDesktopShellTransport({ platform: "linux" });
  const regLinux = await linuxTransport.call("registerGlobalHotkey", {
    accelerator: "CmdOrCtrl+Shift+D",
    id: "desk-toggle",
  });
  assert.equal(regLinux.ok, true);
  assert.equal(regLinux.accelerator, "Ctrl+Shift+D");

  await assert.rejects(
    () =>
      linuxTransport.call("registerGlobalHotkey", {
        accelerator: "CmdOrCtrl+Alt+Delete",
        id: "cad-attempt",
      }),
    (err) => err.code === "ReservedHotkeyError",
  );
});

test("os-desktop-shell: call('triggerHotkey') emits to hotkey subscribers and returns { ok: true, ... }", async () => {
  let now = 123_456;
  const transport = createOsDesktopShellTransport({
    platform: "darwin",
    nowFn: () => now,
  });

  assert.ok(transport.schemaText.includes('call("os-desktop-shell", "triggerHotkey"'));

  await transport.call("registerGlobalHotkey", {
    accelerator: "Alt+Shift+D",
    id: "desk-hotkey",
  });

  const received = [];
  const unsub = transport.subscribe("hotkey", (ev) => received.push(ev));

  const resById = await transport.call("triggerHotkey", { id: "desk-hotkey" });
  assert.equal(resById.ok, true);
  assert.equal(resById.triggered, true);
  assert.equal(resById.matched, true);
  assert.equal(resById.deliveredTo, 1);
  assert.equal(resById.type, "hotkey");
  assert.equal(resById.id, "desk-hotkey");
  assert.equal(resById.accelerator, "Alt+Shift+D");
  assert.equal(resById.triggeredAt, now);
  assert.equal(received.length, 1);
  assert.equal(received[0].id, "desk-hotkey");
  assert.equal(received[0].accelerator, "Alt+Shift+D");

  now += 50;
  const resByAccel = await transport.call("triggerHotkey", { accelerator: "opt+shift+d" });
  assert.equal(resByAccel.ok, true);
  assert.equal(resByAccel.id, "desk-hotkey");
  assert.equal(resByAccel.triggeredAt, now);
  assert.equal(received.length, 2);

  const missingRes = await transport.call("triggerHotkey", { id: "nonexistent" });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.triggered, false);
  assert.equal(missingRes.deliveredTo, 0);
  assert.equal(received.length, 2);

  unsub();
});


