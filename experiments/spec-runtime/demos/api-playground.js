import { enhanceCodeEditor } from "./code-editor.js";

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k === "className") node.className = v;
    else if (k === "hidden") node.hidden = Boolean(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k.startsWith("aria-") || k.startsWith("data-") || k === "role") {
      node.setAttribute(k, String(v));
    } else if (k in node) {
      node[k] = v;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

function fmtJson(v) {
  try {
    return JSON.stringify(
      v,
      (_k, val) => {
        if (typeof val === "function") return "[Function]";
        if (val instanceof Uint8Array) return Array.from(val);
        return val;
      },
      2,
    );
  } catch {
    return String(v);
  }
}

export const API_SURFACE_CATALOG = [
  {
    key: "heart-rate",
    label: "Heart Rate (ble-gatt)",
    mountPath: "navigator.heartRate",
    transport: "ble-gatt",
    studioTemplate: "hr-sensor",
    tsShape: [
      "interface HeartRateMonitor extends EventTarget {",
      "  readonly bpm: number | null;",
      "  readonly sensorContact: boolean | null;",
      "  readonly rrIntervals: number[];",
      "  parseMeasurement(rawBytes: Uint8Array): { bpm: number; sensorContact: boolean | null; rrIntervals: number[] };",
      "  listDevices(options?: { mode?: 'simulator' | 'native' }): Promise<{ mode: string; state: string; devices: Array<{ id: string; name: string }> }>;",
      "  start(options?: { mode?: 'simulator' | 'native'; signal?: AbortSignal }): Promise<void>;",
      "  stop(): void;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "List BLE Devices + Parse 0x2A37",
        code: [
          'const devices = await callHost("ble-gatt", "listDevices", { mode: "simulator" });',
          'log("BLE devices:", devices);',
          "if (navigator.heartRate) {",
          "  return { devices, parsed: navigator.heartRate.parseMeasurement(new Uint8Array([0x06, 72])) };",
          "}",
          "return devices;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Invalid UUID Refusal",
        code: 'return await callHost("ble-gatt", "subscribeCharacteristic", { serviceUuid: "not-a-uuid", charUuid: "2A37" });',
      },
    },
  },
  {
    key: "haptics",
    label: "Haptics (macos-haptics)",
    mountPath: "navigator.haptics",
    transport: "macos-haptics",
    studioTemplate: "tactile-detent",
    tsShape: [
      "interface MacOSHaptics {",
      "  readonly patterns: ('generic' | 'alignment' | 'levelChange')[];",
      "  readonly lastTriggerAt: number | null;",
      "  pulse(pattern?: 'generic' | 'alignment' | 'levelChange'): Promise<{ ok: true; pattern: string; simulated: boolean; ts: number }>;",
      "  playPattern(patterns: string[], intervalMs?: number, options?: { signal?: AbortSignal }): Promise<object[]>;",
      "  stop(): void;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Pulse Alignment Detent",
        code: [
          'const res = await callHost("macos-haptics", "perform", { pattern: "alignment", userActivation: true });',
          'log("Taptic pulse:", res);',
          "return res;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Missing User Activation (Refused)",
        code: 'return await callHost("macos-haptics", "perform", { pattern: "generic", userActivation: false });',
      },
    },
  },
  {
    key: "thermal",
    label: "Thermal & Battery (macos-thermal)",
    mountPath: "navigator.thermal",
    transport: "macos-thermal",
    studioTemplate: "power-guard",
    tsShape: [
      "interface SystemThermal extends EventTarget {",
      "  readonly state: 'nominal' | 'fair' | 'serious' | 'critical';",
      "  readonly level: number;",
      "  readonly powerSource: 'ac' | 'battery' | 'unknown';",
      "  readonly batteryPercent: number | null;",
      "  readonly lowPowerMode: boolean;",
      "  read(): Promise<{ thermalState: string; thermalLevel: number; lowPowerMode: boolean; powerSource: string; batteryPercent: number | null }>;",
      "  watch(options?: { intervalMs?: number; signal?: AbortSignal }): Promise<void>;",
      "  stop(): void;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Thermal & Battery Snapshot",
        code: [
          'const snap = await callHost("macos-thermal", "readSnapshot", {});',
          'log("Thermal state:", snap.thermalState, "Battery:", snap.batteryPercent);',
          "return snap;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Unknown Method Refusal",
        code: 'return await callHost("macos-thermal", "readRawCpuTemp", {});',
      },
    },
  },
  {
    key: "ambient-light",
    label: "Ambient Light (macos-ambient-light)",
    mountPath: "navigator.ambientLight",
    transport: "macos-ambient-light",
    studioTemplate: "room-light",
    tsShape: [
      "interface QuantizedAmbientLight extends EventTarget {",
      "  readonly illuminance: 5 | 30 | 180 | 650 | 2500;",
      "  readonly level: 'dark' | 'dim' | 'indoor' | 'bright' | 'sunlight';",
      "  readonly quantized: true;",
      "  read(): Promise<{ illuminance: number; level: string; brightnessStep: number; quantized: true; source: string }>;",
      "  start(options?: { intervalMs?: number; signal?: AbortSignal }): Promise<void>;",
      "  stop(): void;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Quantized Lux Bucket",
        code: [
          'const reading = await callHost("macos-ambient-light", "readQuantized", {});',
          'log("Quantized bucket:", reading.level, reading.luxBucket, "lux");',
          "return reading;",
        ].join("\n"),
      },
      boundary: {
        label: "Verify Quantized Anti-Fingerprinting Buckets",
        code: [
          'const r = await callHost("macos-ambient-light", "readQuantized", {});',
          "const allowed = [5, 30, 180, 650, 2500];",
          "return { luxBucket: r.luxBucket, quantized: r.quantized, inAllowedSet: allowed.includes(r.luxBucket) };",
        ].join("\n"),
      },
    },
  },
  {
    key: "compute-pressure",
    label: "Compute Pressure (window.PressureObserver)",
    mountPath: "window.PressureObserver",
    transport: "macos-thermal",
    studioTemplate: "power-guard",
    tsShape: [
      "interface PressureRecord { readonly source: 'cpu'; readonly state: 'nominal' | 'fair' | 'serious' | 'critical'; readonly time: number; }",
      "declare class PressureObserver {",
      "  constructor(callback: (changes: PressureRecord[], observer: PressureObserver) => void);",
      "  static readonly knownSources: readonly ['cpu'];",
      "  observe(source: 'cpu', options?: { sampleInterval?: number }): Promise<void>;",
      "  takeRecords(): PressureRecord[];",
      "  disconnect(): void;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Inspect PressureObserver or Read Thermal",
        code: [
          "if (window.PressureObserver?.__specState) {",
          '  log("Lazy Proxy state:", window.PressureObserver.__specState());',
          "}",
          'return await callHost("macos-thermal", "readSnapshot", {});',
        ].join("\n"),
      },
      boundary: {
        label: "Test Unsupported Pressure Source",
        code: 'return await callHost("macos-thermal", "unsupportedMethod", {});',
      },
    },
  },
  {
    key: "window-api",
    label: "Dynamic Proxy (window.api.*)",
    mountPath: "window.api",
    transport: "macos-thermal",
    studioTemplate: "power-guard",
    tsShape: [
      "// Recursive Proxy intercepting arbitrary dot-path invocations:",
      "interface WindowApiProxy {",
      "  [namespace: string]: { [method: string]: (...args: unknown[]) => Promise<unknown> };",
      "  __inspect(): { materialized: Array<{ path: string; callCount: number; plan: object; code: string }> };",
      "  __exportSpec(dotPath: string): string | null;",
      "  __reset(): number;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Inspect Materialized window.api.* Calls",
        code: [
          "if (api?.system?.getThermalSummary) {",
          "  const summary = await api.system.getThermalSummary();",
          '  log("Discovered summary:", summary);',
          "  return { summary, inspected: api.__inspect() };",
          "}",
          'return await callHost("macos-thermal", "readSnapshot", {});',
        ].join("\n"),
      },
      boundary: {
        label: "Test Unsafe USB Firmware Refusal",
        code: [
          "if (api?.usb?.flashRawFirmware) {",
          "  return await api.usb.flashRawFirmware({ vendorId: 0x1234 });",
          "}",
          'return await callHost("os-security-devices", "requestSafeOperation", { deviceId: "fido2-usb-01", operation: "flashFirmware", userActivation: true });',
        ].join("\n"),
      },
    },
  },
  {
    key: "os-accelerator",
    label: "#5 Accelerator Budget (os-accelerator)",
    mountPath: "window.api.accelerator",
    transport: "os-accelerator",
    studioTemplate: "accelerator-budget",
    tsShape: [
      "interface AcceleratorBudgetAPI {",
      "  readBudget(): Promise<{",
      "    tier: 'low' | 'medium' | 'high' | 'ultra';",
      "    recommendedModelGb: 1 | 4 | 8 | 16;",
      "    backend: 'apple-metal' | 'vulkan' | 'dx12' | 'cpu-only';",
      "    unifiedMemory: boolean; quantized: true; platform: string; source: string; measuredAt: number;",
      "  }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Quantized Memory Budget",
        code: [
          'const budget = await callHost("os-accelerator", "readBudget", {});',
          'log("Tier:", budget.tier, "Recommended model:", budget.recommendedModelGb + "GB");',
          "return budget;",
        ].join("\n"),
      },
      boundary: {
        label: "Verify Raw Byte Counts Redacted",
        code: [
          'const b = await callHost("os-accelerator", "readBudget", {});',
          'return { quantized: b.quantized, tier: b.tier, hasRawBytes: "totalBytes" in b || "vramBytes" in b };',
        ].join("\n"),
      },
    },
  },
  {
    key: "os-presence",
    label: "#6 Focus & Presence (os-presence)",
    mountPath: "window.api.presence",
    transport: "os-presence",
    studioTemplate: "user-presence",
    tsShape: [
      "interface UserPresenceAPI {",
      "  readState(): Promise<{",
      "    state: 'active' | 'idle' | 'dnd' | 'locked';",
      "    idleBucket: 'active' | '1-5m' | '5-15m' | '15m+';",
      "    focusModeActive: boolean; screenLocked: boolean; quantized: true;",
      "  }>;",
      "  watch(opts?: { intervalMs?: number; signal?: AbortSignal }, cb?: (s: object) => void): Promise<{ stop(): void }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Coarse Focus & Presence State",
        code: [
          'const st = await callHost("os-presence", "readState", {});',
          'log("State:", st.state, "Focus:", st.focusModeActive);',
          "return st;",
        ].join("\n"),
      },
      boundary: {
        label: "Verify Zero App Bundle IDs or Raw Idle ns",
        code: [
          'const st = await callHost("os-presence", "readState", {});',
          'return { state: st.state, idleBucket: st.idleBucket, leaksBundleId: "bundleId" in st || "idleNs" in st };',
        ].join("\n"),
      },
    },
  },
  {
    key: "os-mdns",
    label: "#7 Local Discovery (os-mdns)",
    mountPath: "window.api.localDiscovery",
    transport: "os-mdns",
    studioTemplate: "local-discovery",
    tsShape: [
      "interface LocalDiscoveryAPI {",
      "  listServices(opts?: {",
      "    serviceType?: '_http._tcp' | '_ipp._tcp' | '_matter._tcp' | '_airplay._tcp' | '_googlecast._tcp';",
      "    mode?: 'simulator' | 'native';",
      "  }): Promise<{ mode: string; serviceType: string; redactedIps: true; devices: Array<{ id: string; name: string; domain: string; capabilities: string[] }> }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "List Allowlisted _matter._tcp Services",
        code: [
          'const res = await callHost("os-mdns", "listServices", { serviceType: "_matter._tcp", mode: "simulator" });',
          'log("Discovered:", res.devices.length, "IPs redacted:", res.redactedIps);',
          "return res;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Unlisted Service Type Refusal",
        code: 'return await callHost("os-mdns", "listServices", { serviceType: "_ssh._tcp", mode: "simulator" });',
      },
    },
  },
  {
    key: "os-app-intents",
    label: "#8 OS App Intents (os-app-intents)",
    mountPath: "window.api.appIntents",
    transport: "os-app-intents",
    studioTemplate: "app-intents",
    tsShape: [
      "interface AppIntentsAPI {",
      "  listActions(opts?: { mode?: 'simulator' | 'native' }): Promise<{ mode: string; actions: Array<{ actionId: string; kind: string; requiresUserActivation: true }> }>;",
      "  invokeAction(actionId: 'calendar.readFreeBusyWindow' | 'clipboard.copyConcealed', params?: object): Promise<object>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Zero-Title Free/Busy Window (9–13h)",
        code: [
          'const res = await callHost("os-app-intents", "invokeAction", { actionId: "calendar.readFreeBusyWindow", params: { startHour: 9, endHour: 13 }, userActivation: true });',
          'log("Zero event titles:", res.zeroEventTitles, "Slots:", res.slots?.length);',
          "return res;",
        ].join("\n"),
      },
      boundary: {
        label: "Test shell.exec Refusal",
        code: 'return await callHost("os-app-intents", "invokeAction", { actionId: "shell.exec", params: { cmd: "id" }, userActivation: true });',
      },
    },
  },
  {
    key: "os-display-geometry",
    label: "#9 Display Geometry & HDR (os-display-geometry)",
    mountPath: "window.api.displayGeometry",
    transport: "os-display-geometry",
    studioTemplate: "display-geometry",
    tsShape: [
      "interface DisplayGeometryAPI {",
      "  readDisplays(): Promise<{",
      "    screenCount: number; isMultiMonitor: boolean; hdrCapable: boolean; maxExtendedDynamicRange: number;",
      "    screens: Array<{ id: string | number; name: string; widthPx: number; heightPx: number; scaleFactor: number; refreshHz: number; maxExtendedDynamicRange: number; isPrimary: boolean }>;",
      "  }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Display Topology & EDR Headroom",
        code: [
          'const topo = await callHost("os-display-geometry", "readDisplays", {});',
          'log("Screens:", topo.screenCount, "Max EDR:", topo.maxExtendedDynamicRange + "x");',
          "return topo;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Unknown Display Method",
        code: 'return await callHost("os-display-geometry", "captureFramebuffer", {});',
      },
    },
  },
  {
    key: "os-audio-state",
    label: "#10 Audio State & Mic Mute (os-audio-state)",
    mountPath: "window.api.audioState",
    transport: "os-audio-state",
    studioTemplate: "audio-state",
    tsShape: [
      "interface AudioStateAPI {",
      "  readAudioState(): Promise<{ outputRoute: string; inputDevice: string; micMuted: boolean; spatialAudioSupported: boolean; sampleRateHz: number }>;",
      "  syncMicMute(opts: { muted: boolean; userActivation?: boolean }): Promise<{ ok: true; micMuted: boolean }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Audio Route & Spatial Support",
        code: [
          'const st = await callHost("os-audio-state", "readAudioState", {});',
          'log("Route:", st.outputRoute, "Mic muted:", st.micMuted);',
          "return st;",
        ].join("\n"),
      },
      boundary: {
        label: "Test syncMicMute Without User Activation",
        code: 'return await callHost("os-audio-state", "syncMicMute", { muted: true, userActivation: false });',
      },
    },
  },
  {
    key: "os-biometrics-attest",
    label: "#11 Biometrics & ES256 Attestation (os-biometrics-attest)",
    mountPath: "window.api.biometricsAttest",
    transport: "os-biometrics-attest",
    studioTemplate: "biometrics-attest",
    tsShape: [
      "interface BiometricsAttestAPI {",
      "  getCapabilities(): Promise<{ available: true; algorithm: 'ES256'; hardwareBackedAvailable: boolean; userVerificationMethods: string[] }>;",
      "  verifyAndSign(opts: { challenge: string; userActivation?: boolean }): Promise<{ verified: true; keyId: string; algorithm: 'ES256'; publicKeyJwk: JsonWebKey; signature: string }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Sign Challenge with ES256 Key",
        code: [
          'const res = await callHost("os-biometrics-attest", "verifyAndSign", { challenge: "playground-nonce-" + Date.now(), userActivation: true });',
          'log("Signed keyId:", res.keyId, "sigLen:", res.signature?.length);',
          "return res;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Missing Activation (UserActivationRequired)",
        code: 'return await callHost("os-biometrics-attest", "verifyAndSign", { challenge: "no-act", userActivation: false });',
      },
    },
  },
  {
    key: "os-desktop-shell",
    label: "#12 Desktop Shell, Dock & Hotkeys (os-desktop-shell)",
    mountPath: "window.api.desktopShell",
    transport: "os-desktop-shell",
    studioTemplate: "desktop-shell",
    tsShape: [
      "interface DesktopShellAPI {",
      "  getShellState(): Promise<{ dockProgress: number | null; badgeLabel: string | null; registeredHotkeys: Array<{ id: string; accelerator: string }>; recentNotifications: object[] }>;",
      "  setDockProgress(opts: { progress: number | null; badge?: string | null }): Promise<{ ok: true; dockProgress: number | null; badgeLabel: string | null }>;",
      "  registerGlobalHotkey(opts: { accelerator: string; id?: string }): Promise<{ ok: true; id: string; accelerator: string }>;",
      "  triggerHotkey(opts: { id?: string; accelerator?: string }): Promise<{ ok: boolean; triggered: boolean }>;",
      "  postNativeNotification(opts: { title: string; body: string; urgency?: string }): Promise<{ ok: true; id: string }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Set Dock 80% + Post Native Notification",
        code: [
          'const dock = await callHost("os-desktop-shell", "setDockProgress", { progress: 0.8, badge: "3" });',
          'const note = await callHost("os-desktop-shell", "postNativeNotification", { title: "Playground", body: "Dock updated to 80%", urgency: "normal" });',
          'log("Dock & Notification updated");',
          "return { dock, note };",
        ].join("\n"),
      },
      boundary: {
        label: "Test Reserved Cmd+Q (ReservedHotkeyError)",
        code: 'return await callHost("os-desktop-shell", "registerGlobalHotkey", { accelerator: "Cmd+Q", id: "blocked-quit" });',
      },
    },
  },
  {
    key: "os-local-ai-vision",
    label: "#13 Local AI & Vision (os-local-ai-vision)",
    mountPath: "window.api.localVision",
    transport: "os-local-ai-vision",
    studioTemplate: "local-ai-vision",
    tsShape: [
      "interface LocalAiVisionAPI {",
      "  getCapabilities(): Promise<{ available: boolean; maxInputBytes: 8192; supportedOcrSamples: string[]; supportedTargetLocales: string[] }>;",
      "  analyzeText(opts: { text: string }): Promise<{ language: string; tokenCount: number; entities: object[] }>;",
      "  ocrSample(opts: { sampleId?: 'receipt' | 'spec-card' | 'terminal-log' }): Promise<{ text: string; lineCount: number; blocks: object[] }>;",
      "  translatePreview(opts: { text: string; targetLocale: string }): Promise<{ translatedText: string; targetLocale: string }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Analyze Text + OCR Receipt Sample",
        code: [
          'const nlp = await callHost("os-local-ai-vision", "analyzeText", { text: "On-device NLP analysis with strict 8192-byte cap." });',
          'const ocr = await callHost("os-local-ai-vision", "ocrSample", { sampleId: "receipt" });',
          'log("Detected language:", nlp.language, "OCR lines:", ocr.lineCount);',
          "return { nlp, ocr };",
        ].join("\n"),
      },
      boundary: {
        label: "Test >8192B Cap (InputTooLarge)",
        code: 'return await callHost("os-local-ai-vision", "analyzeText", { text: "X".repeat(9000) });',
      },
    },
  },
  {
    key: "os-file-workspace",
    label: "#14 Jailed File Workspace (os-file-workspace)",
    mountPath: "window.api.fileWorkspace",
    transport: "os-file-workspace",
    studioTemplate: "file-workspace",
    tsShape: [
      "interface FileWorkspaceAPI {",
      "  listWorkspace(): Promise<{ files: Array<{ path: string; sizeBytes: number; tags: string[] }>; trash: object[]; allowedFinderTags: string[] }>;",
      "  writeSampleFile(opts: { path: string; content: string; tags?: string[] }): Promise<{ path: string; sizeBytes: number; tags: string[] }>;",
      "  setFinderTags(opts: { path: string; tags: string[] }): Promise<{ path: string; tags: string[] }>;",
      "  describeQuickLook(opts: { path: string }): Promise<{ path: string; mimeType: string; lineCount: number; previewLines: string[] }>;",
      "  moveToTrash(opts: { path: string }): Promise<object>;",
      "  restoreFromTrash(opts: { path: string }): Promise<object>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Write File + Tag Blue + List Workspace",
        code: [
          'await callHost("os-file-workspace", "writeSampleFile", { path: "playground-note.md", content: "# Hello Workspace\\nCreated via JS Playground.", tags: ["Blue"] });',
          'const ws = await callHost("os-file-workspace", "listWorkspace", {});',
          'log("Workspace files:", ws.count);',
          "return ws;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Path Traversal (PathEscapeError)",
        code: 'return await callHost("os-file-workspace", "writeSampleFile", { path: "../../etc/escape.txt", content: "blocked" });',
      },
    },
  },
  {
    key: "os-continuity-network",
    label: "#15 Continuity & Network Path (os-continuity-network)",
    mountPath: "window.api.continuity",
    transport: "os-continuity-network",
    studioTemplate: "continuity-network",
    tsShape: [
      "interface ContinuityNetworkAPI {",
      "  readNetworkPath(opts?: { mode?: 'native' | 'simulator' }): Promise<{ status: string; interfaceClass: string; isExpensive: boolean; isConstrained: boolean; supportsDns: boolean }>;",
      "  createHandoffActivity(opts: { activityType: string; title: string; webpageUrl: string }): Promise<{ activityId: string; createdAt: string }>;",
      "  copyConcealedClipboard(opts: { text: string; userActivation?: boolean }): Promise<{ copied: true; concealed: true }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read Coarse Network Path (Zero IPs/SSIDs)",
        code: [
          'const net = await callHost("os-continuity-network", "readNetworkPath", { mode: "simulator" });',
          'log("Interface:", net.interfaceClass, "Expensive:", net.isExpensive);',
          "return net;",
        ].join("\n"),
      },
      boundary: {
        label: "Test Concealed Clipboard Without Activation",
        code: 'return await callHost("os-continuity-network", "copyConcealedClipboard", { text: "secret", userActivation: false });',
      },
    },
  },
  {
    key: "os-security-devices",
    label: "#16 Hardware Security Devices (os-security-devices)",
    mountPath: "window.api.securityDevices",
    transport: "os-security-devices",
    studioTemplate: "security-devices",
    tsShape: [
      "interface SecurityDevicesAPI {",
      "  listSecurityDevices(): Promise<Array<{ id: string; label: string; vendor: string; fipsLevel: string; allowedOps: string[] }>>;",
      "  requestSafeOperation(opts: { deviceId: string; operation: 'getVersion' | 'getPublicInfo' | 'verifyPresence' | 'signChallenge'; challenge?: string; userActivation?: boolean }): Promise<{ ok: true; status: string; publicAttestation: object }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "List Keys + Run signChallenge on fido2-usb-01",
        code: [
          'const devices = await callHost("os-security-devices", "listSecurityDevices", {});',
          'const res = await callHost("os-security-devices", "requestSafeOperation", { deviceId: "fido2-usb-01", operation: "signChallenge", challenge: "pg-challenge", userActivation: true });',
          'log("Devices:", devices.length, "Op status:", res.status);',
          "return { devices, res };",
        ].join("\n"),
      },
      boundary: {
        label: "Test flashFirmware (OperationRefused)",
        code: 'return await callHost("os-security-devices", "requestSafeOperation", { deviceId: "fido2-usb-01", operation: "flashFirmware", userActivation: true });',
      },
    },
  },
  {
    key: "win-shell-npu",
    label: "#17 Windows Specialist (win-shell-npu)",
    mountPath: "window.api.winShellNpu",
    transport: "win-shell-npu",
    studioTemplate: "win-shell-npu",
    tsShape: [
      "interface WinShellNpuAPI {",
      "  getCapabilities(): Promise<{ nativePlatform: 'win32'; hostPlatform: string; simulated: boolean; features: string[] }>;",
      "  setTaskbarOverlay(opts: { progressState: 'none' | 'indeterminate' | 'normal' | 'error' | 'paused'; progressValue: number | null; badge?: string }): Promise<object>;",
      "  setJumpList(opts: { tasks: Array<{ title: string; actionId: 'summarize.selection' | 'share.target' | 'calendar.quickSlot' }> }): Promise<object>;",
      "  readNpuBudget(): Promise<{ npuTier: string; directMlAvailable: boolean; topsBucket: string; simulated: boolean }>;",
      "  writeRecallExcludedClipboard(opts: { text: string; userActivation?: boolean }): Promise<{ copied: true; excludeFromRecall: true; isAllowedInHistory: false }>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Read NPU Budget + Set Taskbar 72%",
        code: [
          'const npu = await callHost("win-shell-npu", "readNpuBudget", {});',
          'const tb = await callHost("win-shell-npu", "setTaskbarOverlay", { progressState: "normal", progressValue: 0.72, badge: "2" });',
          'log("NPU tier:", npu.npuTier, "Simulated:", npu.simulated);',
          "return { npu, tb };",
        ].join("\n"),
      },
      boundary: {
        label: "Test powershell.exec (ActionNotAllowed)",
        code: 'return await callHost("win-shell-npu", "invokeAppAction", { actionId: "powershell.exec", userActivation: true });',
      },
    },
  },
  {
    key: "linux-portal-pipewire",
    label: "#18 Linux Specialist (linux-portal-pipewire)",
    mountPath: "window.api.linuxPortal",
    transport: "linux-portal-pipewire",
    studioTemplate: "linux-portal-pipewire",
    tsShape: [
      "interface LinuxPortalPipewireAPI {",
      "  getPortalCapabilities(): Promise<{ nativePlatform: 'linux'; hostPlatform: string; simulated: boolean; sandboxType: string; portals: object }>;",
      "  listPipeWireNodes(): Promise<{ nodes: Array<{ id: number; mediaClass: string; sampleRateHz: number; quantumFrames: number; channels: number }>; simulated: boolean }>;",
      "  readWaylandSession(): Promise<{ compositorType: string; colorManagementV1: boolean; extIdleNotifyV1: boolean; fractionalScaleV1: boolean }>;",
      "  publishMprisMetadata(opts: { title: string; artist: string; playbackStatus: 'Playing' | 'Paused' | 'Stopped' }): Promise<object>;",
      "}",
    ].join("\n"),
    presets: {
      happy: {
        label: "Inspect Portals + Anonymized PipeWire Nodes",
        code: [
          'const portals = await callHost("linux-portal-pipewire", "getPortalCapabilities", {});',
          'const pw = await callHost("linux-portal-pipewire", "listPipeWireNodes", {});',
          'log("Sandbox:", portals.sandboxType, "PipeWire nodes:", pw.nodes?.length);',
          "return { portals, pw };",
        ].join("\n"),
      },
      boundary: {
        label: "Test Invalid MPRIS Playback Status (TypeError)",
        code: 'return await callHost("linux-portal-pipewire", "publishMprisMetadata", { title: "Track", artist: "Host", playbackStatus: "Exploding" });',
      },
    },
  },
  {
    key: "app-workout",
    label: "App: Workout Coach (BLE + Haptics + Thermal)",
    mountPath: "navigator.heartRate",
    transport: "ble-gatt",
    studioTemplate: "hr-sensor",
    tsShape: "// Multi-API app combining navigator.heartRate, navigator.haptics, navigator.thermal, and os-audio-state.",
    presets: {
      happy: {
        label: "Read BLE Devices + Thermal Snapshot",
        code: [
          'const ble = await callHost("ble-gatt", "listDevices", { mode: "simulator" });',
          'const therm = await callHost("macos-thermal", "readSnapshot", {});',
          "return { ble, therm };",
        ].join("\n"),
      },
      boundary: {
        label: "Test Unactivated Haptic Cue",
        code: 'return await callHost("macos-haptics", "perform", { pattern: "alignment", userActivation: false });',
      },
    },
  },
  {
    key: "app-reader",
    label: "App: Focus Reader (Light + Presence + Display)",
    mountPath: "navigator.ambientLight",
    transport: "macos-ambient-light",
    studioTemplate: "room-light",
    tsShape: "// Multi-API app combining SRI navigator.ambientLight, os-presence, os-display-geometry, and os-local-ai-vision.",
    presets: {
      happy: {
        label: "Read Ambient Light + Presence + Display HDR",
        code: [
          'const light = await callHost("macos-ambient-light", "readQuantized", {});',
          'const presence = await callHost("os-presence", "readState", {});',
          'const displays = await callHost("os-display-geometry", "readDisplays", {});',
          "return { light, presence, hdrCapable: displays.hdrCapable };",
        ].join("\n"),
      },
      boundary: {
        label: "Test >8192B Vision Analysis Cap",
        code: 'return await callHost("os-local-ai-vision", "analyzeText", { text: "R".repeat(9000) });',
      },
    },
  },
  {
    key: "app-ai-studio",
    label: "App: Local AI Studio (Metal + Vision + Files)",
    mountPath: "window.api.accelerator",
    transport: "os-accelerator",
    studioTemplate: "accelerator-budget",
    tsShape: "// Multi-API app combining os-accelerator, macos-thermal, os-local-ai-vision, and os-file-workspace.",
    presets: {
      happy: {
        label: "Check Model Budget + Thermal + NLP",
        code: [
          'const budget = await callHost("os-accelerator", "readBudget", {});',
          'const thermal = await callHost("macos-thermal", "readSnapshot", {});',
          'const nlp = await callHost("os-local-ai-vision", "analyzeText", { text: "Local model routing check." });',
          "return { budget, thermalState: thermal.thermalState, nlp };",
        ].join("\n"),
      },
      boundary: {
        label: "Test Workspace Path Traversal",
        code: 'return await callHost("os-file-workspace", "writeSampleFile", { path: "../escape.md", content: "blocked" });',
      },
    },
  },
  {
    key: "app-desk-control",
    label: "App: Desk Hub (Shell + Bio + Security + mDNS)",
    mountPath: "window.api.desktopShell",
    transport: "os-desktop-shell",
    studioTemplate: "desktop-shell",
    tsShape: "// Multi-API app combining os-desktop-shell, os-biometrics-attest, os-security-devices, os-mdns, and os-app-intents.",
    presets: {
      happy: {
        label: "Inspect Shell State + Security Keys + mDNS",
        code: [
          'const shell = await callHost("os-desktop-shell", "getShellState", {});',
          'const keys = await callHost("os-security-devices", "listSecurityDevices", {});',
          'const mdns = await callHost("os-mdns", "listServices", { serviceType: "_http._tcp", mode: "simulator" });',
          "return { shell, keys, mdns };",
        ].join("\n"),
      },
      boundary: {
        label: "Test Reserved Cmd+Q Hotkey",
        code: 'return await callHost("os-desktop-shell", "registerGlobalHotkey", { accelerator: "Cmd+Q", id: "blocked" });',
      },
    },
  },
  {
    key: "primitive-lab",
    label: "Primitives & Canvas Lab (Pure Browser)",
    mountPath: "navigator.signals",
    transport: "pure-js",
    studioTemplate: "tc39-signals",
    tsShape: [
      "// Pure-software primitives (zero host OS bridge):",
      "// tc39-signals, task-scheduler-pool, dom-parts-template, local-dp-telemetry, webmcp-tool-context",
      "// Plus CSS.paintWorklet, CSS.highlights, and HTML-in-Canvas presets via /api/surface-css-primitive.",
    ].join("\n"),
    presets: {
      happy: {
        label: "Inspect Browser CSS & Canvas Feature Support",
        code: [
          "return {",
          '  drawElementImage: typeof CanvasRenderingContext2D?.prototype?.drawElementImage === "function",',
          "  paintWorklet: Boolean(globalThis.CSS?.paintWorklet),",
          '  registerProperty: typeof globalThis.CSS?.registerProperty === "function",',
          "  highlights: Boolean(globalThis.CSS?.highlights),",
          '  elementInternals: typeof HTMLElement?.prototype?.attachInternals === "function",',
          "  modelContext: Boolean(navigator.modelContext),",
          "};",
        ].join("\n"),
      },
      boundary: {
        label: "Test Forbidden Tag Rejection on /api/surface-css-primitive",
        code: [
          'const r = await fetch("/api/surface-css-primitive", {',
          '  method: "POST", headers: { "content-type": "application/json" },',
          '  body: JSON.stringify({ presetId: "canvas-slot", tagName: "script" }),',
          "});",
          "return { status: r.status, body: await r.json() };",
        ].join("\n"),
      },
    },
  },
];

