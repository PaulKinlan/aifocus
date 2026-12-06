import assert from "node:assert/strict";
import test from "node:test";

import defaultDisplayTransport, {
  createOsDisplayGeometryTransport,
  DEFAULT_FALLBACK_SCREENS,
  osDisplayGeometryTransport,
  parseDisplayHelperJson,
} from "../src/transports/os-display-geometry.js";
import defaultAudioTransport, {
  createOsAudioStateTransport,
  DEFAULT_AUDIO_STATE,
  osAudioStateTransport,
  parseSystemProfilerAudioJson,
} from "../src/transports/os-audio-state.js";

test("parseDisplayHelperJson parses HDR multi-monitor JSON, headless fallback, and rejects corrupt input", () => {
  const sample = JSON.stringify({
    available: true,
    platform: "darwin",
    screens: [
      {
        id: 1,
        name: "Built-in Retina Display",
        widthPx: 3456,
        heightPx: 2234,
        scaleFactor: 2,
        refreshHz: 120,
        maxExtendedDynamicRange: 16,
        hdrCapable: true,
        isPrimary: true,
        bounds: { x: 0, y: 0, width: 1728, height: 1117 },
        physicalWidthMm: 344,
        physicalHeightMm: 223,
      },
      {
        id: 2,
        name: "Studio Display",
        widthPx: 5120,
        heightPx: 2880,
        scaleFactor: 2,
        refreshHz: 60,
        maxExtendedDynamicRange: 1,
        hdrCapable: false,
        isPrimary: false,
      },
    ],
  });

  const parsed = parseDisplayHelperJson(`${sample}\n`);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.available, true);
  assert.equal(parsed.platform, "darwin");
  assert.equal(parsed.screens.length, 2);

  assert.equal(parsed.screens[0].hdrCapable, true);
  assert.equal(parsed.screens[0].maxExtendedDynamicRange, 16);
  assert.equal(parsed.screens[0].refreshHz, 120);
  assert.equal(parsed.screens[0].scaleFactor, 2);
  assert.deepEqual(parsed.screens[0].bounds, { x: 0, y: 0, width: 1728, height: 1117 });

  // Secondary screen derives horizontal arrangement bounds from primary bounds when omitted.
  assert.equal(parsed.screens[1].hdrCapable, false);
  assert.equal(parsed.screens[1].isPrimary, false);
  assert.deepEqual(parsed.screens[1].bounds, { x: 1728, y: 0, width: 2560, height: 1440 });

  const headless = parseDisplayHelperJson(
    JSON.stringify({
      available: false,
      platform: "darwin",
      screens: [],
      reason: "no-active-displays",
    }),
  );
  assert.deepEqual(headless, {
    ok: true,
    available: false,
    platform: "darwin",
    screens: [],
    reason: "no-active-displays",
  });

  for (const bad of ["", "   ", "{bad-json", "null", "[]", "123", undefined]) {
    const res = parseDisplayHelperJson(bad);
    assert.equal(res.ok, false);
    assert.equal(res.available, false);
    assert.deepEqual(res.screens, []);
    assert.equal(res.reason, "invalid-helper-json");
  }
});

