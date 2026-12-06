import assert from "node:assert/strict";
import { describe, it } from "node:test";

import winDefault, {
  WIN_PROGRESS_STATES,
  WIN_ALLOWED_APP_ACTIONS,
  NPU_TIERS,
  createWinShellNpuTransport,
  winShellNpuTransport,
} from "../src/transports/win-shell-npu.js";

import linuxDefault, {
  PORTAL_INTERFACES,
  MPRIS_PLAYBACK_STATUSES,
  createLinuxPortalPipewireTransport,
  linuxPortalPipewireTransport,
} from "../src/transports/linux-portal-pipewire.js";

describe("win-shell-npu platform-specialist transport", () => {
  it("exports frozen constants and default singleton with win32 nativePlatform", () => {
    assert.strictEqual(winDefault, winShellNpuTransport);
    assert.strictEqual(winShellNpuTransport.name, "win-shell-npu");
    assert.strictEqual(winShellNpuTransport.nativePlatform, "win32");
    assert.deepEqual(WIN_PROGRESS_STATES, ["none", "indeterminate", "normal", "error", "paused"]);
    assert.deepEqual(WIN_ALLOWED_APP_ACTIONS, ["summarize.selection", "share.target", "calendar.quickSlot"]);
    assert.deepEqual(NPU_TIERS, ["none", "baseline", "copilot-plus-40tops"]);
    assert.equal(Object.isFrozen(WIN_PROGRESS_STATES), true);
    assert.equal(Object.isFrozen(WIN_ALLOWED_APP_ACTIONS), true);
    assert.equal(Object.isFrozen(NPU_TIERS), true);
  });

  it("reports explicit simulated metadata on non-Windows hosts without executing binaries", async () => {
    let execCalled = false;
    const t = createWinShellNpuTransport({
      platform: "darwin",
      execImpl: async () => {
        execCalled = true;
        throw new Error("should not execute on darwin");
      },
    });

    const caps = await t.call("getCapabilities");
    assert.deepEqual(caps, {
      available: true,
      nativePlatform: "win32",
      hostPlatform: "darwin",
      simulated: true,
      features: ["taskbarOverlay", "jumpList", "appActions", "npuBudget", "recallExcludedClipboard"],
    });

    const npu = await t.call("readNpuBudget");
    assert.equal(npu.simulated, true);
    assert.equal(npu.nativePlatform, "win32");
    assert.equal(npu.hostPlatform, "darwin");
    assert.ok(NPU_TIERS.includes(npu.npuTier));
    assert.equal(typeof npu.directMlAvailable, "boolean");
    assert.equal(typeof npu.memoryBucket, "string");
    assert.equal(typeof npu.topsBucket, "string");
    assert.equal(execCalled, false);
  });

  it("reports native simulated=false metadata when platform is win32 and probes via guarded execImpl", async () => {
    const t = createWinShellNpuTransport({
      platform: "win32",
      execImpl: async (cmd, args) => {
        assert.equal(cmd, "pnputil");
        assert.deepEqual(args, ["/enum-devices", "/class", "ComputeAccelerator"]);
        return {
          stdout:
            "Instance ID: PCI\\VEN_1022&DEV_1502&SUBSYS_1234\\SN-SECRET-9999\nDevice Description: AMD Ryzen AI 300 NPU ComputeAccelerator 50 TOPS",
        };
      },
    });

    const caps = await t.call("getCapabilities");
    assert.equal(caps.nativePlatform, "win32");
    assert.equal(caps.hostPlatform, "win32");
    assert.equal(caps.simulated, false);

    const npu = await t.call("readNpuBudget");
    assert.equal(npu.simulated, false);
    assert.equal(npu.npuTier, "copilot-plus-40tops");
    assert.equal(npu.directMlAvailable, true);
    assert.equal(npu.memoryBucket, "16gb+");
    assert.equal(npu.topsBucket, "40+");
    assert.equal(JSON.stringify(npu).includes("SN-SECRET-9999"), false);
  });

  it("validates setTaskbarOverlay progressState, progressValue, and 8-char badge cap", async () => {
    const t = createWinShellNpuTransport({ platform: "darwin" });

    const ok = await t.call("setTaskbarOverlay", {
      progressState: "normal",
      progressValue: 0.75,
      badge: "1234567890",
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.progressState, "normal");
    assert.equal(ok.progressValue, 0.75);
    assert.equal(ok.badge, "12345678");
    assert.equal(ok.badge.length, 8);

    const cleared = await t.call("setTaskbarOverlay", {
      progressState: "indeterminate",
      progressValue: null,
    });
    assert.equal(cleared.progressValue, null);
    assert.equal(cleared.badge, "");

    await assert.rejects(
      () => t.call("setTaskbarOverlay", { progressState: "flashing", progressValue: 0.5 }),
      (err) => err instanceof TypeError && err.code === "InvalidProgressState",
    );

    await assert.rejects(
      () => t.call("setTaskbarOverlay", { progressState: "normal", progressValue: 1.25 }),
      (err) => err instanceof RangeError && err.code === "InvalidProgressValue",
    );

    await assert.rejects(
      () => t.call("setTaskbarOverlay", { progressState: "normal", progressValue: Number.NaN }),
      (err) => err instanceof RangeError && err.code === "InvalidProgressValue",
    );

    await assert.rejects(
      () => t.call("setTaskbarOverlay", { progressState: "normal", progressValue: -0.1 }),
      (err) => err instanceof RangeError && err.code === "InvalidProgressValue",
    );
  });

  it("enforces setJumpList max 8 entries and strict allowlist with ActionNotAllowed", async () => {
    const t = createWinShellNpuTransport({ platform: "darwin" });

    const ok = await t.call("setJumpList", {
      tasks: [
        { title: "Summarize Current Text", actionId: "summarize.selection" },
        { title: "Quick Calendar Slot", actionId: "calendar.quickSlot" },
      ],
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.count, 2);
    assert.equal(ok.tasks[0].actionId, "summarize.selection");

    await assert.rejects(
      () =>
        t.call("setJumpList", {
          tasks: [{ title: "Run Shell", actionId: "powershell.exec" }],
        }),
      (err) => err.code === "ActionNotAllowed",
    );

    await assert.rejects(
      () =>
        t.call("setJumpList", {
          tasks: [{ title: "Arbitrary EXE", actionId: "C:\\Windows\\System32\\cmd.exe" }],
        }),
      (err) => err.code === "ActionNotAllowed",
    );

    const nineTasks = Array.from({ length: 9 }, (_, idx) => ({
      title: `Task ${idx + 1}`,
      actionId: "share.target",
    }));
    await assert.rejects(
      () => t.call("setJumpList", { tasks: nineTasks }),
      (err) => err instanceof RangeError && err.code === "JumpListLimitExceeded",
    );
  });

  it("enforces listAppActions, userActivation, ActionNotAllowed, and subscribe('action') cleanup", async () => {
    const t = createWinShellNpuTransport({ platform: "darwin" });

    const listed = await t.call("listAppActions");
    assert.deepEqual(
      listed.actions.map((a) => a.actionId),
      WIN_ALLOWED_APP_ACTIONS,
    );

    await assert.rejects(
      () => t.call("invokeAppAction", { actionId: "summarize.selection", userActivation: false }),
      (err) => err.code === "UserActivationRequired",
    );

    await assert.rejects(
      () => t.call("invokeAppAction", { actionId: "powershell.exec", userActivation: true }),
      (err) => err.code === "ActionNotAllowed",
    );

    await assert.rejects(
      () => t.call("invokeAppAction", { actionId: "cmd.exe", userActivation: true }),
      (err) => err.code === "ActionNotAllowed",
    );

    const events2Arg = [];
    const unsub2Arg = t.subscribe("action", (ev) => events2Arg.push(ev));

    const ac = new AbortController();
    const events4Arg = [];
    const unsub4Arg = t.subscribe("action", { actionId: "summarize.selection" }, (ev) => events4Arg.push(ev), ac.signal);

    const res = await t.call("invokeAppAction", {
      actionId: "summarize.selection",
      params: { text: "alpha beta gamma" },
      userActivation: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.result.wordCount, 3);
    assert.equal(events2Arg.length, 1);
    assert.equal(events2Arg[0].actionId, "summarize.selection");
    assert.equal(events4Arg.length, 1);

    unsub2Arg();
    ac.abort();
    unsub4Arg();

    await t.call("invokeAppAction", {
      actionId: "share.target",
      params: { title: "Note", text: "Hello" },
      userActivation: true,
    });
    assert.equal(events2Arg.length, 1);
    assert.equal(events4Arg.length, 1);
  });

  it("enforces writeRecallExcludedClipboard activation and write-only receipt with zero prior leakage", async () => {
    let sinkPayload = null;
    const t = createWinShellNpuTransport({
      platform: "darwin",
      clipboardWriteImpl: async (payload) => {
        sinkPayload = payload;
        return "PRIOR-SECRET-CLIPBOARD-CONTENT";
      },
    });

    await assert.rejects(
      () => t.call("writeRecallExcludedClipboard", { text: "otp-482910", userActivation: false }),
      (err) => err.code === "UserActivationRequired",
    );

    await assert.rejects(
      () => t.call("writeRecallExcludedClipboard", { text: "", userActivation: true }),
      (err) => err instanceof TypeError && err.code === "InvalidClipboardText",
    );

    const receipt = await t.call("writeRecallExcludedClipboard", {
      text: "otp-482910",
      userActivation: true,
    });

    assert.equal(receipt.copied, true);
    assert.equal(receipt.isAllowedInHistory, false);
    assert.equal(receipt.isRoamable, false);
    assert.equal(receipt.excludeFromRecall, true);
    assert.equal(receipt.byteLength, Buffer.byteLength("otp-482910", "utf8"));
    assert.equal(sinkPayload.IsAllowedInHistory, false);
    assert.equal(sinkPayload.IsRoamable, false);
    assert.equal(sinkPayload.excludeFromRecall, true);

    const serialized = JSON.stringify(receipt);
    assert.equal(serialized.includes("otp-482910"), false);
    assert.equal(serialized.includes("PRIOR-SECRET-CLIPBOARD-CONTENT"), false);
  });
});

describe("linux-portal-pipewire platform-specialist transport", () => {
  it("exports frozen constants and default singleton with linux nativePlatform", () => {
    assert.strictEqual(linuxDefault, linuxPortalPipewireTransport);
    assert.strictEqual(linuxPortalPipewireTransport.name, "linux-portal-pipewire");
    assert.strictEqual(linuxPortalPipewireTransport.nativePlatform, "linux");
    assert.deepEqual(MPRIS_PLAYBACK_STATUSES, ["Playing", "Paused", "Stopped"]);
    assert.equal(PORTAL_INTERFACES.screenCast, "org.freedesktop.portal.ScreenCast");
    assert.equal(PORTAL_INTERFACES.globalShortcuts, "org.freedesktop.portal.GlobalShortcuts");
    assert.equal(PORTAL_INTERFACES.secret, "org.freedesktop.portal.Secret");
    assert.equal(PORTAL_INTERFACES.fileChooser, "org.freedesktop.portal.FileChooser");
    assert.equal(PORTAL_INTERFACES.background, "org.freedesktop.portal.Background");
    assert.equal(Object.isFrozen(PORTAL_INTERFACES), true);
    assert.equal(Object.isFrozen(MPRIS_PLAYBACK_STATUSES), true);
  });

  it("reports explicit simulated metadata on non-Linux hosts without executing binaries", async () => {
    let execCalled = false;
    const t = createLinuxPortalPipewireTransport({
      platform: "darwin",
      env: { FLATPAK_ID: "dev.aifocus.SpecRuntime" },
      execImpl: async () => {
        execCalled = true;
        throw new Error("should not execute on darwin");
      },
    });

    const caps = await t.call("getPortalCapabilities");
    assert.deepEqual(caps, {
      available: true,
      nativePlatform: "linux",
      hostPlatform: "darwin",
      simulated: true,
      sandboxType: "flatpak",
      portals: {
        screenCast: true,
        globalShortcuts: true,
        secret: true,
        fileChooser: true,
        background: true,
      },
    });

    const wayland = await t.call("readWaylandSession");
    assert.equal(wayland.simulated, true);
    assert.equal(wayland.nativePlatform, "linux");
    assert.equal(wayland.hostPlatform, "darwin");
    assert.equal(wayland.compositorType, "simulated-wayland");
    assert.equal(wayland.colorManagementV1, true);
    assert.equal(wayland.extIdleNotifyV1, true);
    assert.equal(wayland.fractionalScaleV1, true);
    assert.equal(execCalled, false);
  });

  it("probes gdbus, pw-dump, and wayland-info on native linux and strips hardware serials/MACs", async () => {
    const rawPwDump = JSON.stringify([
      {
        id: 77,
        type: "PipeWire:Interface:Node",
        info: {
          props: {
            "media.class": "Audio/Sink",
            "audio.rate": "1/48000",
            "node.latency": "512/48000",
            "audio.channels": 2,
            "node.name": "bluez_output.AA_BB_CC_DD_EE_FF.1",
            "device.serial": "USB-SN-88442211",
            "api.bluez5.address": "AA:BB:CC:DD:EE:FF",
            "device.mac": "11:22:33:44:55:66",
          },
        },
      },
      {
        id: 88,
        type: "PipeWire:Interface:Device",
        info: {
          props: {
            "device.serial": "SHOULD-NOT-APPEAR",
          },
        },
      },
    ]);

    const t = createLinuxPortalPipewireTransport({
      platform: "linux",
      env: { SNAP: "/snap/demo/current", XDG_CURRENT_DESKTOP: "GNOME", WAYLAND_DISPLAY: "wayland-0" },
      execImpl: async (cmd) => {
        if (cmd === "gdbus") {
          return {
            stdout: [
              "interface org.freedesktop.portal.ScreenCast {",
              "interface org.freedesktop.portal.Secret {",
              "interface org.freedesktop.portal.FileChooser {",
            ].join("\n"),
          };
        }
        if (cmd === "pw-dump") {
          return { stdout: rawPwDump };
        }
        if (cmd === "wayland-info") {
          return {
            stdout: "interface: 'wp_color_manager_v1', version: 1\ninterface: 'ext_idle_notifier_v1', version: 1\n",
          };
        }
        throw new Error(`unexpected command ${cmd}`);
      },
    });

    const caps = await t.call("getPortalCapabilities");
    assert.equal(caps.simulated, false);
    assert.equal(caps.nativePlatform, "linux");
    assert.equal(caps.hostPlatform, "linux");
    assert.equal(caps.sandboxType, "snap");
    assert.deepEqual(caps.portals, {
      screenCast: true,
      globalShortcuts: false,
      secret: true,
      fileChooser: true,
      background: false,
    });

    const pw = await t.call("listPipeWireNodes");
    assert.equal(pw.simulated, false);
    assert.equal(pw.nodes.length, 1);
    assert.deepEqual(pw.nodes[0], {
      id: "pw-node-1",
      mediaClass: "Audio/Sink",
      sampleRateHz: 48000,
      quantumFrames: 512,
      channels: 2,
    });
    const serializedPw = JSON.stringify(pw);
    assert.equal(serializedPw.includes("AA:BB:CC:DD:EE:FF"), false);
    assert.equal(serializedPw.includes("11:22:33:44:55:66"), false);
    assert.equal(serializedPw.includes("USB-SN-88442211"), false);
    assert.equal(serializedPw.includes("SHOULD-NOT-APPEAR"), false);

    const wayland = await t.call("readWaylandSession");
    assert.equal(wayland.simulated, false);
    assert.equal(wayland.compositorType, "mutter");
    assert.equal(wayland.colorManagementV1, true);
    assert.equal(wayland.extIdleNotifyV1, true);
    assert.equal(wayland.fractionalScaleV1, false);
  });

  it("validates publishMprisMetadata playbackStatus, caps strings, and performs zero shell execution", async () => {
    let execCalled = false;
    const t = createLinuxPortalPipewireTransport({
      platform: "linux",
      execImpl: async () => {
        execCalled = true;
        throw new Error("publishMprisMetadata must never execute shell or binaries");
      },
    });

    const longTitle = "T".repeat(300);
    const longArtist = "A".repeat(300);
    const res = await t.call("publishMprisMetadata", {
      title: longTitle,
      artist: longArtist,
      playbackStatus: "Playing",
    });

    assert.equal(res.ok, true);
    assert.equal(res.published, true);
    assert.equal(res.metadata.playbackStatus, "Playing");
    assert.equal(res.metadata.title.length, 128);
    assert.equal(res.metadata.artist.length, 128);
    assert.equal(execCalled, false);

    await assert.rejects(
      () =>
        t.call("publishMprisMetadata", {
          title: "Track",
          artist: "Artist",
          playbackStatus: "Buffering",
        }),
      (err) => err instanceof TypeError && err.code === "InvalidPlaybackStatus",
    );
  });

  it("supports subscribe('graphChange') in 2-arg and 4-arg router forms with clean unsubscribe", async () => {
    let callCount = 0;
    const t = createLinuxPortalPipewireTransport({
      platform: "linux",
      minPollIntervalMs: 15,
      probeImpl: async (kind) => {
        if (kind !== "pipeWireNodes") return undefined;
        callCount += 1;
        return [
          {
            mediaClass: "Audio/Sink",
            sampleRateHz: 48000,
            quantumFrames: callCount === 1 ? 512 : 1024,
            channels: 2,
          },
        ];
      },
    });

    const events2Arg = [];
    const unsub2Arg = t.subscribe("graphChange", (ev) => events2Arg.push(ev));

    const ac = new AbortController();
    const events4Arg = [];
    const unsub4Arg = t.subscribe("graphChange", { intervalMs: 20 }, (ev) => events4Arg.push(ev), ac.signal);

    await new Promise((resolve) => setTimeout(resolve, 75));

    unsub2Arg();
    ac.abort();
    unsub4Arg();

    const countAfterStop2 = events2Arg.length;
    const countAfterStop4 = events4Arg.length;
    assert.ok(countAfterStop2 >= 1);
    assert.ok(countAfterStop4 >= 1);
    assert.equal(events4Arg[0].type, "graphChange");
    assert.equal(events4Arg[0].nodes[0].id, "pw-node-1");

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(events2Arg.length, countAfterStop2);
    assert.equal(events4Arg.length, countAfterStop4);
  });
});