const PAGE_TO_KEY = {
  "/heart-rate.html": "heart-rate",
  "/heart-rate-prose.html": "heart-rate",
  "/heart-rate-proxy.html": "heart-rate",
  "/haptics.html": "haptics",
  "/haptics-proxy.html": "haptics",
  "/thermal.html": "thermal",
  "/thermal-proxy.html": "thermal",
  "/ambient-light.html": "ambient-light",
  "/ambient-light-proxy.html": "ambient-light",
  "/compute-pressure.html": "compute-pressure",
  "/window-api.html": "window-api",
  "/os-capabilities.html": "os-accelerator",
  "/app-workout.html": "app-workout",
  "/app-reader.html": "app-reader",
  "/app-ai-studio.html": "app-ai-studio",
  "/app-desk-control.html": "app-desk-control",
  "/primitive-lab.html": "primitive-lab",
};

export async function callHostTransport(transport, method, params = {}) {
  if (typeof window.__specRuntimeCall === "function") {
    return window.__specRuntimeCall(transport, method, params);
  }
  const res = await fetch("/api/transport-call", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transport, method, params }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `Transport call failed (HTTP ${res.status})`);
    err.code = data.code || (res.status === 403 ? "ConsentDenied" : "TransportError");
    err.transport = transport;
    throw err;
  }
  return data.result;
}

