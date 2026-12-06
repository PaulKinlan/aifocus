import assert from "node:assert/strict";
import test from "node:test";

import {
  createOsPresenceTransport,
  osPresenceTransport,
  parseMacosPresenceOutput,
  quantizeIdleSeconds,
} from "../src/transports/os-presence.js";

test("quantizeIdleSeconds quantizes seconds into 4 strict coarse buckets", () => {
  assert.deepEqual(quantizeIdleSeconds(0), { idleBucket: "active", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(12.345), { idleBucket: "active", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(59.999), { idleBucket: "active", quantized: true });

  assert.deepEqual(quantizeIdleSeconds(60), { idleBucket: "1-5m", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(180), { idleBucket: "1-5m", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(299), { idleBucket: "1-5m", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(299.9), { idleBucket: "1-5m", quantized: true });

  assert.deepEqual(quantizeIdleSeconds(300), { idleBucket: "5-15m", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(600), { idleBucket: "5-15m", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(899), { idleBucket: "5-15m", quantized: true });

  assert.deepEqual(quantizeIdleSeconds(900), { idleBucket: "15m+", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(3600), { idleBucket: "15m+", quantized: true });

  // Defensive handling for invalid or negative inputs
  assert.deepEqual(quantizeIdleSeconds(-10), { idleBucket: "active", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(Number.NaN), { idleBucket: "active", quantized: true });
  assert.deepEqual(quantizeIdleSeconds(undefined), { idleBucket: "active", quantized: true });
});

test("parseMacosPresenceOutput enforces locked > dnd > idle > active precedence and leaks no raw nanoseconds", () => {
  const rawNsActive = "149314416"; // ~0.149s
  const rawNsIdle = "423123456789"; // ~423.123s -> 5-15m

  const active = parseMacosPresenceOutput({
    hidOutput: `    "HIDIdleTime" = ${rawNsActive}\n    "BundleID" = "com.apple.Safari"`,
    sessionLocked: false,
    dndActive: false,
  });
  assert.deepEqual(active, {
    state: "active",
    idleBucket: "active",
    focusModeActive: false,
    screenLocked: false,
    quantized: true,
  });
  assert.equal(JSON.stringify(active).includes(rawNsActive), false);
  assert.equal(JSON.stringify(active).includes("Safari"), false);

  const idle = parseMacosPresenceOutput({
    hidOutput: `    "HIDIdleTime" = ${rawNsIdle}`,
    sessionLocked: false,
    dndActive: false,
  });
  assert.deepEqual(idle, {
    state: "idle",
    idleBucket: "5-15m",
    focusModeActive: false,
    screenLocked: false,
    quantized: true,
  });
  assert.equal(JSON.stringify(idle).includes(rawNsIdle), false);
  assert.equal(JSON.stringify(idle).includes("423"), false);

  // DND takes precedence over idle
  const dnd = parseMacosPresenceOutput({
    hidOutput: `    "HIDIdleTime" = ${rawNsIdle}`,
    sessionLocked: false,
    dndActive: true,
  });
  assert.deepEqual(dnd, {
    state: "dnd",
    idleBucket: "5-15m",
    focusModeActive: true,
    screenLocked: false,
    quantized: true,
  });

  // Locked takes precedence over both DND and idle
  const locked = parseMacosPresenceOutput({
    hidOutput: `    "HIDIdleTime" = ${rawNsIdle}`,
    sessionLocked: true,
    dndActive: true,
  });
  assert.deepEqual(locked, {
    state: "locked",
    idleBucket: "5-15m",
    focusModeActive: true,
    screenLocked: true,
    quantized: true,
  });
});

test("createOsPresenceTransport probes darwin, linux, and fallback platforms safely without leaking titles or bundle IDs", async () => {
  // Darwin with Assertions.json active focus containing sensitive title/bundle metadata
  const darwinAssertionsTransport = createOsPresenceTransport({
    platform: "darwin",
    readFileImpl: async () =>
      JSON.stringify({
        data: [
          {
            storeAssertionRecords: [
              {
                assertionDetails: {
                  assertionDetailsModeIdentifier: "com.apple.focus.work-secret-project",
                  assertionDetailsReason: "Deep Work Meeting Title",
                },
              },
            ],
          },
        ],
      }),
    execImpl: async (cmd, args) => {
      if (cmd === "ioreg" && args.includes("IOHIDSystem")) {
        return { stdout: '    "HIDIdleTime" = 95000000000' }; // 95s -> 1-5m
      }
      if (cmd === "ioreg" && args.includes("Root")) {
        return { stdout: '    "IOConsoleLocked" = No' };
      }
      throw new Error(`Unexpected command: ${cmd}`);
    },
  });

  const darwinDnd = await darwinAssertionsTransport.call("readState", {});
  assert.equal(darwinDnd.state, "dnd");
  assert.equal(darwinDnd.idleBucket, "1-5m");
  assert.equal(darwinDnd.focusModeActive, true);
  assert.equal(darwinDnd.screenLocked, false);
  assert.equal(darwinDnd.quantized, true);
  assert.equal(darwinDnd.platform, "darwin");
  assert.equal(darwinDnd.source, "darwin-ioreg");
  assert.equal(typeof darwinDnd.measuredAt, "number");
  const serialized = JSON.stringify(darwinDnd);
  assert.equal(serialized.includes("work-secret-project"), false);
  assert.equal(serialized.includes("Deep Work"), false);
  assert.equal(serialized.includes("95000000000"), false);

  // Darwin TCC EPERM on Assertions.json falls back cleanly to defaults read + CGSSessionScreenIsLocked
  const darwinLockedTransport = createOsPresenceTransport({
    platform: "darwin",
    readFileImpl: async () => {
      const err = new Error("EPERM: operation not permitted");
      err.code = "EPERM";
      throw err;
    },
    execImpl: async (cmd, args) => {
      if (cmd === "ioreg" && args.includes("IOHIDSystem")) {
        return { stdout: '    "HIDIdleTime" = 1200000000000' }; // 1200s -> 15m+
      }
      if (cmd === "ioreg" && args.includes("Root")) {
        return { stdout: '    "IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=1})' };
      }
      if (cmd === "defaults") {
        return { stdout: "1\n" };
      }
      throw new Error(`Unexpected command: ${cmd}`);
    },
  });

  const darwinLocked = await darwinLockedTransport.call("readState", {});
  assert.equal(darwinLocked.state, "locked");
  assert.equal(darwinLocked.idleBucket, "15m+");
  assert.equal(darwinLocked.focusModeActive, true);
  assert.equal(darwinLocked.screenLocked, true);
  assert.equal(darwinLocked.quantized, true);

  // Linux loginctl + gdbus probe
  const linuxTransport = createOsPresenceTransport({
    platform: "linux",
    execImpl: async (cmd, args) => {
      if (cmd === "loginctl") {
        return { stdout: "LockedHint=no\nIdleHint=yes\n" };
      }
      if (cmd === "gdbus" && args.includes("org.gnome.Mutter.IdleMonitor.GetIdletime")) {
        return { stdout: "(uint64 360000,)\n" }; // 360s -> 5-15m
      }
      if (cmd === "gdbus" && args.includes("org.freedesktop.ScreenSaver.GetActive")) {
        return { stdout: "(false,)\n" };
      }
      throw new Error("unavailable");
    },
  });

  const linuxIdle = await linuxTransport.call("readState", {});
  assert.equal(linuxIdle.state, "idle");
  assert.equal(linuxIdle.idleBucket, "5-15m");
  assert.equal(linuxIdle.screenLocked, false);
  assert.equal(linuxIdle.focusModeActive, false);
  assert.equal(linuxIdle.quantized, true);
  assert.equal(linuxIdle.platform, "linux");
  assert.equal(linuxIdle.source, "linux-loginctl+gdbus");

  // Linux fallback when all probes fail
  const linuxFallbackTransport = createOsPresenceTransport({
    platform: "linux",
    execImpl: async () => {
      throw new Error("ENOENT");
    },
  });
  const linuxFallback = await linuxFallbackTransport.call("readState", {});
  assert.equal(linuxFallback.state, "active");
  assert.equal(linuxFallback.idleBucket, "active");
  assert.equal(linuxFallback.quantized, true);
  assert.equal(linuxFallback.source, "linux-fallback");

  // win32 safe default active fallback
  const winTransport = createOsPresenceTransport({ platform: "win32" });
  const winState = await winTransport.call("readState", {});
  assert.equal(winState.state, "active");
  assert.equal(winState.idleBucket, "active");
  assert.equal(winState.focusModeActive, false);
  assert.equal(winState.screenLocked, false);
  assert.equal(winState.quantized, true);
  assert.equal(winState.platform, "win32");
  assert.equal(winState.source, "fallback-win32");

  // Unknown method and subscription rejection
  await assert.rejects(() => winTransport.call("bogusMethod", {}), /Unsupported os-presence method/);
  assert.throws(() => winTransport.subscribe("bogusSub", {}, () => {}), /Unsupported os-presence subscription/);
});

test("live osPresenceTransport.call('readState') and subscribe('watch') emit quantized snapshots and stop cleanly", async () => {
  assert.equal(osPresenceTransport.name, "os-presence");
  assert.equal(osPresenceTransport.schemaVersion, 1);
  assert.ok(osPresenceTransport.description.length > 0);
  assert.ok(osPresenceTransport.schemaText.includes("readState"));
  assert.ok(osPresenceTransport.schemaText.includes("watch"));

  const live = await osPresenceTransport.call("readState", {});
  assert.ok(["locked", "dnd", "idle", "active"].includes(live.state));
  assert.ok(["active", "1-5m", "5-15m", "15m+"].includes(live.idleBucket));
  assert.equal(typeof live.focusModeActive, "boolean");
  assert.equal(typeof live.screenLocked, "boolean");
  assert.equal(live.quantized, true);
  assert.equal(live.platform, process.platform);
  assert.equal(typeof live.source, "string");
  assert.equal(typeof live.measuredAt, "number");
  assert.deepEqual(
    Object.keys(live).sort(),
    ["focusModeActive", "idleBucket", "measuredAt", "platform", "quantized", "screenLocked", "source", "state"],
  );

  // Test subscribe('watch') prompt initial emission + cleanup stop (clamped below 1000ms)
  const received = [];
  let stop;
  await new Promise((resolve, reject) => {
    const failTimer = setTimeout(() => reject(new Error("watch did not emit initial snapshot")), 2000);
    stop = osPresenceTransport.subscribe("watch", { intervalMs: 50 }, (reading) => {
      received.push(reading);
      if (received.length === 1) {
        clearTimeout(failTimer);
        resolve();
      }
    });
  });

  assert.equal(received.length, 1);
  assert.equal(received[0].quantized, true);
  assert.ok(["locked", "dnd", "idle", "active"].includes(received[0].state));

  // Wait 200ms while still active: clamped intervalMs >= 1000 means no second emission yet
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(received.length, 1);

  // Wait for the clamped 1000ms interval tick to verify periodic polling
  await new Promise((r) => setTimeout(r, 950));
  assert.ok(received.length >= 2, `expected periodic poll emission, got ${received.length}`);

  // Stop via cleanup function and ensure no further emissions
  stop();
  const countAtStop = received.length;
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(received.length, countAtStop);

  // Test stopping via AbortSignal
  const ac = new AbortController();
  const abortReceived = [];
  const mockTransport = createOsPresenceTransport({ platform: "win32" });
  await new Promise((resolve, reject) => {
    const failTimer = setTimeout(() => reject(new Error("abort watch did not emit initial snapshot")), 1000);
    mockTransport.subscribe(
      "watch",
      { intervalMs: 1000 },
      (reading) => {
        abortReceived.push(reading);
        if (abortReceived.length === 1) {
          clearTimeout(failTimer);
          resolve();
        }
      },
      ac.signal,
    );
  });

  assert.equal(abortReceived.length, 1);
  ac.abort();
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(abortReceived.length, 1);
});