test("os-display-geometry readDisplays invokes darwin helper when present and handles fallbacks", async () => {
  const execCalls = [];
  const transport = createOsDisplayGeometryTransport({
    platform: "darwin",
    helperBinPath: "/mock/helpers/bin/macos-display",
    existsSyncImpl: (p) => p === "/mock/helpers/bin/macos-display",
    nowFn: () => 1_700_000_000_000,
    execImpl: async (file, argv, opts) => {
      execCalls.push({ file, argv, opts });
      return {
        stdout: JSON.stringify({
          available: true,
          platform: "darwin",
          screens: [
            {
              id: 10,
              name: "Liquid Retina XDR",
              widthPx: 3024,
              heightPx: 1964,
              scaleFactor: 2,
              refreshHz: 120,
              maxExtendedDynamicRange: 8.5,
              hdrCapable: true,
              isPrimary: true,
              bounds: { x: 0, y: 0, width: 1512, height: 982 },
            },
            {
              id: 20,
              name: "Pro Display XDR",
              widthPx: 6016,
              heightPx: 3384,
              scaleFactor: 2,
              refreshHz: 60,
              maxExtendedDynamicRange: 16,
              hdrCapable: true,
              isPrimary: false,
              bounds: { x: 1512, y: 0, width: 3008, height: 1692 },
            },
          ],
        }),
      };
    },
  });

  assert.equal(transport.name, "os-display-geometry");
  assert.equal(transport.schemaVersion, 1);
  assert.match(transport.schemaText, /readDisplays/);

  const topo = await transport.call("readDisplays", {});
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].file, "/mock/helpers/bin/macos-display");
  assert.deepEqual(execCalls[0].argv, []);
  assert.equal(topo.available, true);
  assert.equal(topo.platform, "darwin");
  assert.equal(topo.source, "macos-display-helper");
  assert.equal(topo.screenCount, 2);
  assert.equal(topo.isMultiMonitor, true);
  assert.equal(topo.hdrCapable, true);
  assert.equal(topo.maxExtendedDynamicRange, 16);
  assert.equal(topo.primaryScreenId, 10);
  assert.equal(topo.measuredAt, 1_700_000_000_000);

  // Missing helper binary falls back cleanly without spawning a process.
  const missingHelper = createOsDisplayGeometryTransport({
    platform: "darwin",
    helperBinPath: "/does/not/exist/macos-display",
    existsSyncImpl: () => false,
    execImpl: async () => {
      throw new Error("should not be called when binary is missing");
    },
  });
  const darwinFallback = await missingHelper.call("readDisplays", {});
  assert.equal(darwinFallback.available, true);
  assert.equal(darwinFallback.source, "darwin-fallback");
  assert.equal(darwinFallback.screenCount, DEFAULT_FALLBACK_SCREENS.length);

  // Corrupt helper output or exec error falls back cleanly.
  const failingHelper = createOsDisplayGeometryTransport({
    platform: "darwin",
    helperBinPath: "/mock/macos-display",
    existsSyncImpl: () => true,
    execImpl: async () => {
      throw new Error("ETIMEDOUT");
    },
  });
  const errorFallback = await failingHelper.call("readDisplays", {});
  assert.equal(errorFallback.source, "darwin-fallback");
  assert.equal(errorFallback.screenCount, 1);

  // Linux and Windows deterministic cross-platform fallbacks.
  const linuxTransport = createOsDisplayGeometryTransport({ platform: "linux" });
  const linuxTopo = await linuxTransport.call("readDisplays", {});
  assert.equal(linuxTopo.platform, "linux");
  assert.equal(linuxTopo.source, "linux-fallback");
  assert.equal(linuxTopo.isMultiMonitor, false);

  const winTransport = createOsDisplayGeometryTransport({ platform: "win32" });
  const winTopo = await winTransport.call("readDisplays", {});
  assert.equal(winTopo.platform, "win32");
  assert.equal(winTopo.source, "win32-fallback");
  assert.equal(winTopo.screens[0].widthPx, 1920);
});