function subscribeHostTransport(transport, method, params, onEvent) {
  if (typeof window.__specRuntimeSubscribe === "function") {
    return window.__specRuntimeSubscribe(transport, method, params, onEvent);
  }
  throw new Error("Streaming subscribe requires running inside the CDP harness (npm start).");
}

function resolveMountObject(mountPath) {
  const parts = String(mountPath || "").split(".").filter(Boolean);
  if (!parts.length) return undefined;
  let cur = parts[0] === "navigator" ? navigator : parts[0] === "window" ? window : window[parts[0]];
  const start = parts[0] === "navigator" || parts[0] === "window" ? 1 : 0;
  for (let i = start; i < parts.length && cur !== undefined && cur !== null; i += 1) {
    cur = cur[parts[i]];
  }
  return cur;
}

function reflectMountedSurface(entry) {
  const lines = [];
  const obj = resolveMountObject(entry.mountPath);
  if (entry.mountPath.startsWith("window.api")) {
    const materialized = window.api && typeof window.api.__inspect === "function"
      ? (window.api.__inspect().materialized || [])
      : [];
    const prefix = entry.mountPath.replace(/^window\.api\.?/, "");
    const matching = prefix
      ? materialized.filter((m) => m.path === prefix || m.path.startsWith(`${prefix}.`))
      : materialized;
    if (matching.length) {
      lines.push(`Materialized window.api.* endpoints (${matching.length}):`);
      for (const m of matching) {
        lines.push(`  window.api.${m.path}()  [calls: ${m.callCount}, transports: ${(m.plan?.matchedTransports || ["pure-js"]).join(", ")}]`);
      }
    } else if (window.api) {
      lines.push(`Dynamic window.api Proxy active at ${entry.mountPath} (not yet materialized — invoke to synthesize).`);
    } else {
      lines.push(`Direct Host RPC available via callHost("${entry.transport}", ...).`);
    }
    return { status: matching.length ? "mounted" : window.api ? "proxy" : "rpc", text: lines.join("\n") };
  }

  if (obj !== undefined && obj !== null) {
    const keys = new Set();
    for (const target of [obj, Object.getPrototypeOf(obj)]) {
      if (!target || target === Object.prototype || target === Function.prototype) continue;
      for (const k of Object.getOwnPropertyNames(target)) {
        if (k === "constructor" || k.startsWith("__")) continue;
        keys.add(k);
      }
    }
    lines.push(`Mounted live at ${entry.mountPath} (${typeof obj}):`);
    lines.push(`  Members: ${[...keys].join(", ") || "(empty)"}`);
    return { status: "mounted", text: lines.join("\n") };
  }

  return {
    status: typeof window.__specRuntimeCall === "function" ? "rpc" : "rpc",
    text: `${entry.mountPath} is not eagerly mounted on this page; use callHost("${entry.transport}", ...) or switch to Proxy mode.`,
  };
}

function collectShimSource(entry) {
  const chunks = [];
  const scripts = [...document.querySelectorAll("script[data-spec-mount]")];
  for (const s of scripts) {
    if (!entry.mountPath || s.dataset.specMount === entry.mountPath) {
      chunks.push(`// Injected shim for ${s.dataset.specMount}\n${s.textContent.trim()}`);
    }
  }
  if (window.api && typeof window.api.__inspect === "function") {
    const dyn = window.api.__inspect().materialized || [];
    const prefix = entry.mountPath.replace(/^window\.api\.?/, "");
    const matching = dyn.filter((d) => !prefix || d.path.startsWith(prefix) || (d.plan?.matchedTransports || []).includes(entry.transport));
    for (const item of matching) {
      chunks.push(`// Synthesized window.api.${item.path}\n${item.code || ""}`);
    }
  }
  if (!chunks.length) {
    const prov = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
    const matched = prov.filter((p) => p.mount === entry.mountPath || p.transport === entry.transport);
    if (matched.length) {
      chunks.push(`// Provenance recorded for ${matched.map((m) => m.mount).join(", ")}.\n// Open Inspector -> Code -> Synthesized JS for full injected source.`);
    }
  }
  return chunks.length
    ? chunks.join("\n\n// ----------------------------------------\n\n")
    : "// No synthesized shim active for this capability yet.\n// Run via CDP proxy or trigger window.api.* synthesis to inspect generated JS here.";
}