test("os-display-geometry subscribe('change') notifies listeners and cleans up on unsubscribe", async () => {
  const transport = createOsDisplayGeometryTransport({
    platform: "linux",
    mockState: {
      screens: [
        {
          id: "disp-1",
          name: "Primary SDR",
          widthPx: 1920,
          heightPx: 1080,
          scaleFactor: 1,
          refreshHz: 60,
          maxExtendedDynamicRange: 1,
          hdrCapable: false,
          isPrimary: true,
        },
      ],
    },
  });

  const initial = await transport.call("readDisplays", {});
  assert.equal(initial.source, "mock-fixture");
  assert.equal(initial.hdrCapable, false);

  const received = [];
  const unsubscribe = transport.subscribe("change", (snapshot) => {
    received.push(snapshot);
  });

  // Also test TransportRouter 4-argument subscribe signature with AbortSignal.
  const ac = new AbortController();
  const routerReceived = [];
  transport.subscribe(
    "change",
    {},
    (snapshot) => {
      routerReceived.push(snapshot);
    },
    ac.signal,
  );

  await transport.call("setMockState", {
    screens: [
      {
        id: "disp-1",
        name: "Primary HDR",
        widthPx: 3840,
        heightPx: 2160,
        scaleFactor: 2,
        refreshHz: 120,
        maxExtendedDynamicRange: 4,
        hdrCapable: true,
        isPrimary: true,
      },
      {
        id: "disp-2",
        name: "Side Portrait",
        widthPx: 1440,
        heightPx: 2560,
        scaleFactor: 1,
        refreshHz: 60,
        maxExtendedDynamicRange: 1,
        hdrCapable: false,
        isPrimary: false,
      },
    ],
  });

  assert.equal(received.length, 1);
  assert.equal(routerReceived.length, 1);
  assert.equal(received[0].isMultiMonitor, true);
  assert.equal(received[0].hdrCapable, true);
  assert.equal(received[0].maxExtendedDynamicRange, 4);

  unsubscribe();
  ac.abort();

  await transport.call("setMockState", {
    screens: [
      {
        id: "disp-1",
        name: "Primary Only",
        widthPx: 1920,
        heightPx: 1080,
        scaleFactor: 1,
        refreshHz: 60,
        maxExtendedDynamicRange: 1,
        hdrCapable: false,
        isPrimary: true,
      },
    ],
  });

  assert.equal(received.length, 1);
  assert.equal(routerReceived.length, 1);

  await assert.rejects(
    () => transport.call("unknownMethod", {}),
    /Unsupported os-display-geometry method: unknownMethod/,
  );
  assert.throws(
    () => transport.subscribe("invalid", () => {}),
    /Unsupported os-display-geometry subscription: invalid/,
  );
});

test("parseSystemProfilerAudioJson extracts routes, devices, sample rate, and spatial support", () => {
  const airpodsJson = JSON.stringify({
    SPAudioDataType: [
      {
        _name: "Audio",
        _items: [
          {
            _name: "AirPods Pro",
            coreaudio_default_audio_output_device: "spaudio_yes",
            coreaudio_device_transport: "coreaudio_device_type_bluetooth",
            coreaudio_device_srate: 48000,
          },
          {
            _name: "MacBook Pro Microphone",
            coreaudio_default_audio_input_device: "spaudio_yes",
            coreaudio_input_source: "spaudio_internal_microphone",
            coreaudio_device_srate: 48000,
          },
        ],
      },
    ],
  });

  const parsed = parseSystemProfilerAudioJson(airpodsJson);
  assert.deepEqual(parsed, {
    ok: true,
    outputRoute: "bluetooth",
    inputDevice: "MacBook Pro Microphone",
    spatialAudioSupported: true,
    sampleRateHz: 48000,
    noiseSuppressionActive: true,
  });

  const usbJson = JSON.stringify({
    SPAudioDataType: [
      {
        _name: "Audio",
        _items: [
          {
            _name: "USB DAC",
            coreaudio_default_audio_output_device: "spaudio_yes",
            coreaudio_device_transport: "coreaudio_device_type_usb",
            coreaudio_device_srate: 96000,
          },
          {
            _name: "External USB Mic",
            coreaudio_default_audio_input_device: "spaudio_yes",
            coreaudio_device_srate: 44100,
          },
        ],
      },
    ],
  });

  const parsedUsb = parseSystemProfilerAudioJson(usbJson);
  assert.equal(parsedUsb.ok, true);
  assert.equal(parsedUsb.outputRoute, "usb");
  assert.equal(parsedUsb.inputDevice, "External USB Mic");
  assert.equal(parsedUsb.spatialAudioSupported, false);
  assert.equal(parsedUsb.sampleRateHz, 96000);
  assert.equal(parsedUsb.noiseSuppressionActive, false);

  for (const bad of ["", "{broken", "[]", "{}", JSON.stringify({ SPAudioDataType: [] })]) {
    assert.deepEqual(parseSystemProfilerAudioJson(bad), { ok: false });
  }
});