const PROXY_SIBLING_PAGE = {
  "/haptics-proxy.html": { href: "/haptics.html", label: "Compare WebIDL version (/haptics.html)" },
  "/heart-rate-proxy.html": { href: "/heart-rate.html", label: "Compare WebIDL version (/heart-rate.html)" },
  "/thermal-proxy.html": { href: "/thermal.html", label: "Compare WebIDL version (/thermal.html)" },
  "/ambient-light-proxy.html": { href: "/ambient-light.html", label: "Compare SRI Link version (/ambient-light.html)" },
};

function collectDomDeclaredSpecs() {
  if (typeof document === "undefined") return [];
  const list = [];
  for (const s of document.querySelectorAll('script[type="text/spec"]')) {
    const content = (s.textContent || "").trim();
    const mount = s.getAttribute("data-mount") || "";
    const transport = s.getAttribute("data-transport") || "auto";
    const format = (s.getAttribute("data-format") || "webidl").toLowerCase();
    const openAttrs = [
      'type="text/spec"',
      mount ? `data-mount="${mount}"` : "",
      transport ? `data-transport="${transport}"` : "",
      format ? `data-format="${format}"` : "",
    ].filter(Boolean).join(" ");
    list.push({
      kind: "inline-script",
      mount,
      transport,
      format,
      href: null,
      integrity: null,
      tagSnippet: `<script ${openAttrs}>`,
      content,
      originalContent: content,
    });
  }
  for (const ln of document.querySelectorAll("link[rel]")) {
    const rel = (ln.getAttribute("rel") || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!rel.includes("capability-spec") && !rel.includes("spec")) continue;
    const href = ln.getAttribute("href") || "";
    const mount = ln.getAttribute("data-mount") || "";
    const transport = ln.getAttribute("data-transport") || "auto";
    const format = (ln.getAttribute("data-format") || "spec-doc").toLowerCase();
    const integrity = ln.getAttribute("integrity") || null;
    const openAttrs = [
      `rel="${ln.getAttribute("rel")}"`,
      href ? `href="${href}"` : "",
      integrity ? `integrity="${integrity}"` : "",
      mount ? `data-mount="${mount}"` : "",
      transport ? `data-transport="${transport}"` : "",
      format ? `data-format="${format}"` : "",
    ].filter(Boolean).join(" ");
    list.push({
      kind: rel.includes("capability-spec") ? "external-capability-spec" : "external-spec",
      mount,
      transport,
      format,
      href,
      integrity,
      tagSnippet: `<link ${openAttrs}>`,
      content: `// Loading linked spec from ${href || "external URL"}...`,
      originalContent: null,
    });
  }
  return list;
}

function summarizeDeclarationTag(decl) {
  if (!decl) return "";
  if (decl.kind !== "inline-script" && decl.tagSnippet) {
    return decl.tagSnippet;
  }
  const attrs = [
    'type="text/spec"',
    decl.mount ? `data-mount="${decl.mount}"` : "",
    decl.transport ? `data-transport="${decl.transport}"` : "",
    decl.format ? `data-format="${decl.format}"` : "",
  ].filter(Boolean).join(" ");
  return `<script ${attrs}>`;
}

function buildCopyableSpecDeclaration(decl, bodyText) {
  if (!decl) return "";
  if (decl.kind !== "inline-script") {
    return [summarizeDeclarationTag(decl), "", `/* ${decl.href || "external spec"} */`, String(bodyText || "").trim()].join("\n");
  }
  const open = summarizeDeclarationTag(decl);
  const close = "</" + "script>";
  return `${open}\n${String(bodyText || "").trim()}\n${close}`;
}

async function computeSha384Sri(text) {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await crypto.subtle.digest("SHA-384", bytes);
  const arr = new Uint8Array(digest);
  let bin = "";
  for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
  return `sha384-${btoa(bin)}`;
}

function splitSpecAndNotes(decl, entry) {
  const raw = String(decl?.content || "").trim();
  const slugBase = (decl?.mount || entry?.studioTemplate || "custom-api")
    .replace(/^(navigator|window)\./, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "custom-api";
  return {
    slug: entry?.studioTemplate || slugBase,
    title: `${decl?.mount || entry?.label || slugBase} (Page Spec)`,
    mount: decl?.mount || entry?.mountPath || "navigator.customApi",
    transport: decl?.transport && decl.transport !== "auto" ? decl.transport : (entry?.transport || "auto"),
    idl: raw,
    notes: `Imported from ${location.pathname} (${decl?.kind || "inline-script"}, format=${decl?.format || "webidl"})`,
    sampleTest: entry?.presets?.happy?.code || `return ${decl?.mount || "navigator.customApi"};`,
  };
}

function editorLanguageForFormat(format) {
  const clean = String(format || "webidl").toLowerCase();
  if (clean === "webidl") return "webidl";
  return "html";
}

export function mountApiPlayground({ container = "#api-playground-mount", pagePath = "", initialKey = "" } = {}) {
  const host = typeof container === "string" ? document.querySelector(container) : container;
  if (!host) return null;
  if (host.dataset.apiPlaygroundMounted === "true") return window.__wbApiPlayground || null;
  host.dataset.apiPlaygroundMounted = "true";

  const normalizedPage = String(pagePath || document.body?.dataset?.page || location.pathname).split("?")[0];
  let currentKey = initialKey || PAGE_TO_KEY[normalizedPage] || API_SURFACE_CATALOG[0].key;
  if (!API_SURFACE_CATALOG.some((c) => c.key === currentKey)) {
    currentKey = API_SURFACE_CATALOG[0].key;
  }

  let transportSchemasByName = new Map();
  let declaredSpecs = collectDomDeclaredSpecs();
  let selectedSpecIdx = 0;
  let activeLeftTab = declaredSpecs.length > 0 ? "spec" : "ts";
  let scrapedAuthorCalls = [];

  const selectEl = el(
    "select",
    { id: "api-pg-select", "aria-label": "Select capability API" },
    ...API_SURFACE_CATALOG.map((c) => el("option", { value: c.key }, c.label)),
  );
  const statusPill = el("span", { className: "badge", id: "api-pg-status" }, "Direct Host RPC Ready");
  const studioLink = el("a", { className: "pill-link", href: "/idl-studio.html", "data-wb-nav": "true" }, "Open in WebIDL Studio ->");

  // Left-pane tabs: Declared Spec | TypeScript Shape | Host Transport | Synthesized Shim
  const tabBtnSpec = el("button", { type: "button", className: "tab-btn", role: "tab", "data-pg-tab": "spec" }, declaredSpecs.length ? "Declared Spec" : "Proxy Mode");
  const tabBtnTs = el("button", { type: "button", className: "tab-btn", role: "tab", "data-pg-tab": "ts" }, "TypeScript Shape");
  const tabBtnSchema = el("button", { type: "button", className: "tab-btn", role: "tab", "data-pg-tab": "schema" }, "Host Transport");
  const tabBtnShim = el("button", { type: "button", className: "tab-btn", role: "tab", "data-pg-tab": "shim" }, "Synthesized Shim");

  // Declared Spec panel controls
  const specSelectEl = el("select", { id: "api-pg-spec-select", "aria-label": "Select declared spec on this page", hidden: true });
  const specTagPreEl = el("pre", { className: "api-pg-tag", id: "api-pg-spec-tag" }, "");
  const specSriBadge = el("span", { className: "badge", id: "api-pg-spec-sri", hidden: true }, "SHA-384");
  const specCopyTagBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Copy Tag");
  const specEditorEl = el("textarea", {
    id: "api-pg-spec-editor",
    className: "api-pg-spec-editor",
    spellcheck: false,
    "aria-label": "Editable declared capability spec",
  });
  const btnResynth = el("button", { type: "button", className: "primary wb-btn-sm", id: "api-pg-resynth" }, "Re-Synthesize & Mount Live");
  const btnResetSpec = el("button", { type: "button", className: "wb-btn-sm", id: "api-pg-reset-spec" }, "Reset");
  const btnOpenStudioSpec = el("button", { type: "button", className: "wb-btn-sm", id: "api-pg-open-studio" }, "Edit in Studio ->");
  const specStatusEl = el("div", { className: "muted", id: "api-pg-spec-status", role: "status", "aria-live": "polite", style: "font-size:0.78rem" }, "");

  const specEditorBox = el(
    "div",
    { className: "api-pg-spec-box", hidden: declaredSpecs.length === 0 },
    el(
      "div",
      { className: "row", style: "margin:0;justify-content:space-between" },
      specSelectEl,
      specSriBadge,
      specCopyTagBtn,
    ),
    specTagPreEl,
    specEditorEl,
    el("div", { className: "studio-actions" }, btnResynth, btnResetSpec, btnOpenStudioSpec),
    specStatusEl,
  );

  const proxyCallsPre = el("pre", { className: "api-pg-code", style: "max-height:11rem" }, "// No window.api.* calls scanned yet.");
  const siblingMeta = PROXY_SIBLING_PAGE[normalizedPage] || null;
  const siblingLink = siblingMeta
    ? el("a", { className: "pill-link primary-pill", href: siblingMeta.href, "data-wb-nav": "true" }, siblingMeta.label)
    : null;
  const proxyModeBox = el(
    "div",
    { className: "wb-prov-card", hidden: declaredSpecs.length > 0 },
    el("div", { className: "row", style: "margin:0" }, el("span", { className: "badge warn" }, "Zero-Spec Proxy Mode"), el("span", { className: "muted" }, "No <script type=\"text/spec\"> or <link> tag in HTML")),
    el("p", { className: "muted", style: "margin:0" }, "Calls to window.api.* are intercepted at runtime via ES6 Proxy traps, planned against registered Host Transports, and materialized dynamically on first invocation."),
    proxyCallsPre,
    el("div", { className: "card-links", style: "margin-top:0.25rem" }, siblingLink, studioLink.cloneNode(true)),
  );

  const specPanelEl = el("div", { className: "api-pg-panel", "data-pg-panel": "spec" }, specEditorBox, proxyModeBox);

  const tsCodeEl = el("code", {}, "");
  const tsPreEl = el("pre", { className: "api-pg-code" }, tsCodeEl);
  const reflectPreEl = el("pre", { className: "api-pg-out" }, "");
  const tsPanelEl = el(
    "div",
    { className: "api-pg-panel", "data-pg-panel": "ts", hidden: true },
    tsPreEl,
    el("div", { className: "muted", style: "font-size:0.78rem" }, "Live Mounted JS Surface"),
    reflectPreEl,
  );

  const schemaPreEl = el("pre", { className: "api-pg-out", style: "max-height:18rem" }, "Loading host transport schema from /api/transports...");
  const schemaPanelEl = el("div", { className: "api-pg-panel", "data-pg-panel": "schema", hidden: true }, schemaPreEl);

  const shimCopyBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Copy Shim");
  const shimPreEl = el("pre", { className: "api-pg-code", style: "max-height:17rem" }, "");
  const shimPanelEl = el(
    "div",
    { className: "api-pg-panel", "data-pg-panel": "shim", hidden: true },
    el("div", { className: "row", style: "margin:0 0 0.35rem" }, shimCopyBtn),
    shimPreEl,
  );

  const btnHappy = el("button", { type: "button", className: "wb-btn-sm" }, "Load Happy Path");
  const btnBoundary = el("button", { type: "button", className: "wb-btn-sm" }, "Load Boundary Test");
  const btnRun = el("button", { type: "button", className: "primary wb-btn-sm", id: "api-pg-run" }, "Run JS");
  const btnClear = el("button", { type: "button", className: "wb-btn-sm" }, "Clear");
  const editorEl = el("textarea", {
    className: "api-pg-editor",
    id: "api-pg-editor",
    spellcheck: false,
    "aria-label": "Interactive JS API playground code",
  });
  const consentInlineEl = el("div", { className: "os-consent-inline", hidden: true });
  const outputEl = el("pre", { className: "api-pg-out", id: "api-pg-output" }, "Click Run JS (or press Cmd/Ctrl+Enter) to execute live JavaScript against this capability.");

  const root = el(
    "section",
    { className: "api-pg", id: "api-playground" },
    el(
      "div",
      { className: "api-pg-head" },
      el("div", { className: "api-pg-head-left" }, el("strong", {}, "Declared Spec, API Shape & Live JS Playground"), selectEl, statusPill),
      studioLink,
    ),
    el(
      "div",
      { className: "api-pg-grid" },
      el(
        "div",
        { className: "api-pg-col" },
        el("div", { className: "tab-row", role: "tablist", "aria-label": "API contract and spec views" }, tabBtnSpec, tabBtnTs, tabBtnSchema, tabBtnShim),
        specPanelEl,
        tsPanelEl,
        schemaPanelEl,
        shimPanelEl,
      ),
      el(
        "div",
        { className: "api-pg-col" },
        el("div", { className: "row", style: "margin:0" }, btnHappy, btnBoundary, el("span", { style: "flex:1 1 auto" }), btnRun, btnClear),
        editorEl,
        consentInlineEl,
        el("div", { className: "muted" }, "Execution Output (Cmd/Ctrl+Enter to run)"),
        outputEl,
      ),
    ),
  );

  host.replaceChildren(root);

  const specEditorHandle = enhanceCodeEditor(specEditorEl, {
    language: editorLanguageForFormat(declaredSpecs[0]?.format),
    minHeight: "13rem",
    label: "Declared Spec",
  });
  const jsEditorHandle = enhanceCodeEditor(editorEl, {
    language: "js",
    minHeight: "12rem",
    label: "JS Playground",
    onRun: () => run(),
  });

  function syncLeftTabs() {
    const map = {
      spec: [tabBtnSpec, specPanelEl],
      ts: [tabBtnTs, tsPanelEl],
      schema: [tabBtnSchema, schemaPanelEl],
      shim: [tabBtnShim, shimPanelEl],
    };
    for (const [id, [btn, panel]] of Object.entries(map)) {
      const active = id === activeLeftTab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
      panel.hidden = !active;
    }
    if (activeLeftTab === "spec") {
      specEditorHandle?.sync?.();
    }
  }

  for (const [btn, id] of [[tabBtnSpec, "spec"], [tabBtnTs, "ts"], [tabBtnSchema, "schema"], [tabBtnShim, "shim"]]) {
    btn.addEventListener("click", () => {
      activeLeftTab = id;
      syncLeftTabs();
    });
  }

  function updateSriBadgeForDecl(decl, bodyText) {
    if (!decl?.integrity) {
      specSriBadge.hidden = true;
      return;
    }
    specSriBadge.hidden = false;
    specSriBadge.textContent = "Checking SRI...";
    specSriBadge.className = "badge";
    computeSha384Sri(bodyText)
      .then((actual) => {
        if (!actual) {
          specSriBadge.textContent = "SRI Present";
          return;
        }
        const matches = actual === decl.integrity;
        specSriBadge.textContent = matches ? "SHA-384 Verified" : "Edited (SRI Changed)";
        specSriBadge.className = matches ? "badge ok" : "badge warn";
        specSriBadge.title = `Declared: ${decl.integrity}\nCurrent: ${actual}`;
      })
      .catch(() => {
        specSriBadge.hidden = true;
      });
  }

  function renderDeclaredSpecControls() {
    const hasSpecs = declaredSpecs.length > 0;
    specEditorBox.hidden = !hasSpecs;
    proxyModeBox.hidden = hasSpecs;
    tabBtnSpec.textContent = hasSpecs ? "Declared Spec" : "Proxy Mode";

    if (!hasSpecs) {
      proxyCallsPre.textContent = scrapedAuthorCalls.length
        ? scrapedAuthorCalls.join("\n")
        : `// Zero-spec page invoking window.api.*\n// Open Inspector -> Code -> Author JS to view page script.`;
      return;
    }

    if (selectedSpecIdx >= declaredSpecs.length) selectedSpecIdx = 0;
    if (declaredSpecs.length > 1) {
      specSelectEl.hidden = false;
      specSelectEl.replaceChildren(
        ...declaredSpecs.map((d, idx) =>
          el("option", { value: String(idx) }, `${d.mount || "spec"} (${d.format})`),
        ),
      );
      specSelectEl.value = String(selectedSpecIdx);
    } else {
      specSelectEl.hidden = true;
    }

    const active = declaredSpecs[selectedSpecIdx];
    specTagPreEl.textContent = summarizeDeclarationTag(active);
    specEditorHandle?.setLanguage?.(editorLanguageForFormat(active.format));
    specEditorEl.value = active.content || "";
    updateSriBadgeForDecl(active, specEditorEl.value);
    specStatusEl.textContent = active.href
      ? `Linked file: ${active.href} · transport=${active.transport || "auto"}`
      : `Inline tag · mount=${active.mount} · transport=${active.transport || "auto"}`;
  }

  specSelectEl.addEventListener("change", () => {
    selectedSpecIdx = Math.max(0, Number(specSelectEl.value || 0));
    renderDeclaredSpecControls();
  });

  specEditorEl.addEventListener("input", () => {
    const active = declaredSpecs[selectedSpecIdx];
    if (!active) return;
    active.content = specEditorEl.value;
    updateSriBadgeForDecl(active, specEditorEl.value);
  });

  specCopyTagBtn.addEventListener("click", async () => {
    const active = declaredSpecs[selectedSpecIdx];
    const full = buildCopyableSpecDeclaration(active, specEditorEl.value);
    try {
      await navigator.clipboard?.writeText(full);
      specCopyTagBtn.textContent = "Copied";
      setTimeout(() => { specCopyTagBtn.textContent = "Copy Tag"; }, 1200);
    } catch {}
  });

  btnResetSpec.addEventListener("click", () => {
    const active = declaredSpecs[selectedSpecIdx];
    if (!active) return;
    const orig = active.originalContent ?? active.content ?? "";
    active.content = orig;
    specEditorEl.value = orig;
    updateSriBadgeForDecl(active, orig);
    specStatusEl.textContent = "Restored original spec text.";
  });

  function handoffSpecToStudio() {
    const entry = getEntry();
    const active = declaredSpecs[selectedSpecIdx];
    const payload = splitSpecAndNotes(active, entry);
    try {
      sessionStorage.setItem("wb-studio-import", JSON.stringify(payload));
      location.assign("/idl-studio.html?import=session");
    } catch {
      location.assign(`/idl-studio.html?template=${encodeURIComponent(entry.studioTemplate)}`);
    }
  }

  btnOpenStudioSpec.addEventListener("click", handoffSpecToStudio);
  studioLink.addEventListener("click", (ev) => {
    if (declaredSpecs[selectedSpecIdx]?.content) {
      ev.preventDefault();
      handoffSpecToStudio();
    }
  });

  async function resynthesizeActiveSpec() {
    const active = declaredSpecs[selectedSpecIdx];
    if (!active) return;
    const entry = getEntry();
    const specPayload = splitSpecAndNotes(active, entry);
    specPayload.idl = specEditorEl.value;
    btnResynth.disabled = true;
    btnResynth.classList.add("btn-busy");
    specStatusEl.textContent = `Synthesizing & verifying ${specPayload.mount}...`;
    try {
      let out;
      if (typeof window.__specRuntimeSynthesizeIdl === "function") {
        out = await window.__specRuntimeSynthesizeIdl(specPayload);
      } else {
        const res = await fetch("/api/idl-specs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...specPayload, synthesize: true }),
        });
        out = await res.json();
        if (!res.ok || !out.ok) {
          throw new Error(out.error || `HTTP ${res.status}`);
        }
        if (out.code) {
          const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
          await new AsyncFunction(out.code)();
        }
      }
      window.dispatchEvent(new CustomEvent("spec-materialized", { detail: { mount: specPayload.mount, source: "inline-spec-editor" } }));
      const passed = out?.verification?.passed ?? 0;
      const ok = Boolean(out?.verification?.ok);
      specStatusEl.textContent = ok
        ? `Mounted live on ${specPayload.mount} (${passed} node:vm assertions passed).`
        : `Synthesis verification reported failure: ${out?.verification?.error || "check Diagnostics"}`;
      refreshSurface();
    } catch (err) {
      specStatusEl.textContent = `Re-synthesis failed: ${err?.message || String(err)}`;
    } finally {
      btnResynth.disabled = false;
      btnResynth.classList.remove("btn-busy");
    }
  }

  btnResynth.addEventListener("click", resynthesizeActiveSpec);

  function getEntry() {
    return API_SURFACE_CATALOG.find((c) => c.key === currentKey) || API_SURFACE_CATALOG[0];
  }

  function refreshSurface() {
    const entry = getEntry();
    selectEl.value = entry.key;
    studioLink.href = `/idl-studio.html?template=${encodeURIComponent(entry.studioTemplate)}`;
    tsCodeEl.textContent = entry.tsShape;

    const refl = reflectMountedSurface(entry);
    reflectPreEl.textContent = refl.text;
    if (refl.status === "mounted") {
      statusPill.textContent = "Mounted in JS";
      statusPill.className = "badge ok";
    } else if (refl.status === "proxy") {
      statusPill.textContent = "Dynamic window.api Proxy";
      statusPill.className = "badge warn";
    } else {
      statusPill.textContent = "Direct Host RPC Ready";
      statusPill.className = "badge ok";
    }

    const schema = transportSchemasByName.get(entry.transport);
    schemaPreEl.textContent = schema
      ? `[${schema.name} v${schema.schemaVersion || 1}] ${schema.description || ""}\n${schema.schemaText || ""}`
      : entry.transport === "pure-js"
        ? "Pure browser JavaScript primitive (zero host OS transport)."
        : `Transport '${entry.transport}' schema pending from /api/transports.`;

    shimPreEl.textContent = collectShimSource(entry);
    btnHappy.textContent = `Happy: ${entry.presets.happy.label}`;
    btnBoundary.textContent = `Boundary: ${entry.presets.boundary.label}`;
  }

  function select(key, { loadPreset = "happy" } = {}) {
    if (!API_SURFACE_CATALOG.some((c) => c.key === key)) return;
    currentKey = key;
    const entry = getEntry();
    editorEl.value = entry.presets[loadPreset]?.code || entry.presets.happy.code;
    consentInlineEl.hidden = true;
    refreshSurface();
  }

  async function run() {
    const entry = getEntry();
    const code = editorEl.value;
    const t0 = performance.now();
    btnRun.disabled = true;
    btnRun.classList.add("btn-busy");
    consentInlineEl.hidden = true;
    const tick = setInterval(() => {
      btnRun.textContent = `Running... ${((performance.now() - t0) / 1000).toFixed(1)}s`;
    }, 100);
    btnRun.textContent = "Running... 0.0s";

    const logs = [];
    const pushLog = (prefix, args) => {
      const line = args.map((a) => (typeof a === "string" ? a : fmtJson(a))).join(" ");
      logs.push(prefix ? `${prefix} ${line}` : line);
    };
    const log = (...args) => pushLog("", args);
    const capturedConsole = {
      log: (...args) => pushLog("", args),
      info: (...args) => pushLog("[info]", args),
      warn: (...args) => pushLog("[warn]", args),
      error: (...args) => pushLog("[error]", args),
    };

    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const fn = new AsyncFunction("api", "callHost", "subscribeHost", "log", "console", "navigator", "window", code);
      const res = await fn(window.api, callHostTransport, subscribeHostTransport, log, capturedConsole, navigator, window);
      const elapsed = Math.round(performance.now() - t0);
      const parts = [`// Completed in ${elapsed}ms`];
      if (logs.length) parts.push("--- console ---", ...logs);
      if (res !== undefined) parts.push("--- return ---", fmtJson(res));
      else if (!logs.length) parts.push("(completed — undefined return)");
      outputEl.textContent = parts.join("\n");
      outputEl.classList.add("pre-flash");
      setTimeout(() => outputEl.classList.remove("pre-flash"), 450);
      refreshSurface();
    } catch (err) {
      const elapsed = Math.round(performance.now() - t0);
      const codeName = err?.code || err?.name || "Error";
      const msg = err?.message || String(err);
      const parts = [`// Failed in ${elapsed}ms`, `${codeName}: ${msg}`];
      if (logs.length) parts.push("--- log ---", ...logs);
      outputEl.textContent = parts.join("\n");

      const deniedTransport = err?.transport || entry.transport;
      if ((codeName === "ConsentDenied" || /consent/i.test(msg)) && deniedTransport && deniedTransport !== "pure-js") {
        const grantBtn = el("button", { type: "button", className: "primary wb-btn-sm" }, `Grant ${deniedTransport} Permission`);
        grantBtn.addEventListener("click", async () => {
          grantBtn.disabled = true;
          await fetch("/api/permissions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "grant", origin: location.origin, transport: deniedTransport }),
          }).catch(() => {});
          consentInlineEl.hidden = true;
          run();
        });
        consentInlineEl.hidden = false;
        consentInlineEl.replaceChildren(
          el("span", {}, `Host consent required for '${deniedTransport}'.`),
          grantBtn,
        );
      }
    } finally {
      clearInterval(tick);
      btnRun.disabled = false;
      btnRun.classList.remove("btn-busy");
      btnRun.textContent = "Run JS";
    }
  }

  selectEl.addEventListener("change", () => select(selectEl.value));
  btnHappy.addEventListener("click", () => { editorEl.value = getEntry().presets.happy.code; });
  btnBoundary.addEventListener("click", () => { editorEl.value = getEntry().presets.boundary.code; });
  btnRun.addEventListener("click", run);
  btnClear.addEventListener("click", () => {
    outputEl.textContent = "Cleared.";
    consentInlineEl.hidden = true;
  });

  shimCopyBtn.addEventListener("click", () => {
    navigator.clipboard?.writeText(shimPreEl.textContent || "").then(() => {
      shimCopyBtn.textContent = "Copied";
      setTimeout(() => { shimCopyBtn.textContent = "Copy Shim"; }, 1200);
    }).catch(() => {});
  });

  window.addEventListener("spec-materialized", refreshSurface);
  window.addEventListener("api-discovered", refreshSurface);

  renderDeclaredSpecControls();
  syncLeftTabs();
  select(currentKey, { loadPreset: "happy" });

  fetch("/api/transports", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.transports) {
        transportSchemasByName = new Map(data.transports.map((t) => [t.name, t]));
        refreshSurface();
      }
    })
    .catch(() => {});

  const pageParam = normalizedPage === "/" ? "/index.html" : normalizedPage;
  fetch(`/api/demo-source?page=${encodeURIComponent(pageParam)}`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data?.ok) return;
      if (Array.isArray(data.specDeclarations) && data.specDeclarations.length) {
        declaredSpecs = data.specDeclarations.map((d) => ({
          ...d,
          content: d.content || "",
          originalContent: d.content || "",
        }));
        activeLeftTab = "spec";
      }
      if (Array.isArray(data.authorScripts)) {
        const lines = [];
        for (const s of data.authorScripts) {
          const matches = String(s.content || "").match(/window\.api\.[A-Za-z0-9_$.]+\([^)]*\)/g);
          if (matches) lines.push(...matches);
        }
        scrapedAuthorCalls = [...new Set(lines)].slice(0, 12);
      }
      renderDeclaredSpecControls();
      syncLeftTabs();
    })
    .catch(() => {});

  const controller = { select, run, refreshSurface, resynthesizeActiveSpec };
  window.__wbApiPlayground = controller;
  return controller;
}