test("os-audio-state readAudioState supports darwin probe, timeout fallback, and deterministic non-darwin state", async () => {
  const execCalls = [];
  const darwinTransport = createOsAudioStateTransport({
    platform: "darwin",
    nowFn: () => 1_700_000_001_000,
    execImpl: async (file, argv, opts) => {
      execCalls.push({ file, argv, opts });
      return {
        stdout: JSON.stringify({
          SPAudioDataType: [
            {
              _name: "Audio",
              _items: [
                {
                  _name: "MacBook Pro Speakers",
                  coreaudio_default_audio_output_device: "spaudio_yes",
                  coreaudio_device_transport: "coreaudio_device_type_builtin",
                  coreaudio_device_srate: 48000,
                },
                {
                  _name: "MacBook Pro Microphone",
                  coreaudio_default_audio_input_device: "spaudio_yes",
                  coreaudio_device_srate: 48000,
                },
              ],
            },
          ],
        }),
      };
    },
  });

  assert.equal(darwinTransport.name, "os-audio-state");
  assert.equal(darwinTransport.schemaVersion, 1);
  assert.match(darwinTransport.schemaText, /readAudioState/);
  assert.match(darwinTransport.schemaText, /syncMicMute/);

  const state = await darwinTransport.call("readAudioState", {});
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].file, "system_profiler");
  assert.deepEqual(execCalls[0].argv, ["SPAudioDataType", "-json"]);
  assert.equal(state.outputRoute, "built-in-speaker");
  assert.equal(state.inputDevice, "MacBook Pro Microphone");
  assert.equal(state.micMuted, false);
  assert.equal(state.spatialAudioSupported, true);
  assert.equal(state.sampleRateHz, 48000);
  assert.equal(typeof state.noiseSuppressionActive, "boolean");
  assert.equal(state.source, "darwin-system-profiler");
  assert.equal(state.measuredAt, 1_700_000_001_000);

  // Guarded failure fallback on darwin when probe fails.
  const failedProbe = createOsAudioStateTransport({
    platform: "darwin",
    execImpl: async () => {
      throw new Error("spawn ETIMEDOUT");
    },
  });
  const fallbackState = await failedProbe.call("readAudioState", {});
  assert.equal(fallbackState.source, "darwin-fallback");
  assert.equal(fallbackState.outputRoute, DEFAULT_AUDIO_STATE.outputRoute);
  assert.equal(fallbackState.sampleRateHz, DEFAULT_AUDIO_STATE.sampleRateHz);

  // Non-darwin does not spawn system_profiler.
  const linuxTransport = createOsAudioStateTransport({
    platform: "linux",
    execImpl: async () => {
      throw new Error("must not call system_profiler on linux");
    },
  });
  const linuxState = await linuxTransport.call("readAudioState", {});
  assert.equal(linuxState.platform, "linux");
  assert.equal(linuxState.source, "linux-fallback");
  assert.equal(linuxState.micMuted, false);
});

test("os-audio-state syncMicMute enforces UserActivationRequired and boolean validation", async () => {
  const transport = createOsAudioStateTransport({
    platform: "darwin",
    probeSystem: false,
    mockState: {
      outputRoute: "bluetooth",
      inputDevice: "AirPods Pro",
      micMuted: false,
      spatialAudioSupported: true,
      sampleRateHz: 48000,
      noiseSuppressionActive: true,
    },
  });

  // Missing or non-true userActivation must throw UserActivationRequired.
  for (const args of [
    { muted: true },
    { muted: true, userActivation: false },
    { muted: true, userActivation: "true" },
    { muted: true, userActivation: 1 },
    {},
  ]) {
    await assert.rejects(
      () => transport.call("syncMicMute", args),
      (err) => {
        assert.equal(err.code, "UserActivationRequired");
        assert.match(err.message, /UserActivationRequired/);
        return true;
      },
    );
  }

  // Non-boolean muted must throw TypeError with InvalidArgument code.
  await assert.rejects(
    () => transport.call("syncMicMute", { muted: "yes", userActivation: true }),
    (err) => {
      assert.ok(err instanceof TypeError);
      assert.equal(err.code, "InvalidArgument");
      return true;
    },
  );

  // State remains unchanged after rejected calls.
  const before = await transport.call("readAudioState", {});
  assert.equal(before.micMuted, false);

  const changeEvents = [];
  const unsubChange = transport.subscribe("change", (ev) => changeEvents.push(ev));

  const mutedRes = await transport.call("syncMicMute", { muted: true, userActivation: true });
  assert.equal(mutedRes.ok, true);
  assert.equal(mutedRes.micMuted, true);
  assert.equal(changeEvents.length, 1);
  assert.equal(changeEvents[0].micMuted, true);

  const afterMute = await transport.call("readAudioState", {});
  assert.equal(afterMute.micMuted, true);

  const unmutedRes = await transport.call("syncMicMute", { muted: false, userActivation: true });
  assert.equal(unmutedRes.ok, true);
  assert.equal(unmutedRes.micMuted, false);
  assert.equal(changeEvents.length, 2);
  assert.equal(changeEvents[1].micMuted, false);

  unsubChange();

  await transport.call("syncMicMute", { muted: true, userActivation: true });
  assert.equal(changeEvents.length, 2);
});

test("os-audio-state subscribe('headpose') delivers spatial head-pose deltas and unsubscribes cleanly", async () => {
  const transport = createOsAudioStateTransport({
    platform: "linux",
    nowFn: () => 1_700_000_002_000,
  });

  const directEvents = [];
  const unsubscribe = transport.subscribe("headpose", (pose) => {
    directEvents.push(pose);
  });

  const ac = new AbortController();
  const routerEvents = [];
  transport.subscribe(
    "headpose",
    {},
    (pose) => {
      routerEvents.push(pose);
    },
    ac.signal,
  );

  const emitted = await transport.call("emitHeadPose", {
    yawRad: 0.25,
    pitchRad: -0.1,
    rollRad: 0.05,
    confidence: 0.92,
  });

  assert.equal(emitted.yawRad, 0.25);
  assert.equal(emitted.pitchRad, -0.1);
  assert.equal(emitted.rollRad, 0.05);
  assert.equal(emitted.confidence, 0.92);
  assert.equal(emitted.timestamp, 1_700_000_002_000);
  assert.equal(directEvents.length, 1);
  assert.equal(routerEvents.length, 1);
  assert.deepEqual(directEvents[0], emitted);

  unsubscribe();
  ac.abort();

  await transport.call("emitHeadPose", { yawRad: 0.5, pitchRad: 0, rollRad: 0 });
  assert.equal(directEvents.length, 1);
  assert.equal(routerEvents.length, 1);

  await assert.rejects(
    () => transport.call("unsupportedOp", {}),
    /Unsupported os-audio-state method: unsupportedOp/,
  );
  assert.throws(
    () => transport.subscribe("unknown", () => {}),
    /Unsupported os-audio-state subscription: unknown/,
  );
});

test("singleton and default exports expose expected transport metadata", () => {
  assert.equal(osDisplayGeometryTransport, defaultDisplayTransport);
  assert.equal(osDisplayGeometryTransport.name, "os-display-geometry");
  assert.equal(osDisplayGeometryTransport.schemaVersion, 1);
  assert.equal(typeof osDisplayGeometryTransport.call, "function");
  assert.equal(typeof osDisplayGeometryTransport.subscribe, "function");

  assert.equal(osAudioStateTransport, defaultAudioTransport);
  assert.equal(osAudioStateTransport.name, "os-audio-state");
  assert.equal(osAudioStateTransport.schemaVersion, 1);
  assert.equal(typeof osAudioStateTransport.call, "function");
  assert.equal(typeof osAudioStateTransport.subscribe, "function");
});
