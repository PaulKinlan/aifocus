import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planApiBindingMock } from "./api-discovery.js";
import { DEFAULT_ARTIFACTS_DIR, getCachedArtifact, putCachedArtifact } from "./cache.js";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
  synthesizePureSoftwareMock,
} from "./llm-bridge.js";
import { sha256Hex } from "./spec-parser.js";
import { verifyCustomIdlShim } from "./verifier.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_SAVED_IDL_DIR = path.join(ROOT, ".cache", "saved-idl");

const MAX_IDL_BYTES = 48 * 1024;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MOUNT_RE = /^(?:navigator|window)\.[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*){0,3}$/;
const PASCAL_WINDOW_MOUNT_RE = /^window\.[A-Z][A-Za-z0-9_$]*$/;

const FORBIDDEN_MOUNT_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "location",
  "document",
  "eval",
  "Function",
  "fetch",
  "localStorage",
  "sessionStorage",
  "cookie",
  "open",
  "top",
  "parent",
  "frames",
  "self",
  "window",
  "globalThis",
]);

export const STARTER_IDL_TEMPLATES = [
  {
    slug: "power-guard",
    title: "Power & Thermal Guard",
    mount: "navigator.powerGuard",
    transport: "macos-thermal",
    idl: [
      'enum PowerGuardLevel { "nominal", "fair", "serious", "critical" };',
      'enum PowerSourceKind { "ac", "battery", "unknown" };',
      "",
      "dictionary PowerGuardSnapshot {",
      "  PowerGuardLevel thermalState;",
      "  unsigned short thermalLevel;",
      "  boolean lowPowerMode;",
      "  PowerSourceKind powerSource;",
      "  unsigned short? batteryPercent;",
      "  boolean charging;",
      "  DOMString recommendation;",
      "  DOMHighResTimeStamp measuredAt;",
      "};",
      "",
      "dictionary PowerGuardWatchOptions {",
      "  unsigned long intervalMs = 2000;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface PowerGuard : EventTarget {",
      "  readonly attribute PowerGuardLevel state;",
      "  readonly attribute boolean lowPowerMode;",
      "  readonly attribute unsigned short? batteryPercent;",
      "  readonly attribute boolean watching;",
      "  Promise<PowerGuardSnapshot> getStatus();",
      "  Promise<undefined> watch(optional PowerGuardWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Reads macOS thermal state and battery telemetry through the macos-thermal transport. Dispatches 'change' CustomEvent updates while watch() is active and unsubscribes when options.signal aborts.",
    sampleTest: [
      "const status = await navigator.powerGuard.getStatus();",
      'console.log("PowerGuard status:", status);',
      "return status;",
    ].join("\n"),
  },
  {
    slug: "tactile-detent",
    title: "Tactile Detent Feedback",
    mount: "navigator.tactile",
    transport: "macos-haptics",
    idl: [
      'enum TactileDetentKind { "generic", "alignment", "levelChange" };',
      "",
      "dictionary TactileTriggerResult {",
      "  boolean ok;",
      "  TactileDetentKind pattern;",
      "  boolean simulated;",
      "  DOMHighResTimeStamp ts;",
      "};",
      "",
      "dictionary TactileSequenceOptions {",
      "  unsigned long intervalMs = 80;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface TactileFeedback {",
      "  readonly attribute sequence<TactileDetentKind> supportedPatterns;",
      "  readonly attribute DOMHighResTimeStamp? lastTriggerAt;",
      '  Promise<TactileTriggerResult> trigger(optional TactileDetentKind pattern = "alignment");',
      "  Promise<sequence<TactileTriggerResult>> playSequence(sequence<TactileDetentKind> patterns, optional TactileSequenceOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Triggers rate-limited macOS trackpad feedback via macos-haptics under transient user activation. Rejects unsupported pattern names with TypeError and spaces sequence pulses by at least 55ms.",
    sampleTest: [
      'const result = await navigator.tactile.trigger("alignment");',
      'console.log("Tactile trigger:", result);',
      "return result;",
    ].join("\n"),
  },
  {
    slug: "room-light",
    title: "Quantized Room Light",
    mount: "navigator.roomLight",
    transport: "macos-ambient-light",
    idl: [
      'enum RoomLightBucket { "dark", "dim", "indoor", "bright", "sunlight" };',
      "",
      "dictionary RoomLightReading {",
      "  double illuminance;",
      "  RoomLightBucket level;",
      "  double brightnessStep;",
      "  boolean quantized;",
      "  DOMString recommendedTheme;",
      "  DOMHighResTimeStamp measuredAt;",
      "};",
      "",
      "dictionary RoomLightWatchOptions {",
      "  unsigned long intervalMs = 2000;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface RoomLightSensor : EventTarget {",
      "  readonly attribute double illuminance;",
      "  readonly attribute RoomLightBucket level;",
      "  readonly attribute double brightnessStep;",
      "  readonly attribute boolean quantized;",
      "  Promise<RoomLightReading> read();",
      "  Promise<undefined> start(optional RoomLightWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Exposes host-quantized ambient light buckets (5, 30, 180, 650, 2500 lux) from macos-ambient-light. Dispatches 'reading' CustomEvent updates while active and stops polling when options.signal aborts.",
    sampleTest: [
      "const reading = await navigator.roomLight.read();",
      'console.log("RoomLight reading:", reading);',
      "return reading;",
    ].join("\n"),
  },
  {
    slug: "hr-sensor",
    title: "BLE Heart Rate Sensor",
    mount: "navigator.hrSensor",
    transport: "ble-gatt",
    idl: [
      "dictionary HeartRateDeviceInfo {",
      "  DOMString id;",
      "  DOMString name;",
      "  long rssi;",
      "};",
      "",
      "dictionary HeartRateMeasurement {",
      "  unsigned short bpm;",
      "  boolean? sensorContact;",
      "  sequence<double> rrIntervals;",
      "  sequence<octet> rawBytes;",
      "  DOMString? deviceName;",
      "  DOMHighResTimeStamp ts;",
      "};",
      "",
      "dictionary HeartRateStartOptions {",
      '  DOMString mode = "simulator";',
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface HeartRateSensor : EventTarget {",
      "  readonly attribute unsigned short? bpm;",
      "  readonly attribute boolean? sensorContact;",
      "  readonly attribute sequence<double> rrIntervals;",
      "  readonly attribute DOMString? deviceName;",
      "  readonly attribute boolean active;",
      "  Promise<sequence<HeartRateDeviceInfo>> listDevices(optional HeartRateStartOptions options = {});",
      "  HeartRateMeasurement parseMeasurement(BufferSource payload);",
      "  Promise<undefined> start(optional HeartRateStartOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Subscribes to Bluetooth SIG Heart Rate Measurement characteristic 0x2A37 (service 0x180D) via ble-gatt. Decodes 8-bit/16-bit BPM and RR-intervals (1/1024s units) and dispatches 'reading' CustomEvent updates.",
    sampleTest: [
      'const devices = await navigator.hrSensor.listDevices({ mode: "simulator" });',
      "const parsed = navigator.hrSensor.parseMeasurement(new Uint8Array([0x06, 72]));",
      'console.log("HeartRateSensor:", { devices, parsed });',
      "return { devices, parsed };",
    ].join("\n"),
  },
  {
    slug: "focus-timer",
    title: "Focus Session Timer",
    mount: "navigator.focusTimer",
    transport: "pure-js",
    idl: [
      'enum FocusTimerStatus { "idle", "running", "paused", "completed" };',
      "",
      "dictionary FocusTimerState {",
      "  FocusTimerStatus status;",
      "  unsigned long durationMs;",
      "  unsigned long elapsedMs;",
      "  unsigned long remainingMs;",
      "  DOMString label;",
      "};",
      "",
      "dictionary FocusTimerStartOptions {",
      "  unsigned long durationMs = 1500000;",
      '  DOMString label = "focus";',
      "};",
      "",
      "[Exposed=Window]",
      "interface FocusTimer : EventTarget {",
      "  readonly attribute FocusTimerStatus status;",
      "  readonly attribute unsigned long durationMs;",
      "  readonly attribute unsigned long elapsedMs;",
      "  readonly attribute unsigned long remainingMs;",
      "  readonly attribute DOMString label;",
      "  FocusTimerState getState();",
      "  FocusTimerState start(optional FocusTimerStartOptions options = {});",
      "  FocusTimerState pause();",
      "  FocusTimerState reset();",
      "};",
    ].join("\n"),
    notes:
      "Browser-only stateful countdown timer requiring no host transport. Tracks elapsed and remaining milliseconds in memory and dispatches 'statechange' CustomEvent updates on start, pause, and reset.",
    sampleTest: [
      "navigator.focusTimer.reset();",
      'const started = navigator.focusTimer.start({ durationMs: 60000, label: "idl-check" });',
      "const paused = navigator.focusTimer.pause();",
      'console.log("FocusTimer:", { started, paused });',
      "return { started, paused };",
    ].join("\n"),
  },
  {
    slug: "accelerator-budget",
    title: "Accelerator & Memory Budget",
    mount: "navigator.accelerator",
    transport: "os-accelerator",
    idl: [
      'enum AcceleratorTier { "low", "medium", "high", "ultra" };',
      'enum AcceleratorBackend { "apple-metal", "vulkan", "dx12", "cpu-only" };',
      "",
      "dictionary AcceleratorBudget {",
      "  AcceleratorTier tier;",
      "  unsigned short recommendedModelGb;",
      "  AcceleratorBackend backend;",
      "  boolean unifiedMemory;",
      "  boolean quantized;",
      "  DOMString platform;",
      "  DOMString source;",
      "  DOMHighResTimeStamp measuredAt;",
      "};",
      "",
      "[Exposed=Window]",
      "interface AcceleratorProbe {",
      "  readonly attribute AcceleratorTier tier;",
      "  readonly attribute unsigned short recommendedModelGb;",
      "  readonly attribute AcceleratorBackend backend;",
      "  readonly attribute boolean unifiedMemory;",
      "  readonly attribute boolean quantized;",
      "  Promise<AcceleratorBudget> readBudget();",
      "};",
    ].join("\n"),
    notes:
      "Queries host-quantized GPU/NPU and unified-memory tiers (low, medium, high, ultra) through os-accelerator without exposing raw byte counts or device identifiers.",
    sampleTest: [
      "const budget = await navigator.accelerator.readBudget();",
      'console.log("Accelerator budget:", budget);',
      "return budget;",
    ].join("\n"),
  },
  {
    slug: "user-presence",
    title: "OS Focus & User Presence",
    mount: "navigator.userPresence",
    transport: "os-presence",
    idl: [
      'enum PresenceStateKind { "active", "idle", "dnd", "locked" };',
      'enum IdleBucketKind { "active", "1-5m", "5-15m", "15m+" };',
      "",
      "dictionary UserPresenceSnapshot {",
      "  PresenceStateKind state;",
      "  IdleBucketKind idleBucket;",
      "  boolean focusModeActive;",
      "  boolean screenLocked;",
      "  boolean quantized;",
      "  DOMString platform;",
      "  DOMString source;",
      "  DOMHighResTimeStamp measuredAt;",
      "};",
      "",
      "dictionary UserPresenceWatchOptions {",
      "  unsigned long intervalMs = 2000;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface UserPresence : EventTarget {",
      "  readonly attribute PresenceStateKind state;",
      "  readonly attribute IdleBucketKind idleBucket;",
      "  readonly attribute boolean focusModeActive;",
      "  readonly attribute boolean screenLocked;",
      "  readonly attribute boolean quantized;",
      "  readonly attribute boolean watching;",
      "  Promise<UserPresenceSnapshot> readState();",
      "  Promise<undefined> watch(optional UserPresenceWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Reads coarse OS screen-lock, Focus/DND, and quantized idle buckets through os-presence. Dispatches 'change' CustomEvent updates while watch() is active and unsubscribes on AbortSignal.",
    sampleTest: [
      "const presence = await navigator.userPresence.readState();",
      'console.log("UserPresence:", presence);',
      "return presence;",
    ].join("\n"),
  },
  {
    slug: "local-discovery",
    title: "Scoped Local Network Discovery",
    mount: "navigator.localDiscovery",
    transport: "os-mdns",
    idl: [
      "dictionary LocalServiceDevice {",
      "  DOMString id;",
      "  DOMString name;",
      "  DOMString serviceType;",
      "  DOMString domain;",
      "  sequence<DOMString> capabilities;",
      "};",
      "",
      "dictionary LocalDiscoveryResult {",
      "  DOMString mode;",
      "  DOMString serviceType;",
      "  sequence<LocalServiceDevice> devices;",
      "  boolean redactedIps;",
      "  DOMHighResTimeStamp ts;",
      "};",
      "",
      "dictionary LocalDiscoveryOptions {",
      '  DOMString serviceType = "_http._tcp";',
      '  DOMString mode = "simulator";',
      "  unsigned long intervalMs = 3000;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface LocalDiscovery : EventTarget {",
      "  readonly attribute sequence<LocalServiceDevice> devices;",
      "  readonly attribute boolean redactedIps;",
      "  readonly attribute boolean watching;",
      "  Promise<LocalDiscoveryResult> listServices(optional LocalDiscoveryOptions options = {});",
      "  Promise<undefined> watchServices(optional LocalDiscoveryOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Discovers allowlisted mDNS/DNS-SD services (_http._tcp, _ipp._tcp, _matter._tcp, _airplay._tcp, _raop._tcp, _googlecast._tcp) through os-mdns with IP addresses and hostnames stripped in the host transport.",
    sampleTest: [
      'const result = await navigator.localDiscovery.listServices({ serviceType: "_http._tcp", mode: "simulator" });',
      'console.log("LocalDiscovery:", result);',
      "return result;",
    ].join("\n"),
  },
  {
    slug: "app-intents",
    title: "OS App Intents & Shortcuts",
    mount: "navigator.appIntents",
    transport: "os-app-intents",
    idl: [
      "dictionary AppIntentDescriptor {",
      "  DOMString actionId;",
      "  DOMString kind;",
      "  DOMString description;",
      "  boolean requiresUserActivation;",
      "};",
      "",
      "dictionary AppIntentListResult {",
      "  DOMString mode;",
      "  DOMString platform;",
      "  boolean shortcutsAvailable;",
      "  sequence<AppIntentDescriptor> actions;",
      "};",
      "",
      "dictionary AppIntentListOptions {",
      '  DOMString mode = "simulator";',
      "};",
      "",
      "[Exposed=Window]",
      "interface AppIntents {",
      "  readonly attribute sequence<AppIntentDescriptor> actions;",
      "  readonly attribute DOMHighResTimeStamp? lastActionAt;",
      "  Promise<AppIntentListResult> listActions(optional AppIntentListOptions options = {});",
      "  Promise<object> invokeAction(DOMString actionId, optional object params = {});",
      "};",
    ].join("\n"),
    notes:
      "Lists and invokes allowlisted OS actions and macOS Shortcuts through os-app-intents. Requires transient user activation, enforces per-origin cooldowns, and rejects non-allowlisted action IDs with TypeError.",
    sampleTest: [
      'const listed = await navigator.appIntents.listActions({ mode: "simulator" });',
      'const freeBusy = await navigator.appIntents.invokeAction("calendar.readFreeBusyWindow", { date: "2026-12-06" });',
      'console.log("AppIntents:", { listed, freeBusy });',
      "return { listed, freeBusy };",
    ].join("\n"),
  },
  {
    slug: "display-geometry",
    title: "Multi-Display & HDR Geometry",
    mount: "navigator.displayGeometry",
    transport: "os-display-geometry",
    idl: [
      "dictionary DisplayBounds {",
      "  long x;",
      "  long y;",
      "  unsigned long width;",
      "  unsigned long height;",
      "};",
      "",
      "dictionary DisplayScreenInfo {",
      "  DOMString id;",
      "  DOMString name;",
      "  unsigned long widthPx;",
      "  unsigned long heightPx;",
      "  double scaleFactor;",
      "  double refreshHz;",
      "  double maxExtendedDynamicRange;",
      "  boolean hdrCapable;",
      "  boolean isPrimary;",
      "  DisplayBounds bounds;",
      "};",
      "",
      "dictionary DisplayTopology {",
      "  boolean available;",
      "  unsigned short screenCount;",
      "  boolean isMultiMonitor;",
      "  boolean hdrCapable;",
      "  double maxExtendedDynamicRange;",
      "  sequence<DisplayScreenInfo> screens;",
      "  DOMHighResTimeStamp measuredAt;",
      "};",
      "",
      "dictionary DisplayWatchOptions {",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface DisplayGeometry : EventTarget {",
      "  readonly attribute unsigned short screenCount;",
      "  readonly attribute boolean isMultiMonitor;",
      "  readonly attribute boolean hdrCapable;",
      "  readonly attribute double maxExtendedDynamicRange;",
      "  readonly attribute sequence<DisplayScreenInfo> screens;",
      "  readonly attribute boolean watching;",
      "  Promise<DisplayTopology> readDisplays();",
      "  Promise<undefined> watch(optional DisplayWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Exposes multi-monitor bounds, scale factors, refresh rates, and HDR/EDR headroom via os-display-geometry. Dispatches 'change' CustomEvent updates while watch() is active and cleans up on AbortSignal.",
    sampleTest: [
      "const topology = await navigator.displayGeometry.readDisplays();",
      'console.log("DisplayGeometry:", topology);',
      "return topology;",
    ].join("\n"),
  },
  {
    slug: "audio-state",
    title: "OS Audio Routing & Mic Mute Sync",
    mount: "navigator.audioState",
    transport: "os-audio-state",
    idl: [
      "dictionary AudioStateSnapshot {",
      "  DOMString outputRoute;",
      "  DOMString inputDevice;",
      "  boolean micMuted;",
      "  boolean spatialAudioSupported;",
      "  unsigned long sampleRateHz;",
      "  boolean noiseSuppressionActive;",
      "  DOMHighResTimeStamp measuredAt;",
      "};",
      "",
      "dictionary AudioWatchOptions {",
      "  boolean headpose = false;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface AudioState : EventTarget {",
      "  readonly attribute DOMString outputRoute;",
      "  readonly attribute DOMString inputDevice;",
      "  readonly attribute boolean micMuted;",
      "  readonly attribute boolean spatialAudioSupported;",
      "  readonly attribute unsigned long sampleRateHz;",
      "  readonly attribute boolean watching;",
      "  Promise<AudioStateSnapshot> readAudioState();",
      "  Promise<AudioStateSnapshot> syncMicMute(boolean muted);",
      "  Promise<undefined> watch(optional AudioWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Reads OS audio output routing, spatial audio capability, and mic-mute state via os-audio-state. syncMicMute() requires transient user activation and rejects with UserActivationRequired otherwise.",
    sampleTest: [
      "const state = await navigator.audioState.readAudioState();",
      'console.log("AudioState:", state);',
      "return state;",
    ].join("\n"),
  },
  {
    slug: "biometrics-attest",
    title: "Biometric Presence & ES256 Attestation",
    mount: "navigator.biometricsAttest",
    transport: "os-biometrics-attest",
    idl: [
      "dictionary BiometricsCapabilities {",
      "  boolean available;",
      "  DOMString platform;",
      "  boolean hardwareBackedAvailable;",
      "  sequence<DOMString> userVerificationMethods;",
      "  DOMString algorithm;",
      "};",
      "",
      "dictionary BiometricAttestationResult {",
      "  boolean verified;",
      "  DOMString keyId;",
      "  DOMString origin;",
      "  DOMString algorithm;",
      "  DOMString payload;",
      "  DOMString signature;",
      "  DOMHighResTimeStamp verifiedAt;",
      "};",
      "",
      "[Exposed=Window]",
      "interface BiometricsAttest {",
      "  readonly attribute DOMString algorithm;",
      "  readonly attribute boolean hardwareBackedAvailable;",
      "  readonly attribute DOMHighResTimeStamp? lastVerifiedAt;",
      "  Promise<BiometricsCapabilities> getCapabilities();",
      "  Promise<BiometricAttestationResult> verifyAndSign(DOMString challenge);",
      "};",
    ].join("\n"),
    notes:
      "Performs origin-bound user presence verification and non-exportable P-256 (ES256) challenge signing via os-biometrics-attest under transient user activation with a 500ms cooldown.",
    sampleTest: [
      "const caps = await navigator.biometricsAttest.getCapabilities();",
      'const att = await navigator.biometricsAttest.verifyAndSign("studio-challenge-1");',
      'console.log("BiometricsAttest:", { caps, att });',
      "return { caps, att };",
    ].join("\n"),
  },
  {
    slug: "desktop-shell",
    title: "Desktop Shell, Dock & Global Hotkeys",
    mount: "navigator.desktopShell",
    transport: "os-desktop-shell",
    idl: [
      'enum NotificationUrgency { "low", "normal", "critical" };',
      "",
      "dictionary DesktopShellState {",
      "  boolean available;",
      "  DOMString platform;",
      "  double? dockProgress;",
      "  DOMString? badgeLabel;",
      "};",
      "",
      "dictionary NativeNotificationOptions {",
      "  required DOMString title;",
      '  DOMString body = "";',
      '  NotificationUrgency urgency = "normal";',
      "  boolean silent = false;",
      "};",
      "",
      "[Exposed=Window]",
      "interface DesktopShell : EventTarget {",
      "  readonly attribute double? dockProgress;",
      "  readonly attribute DOMString? badgeLabel;",
      "  Promise<DesktopShellState> getShellState();",
      "  Promise<object> setDockProgress(double? progress, optional DOMString? badge = null);",
      "  Promise<object> registerGlobalHotkey(DOMString accelerator, optional DOMString id);",
      "  Promise<object> unregisterGlobalHotkey(optional object options = {});",
      "  Promise<object> postNativeNotification(NativeNotificationOptions options);",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Controls dock progress/badges, OS-reserved-safe global hotkeys (rejecting Cmd+Q and other reserved accelerators with ReservedHotkeyError), and validated native notifications via os-desktop-shell.",
    sampleTest: [
      "const state = await navigator.desktopShell.getShellState();",
      'const prog = await navigator.desktopShell.setDockProgress(0.5, "2");',
      'console.log("DesktopShell:", { state, prog });',
      "return { state, prog };",
    ].join("\n"),
  },
  {
    slug: "local-ai-vision",
    title: "Local On-Device Text, OCR & Translation",
    mount: "navigator.localVision",
    transport: "os-local-ai-vision",
    idl: [
      "dictionary LocalVisionCapabilities {",
      "  boolean available;",
      "  DOMString platform;",
      "  DOMString backend;",
      "  unsigned long maxInputBytes;",
      "};",
      "",
      "dictionary OcrSampleOptions {",
      '  DOMString sampleId = "receipt";',
      "  DOMString text;",
      "  DOMString label;",
      "};",
      "",
      "dictionary TranslatePreviewOptions {",
      "  required DOMString text;",
      '  DOMString sourceLocale = "en";',
      '  DOMString targetLocale = "es";',
      "};",
      "",
      "[Exposed=Window]",
      "interface LocalAiVision {",
      "  readonly attribute DOMString backend;",
      "  readonly attribute unsigned long maxInputBytes;",
      "  Promise<LocalVisionCapabilities> getCapabilities();",
      "  Promise<object> analyzeText(DOMString text);",
      "  Promise<object> ocrSample(optional OcrSampleOptions options = {});",
      "  Promise<object> translatePreview(TranslatePreviewOptions options);",
      "};",
    ].join("\n"),
    notes:
      "Runs local text analysis, deterministic OCR fixture extraction, and offline translation preview via os-local-ai-vision with a strict 8192 UTF-8 byte input cap (rejecting larger inputs with InputTooLarge).",
    sampleTest: [
      "const caps = await navigator.localVision.getCapabilities();",
      'const analyzed = await navigator.localVision.analyzeText("Local text analysis check");',
      'console.log("LocalAiVision:", { caps, analyzed });',
      "return { caps, analyzed };",
    ].join("\n"),
  },
  {
    slug: "file-workspace",
    title: "Jailed File Workspace & Finder Tags",
    mount: "navigator.fileWorkspace",
    transport: "os-file-workspace",
    idl: [
      "dictionary WorkspaceFileEntry {",
      "  DOMString path;",
      "  unsigned long sizeBytes;",
      "  sequence<DOMString> tags;",
      "};",
      "",
      "dictionary WorkspaceListing {",
      "  DOMString workspaceDir;",
      "  sequence<WorkspaceFileEntry> files;",
      "  unsigned long count;",
      "  unsigned long trashCount;",
      "};",
      "",
      "[Exposed=Window]",
      "interface FileWorkspace : EventTarget {",
      "  readonly attribute sequence<WorkspaceFileEntry> files;",
      "  Promise<WorkspaceListing> listWorkspace();",
      '  Promise<object> writeSampleFile(DOMString path, optional DOMString content = "");',
      "  Promise<object> setFinderTags(DOMString path, sequence<DOMString> tags);",
      "  Promise<object> describeQuickLook(DOMString path);",
      "  Promise<object> moveToTrash(DOMString path);",
      "  Promise<object> restoreFromTrash(DOMString trashId);",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Provides strictly jailed workspace file authoring, allowlisted Finder tags, Quick Look metadata inspection, and reversible workspace trash via os-file-workspace. Rejects path traversal with PathEscapeError.",
    sampleTest: [
      "const listing = await navigator.fileWorkspace.listWorkspace();",
      'const written = await navigator.fileWorkspace.writeSampleFile("scratch.md", "# Draft");',
      'console.log("FileWorkspace:", { listing, written });',
      "return { listing, written };",
    ].join("\n"),
  },
  {
    slug: "continuity-network",
    title: "Coarse Network Path, Handoff & Concealed Copy",
    mount: "navigator.continuity",
    transport: "os-continuity-network",
    idl: [
      'enum NetworkPathStatus { "satisfied", "unsatisfied", "requiresConnection" };',
      'enum NetworkInterfaceClass { "wifi", "ethernet", "cellular", "loopback", "other" };',
      "",
      "dictionary NetworkPathSnapshot {",
      "  NetworkPathStatus status;",
      "  NetworkInterfaceClass interfaceClass;",
      "  boolean isExpensive;",
      "  boolean isConstrained;",
      "  boolean supportsDns;",
      "};",
      "",
      "dictionary HandoffActivityOptions {",
      "  required DOMString activityType;",
      "  required DOMString title;",
      "  required DOMString webpageUrl;",
      "};",
      "",
      "dictionary PathWatchOptions {",
      "  unsigned long intervalMs = 2000;",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface ContinuityNetwork : EventTarget {",
      "  readonly attribute NetworkPathStatus status;",
      "  readonly attribute NetworkInterfaceClass interfaceClass;",
      "  readonly attribute boolean isExpensive;",
      "  readonly attribute boolean isConstrained;",
      "  Promise<NetworkPathSnapshot> readNetworkPath();",
      "  Promise<object> createHandoffActivity(HandoffActivityOptions options);",
      "  Promise<object> copyConcealedClipboard(DOMString text);",
      "  Promise<undefined> watchPath(optional PathWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Reports coarse OS network path attributes (zero IP addresses, MACs, or Wi-Fi SSIDs), writes Handoff activity envelopes, and performs write-only concealed clipboard copies under user activation via os-continuity-network.",
    sampleTest: [
      "const net = await navigator.continuity.readNetworkPath();",
      'console.log("ContinuityNetwork:", net);',
      "return net;",
    ].join("\n"),
  },
  {
    slug: "security-devices",
    title: "Policy-Gated Hardware Security Devices",
    mount: "navigator.securityDevices",
    transport: "os-security-devices",
    idl: [
      "dictionary SecurityDeviceInfo {",
      "  DOMString id;",
      "  DOMString label;",
      "  DOMString vendor;",
      "  DOMString transportType;",
      "  DOMString fipsLevel;",
      "  sequence<DOMString> allowedOps;",
      "};",
      "",
      "dictionary SafeOperationResult {",
      "  boolean ok;",
      "  DOMString deviceId;",
      "  DOMString operation;",
      "  DOMString status;",
      "  DOMHighResTimeStamp timestamp;",
      "};",
      "",
      "[Exposed=Window]",
      "interface SecurityDevices {",
      "  readonly attribute sequence<SecurityDeviceInfo> devices;",
      "  Promise<sequence<SecurityDeviceInfo>> listSecurityDevices();",
      "  Promise<SafeOperationResult> requestSafeOperation(DOMString deviceId, DOMString operation);",
      "};",
    ].join("\n"),
    notes:
      "Enumerates policy-gated hardware security keys and executes allowlisted safe operations (getVersion, getPublicInfo, verifyPresence, signChallenge) under transient user activation via os-security-devices. Destructive operations such as flashFirmware are rejected with OperationRefused.",
    sampleTest: [
      "const devices = await navigator.securityDevices.listSecurityDevices();",
      'const res = await navigator.securityDevices.requestSafeOperation(devices[0].id, "getVersion");',
      'console.log("SecurityDevices:", { devices, res });',
      "return { devices, res };",
    ].join("\n"),
  },
  {
    slug: "win-shell-npu",
    title: "Windows Taskbar, App Actions & Copilot+ NPU",
    mount: "navigator.winShellNpu",
    transport: "win-shell-npu",
    idl: [
      'enum WinProgressState { "none", "indeterminate", "normal", "error", "paused" };',
      'enum WinNpuTier { "none", "baseline", "copilot-plus-40tops" };',
      "",
      "dictionary WinTaskbarOverlayOptions {",
      '  WinProgressState progressState = "normal";',
      "  double? progressValue = null;",
      '  DOMString badge = "";',
      "};",
      "",
      "dictionary WinJumpListTask {",
      "  required DOMString title;",
      "  required DOMString actionId;",
      "};",
      "",
      "dictionary WinActionWatchOptions {",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface WinShellNpu : EventTarget {",
      "  readonly attribute DOMString nativePlatform;",
      "  readonly attribute boolean simulated;",
      "  readonly attribute WinNpuTier npuTier;",
      "  Promise<object> getCapabilities();",
      "  Promise<object> setTaskbarOverlay(optional WinTaskbarOverlayOptions options = {});",
      "  Promise<object> setJumpList(sequence<WinJumpListTask> tasks);",
      "  Promise<object> listAppActions();",
      "  Promise<object> invokeAppAction(DOMString actionId, optional object params = {});",
      "  Promise<object> readNpuBudget();",
      "  Promise<object> writeRecallExcludedClipboard(DOMString text);",
      "  Promise<undefined> watchActions(optional WinActionWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Windows platform-specialist API over win-shell-npu exposing Taskbar progress/badge overlays, allowlisted Jump Lists & App Actions (rejecting unlisted commands such as powershell.exec with ActionNotAllowed), quantized Copilot+ NPU/DirectML budgets, and write-only Recall-excluded clipboard writes.",
    sampleTest: [
      "const caps = await navigator.winShellNpu.getCapabilities();",
      "const npu = await navigator.winShellNpu.readNpuBudget();",
      'console.log("WinShellNpu:", { caps, npu });',
      "return { caps, npu };",
    ].join("\n"),
  },
  {
    slug: "linux-portal-pipewire",
    title: "Linux XDG Portals, PipeWire & Wayland",
    mount: "navigator.linuxPortal",
    transport: "linux-portal-pipewire",
    idl: [
      'enum MprisPlaybackStatus { "Playing", "Paused", "Stopped" };',
      "",
      "dictionary MprisMetadataOptions {",
      '  DOMString title = "";',
      '  DOMString artist = "";',
      '  required MprisPlaybackStatus playbackStatus;',
      "};",
      "",
      "dictionary LinuxGraphWatchOptions {",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface LinuxPortalPipewire : EventTarget {",
      "  readonly attribute DOMString nativePlatform;",
      "  readonly attribute boolean simulated;",
      "  readonly attribute sequence<object> nodes;",
      "  Promise<object> getPortalCapabilities();",
      "  Promise<object> listPipeWireNodes();",
      "  Promise<object> readWaylandSession();",
      "  Promise<object> publishMprisMetadata(MprisMetadataOptions metadata);",
      "  Promise<undefined> watchGraph(optional LinuxGraphWatchOptions options = {});",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Linux platform-specialist API over linux-portal-pipewire exposing xdg-desktop-portal capabilities, anonymized PipeWire media graph nodes (zero serial numbers or MAC addresses), Wayland protocol flags, and shell-free MPRIS metadata publishing.",
    sampleTest: [
      "const portals = await navigator.linuxPortal.getPortalCapabilities();",
      "const pw = await navigator.linuxPortal.listPipeWireNodes();",
      'console.log("LinuxPortal:", { portals, pw });',
      "return { portals, pw };",
    ].join("\n"),
  },
  {
    slug: "tc39-signals",
    title: "TC39 Reactive Signals Graph",
    mount: "navigator.signals",
    transport: "pure-js",
    idl: [
      "dictionary SignalGraphStats {",
      "  unsigned long states;",
      "  unsigned long computeds;",
      "  unsigned long effects;",
      "  unsigned long batchDepth;",
      "};",
      "",
      "[Exposed=Window]",
      "interface SignalGraph {",
      "  readonly attribute unsigned long stateCount;",
      "  readonly attribute unsigned long computedCount;",
      "  readonly attribute unsigned long effectCount;",
      "  object state(any initialValue);",
      "  object computed(Function computation);",
      "  Function effect(Function callback);",
      "  any batch(Function callback);",
      "  SignalGraphStats getStats();",
      "};",
    ].join("\n"),
    notes:
      "Pure-software reactive primitive (zero host transport) implementing State, Computed, Effect, cycle detection, and coalesced batch updates.",
    sampleTest: [
      "const count = navigator.signals.state(2);",
      "const doubled = navigator.signals.computed(() => count.get() * 2);",
      "count.set(5);",
      'console.log("Signals:", { count: count.get(), doubled: doubled.get(), stats: navigator.signals.getStats() });',
      "return { count: count.get(), doubled: doubled.get() };",
    ].join("\n"),
  },
  {
    slug: "task-scheduler-pool",
    title: "Cooperative Priority Task Scheduler",
    mount: "navigator.taskPool",
    transport: "pure-js",
    idl: [
      'enum TaskPoolPriority { "user-blocking", "user-visible", "background" };',
      "",
      "dictionary TaskPoolPostOptions {",
      '  TaskPoolPriority priority = "user-visible";',
      "  AbortSignal signal;",
      "};",
      "",
      "dictionary TaskPoolStats {",
      "  unsigned long queued;",
      "  unsigned long completed;",
      "  unsigned long aborted;",
      "};",
      "",
      "[Exposed=Window]",
      "interface TaskSchedulerPool {",
      "  readonly attribute unsigned long queued;",
      "  readonly attribute unsigned long completed;",
      "  readonly attribute unsigned long aborted;",
      "  Promise<any> postTask(Function callback, optional TaskPoolPostOptions options = {});",
      "  Promise<undefined> yield();",
      "  TaskPoolStats getStats();",
      "  undefined stop();",
      "};",
    ].join("\n"),
    notes:
      "Pure-software cooperative priority scheduler (zero host transport) supporting user-blocking, user-visible, and background queues, AbortSignal cancellation, and explicit yield().",
    sampleTest: [
      "const order = [];",
      'const p1 = navigator.taskPool.postTask(() => order.push("background"), { priority: "background" });',
      'const p2 = navigator.taskPool.postTask(() => order.push("blocking"), { priority: "user-blocking" });',
      "await Promise.all([p1, p2]);",
      "await navigator.taskPool.yield();",
      'console.log("TaskPool:", { order, stats: navigator.taskPool.getStats() });',
      "return { order, stats: navigator.taskPool.getStats() };",
    ].join("\n"),
  },
  {
    slug: "dom-parts-template",
    title: "Declarative DOM Parts Patcher",
    mount: "navigator.domParts",
    transport: "pure-js",
    idl: [
      "dictionary DomPartsStats {",
      "  unsigned long childParts;",
      "  unsigned long attributeParts;",
      "  unsigned long commits;",
      "  boolean zeroHtmlSinks;",
      "};",
      "",
      "[Exposed=Window]",
      "interface DomPartsTemplate {",
      "  readonly attribute unsigned long childParts;",
      "  readonly attribute unsigned long attributeParts;",
      "  readonly attribute unsigned long commits;",
      "  object createChildNodePart(object targetNode);",
      "  object createAttributePart(object targetNode, DOMString attrName);",
      "  DomPartsStats getStats();",
      "};",
    ].join("\n"),
    notes:
      "Pure-software declarative DOM patching primitive (zero host transport, zero innerHTML/outerHTML/insertAdjacentHTML sinks) exposing ChildNodePart and AttributePart handles.",
    sampleTest: [
      "const node = { textContent: \"\", attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } };",
      "const textPart = navigator.domParts.createChildNodePart(node);",
      'textPart.commit("patched-value");',
      'const attrPart = navigator.domParts.createAttributePart(node, "data-status");',
      'attrPart.commit("ok");',
      'console.log("DomParts:", { node, stats: navigator.domParts.getStats() });',
      "return { node, stats: navigator.domParts.getStats() };",
    ].join("\n"),
  },
  {
    slug: "local-dp-telemetry",
    title: "Epsilon-Budgeted Local DP Telemetry",
    mount: "navigator.privateTelemetry",
    transport: "pure-js",
    idl: [
      "dictionary LocalDpConfigOptions {",
      "  double maxEpsilon = 2.0;",
      "};",
      "",
      "dictionary LocalDpRecordOptions {",
      "  double epsilonCost = 0.5;",
      "};",
      "",
      "dictionary LocalDpBudgetSnapshot {",
      "  double maxEpsilon;",
      "  double spentEpsilon;",
      "  double remainingEpsilon;",
      "  unsigned long recordsCount;",
      "};",
      "",
      "[Exposed=Window]",
      "interface LocalDpTelemetry {",
      "  readonly attribute double maxEpsilon;",
      "  readonly attribute double spentEpsilon;",
      "  readonly attribute double remainingEpsilon;",
      "  readonly attribute unsigned long recordsCount;",
      "  LocalDpBudgetSnapshot configure(optional LocalDpConfigOptions options = {});",
      "  object record(DOMString metricName, double value, optional LocalDpRecordOptions options = {});",
      "  LocalDpBudgetSnapshot getBudget();",
      "  LocalDpBudgetSnapshot reset();",
      "};",
    ].join("\n"),
    notes:
      "Pure-software local differential privacy accumulator (zero host transport) enforcing a per-session epsilon budget and throwing BudgetExceededError when exhausted.",
    sampleTest: [
      "navigator.privateTelemetry.configure({ maxEpsilon: 1.5 });",
      'const rec = navigator.privateTelemetry.record("paint_ms", 16.4, { epsilonCost: 0.5 });',
      'console.log("LocalDpTelemetry:", { rec, budget: navigator.privateTelemetry.getBudget() });',
      "return { rec, budget: navigator.privateTelemetry.getBudget() };",
    ].join("\n"),
  },
  {
    slug: "webmcp-tool-context",
    title: "WebMCP Model Context Tool Registry",
    mount: "navigator.modelContext",
    transport: "pure-js",
    idl: [
      "dictionary ModelContextInvokeOptions {",
      "  AbortSignal signal;",
      "};",
      "",
      "[Exposed=Window]",
      "interface ModelContext : EventTarget {",
      "  readonly attribute boolean isPolyfill;",
      "  readonly attribute unsigned long toolCount;",
      "  object registerTool(object toolDefinition);",
      "  boolean unregisterTool(DOMString name);",
      "  sequence<object> listTools();",
      "  Promise<any> invokeTool(DOMString name, optional object args = {}, optional ModelContextInvokeOptions options = {});",
      "  undefined clear();",
      "};",
    ].join("\n"),
    notes:
      "Pure-software WebMCP tool context polyfill (zero host transport) exposing schema-validated tool registration, AbortSignal-aware invocation, and isPolyfill=true to distinguish polyfill behavior from native browser implementations.",
    sampleTest: [
      'navigator.modelContext.registerTool({ name: "add", description: "Add two numbers", inputSchema: { type: "object", required: ["a", "b"], properties: { a: { type: "number" }, b: { type: "number" } } }, execute: async ({ a, b }) => ({ sum: a + b }) });',
      'const out = await navigator.modelContext.invokeTool("add", { a: 2, b: 3 });',
      'console.log("ModelContext:", { isPolyfill: navigator.modelContext.isPolyfill, out });',
      "return { isPolyfill: navigator.modelContext.isPolyfill, out };",
    ].join("\n"),
  },
];

function assertValidSlug(rawSlug) {
  const slug = String(rawSlug ?? "").trim();
  if (!SLUG_RE.test(slug)) {
    throw new Error(`Invalid spec slug '${slug}': must match /^[a-z0-9][a-z0-9-]{0,63}$/`);
  }
  return slug;
}

function assertValidMount(rawMount) {
  const mount = String(rawMount ?? "").trim();
  if (!MOUNT_RE.test(mount)) {
    throw new Error(
      `Invalid mount '${mount}': must start with navigator. or window. followed by 1 to 4 valid JS identifiers`,
    );
  }
  const segments = mount.split(".").slice(1);
  for (const seg of segments) {
    if (FORBIDDEN_MOUNT_SEGMENTS.has(seg) || seg.toLowerCase().startsWith("__spec")) {
      throw new Error(`Forbidden mount segment '${seg}' in '${mount}'`);
    }
  }
  return mount;
}

function assertValidIdlText(rawIdl) {
  if (typeof rawIdl !== "string" || !rawIdl.trim()) {
    throw new Error("WebIDL specification must be a non-empty string");
  }
  const byteLen = Buffer.byteLength(rawIdl, "utf8");
  if (byteLen > MAX_IDL_BYTES) {
    throw new Error(`WebIDL specification exceeds maximum size of ${MAX_IDL_BYTES} bytes (got ${byteLen})`);
  }
  return rawIdl;
}

function normalizeAvailableTransportSet(availableTransports = []) {
  const set = new Set();
  const list =
    availableTransports && typeof availableTransports.listTransports === "function"
      ? availableTransports.listTransports()
      : availableTransports;
  for (const entry of list || []) {
    if (typeof entry === "string" && entry.trim()) {
      set.add(entry.trim());
    } else if (entry && typeof entry.name === "string" && entry.name.trim()) {
      set.add(entry.name.trim());
    }
  }
  return set;
}

function parseTransportInput(rawTransport, availableSet) {
  if (rawTransport === undefined || rawTransport === null || rawTransport === "") {
    return "auto";
  }

  let tokens;
  if (Array.isArray(rawTransport)) {
    tokens = rawTransport.map((t) => String(t ?? "").trim()).filter(Boolean);
    if (!tokens.length) return "auto";
  } else if (typeof rawTransport === "string") {
    const trimmed = rawTransport.trim();
    if (!trimmed) return "auto";
    tokens = trimmed
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  } else {
    throw new Error("Invalid transport: expected string or string[]");
  }

  if (tokens.length === 1 && (tokens[0] === "auto" || tokens[0] === "pure-js" || tokens[0] === "none")) {
    return tokens[0] === "none" ? "pure-js" : tokens[0];
  }

  const deduped = [];
  for (const tok of tokens) {
    if (tok === "auto" || tok === "pure-js" || tok === "none") {
      throw new Error(`Transport mode '${tok}' cannot be combined with other transports`);
    }
    if (!availableSet.has(tok)) {
      throw new Error(
        `Unknown transport '${tok}' (available: ${[...availableSet].join(", ") || "none"})`,
      );
    }
    if (!deduped.includes(tok)) deduped.push(tok);
  }
  return deduped.join(",");
}

export function validateIdlSpecInput(input, availableTransports = []) {
  if (!input || typeof input !== "object") {
    throw new Error("Spec input must be an object");
  }
  const slug = assertValidSlug(input.slug);
  const mount = assertValidMount(input.mount);
  const availableSet = normalizeAvailableTransportSet(availableTransports);
  const transport = parseTransportInput(input.transport, availableSet);
  const idl = assertValidIdlText(input.idl);

  const title = String(input.title ?? "").trim() || slug;
  const notes = String(input.notes ?? "").trim();
  const sampleTest = String(input.sampleTest ?? "").trim();
  const enabled = Boolean(input.enabled);

  return {
    slug,
    title,
    mount,
    transport,
    idl,
    notes,
    sampleTest,
    enabled,
  };
}

function stripWebIdlComments(src) {
  const s = String(src || "");
  let out = "";
  let i = 0;
  let inString = false;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < s.length) {
        out += s[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < s.length && s[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripLeadingExtendedAttributes(text) {
  let s = String(text || "").trim();
  while (s.startsWith("[")) {
    let depth = 0;
    let inStr = false;
    let end = -1;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (inStr) {
        if (ch === "\\" && i + 1 < s.length) {
          i += 1;
          continue;
        }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    s = s.slice(end + 1).trim();
  }
  return s;
}

function splitTopLevelBy(text, delimiter) {
  const parts = [];
  let cur = "";
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let angleDepth = 0;
  let inStr = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      cur += ch;
      if (ch === "\\" && i + 1 < text.length) {
        cur += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      cur += ch;
      continue;
    }
    if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "<") angleDepth += 1;
    else if (ch === ">") angleDepth = Math.max(0, angleDepth - 1);

    if (
      ch === delimiter &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      angleDepth === 0
    ) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function countRequiredArgs(rawParamList) {
  const params = splitTopLevelBy(String(rawParamList || ""), ",");
  let required = 0;
  for (const rawParam of params) {
    const clean = stripLeadingExtendedAttributes(rawParam).replace(/\s+/g, " ").trim();
    if (!clean) continue;
    if (/^optional\b/.test(clean)) continue;
    if (/\.\.\./.test(clean)) continue;
    // Top-level default assignment (=) indicates optional parameter.
    if (splitTopLevelBy(clean, "=").length > 1) continue;
    required += 1;
  }
  return required;
}

function parseDictionaryFields(body) {
  const fields = [];
  for (const rawStmt of splitTopLevelBy(body, ";")) {
    const stmt = stripLeadingExtendedAttributes(rawStmt).replace(/\s+/g, " ").trim();
    if (!stmt) continue;
    const eqParts = splitTopLevelBy(stmt, "=");
    const lhs = eqParts[0].trim();
    const defaultValue = eqParts.length > 1 ? eqParts.slice(1).join("=").trim() : null;
    const m = /^(?:(required)\s+)?(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(lhs);
    if (!m) continue;
    fields.push({
      name: m[3],
      type: m[2].trim(),
      required: Boolean(m[1]),
      ...(defaultValue !== null ? { defaultValue } : {}),
    });
  }
  return fields;
}

function parseInterfaceMembers(body) {
  const methods = [];
  const attributes = [];
  let hasConstructor = false;

  for (const rawStmt of splitTopLevelBy(body, ";")) {
    const stmt = stripLeadingExtendedAttributes(rawStmt).replace(/\s+/g, " ").trim();
    if (!stmt) continue;
    if (/^constructor\s*\(/i.test(stmt)) {
      hasConstructor = true;
      continue;
    }
    if (/^(?:iterable|async\s+iterable|maplike|setlike|const|stringifier\s*$)/i.test(stmt)) {
      continue;
    }

    const attrMatch = /^(?:(static)\s+)?(?:(?:inherit|stringifier)\s+)?(?:(readonly)\s+)?attribute\s+(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(
      stmt,
    );
    if (attrMatch) {
      const attr = {
        name: attrMatch[4],
        readonly: Boolean(attrMatch[2]),
        type: attrMatch[3].trim(),
      };
      if (attrMatch[1]) attr.isStatic = true;
      attributes.push(attr);
      continue;
    }

    const methodMatch = /^(?:(static)\s+)?(?:(?:getter|setter|deleter|stringifier)\s+)?(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([\s\S]*)\)$/.exec(
      stmt,
    );
    if (methodMatch) {
      const returnType = methodMatch[2].trim();
      const name = methodMatch[3];
      const params = methodMatch[4];
      methods.push({
        name,
        isStatic: Boolean(methodMatch[1]),
        requiredArgs: countRequiredArgs(params),
        returnsPromise: /^Promise\s*</i.test(returnType),
      });
    }
  }

  return { methods, attributes, hasConstructor };
}

function isHostPartialInterface(iface) {
  return Boolean(
    iface.isPartial &&
      /^(Navigator|Window|WorkerNavigator|WorkerGlobalScope)$/.test(iface.name),
  );
}

export function parseWebIdlContract(idlText, mountOrOpts = "") {
  const mount =
    typeof mountOrOpts === "string"
      ? mountOrOpts
      : typeof mountOrOpts?.mount === "string"
        ? mountOrOpts.mount
        : "";

  const cleaned = stripWebIdlComments(idlText);
  const declarations = splitTopLevelBy(cleaned, ";");

  const interfaces = [];
  const interfaceRecords = [];
  const enums = [];
  const dictionaries = [];
  const includesEdges = new Map();

  for (const rawDecl of declarations) {
    const decl = stripLeadingExtendedAttributes(rawDecl).trim();
    if (!decl) continue;

    const enumMatch = /^enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\{([\s\S]*)\}$/.exec(decl);
    if (enumMatch) {
      const values = [];
      for (const m of enumMatch[2].matchAll(/"([^"]*)"/g)) {
        values.push(m[1]);
      }
      enums.push({ name: enumMatch[1], values });
      continue;
    }

    const dictMatch = /^(?:partial\s+)?dictionary\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*\{([\s\S]*)\}$/.exec(
      decl,
    );
    if (dictMatch) {
      dictionaries.push({
        name: dictMatch[1],
        fields: parseDictionaryFields(dictMatch[3]),
      });
      continue;
    }

    const includesMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s+includes\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(decl);
    if (includesMatch) {
      const list = includesEdges.get(includesMatch[1]) || [];
      list.push(includesMatch[2]);
      includesEdges.set(includesMatch[1], list);
      continue;
    }

    const ifaceMatch = /^(partial\s+)?interface\s+(mixin\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*\{([\s\S]*)\}$/.exec(
      decl,
    );
    if (ifaceMatch) {
      const meta = {
        name: ifaceMatch[3],
        inherits: ifaceMatch[4] || null,
        isPartial: Boolean(ifaceMatch[1]),
        isMixin: Boolean(ifaceMatch[2]),
      };
      const parsed = parseInterfaceMembers(ifaceMatch[5]);
      interfaces.push(meta);
      interfaceRecords.push({ ...meta, ...parsed });
    }
  }

  const nonHostRecords = interfaceRecords.filter((r) => !isHostPartialInterface(r));
  const candidateRecords = nonHostRecords.length > 0 ? nonHostRecords : interfaceRecords;

  const mountLeaf = mount ? mount.split(".").pop() : "";
  const directMatches = mountLeaf
    ? candidateRecords.filter((r) => r.name.toLowerCase() === mountLeaf.toLowerCase())
    : [];

  let selectedRecords;
  if (directMatches.length > 0) {
    const selectedNames = new Set(directMatches.map((r) => r.name));
    const queue = [...selectedNames];
    while (queue.length > 0) {
      const name = queue.shift();
      for (const mixinName of includesEdges.get(name) || []) {
        if (!selectedNames.has(mixinName)) {
          selectedNames.add(mixinName);
          queue.push(mixinName);
        }
      }
      for (const rec of candidateRecords) {
        if (rec.name === name && rec.inherits && !selectedNames.has(rec.inherits)) {
          if (candidateRecords.some((other) => other.name === rec.inherits)) {
            selectedNames.add(rec.inherits);
            queue.push(rec.inherits);
          }
        }
      }
    }
    selectedRecords = candidateRecords.filter((r) => selectedNames.has(r.name));
  } else {
    selectedRecords = candidateRecords;
  }

  const methodMap = new Map();
  const attrMap = new Map();
  let hasConstructor = false;
  let inheritsEventTarget = false;

  const inheritsByName = new Map();
  for (const rec of interfaceRecords) {
    if (rec.inherits) inheritsByName.set(rec.name, rec.inherits);
  }
  function chainsToEventTarget(ifaceName) {
    const seen = new Set();
    let cur = ifaceName;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const parent = inheritsByName.get(cur);
      if (parent === "EventTarget") return true;
      cur = parent;
    }
    return false;
  }

  for (const rec of selectedRecords) {
    if (rec.hasConstructor) hasConstructor = true;
    if (rec.inherits === "EventTarget" || chainsToEventTarget(rec.name)) {
      inheritsEventTarget = true;
    }
    for (const m of rec.methods) {
      const key = `${m.isStatic ? "static:" : ""}${m.name}`;
      const existing = methodMap.get(key);
      if (!existing) {
        methodMap.set(key, { ...m });
      } else {
        existing.requiredArgs = Math.min(existing.requiredArgs, m.requiredArgs);
        existing.returnsPromise = existing.returnsPromise || m.returnsPromise;
      }
    }
    for (const a of rec.attributes) {
      const key = `${a.isStatic ? "static:" : ""}${a.name}`;
      if (!attrMap.has(key)) {
        attrMap.set(key, { ...a });
      }
    }
  }

  const isConstructor = hasConstructor || PASCAL_WINDOW_MOUNT_RE.test(mount.trim());

  return {
    interfaces,
    enums,
    dictionaries,
    methods: [...methodMap.values()],
    attributes: [...attrMap.values()],
    inheritsEventTarget,
    hasConstructor,
    isConstructor,
  };
}

function savedSpecPath(slug, dir = DEFAULT_SAVED_IDL_DIR) {
  const safeSlug = assertValidSlug(slug);
  const resolvedDir = path.resolve(dir);
  const filePath = path.resolve(resolvedDir, `${safeSlug}.json`);
  if (!filePath.startsWith(resolvedDir + path.sep)) {
    throw new Error(`Invalid spec path for slug '${safeSlug}'`);
  }
  return filePath;
}

export function listSavedIdlSpecs(dir = DEFAULT_SAVED_IDL_DIR) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (parsed && typeof parsed === "object" && typeof parsed.slug === "string") {
        out.push(parsed);
      }
    } catch {}
  }
  return out.sort(
    (a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0),
  );
}

export function getSavedIdlSpec(slug, dir = DEFAULT_SAVED_IDL_DIR) {
  const filePath = savedSpecPath(slug, dir);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function saveIdlSpec(record, dir = DEFAULT_SAVED_IDL_DIR) {
  if (!record || typeof record !== "object") {
    throw new Error("saveIdlSpec requires a spec record object");
  }
  const slug = assertValidSlug(record.slug);
  const filePath = savedSpecPath(slug, dir);
  const existing = getSavedIdlSpec(slug, dir);
  const now = Date.now();

  const nextIdl = record.idl !== undefined ? record.idl : existing?.idl ?? "";
  const nextMount = record.mount !== undefined ? record.mount : existing?.mount ?? "";
  const nextTransport = record.transport !== undefined ? record.transport : existing?.transport ?? "auto";

  let lastSynthesis;
  if (record.lastSynthesis !== undefined) {
    lastSynthesis = record.lastSynthesis;
  } else if (
    existing?.lastSynthesis &&
    existing.idl === nextIdl &&
    existing.mount === nextMount &&
    existing.transport === nextTransport
  ) {
    lastSynthesis = existing.lastSynthesis;
  } else {
    lastSynthesis = null;
  }

  const merged = {
    ...(existing || {}),
    ...record,
    slug,
    title: String(record.title ?? existing?.title ?? slug).trim() || slug,
    mount: nextMount,
    transport: nextTransport,
    idl: nextIdl,
    notes: String(record.notes ?? existing?.notes ?? "").trim(),
    sampleTest: String(record.sampleTest ?? existing?.sampleTest ?? "").trim(),
    enabled: record.enabled !== undefined ? Boolean(record.enabled) : Boolean(existing?.enabled),
    createdAt: existing?.createdAt || record.createdAt || now,
    updatedAt: now,
    lastSynthesis,
  };

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), "utf8");
  return merged;
}

export function deleteSavedIdlSpec(slug, dir = DEFAULT_SAVED_IDL_DIR) {
  const filePath = savedSpecPath(slug, dir);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  return true;
}

export function listEnabledSavedIdlInjections(dir = DEFAULT_SAVED_IDL_DIR) {
  const specs = listSavedIdlSpecs(dir);
  const injections = [];
  for (const rec of specs) {
    if (rec.enabled !== true) continue;
    const synth = rec.lastSynthesis;
    if (!synth || typeof synth.code !== "string" || !synth.code.trim()) continue;
    const specHash =
      synth.specHash ||
      synth.provenance?.specHash ||
      sha256Hex(JSON.stringify({ mount: rec.mount, idl: rec.idl, transport: rec.transport }));
    const artifactKey = synth.artifactKey || synth.provenance?.artifactKey || `custom-idl-${rec.slug}`;
    const provenance = synth.provenance || {
      artifactKey,
      specHash,
      mount: rec.mount,
      transport: synth.transport || rec.transport || "pure-js",
      format: "webidl",
      sourceKind: "custom-idl",
      mode: "custom-idl",
      slug: rec.slug,
      materialized: true,
      provider: synth.provider || "mock",
      model: synth.model || "deterministic-mock-v1",
      generatedAt: synth.generatedAt || rec.updatedAt || Date.now(),
    };
    injections.push({
      artifactKey,
      spec: {
        mount: rec.mount,
        specHash,
        insertAt: null,
      },
      code: synth.code,
      provenance,
    });
  }
  return injections;
}

function escapeHtmlAttr(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function exportSpecHtmlSnippet(spec) {
  const mount = escapeHtmlAttr(spec?.mount || "");
  const transportVal = Array.isArray(spec?.transport)
    ? spec.transport.join(",")
    : String(spec?.transport || "auto");
  const transport = escapeHtmlAttr(transportVal);
  const safeIdl = String(spec?.idl || "").trim().replace(/<\/script/gi, "<\\/script");
  return `<script type="text/spec" data-mount="${mount}" data-transport="${transport}" data-format="webidl">\n${safeIdl}\n</script>`;
}

function collectTransportSchemas(names, router) {
  if (!router || !Array.isArray(names) || names.length === 0) return [];
  const out = [];
  for (const name of names) {
    const schema =
      typeof router.getTransportSchema === "function"
        ? router.getTransportSchema(name)
        : typeof router.listTransportSchemas === "function"
          ? router.listTransportSchemas().find((s) => s?.name === name)
          : null;
    if (schema) out.push(schema);
  }
  return out;
}

export function resolveCustomIdlTransports(spec, router) {
  const available = router ? router.listTransports() : [];
  const availableSet = new Set(available);
  const rawTransport = spec?.transport;

  const normalized = parseTransportInput(rawTransport, availableSet);
  if (normalized === "pure-js") {
    const out = {
      matchedTransports: [],
      mode: "pure-js",
      rationale: "Explicit pure-js binding",
    };
    Object.defineProperty(out, "transportSchemas", { value: [], enumerable: false, configurable: true });
    return out;
  }

  if (normalized === "auto") {
    const schemas = router ? router.listTransportSchemas() : [];
    const plan = planApiBindingMock(
      {
        path: spec?.mount || "",
        callerContext: `${spec?.idl || ""}\n${spec?.notes || ""}`,
        argShapes: [],
      },
      schemas,
    );
    if (plan.status === "matched" && Array.isArray(plan.matchedTransports) && plan.matchedTransports.length > 0) {
      return {
        matchedTransports: plan.matchedTransports,
        mode: "auto",
        rationale: plan.rationale || `Auto-matched transports: ${plan.matchedTransports.join(", ")}`,
        transportSchemas: collectTransportSchemas(plan.matchedTransports, router),
      };
    }
    return {
      matchedTransports: [],
      mode: "pure-js",
      rationale:
        plan.status === "pure-js" && plan.rationale
          ? plan.rationale
          : "No host hardware transport matched; using pure browser JavaScript binding.",
      transportSchemas: [],
    };
  }

  const matchedTransports = normalized
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  for (const name of matchedTransports) {
    if (!availableSet.has(name)) {
      throw new Error(`Unknown transport '${name}' (available: ${available.join(", ") || "none"})`);
    }
  }
  return {
    matchedTransports,
    mode: "explicit",
    rationale: `Explicitly bound to ${matchedTransports.join(", ")}`,
    transportSchemas: collectTransportSchemas(matchedTransports, router),
  };
}

function defaultValueExprForType(typeStr, enumsByName) {
  const clean = String(typeStr || "").trim();
  if (clean.endsWith("?")) return "null";
  if (/^sequence\s*</i.test(clean) || /^FrozenArray\s*</i.test(clean)) return "[]";
  if (/^boolean$/i.test(clean)) return "false";
  if (/^(?:double|unrestricted\s+double|float|unrestricted\s+float|long|unsigned\s+long|long\s+long|unsigned\s+long\s+long|short|unsigned\s+short|byte|octet|DOMHighResTimeStamp)$/i.test(clean)) {
    return "0";
  }
  if (enumsByName.has(clean)) {
    const vals = enumsByName.get(clean);
    return JSON.stringify(vals[0] ?? "");
  }
  if (/^(?:DOMString|USVString|ByteString)$/i.test(clean)) return '""';
  return "null";
}

function buildMountAssignmentLines(mountPath, valueExpr) {
  const parts = String(mountPath || "").split(".");
  const rootName = parts[0] === "window" ? "window" : "navigator";
  const segments = parts.slice(1);
  const lines = [];
  let parentVar = rootName;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const key = JSON.stringify(segments[i]);
    const nextVar = `__ns${i}`;
    lines.push(
      `  let ${nextVar} = ${parentVar}[${key}];`,
      `  if (!${nextVar} || typeof ${nextVar} !== "object") {`,
      `    ${nextVar} = {};`,
      `    Object.defineProperty(${parentVar}, ${key}, { value: ${nextVar}, configurable: true, enumerable: true, writable: true });`,
      `  }`,
    );
    parentVar = nextVar;
  }
  const leafKey = JSON.stringify(segments[segments.length - 1]);
  lines.push(
    `  Object.defineProperty(${parentVar}, ${leafKey}, { value: ${valueExpr}, configurable: true, enumerable: true, writable: true });`,
  );
  return lines;
}

function buildTransportHelpersBlock(resolvedTransports, hasEventTarget) {
  const lines = [];
  const hasThermal = resolvedTransports.includes("macos-thermal");
  const hasHaptics = resolvedTransports.includes("macos-haptics");
  const hasLight = resolvedTransports.includes("macos-ambient-light");
  const hasBle = resolvedTransports.includes("ble-gatt");
  const hasAccelerator = resolvedTransports.includes("os-accelerator");
  const hasPresence = resolvedTransports.includes("os-presence");
  const hasMdns = resolvedTransports.includes("os-mdns");
  const hasAppIntents = resolvedTransports.includes("os-app-intents");
  const hasDisplayGeometry = resolvedTransports.includes("os-display-geometry");
  const hasAudioState = resolvedTransports.includes("os-audio-state");
  const hasBiometrics = resolvedTransports.includes("os-biometrics-attest");
  const hasDesktopShell = resolvedTransports.includes("os-desktop-shell");
  const hasLocalAiVision = resolvedTransports.includes("os-local-ai-vision");
  const hasFileWorkspace = resolvedTransports.includes("os-file-workspace");
  const hasContinuity = resolvedTransports.includes("os-continuity-network");
  const hasSecurityDevices = resolvedTransports.includes("os-security-devices");
  const hasWinShellNpu = resolvedTransports.includes("win-shell-npu");
  const hasLinuxPortal = resolvedTransports.includes("linux-portal-pipewire");

  if (hasThermal) {
    lines.push(
      `  function __applyThermal(state, snap, dispatch) {`,
      `    if (!snap || typeof snap !== "object") return snap;`,
      `    const thermalState = String(snap.thermalState || "nominal");`,
      `    const thermalLevel = Number(snap.thermalLevel || 0);`,
      `    const lowPowerMode = Boolean(snap.lowPowerMode);`,
      `    const powerSource = String(snap.powerSource || "unknown");`,
      `    const batteryPercent = snap.batteryPercent ?? null;`,
      `    const charging = Boolean(snap.charging);`,
      `    const remaining = snap.remaining ?? null;`,
      `    const measuredAt = Number(snap.measuredAt || Date.now());`,
      `    const recommendation = thermalLevel === 0 ? "full-speed" : thermalLevel === 1 ? "reduce-effects" : thermalLevel === 2 ? "throttle-heavy" : "pause-background";`,
      `    Object.assign(state, { state: thermalState, thermalState, level: thermalLevel, thermalLevel, lowPowerMode, powerSource, batteryPercent, charging, remaining, recommendation, measuredAt });`,
      `    const out = { thermalState, thermalLevel, lowPowerMode, powerSource, batteryPercent, charging, remaining, recommendation, measuredAt };`,
      hasEventTarget ? `    dispatch("change", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasLight) {
    lines.push(
      `  function __applyLight(state, r, dispatch) {`,
      `    if (!r || typeof r !== "object") return r;`,
      `    const illuminance = Number(r.luxBucket ?? r.illuminance ?? 180);`,
      `    const level = String(r.level || "indoor");`,
      `    const brightnessStep = Number(r.brightnessStep ?? 0.6);`,
      `    const recommendedTheme = level === "dark" || level === "dim" ? "dark-high-contrast" : level === "bright" || level === "sunlight" ? "light-sunlight" : "light-standard";`,
      `    const measuredAt = Number(r.measuredAt || Date.now());`,
      `    const source = String(r.source || "host");`,
      `    Object.assign(state, { illuminance, level, brightnessStep, quantized: true, recommendedTheme, source, measuredAt });`,
      `    const out = { illuminance, level, brightnessStep, quantized: true, recommendedTheme, source, measuredAt };`,
      hasEventTarget ? `    dispatch("reading", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasHaptics) {
    lines.push(
      `  const __VALID_HAPTIC_PATTERNS = new Set(["generic", "alignment", "levelChange"]);`,
      `  async function __performHaptic(state, pattern = "alignment") {`,
      `    const clean = String(pattern || "alignment");`,
      `    if (!__VALID_HAPTIC_PATTERNS.has(clean)) {`,
      `      throw new TypeError("Unsupported haptic pattern: " + clean);`,
      `    }`,
      `    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
      `    const res = await window.__specRuntimeCall("macos-haptics", "perform", { pattern: clean, userActivation });`,
      `    const ts = Number(res?.ts || Date.now());`,
      `    state.lastTriggerAt = ts;`,
      `    return { ok: Boolean(res?.ok ?? true), pattern: clean, simulated: Boolean(res?.simulated), ts };`,
      `  }`,
    );
  }

  if (hasBle) {
    lines.push(
      `  function __parseHrMeasurement(input) {`,
      `    const u8 = input instanceof Uint8Array`,
      `      ? input`,
      `      : ArrayBuffer.isView(input)`,
      `        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)`,
      `        : input instanceof ArrayBuffer`,
      `          ? new Uint8Array(input)`,
      `          : new Uint8Array(input || []);`,
      `    if (u8.byteLength < 2) throw new TypeError("Heart Rate Measurement payload too short");`,
      `    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);`,
      `    const flags = view.getUint8(0);`,
      `    const isUint16 = (flags & 0x01) !== 0;`,
      `    const contactSupported = (flags & 0x04) !== 0;`,
      `    const contactDetected = (flags & 0x02) !== 0;`,
      `    const hasEnergy = (flags & 0x08) !== 0;`,
      `    const hasRr = (flags & 0x10) !== 0;`,
      `    let offset = 1;`,
      `    const bpm = isUint16 ? view.getUint16(offset, true) : view.getUint8(offset);`,
      `    offset += isUint16 ? 2 : 1;`,
      `    if (hasEnergy && offset + 2 <= view.byteLength) offset += 2;`,
      `    const rrIntervals = [];`,
      `    if (hasRr) {`,
      `      while (offset + 2 <= view.byteLength) {`,
      `        rrIntervals.push(Math.round((view.getUint16(offset, true) / 1024) * 10000) / 10);`,
      `        offset += 2;`,
      `      }`,
      `    }`,
      `    return { bpm, sensorContact: contactSupported ? contactDetected : null, rrIntervals, rawBytes: Array.from(u8), ts: Date.now() };`,
      `  }`,
    );
  }

  if (hasAccelerator) {
    lines.push(
      `  function __applyAccelerator(state, snap) {`,
      `    if (!snap || typeof snap !== "object") return snap;`,
      `    const tier = String(snap.tier || "medium");`,
      `    const recommendedModelGb = Number(snap.recommendedModelGb || 4);`,
      `    const backend = String(snap.backend || "cpu-only");`,
      `    const unifiedMemory = Boolean(snap.unifiedMemory);`,
      `    const platform = String(snap.platform || "unknown");`,
      `    const source = String(snap.source || "host");`,
      `    const measuredAt = Number(snap.measuredAt || Date.now());`,
      `    Object.assign(state, { tier, recommendedModelGb, backend, unifiedMemory, quantized: true, platform, source, measuredAt });`,
      `    return { tier, recommendedModelGb, backend, unifiedMemory, quantized: true, platform, source, measuredAt };`,
      `  }`,
    );
  }

  if (hasPresence) {
    lines.push(
      `  function __applyPresence(state, snap, dispatch) {`,
      `    if (!snap || typeof snap !== "object") return snap;`,
      `    const nextState = String(snap.state || "active");`,
      `    const idleBucket = String(snap.idleBucket || "active");`,
      `    const focusModeActive = Boolean(snap.focusModeActive);`,
      `    const screenLocked = Boolean(snap.screenLocked);`,
      `    const platform = String(snap.platform || "unknown");`,
      `    const source = String(snap.source || "host");`,
      `    const measuredAt = Number(snap.measuredAt || Date.now());`,
      `    Object.assign(state, { state: nextState, idleBucket, focusModeActive, screenLocked, quantized: true, platform, source, measuredAt });`,
      `    const out = { state: nextState, idleBucket, focusModeActive, screenLocked, quantized: true, platform, source, measuredAt };`,
      hasEventTarget ? `    dispatch("change", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasMdns) {
    lines.push(
      `  const __ALLOWED_MDNS_SERVICES = new Set(["_http._tcp", "_ipp._tcp", "_matter._tcp", "_airplay._tcp", "_raop._tcp", "_googlecast._tcp"]);`,
      `  function __assertMdnsService(raw) {`,
      `    const clean = raw === undefined ? "_http._tcp" : String(raw).trim().toLowerCase();`,
      `    if (!__ALLOWED_MDNS_SERVICES.has(clean)) throw new TypeError("Disallowed mDNS serviceType: " + clean);`,
      `    return clean;`,
      `  }`,
      `  function __applyMdns(state, res, dispatch) {`,
      `    if (!res || typeof res !== "object") return res;`,
      `    const devices = Array.isArray(res.devices) ? res.devices.map((d) => ({ ...d, capabilities: Array.isArray(d.capabilities) ? d.capabilities.slice() : [] })) : [];`,
      `    state.devices = devices;`,
      `    state.redactedIps = true;`,
      `    const out = { mode: res.mode || "simulator", serviceType: res.serviceType || "_http._tcp", devices: devices.slice(), redactedIps: true, ts: Number(res.ts || Date.now()) };`,
      hasEventTarget ? `    dispatch("discovered", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasAppIntents) {
    lines.push(
      `  const __ALLOWED_INTENT_BUILTINS = new Set(["calendar.readFreeBusyWindow", "clipboard.copyConcealed", "quicklook.describeFileType", "shortcut.previewRun"]);`,
      `  function __assertIntentAction(raw) {`,
      `    const clean = typeof raw === "string" ? raw.trim() : "";`,
      `    const isSafeShortcut = /^shortcut:[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/.test(clean);`,
      `    if (!clean || (!__ALLOWED_INTENT_BUILTINS.has(clean) && !isSafeShortcut)) throw new TypeError("ActionNotAllowed: " + clean);`,
      `    return clean;`,
      `  }`,
      `  async function __invokeIntent(state, actionId, params = {}) {`,
      `    const cleanId = __assertIntentAction(actionId);`,
      `    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
      `    const res = await window.__specRuntimeCall("os-app-intents", "invokeAction", { actionId: cleanId, params: params && typeof params === "object" ? params : {}, userActivation });`,
      `    state.lastActionAt = Number(res?.ts || Date.now());`,
      `    return res;`,
      `  }`,
    );
  }

  if (hasDisplayGeometry) {
    lines.push(
      `  function __applyDisplayTopology(state, topo, dispatch) {`,
      `    if (!topo || typeof topo !== "object") return topo;`,
      `    const screens = Array.isArray(topo.screens) ? topo.screens.map((s) => ({ ...s, bounds: s.bounds ? { ...s.bounds } : undefined })) : [];`,
      `    const screenCount = Number(topo.screenCount ?? screens.length);`,
      `    const isMultiMonitor = Boolean(topo.isMultiMonitor ?? screenCount > 1);`,
      `    const hdrCapable = Boolean(topo.hdrCapable);`,
      `    const maxExtendedDynamicRange = Number(topo.maxExtendedDynamicRange ?? 1);`,
      `    Object.assign(state, { screens, screenCount, isMultiMonitor, hdrCapable, maxExtendedDynamicRange });`,
      `    const out = { ...topo, screens: screens.slice(), screenCount, isMultiMonitor, hdrCapable, maxExtendedDynamicRange };`,
      hasEventTarget ? `    dispatch("change", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasAudioState) {
    lines.push(
      `  function __applyAudioState(state, st, dispatch) {`,
      `    if (!st || typeof st !== "object") return st;`,
      `    const outputRoute = String(st.outputRoute || "built-in-speaker");`,
      `    const inputDevice = String(st.inputDevice || "Built-in Microphone");`,
      `    const micMuted = Boolean(st.micMuted);`,
      `    const spatialAudioSupported = Boolean(st.spatialAudioSupported);`,
      `    const sampleRateHz = Number(st.sampleRateHz || 48000);`,
      `    Object.assign(state, { outputRoute, inputDevice, micMuted, spatialAudioSupported, sampleRateHz });`,
      `    const out = { ...st, outputRoute, inputDevice, micMuted, spatialAudioSupported, sampleRateHz };`,
      hasEventTarget ? `    dispatch("change", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasContinuity) {
    lines.push(
      `  function __applyNetworkPath(state, p, dispatch) {`,
      `    if (!p || typeof p !== "object") return p;`,
      `    const status = String(p.status || "satisfied");`,
      `    const interfaceClass = String(p.interfaceClass || "wifi");`,
      `    const isExpensive = Boolean(p.isExpensive);`,
      `    const isConstrained = Boolean(p.isConstrained);`,
      `    Object.assign(state, { status, interfaceClass, isExpensive, isConstrained });`,
      `    const out = { status, interfaceClass, isExpensive, isConstrained, supportsDns: Boolean(p.supportsDns ?? true) };`,
      hasEventTarget ? `    dispatch("pathchange", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  return lines.filter(Boolean);
}

const BUILTIN_TRANSPORT_NAMES = new Set([
  "macos-thermal",
  "macos-haptics",
  "macos-ambient-light",
  "ble-gatt",
  "os-accelerator",
  "os-presence",
  "os-mdns",
  "os-app-intents",
  "os-display-geometry",
  "os-audio-state",
  "os-biometrics-attest",
  "os-desktop-shell",
  "os-local-ai-vision",
  "os-file-workspace",
  "os-continuity-network",
  "os-security-devices",
  "win-shell-npu",
  "linux-portal-pipewire",
]);

function extractSchemaCallMethods(schema) {
  const methods = [];
  if (Array.isArray(schema?.methods)) {
    for (const m of schema.methods) {
      if (typeof m === "string" && m.trim() && !methods.includes(m.trim())) {
        methods.push(m.trim());
      }
    }
  }
  const text = String(schema?.schemaText || "");
  for (const match of text.matchAll(/call\s*\(\s*["'][^"']+["']\s*,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']/g)) {
    if (!methods.includes(match[1])) methods.push(match[1]);
  }
  return methods;
}

function extractSchemaSubscribeMethods(schema) {
  const methods = [];
  const text = String(schema?.schemaText || "");
  for (const match of text.matchAll(/subscribe\s*\(\s*["'][^"']+["']\s*,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']/g)) {
    if (!methods.includes(match[1])) methods.push(match[1]);
  }
  return methods;
}

function buildMethodBodyLines(
  method,
  { resolvedTransports, hasEventTarget, stateRef, unsubRef, cancelRef, dispatchExpr, attributes, transportSchemas = [] },
) {
  const name = method.name;
  const hasThermal = resolvedTransports.includes("macos-thermal");
  const hasHaptics = resolvedTransports.includes("macos-haptics");
  const hasLight = resolvedTransports.includes("macos-ambient-light");
  const hasBle = resolvedTransports.includes("ble-gatt");
  const hasAccelerator = resolvedTransports.includes("os-accelerator");
  const hasPresence = resolvedTransports.includes("os-presence");
  const hasMdns = resolvedTransports.includes("os-mdns");
  const hasAppIntents = resolvedTransports.includes("os-app-intents");
  const hasDisplayGeometry = resolvedTransports.includes("os-display-geometry");
  const hasAudioState = resolvedTransports.includes("os-audio-state");
  const hasBiometrics = resolvedTransports.includes("os-biometrics-attest");
  const hasDesktopShell = resolvedTransports.includes("os-desktop-shell");
  const hasLocalAiVision = resolvedTransports.includes("os-local-ai-vision");
  const hasFileWorkspace = resolvedTransports.includes("os-file-workspace");
  const hasContinuity = resolvedTransports.includes("os-continuity-network");
  const hasSecurityDevices = resolvedTransports.includes("os-security-devices");
  const hasWinShellNpu = resolvedTransports.includes("win-shell-npu");
  const hasLinuxPortal = resolvedTransports.includes("linux-portal-pipewire");
  const isPureJs = resolvedTransports.length === 0;

  // Cleanup / stop / disconnect / unobserve
  if (/^(?:stop|disconnect|unobserve|cancel|close)$/i.test(name)) {
    const lines = [
      `      ${cancelRef} = true;`,
      `      if (${unsubRef}) {`,
      `        try { ${unsubRef}(); } catch {}`,
      `        ${unsubRef} = null;`,
      `      }`,
      `      if ("watching" in ${stateRef}) ${stateRef}.watching = false;`,
      `      if ("active" in ${stateRef}) ${stateRef}.active = false;`,
    ];
    if (isPureJs && "status" in Object.fromEntries(attributes.map((a) => [a.name, true]))) {
      lines.push(`      ${stateRef}.status = "idle";`, `      ${stateRef}.__startedAt = null;`);
    }
    return lines;
  }

  // BLE-specific methods
  if (hasBle) {
    if (/^(?:parse|decode)/i.test(name)) {
      return [`      return __parseHrMeasurement(args[0]);`];
    }
    if (/^(?:list|scan)/i.test(name)) {
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      const mode = opts.mode === "native" ? "native" : "simulator";`,
        `      const res = await window.__specRuntimeCall("ble-gatt", "listDevices", { mode });`,
        `      return Array.isArray(res?.devices) ? res.devices : [];`,
      ];
    }
    if (/^(?:start|watch|observe|subscribe|connect)$/i.test(name)) {
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      const mode = opts.mode === "native" ? "native" : "simulator";`,
        `      ${stateRef}.active = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("ble-gatt", "subscribeCharacteristic", { serviceUuid: "180D", charUuid: "2A37", mode }, (pkt) => {`,
        `        if (!pkt || typeof pkt !== "object") return;`,
        `        if (pkt.event === "error") {`,
        hasEventTarget ? `          ${dispatchExpr}("error", { message: pkt.message || "BLE error" });` : ``,
        `          return;`,
        `        }`,
        `        if (pkt.event === "reading" && Array.isArray(pkt.bytes)) {`,
        `          const parsed = __parseHrMeasurement(new Uint8Array(pkt.bytes));`,
        `          ${stateRef}.bpm = parsed.bpm;`,
        `          ${stateRef}.sensorContact = parsed.sensorContact;`,
        `          ${stateRef}.rrIntervals = parsed.rrIntervals;`,
        `          ${stateRef}.deviceName = pkt.deviceName || mode;`,
        hasEventTarget
          ? `          ${dispatchExpr}("reading", { ...parsed, deviceName: ${stateRef}.deviceName, ts: pkt.ts || Date.now() });`
          : ``,
        `        }`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.active = false;`,
        `        }, { once: true });`,
        `      }`,
      ].filter(Boolean);
    }
  }

  // Haptics-specific methods
  if (hasHaptics) {
    if (/^(?:play|sequence|pattern)/i.test(name)) {
      return [
        `      const patterns = Array.isArray(args[0]) ? args[0] : [];`,
        `      if (!Array.isArray(args[0])) throw new TypeError("patterns must be an array");`,
        `      const opts = typeof args[1] === "number" ? (args[2] && typeof args[2] === "object" ? { ...args[2], intervalMs: args[1] } : { intervalMs: args[1] }) : (args[1] && typeof args[1] === "object" ? args[1] : {});`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      ${cancelRef} = false;`,
        `      const onAbort = () => { ${cancelRef} = true; };`,
        `      opts.signal?.addEventListener("abort", onAbort, { once: true });`,
        `      const waitMs = Math.max(55, Number(opts.intervalMs) || 80);`,
        `      const results = [];`,
        `      try {`,
        `        for (let i = 0; i < patterns.length; i += 1) {`,
        `          if (${cancelRef} || opts.signal?.aborted) break;`,
        `          results.push(await __performHaptic(${stateRef}, patterns[i]));`,
        `          if (i + 1 < patterns.length && !${cancelRef} && !opts.signal?.aborted) {`,
        `            await new Promise((r) => setTimeout(r, waitMs));`,
        `          }`,
        `        }`,
        `        return results;`,
        `      } finally {`,
        `        opts.signal?.removeEventListener("abort", onAbort);`,
        `      }`,
      ];
    }
    if (/^(?:trigger|pulse|tap|buzz|vibrate|perform|detent|click)/i.test(name)) {
      return [`      return __performHaptic(${stateRef}, args[0] ?? "alignment");`];
    }
  }

  // Multi-transport thermal + ambient-light read
  if (hasThermal && hasLight && /^(?:read|check|get|status|snapshot|measure|sample|inspect)/i.test(name)) {
    return [
      `      const [tSnap, lSnap] = await Promise.all([`,
      `        window.__specRuntimeCall("macos-thermal", "readSnapshot", {}),`,
      `        window.__specRuntimeCall("macos-ambient-light", "readQuantized", {}),`,
      `      ]);`,
      `      const thermal = __applyThermal(${stateRef}, tSnap, ${dispatchExpr});`,
      `      const ambientLight = __applyLight(${stateRef}, lSnap, ${dispatchExpr});`,
      `      return { ...thermal, ...ambientLight, thermal, ambientLight, measuredAt: Date.now() };`,
    ];
  }

  // Thermal read / watch
  if (hasThermal) {
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      const intervalMs = Math.max(1000, Number(opts.intervalMs ?? opts.sampleInterval) || 2000);`,
        `      ${stateRef}.watching = true;`,
        `      ${stateRef}.active = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("macos-thermal", "watch", { intervalMs }, (snap) => {`,
        `        __applyThermal(${stateRef}, snap, ${dispatchExpr});`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.watching = false;`,
        `          ${stateRef}.active = false;`,
        `        }, { once: true });`,
        `      }`,
      ];
    }
    if (/^(?:read|check|get|status|snapshot|measure|sample|inspect)/i.test(name)) {
      return [
        `      const snap = await window.__specRuntimeCall("macos-thermal", "readSnapshot", {});`,
        `      return __applyThermal(${stateRef}, snap, ${dispatchExpr});`,
      ];
    }
  }

  // Ambient light read / start
  if (hasLight) {
    if (/^(?:start|watch|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      const intervalMs = Math.max(1000, Number(opts.intervalMs) || 2000);`,
        `      ${stateRef}.active = true;`,
        `      ${stateRef}.watching = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("macos-ambient-light", "watch", { intervalMs }, (r) => {`,
        `        __applyLight(${stateRef}, r, ${dispatchExpr});`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.active = false;`,
        `          ${stateRef}.watching = false;`,
        `        }, { once: true });`,
        `      }`,
      ];
    }
    if (/^(?:read|check|get|status|snapshot|measure|sample|inspect)/i.test(name)) {
      return [
        `      const snap = await window.__specRuntimeCall("macos-ambient-light", "readQuantized", {});`,
        `      return __applyLight(${stateRef}, snap, ${dispatchExpr});`,
      ];
    }
  }

  // OS Accelerator budget probe
  if (hasAccelerator) {
    if (/^(?:read|check|get|status|snapshot|budget|probe|inspect)/i.test(name)) {
      return [
        `      const snap = await window.__specRuntimeCall("os-accelerator", "readBudget", {});`,
        `      return __applyAccelerator(${stateRef}, snap);`,
      ];
    }
  }

  // OS Presence read / watch
  if (hasPresence) {
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      const intervalMs = Math.max(1000, Number(opts.intervalMs) || 2000);`,
        `      ${stateRef}.watching = true;`,
        `      ${stateRef}.active = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("os-presence", "watch", { intervalMs }, (snap) => {`,
        `        __applyPresence(${stateRef}, snap, ${dispatchExpr});`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.watching = false;`,
        `          ${stateRef}.active = false;`,
        `        }, { once: true });`,
        `      }`,
      ];
    }
    if (/^(?:read|check|get|status|snapshot|inspect)/i.test(name)) {
      return [
        `      const snap = await window.__specRuntimeCall("os-presence", "readState", {});`,
        `      return __applyPresence(${stateRef}, snap, ${dispatchExpr});`,
      ];
    }
  }

  // OS mDNS scoped local service discovery
  if (hasMdns) {
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      const serviceType = __assertMdnsService(opts.serviceType ?? (typeof args[0] === "string" ? args[0] : undefined));`,
        `      const mode = opts.mode === "native" ? "native" : "simulator";`,
        `      const intervalMs = Math.max(250, Number(opts.intervalMs) || 3000);`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      ${stateRef}.watching = true;`,
        `      ${stateRef}.active = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("os-mdns", "watchServices", { serviceType, mode, intervalMs }, (evt) => {`,
        `        __applyMdns(${stateRef}, evt, ${dispatchExpr});`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.watching = false;`,
        `          ${stateRef}.active = false;`,
        `        }, { once: true });`,
        `      }`,
      ];
    }
    if (/^(?:list|browse|discover|scan|read|get|check|status)/i.test(name)) {
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      const serviceType = __assertMdnsService(opts.serviceType ?? (typeof args[0] === "string" ? args[0] : undefined));`,
        `      const mode = opts.mode === "native" ? "native" : "simulator";`,
        `      const res = await window.__specRuntimeCall("os-mdns", "listServices", { serviceType, mode });`,
        `      return __applyMdns(${stateRef}, res, ${dispatchExpr});`,
      ];
    }
  }

  // OS App Intents & Shortcuts
  if (hasAppIntents) {
    if (/^(?:list|get|discover|enumerate|read|check|status)/i.test(name)) {
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      const mode = opts.mode === "simulator" ? "simulator" : "native";`,
        `      const res = await window.__specRuntimeCall("os-app-intents", "listActions", { mode });`,
        `      if (Array.isArray(res?.actions)) ${stateRef}.actions = res.actions.slice();`,
        `      return res;`,
      ];
    }
    if (/^(?:invoke|run|execute|trigger|call|copy|preview|describe)/i.test(name)) {
      return [
        `      const actionId = typeof args[0] === "string" ? args[0] : (args[0]?.actionId ?? "calendar.readFreeBusyWindow");`,
        `      const params = typeof args[0] === "string" ? (args[1] && typeof args[1] === "object" ? args[1] : {}) : (args[0]?.params ?? args[0] ?? {});`,
        `      return __invokeIntent(${stateRef}, actionId, params);`,
      ];
    }
  }

  // OS Display Geometry
  if (hasDisplayGeometry) {
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      ${stateRef}.watching = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("os-display-geometry", "change", {}, (topo) => {`,
        `        __applyDisplayTopology(${stateRef}, topo, ${dispatchExpr});`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.watching = false;`,
        `        }, { once: true });`,
        `      }`,
      ];
    }
    if (/^(?:read|get|list|check|status|snapshot)/i.test(name)) {
      return [
        `      const topo = await window.__specRuntimeCall("os-display-geometry", "readDisplays", {});`,
        `      return __applyDisplayTopology(${stateRef}, topo, ${dispatchExpr});`,
      ];
    }
  }

  // OS Audio State
  if (hasAudioState) {
    if (/^(?:sync|set|mute|unmute)/i.test(name)) {
      return [
        `      const muted = typeof args[0] === "boolean" ? args[0] : Boolean(args[0]?.muted);`,
        `      const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
        `      const res = await window.__specRuntimeCall("os-audio-state", "syncMicMute", { muted, userActivation });`,
        `      return __applyAudioState(${stateRef}, res, ${dispatchExpr});`,
      ];
    }
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      ${stateRef}.watching = true;`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("os-audio-state", opts.headpose ? "headpose" : "change", {}, (evt) => {`,
        `        if (opts.headpose) {`,
        hasEventTarget ? `          ${dispatchExpr}("headpose", evt);` : ``,
        `        } else {`,
        `          __applyAudioState(${stateRef}, evt, ${dispatchExpr});`,
        `        }`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `          ${stateRef}.watching = false;`,
        `        }, { once: true });`,
        `      }`,
      ].filter(Boolean);
    }
    if (/^(?:read|get|check|status|snapshot)/i.test(name)) {
      return [
        `      const st = await window.__specRuntimeCall("os-audio-state", "readAudioState", {});`,
        `      return __applyAudioState(${stateRef}, st, ${dispatchExpr});`,
      ];
    }
  }

  // OS Biometrics Attestation
  if (hasBiometrics) {
    if (/^(?:get|read|check|status|capabilit)/i.test(name)) {
      return [
        `      const caps = await window.__specRuntimeCall("os-biometrics-attest", "getCapabilities", {});`,
        `      if (caps && typeof caps === "object") {`,
        `        ${stateRef}.algorithm = String(caps.algorithm || "ES256");`,
        `        ${stateRef}.hardwareBackedAvailable = Boolean(caps.hardwareBackedAvailable);`,
        `      }`,
        `      return caps;`,
      ];
    }
    if (/^(?:verify|sign|attest)/i.test(name)) {
      return [
        `      const challenge = typeof args[0] === "string" ? args[0] : (args[0]?.challenge ?? "");`,
        `      if (typeof challenge !== "string" || !challenge.trim()) throw new TypeError("challenge must be a non-empty string");`,
        `      const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
        `      const res = await window.__specRuntimeCall("os-biometrics-attest", "verifyAndSign", { challenge: challenge.trim(), origin: args[1]?.origin ?? args[0]?.origin, userActivation });`,
        `      ${stateRef}.lastVerifiedAt = Number(res?.verifiedAt || Date.now());`,
        `      return res;`,
      ];
    }
  }

  // OS Desktop Shell
  if (hasDesktopShell) {
    if (/^(?:setDock|dock)/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { progress: args[0], badge: args[1] };`,
        `      const res = await window.__specRuntimeCall("os-desktop-shell", "setDockProgress", payload);`,
        `      ${stateRef}.dockProgress = res?.dockProgress ?? null;`,
        `      ${stateRef}.badgeLabel = res?.badgeLabel ?? null;`,
        `      return res;`,
      ];
    }
    if (/^unregister/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { id: args[0] };`,
        `      return window.__specRuntimeCall("os-desktop-shell", "unregisterGlobalHotkey", payload);`,
      ];
    }
    if (/^register/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { accelerator: args[0], id: args[1] };`,
        `      return window.__specRuntimeCall("os-desktop-shell", "registerGlobalHotkey", payload);`,
      ];
    }
    if (/^(?:post|notify|send)/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { title: String(args[0] || ""), body: String(args[1] || "") };`,
        `      return window.__specRuntimeCall("os-desktop-shell", "postNativeNotification", payload);`,
      ];
    }
    if (/^(?:get|read|status|check)/i.test(name)) {
      return [
        `      const st = await window.__specRuntimeCall("os-desktop-shell", "getShellState", {});`,
        `      if (st && typeof st === "object") {`,
        `        ${stateRef}.dockProgress = st.dockProgress ?? null;`,
        `        ${stateRef}.badgeLabel = st.badgeLabel ?? null;`,
        `      }`,
        `      return st;`,
      ];
    }
  }

  // OS Local AI & Vision
  if (hasLocalAiVision) {
    if (/^analyze/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { text: args[0] ?? "" };`,
        `      return window.__specRuntimeCall("os-local-ai-vision", "analyzeText", payload);`,
      ];
    }
    if (/^ocr/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { sampleId: args[0] || "receipt" };`,
        `      return window.__specRuntimeCall("os-local-ai-vision", "ocrSample", payload);`,
      ];
    }
    if (/^translate/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { text: args[0] ?? "", targetLocale: args[1] || "es" };`,
        `      return window.__specRuntimeCall("os-local-ai-vision", "translatePreview", payload);`,
      ];
    }
    if (/^(?:get|read|check|status)/i.test(name)) {
      return [
        `      const caps = await window.__specRuntimeCall("os-local-ai-vision", "getCapabilities", {});`,
        `      if (caps && typeof caps === "object") {`,
        `        ${stateRef}.backend = String(caps.backend || "apple-natural-language");`,
        `        ${stateRef}.maxInputBytes = Number(caps.maxInputBytes || 8192);`,
        `      }`,
        `      return caps;`,
      ];
    }
  }

  // OS File Workspace
  if (hasFileWorkspace) {
    if (/^write/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: args[0], content: args[1] ?? "", tags: args[2] };`,
        `      return window.__specRuntimeCall("os-file-workspace", "writeSampleFile", payload);`,
      ];
    }
    if (/^(?:setFinder|tag)/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: args[0], tags: args[1] };`,
        `      return window.__specRuntimeCall("os-file-workspace", "setFinderTags", payload);`,
      ];
    }
    if (/^(?:describe|quickLook)/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: args[0] };`,
        `      return window.__specRuntimeCall("os-file-workspace", "describeQuickLook", payload);`,
      ];
    }
    if (/^(?:moveToTrash|trash|delete)/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { path: args[0] };`,
        `      return window.__specRuntimeCall("os-file-workspace", "moveToTrash", payload);`,
      ];
    }
    if (/^restore/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { trashId: args[0] };`,
        `      return window.__specRuntimeCall("os-file-workspace", "restoreFromTrash", payload);`,
      ];
    }
    if (/^(?:list|get|read|check|status)/i.test(name)) {
      return [
        `      const res = await window.__specRuntimeCall("os-file-workspace", "listWorkspace", {});`,
        `      if (Array.isArray(res?.files)) ${stateRef}.files = res.files.slice();`,
        `      return res;`,
      ];
    }
  }

  // OS Continuity & Network Path
  if (hasContinuity) {
    if (/^(?:createHandoff|handoff)/i.test(name)) {
      return [
        `      const payload = typeof args[0] === "object" && args[0] !== null ? args[0] : { activityType: args[0], title: args[1], webpageUrl: args[2] };`,
        `      return window.__specRuntimeCall("os-continuity-network", "createHandoffActivity", payload);`,
      ];
    }
    if (/^(?:copyConcealed|copy)/i.test(name)) {
      return [
        `      const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
        `      const payload = typeof args[0] === "object" && args[0] !== null ? { ...args[0], userActivation } : { text: args[0], ttlMs: args[1]?.ttlMs, userActivation };`,
        `      return window.__specRuntimeCall("os-continuity-network", "copyConcealedClipboard", payload);`,
      ];
    }
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("os-continuity-network", "pathChange", { intervalMs: Math.max(1000, Number(opts.intervalMs) || 2000) }, (p) => {`,
        `        __applyNetworkPath(${stateRef}, p, ${dispatchExpr});`,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `        }, { once: true });`,
        `      }`,
      ];
    }
    if (/^(?:read|get|check|status)/i.test(name)) {
      return [
        `      const res = await window.__specRuntimeCall("os-continuity-network", "readNetworkPath", args[0] && typeof args[0] === "object" ? args[0] : {});`,
        `      return __applyNetworkPath(${stateRef}, res, ${dispatchExpr});`,
      ];
    }
  }

  // OS Security Devices
  if (hasSecurityDevices) {
    if (/^(?:list|get|discover|enumerate|read|check|status)/i.test(name)) {
      return [
        `      const res = await window.__specRuntimeCall("os-security-devices", "listSecurityDevices", {});`,
        `      if (Array.isArray(res)) ${stateRef}.devices = res.slice();`,
        `      return res;`,
      ];
    }
    if (/^(?:request|invoke|perform|run)/i.test(name)) {
      return [
        `      const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
        `      const payload = typeof args[0] === "object" && args[0] !== null ? { ...args[0], userActivation } : { deviceId: args[0], operation: args[1], challenge: args[2]?.challenge, userActivation };`,
        `      return window.__specRuntimeCall("os-security-devices", "requestSafeOperation", payload);`,
      ];
    }
  }

  // Windows Specialist: win-shell-npu
  if (hasWinShellNpu) {
    if (/^(?:setTaskbar|taskbar)/i.test(name)) {
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      return window.__specRuntimeCall("win-shell-npu", "setTaskbarOverlay", { progressState: opts.progressState ?? "normal", progressValue: opts.progressValue ?? null, badge: opts.badge ?? "" });`,
      ];
    }
    if (/^(?:setJumpList|jumpList)/i.test(name)) {
      return [
        `      const tasks = Array.isArray(args[0]) ? args[0] : (Array.isArray(args[0]?.tasks) ? args[0].tasks : null);`,
        `      if (!tasks) throw new TypeError("tasks must be an array");`,
        `      return window.__specRuntimeCall("win-shell-npu", "setJumpList", { tasks });`,
      ];
    }
    if (/^(?:listAppActions|listActions)/i.test(name)) {
      return [`      return window.__specRuntimeCall("win-shell-npu", "listAppActions", {});`];
    }
    if (/^(?:invokeAppAction|invoke)/i.test(name)) {
      return [
        `      const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
        `      const payload = typeof args[0] === "object" && args[0] !== null ? { ...args[0], userActivation } : { actionId: args[0], params: args[1] && typeof args[1] === "object" ? args[1] : {}, userActivation };`,
        `      return window.__specRuntimeCall("win-shell-npu", "invokeAppAction", payload);`,
      ];
    }
    if (/^(?:readNpu|npu)/i.test(name)) {
      return [
        `      const res = await window.__specRuntimeCall("win-shell-npu", "readNpuBudget", {});`,
        `      if (res && typeof res === "object") { ${stateRef}.npuTier = String(res.npuTier || "copilot-plus-40tops"); ${stateRef}.simulated = Boolean(res.simulated); }`,
        `      return res;`,
      ];
    }
    if (/^(?:writeRecall|recall|copy)/i.test(name)) {
      return [
        `      const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
        `      const payload = typeof args[0] === "object" && args[0] !== null ? { ...args[0], userActivation } : { text: args[0], userActivation };`,
        `      return window.__specRuntimeCall("win-shell-npu", "writeRecallExcludedClipboard", payload);`,
      ];
    }
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("win-shell-npu", "action", {}, (evt) => {`,
        hasEventTarget ? `        ${dispatchExpr}("action", evt);` : ``,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `        }, { once: true });`,
        `      }`,
      ].filter(Boolean);
    }
    if (/^(?:get|read|check|status)/i.test(name)) {
      return [
        `      const caps = await window.__specRuntimeCall("win-shell-npu", "getCapabilities", {});`,
        `      if (caps && typeof caps === "object") { ${stateRef}.nativePlatform = String(caps.nativePlatform || "win32"); ${stateRef}.simulated = Boolean(caps.simulated); }`,
        `      return caps;`,
      ];
    }
  }

  // Linux Specialist: linux-portal-pipewire
  if (hasLinuxPortal) {
    if (/^(?:listPipeWire|listNodes|pipeWire)/i.test(name)) {
      return [
        `      const res = await window.__specRuntimeCall("linux-portal-pipewire", "listPipeWireNodes", {});`,
        `      if (Array.isArray(res?.nodes)) ${stateRef}.nodes = res.nodes.slice();`,
        `      return res;`,
      ];
    }
    if (/^(?:readWayland|wayland)/i.test(name)) {
      return [`      return window.__specRuntimeCall("linux-portal-pipewire", "readWaylandSession", {});`];
    }
    if (/^(?:publishMpris|mpris)/i.test(name)) {
      return [
        `      const payload = args[0] && typeof args[0] === "object" ? args[0] : { title: String(args[0] ?? ""), artist: String(args[1] ?? ""), playbackStatus: String(args[2] ?? "") };`,
        `      return window.__specRuntimeCall("linux-portal-pipewire", "publishMprisMetadata", payload);`,
      ];
    }
    if (/^(?:watch|start|observe|subscribe)/i.test(name)) {
      return [
        `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      ${unsubRef} = window.__specRuntimeSubscribe("linux-portal-pipewire", "graphChange", {}, (evt) => {`,
        `        if (Array.isArray(evt?.nodes)) ${stateRef}.nodes = evt.nodes.slice();`,
        hasEventTarget ? `        ${dispatchExpr}("graphchange", evt);` : ``,
        `      });`,
        `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
        `        opts.signal.addEventListener("abort", () => {`,
        `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `        }, { once: true });`,
        `      }`,
      ].filter(Boolean);
    }
    if (/^(?:get|read|check|status)/i.test(name)) {
      return [
        `      const caps = await window.__specRuntimeCall("linux-portal-pipewire", "getPortalCapabilities", {});`,
        `      if (caps && typeof caps === "object") { ${stateRef}.nativePlatform = String(caps.nativePlatform || "linux"); ${stateRef}.simulated = Boolean(caps.simulated); }`,
        `      return caps;`,
      ];
    }
  }

  // Pure-JS stateful timer / session patterns
  if (isPureJs) {
    if (/^(?:start|begin|run)$/i.test(name)) {
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      if (typeof opts.durationMs === "number" && Number.isFinite(opts.durationMs) && opts.durationMs > 0) {`,
        `        ${stateRef}.durationMs = Math.floor(opts.durationMs);`,
        `      }`,
        `      if (typeof opts.label === "string" && opts.label.trim()) {`,
        `        ${stateRef}.label = opts.label.trim();`,
        `      }`,
        `      if (${stateRef}.status !== "paused") {`,
        `        ${stateRef}.__accumulatedMs = 0;`,
        `      }`,
        `      ${stateRef}.status = "running";`,
        `      ${stateRef}.__startedAt = Date.now();`,
        `      const snap = __snapshotPureState(${stateRef});`,
        hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
        `      return snap;`,
      ].filter(Boolean);
    }
    if (/^(?:pause|suspend)$/i.test(name)) {
      return [
        `      if (${stateRef}.status === "running" && ${stateRef}.__startedAt !== null) {`,
        `        ${stateRef}.__accumulatedMs += Math.max(0, Date.now() - ${stateRef}.__startedAt);`,
        `        ${stateRef}.__startedAt = null;`,
        `        ${stateRef}.status = "paused";`,
        `      }`,
        `      const snap = __snapshotPureState(${stateRef});`,
        hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
        `      return snap;`,
      ].filter(Boolean);
    }
    if (/^(?:resume)$/i.test(name)) {
      return [
        `      if (${stateRef}.status === "paused") {`,
        `        ${stateRef}.status = "running";`,
        `        ${stateRef}.__startedAt = Date.now();`,
        `      }`,
        `      const snap = __snapshotPureState(${stateRef});`,
        hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
        `      return snap;`,
      ].filter(Boolean);
    }
    if (/^(?:reset|clear)$/i.test(name)) {
      return [
        `      ${stateRef}.__accumulatedMs = 0;`,
        `      ${stateRef}.__startedAt = null;`,
        `      ${stateRef}.status = "idle";`,
        `      const snap = __snapshotPureState(${stateRef});`,
        hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
        `      return snap;`,
      ].filter(Boolean);
    }
    if (/^(?:getState|getStatus|status|read|snapshot|check|inspect)$/i.test(name)) {
      return [`      return __snapshotPureState(${stateRef});`];
    }
  }

  // Dynamic runtime host-* transports (or any custom registered transport outside built-ins)
  const customHostTransports = resolvedTransports.filter((t) => !BUILTIN_TRANSPORT_NAMES.has(t));
  if (customHostTransports.length > 0) {
    const primaryCustom = customHostTransports[0];
    const schema = (Array.isArray(transportSchemas) ? transportSchemas : []).find((s) => s?.name === primaryCustom) || null;
    const schemaCallMethods = extractSchemaCallMethods(schema);
    const schemaSubMethods = extractSchemaSubscribeMethods(schema);
    const isWatchMethod =
      /^(?:watch|observe|subscribe|stream)/i.test(name) &&
      (hasEventTarget || schemaSubMethods.length > 0);

    if (isWatchMethod) {
      const subMethod = schemaSubMethods[0] || "watch";
      return [
        `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
        `      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
        `      const { signal, ...rpcParams } = opts;`,
        `      if ("watching" in ${stateRef}) ${stateRef}.watching = true;`,
        `      if ("active" in ${stateRef}) ${stateRef}.active = true;`,
        `      const unsub = window.__specRuntimeSubscribe(${JSON.stringify(primaryCustom)}, ${JSON.stringify(subMethod)}, rpcParams, (evt) => {`,
        `        if (evt && typeof evt === "object") {`,
        `          for (const k of Object.keys(${stateRef})) {`,
        `            if (!k.startsWith("__") && Object.prototype.hasOwnProperty.call(evt, k)) ${stateRef}[k] = evt[k];`,
        `          }`,
        `        }`,
        hasEventTarget ? `        ${dispatchExpr}("change", evt);` : ``,
        `      });`,
        `      ${unsubRef} = () => { try { unsub(); } catch {} if ("watching" in ${stateRef}) ${stateRef}.watching = false; if ("active" in ${stateRef}) ${stateRef}.active = false; };`,
        `      if (signal) signal.addEventListener("abort", () => { if (${unsubRef}) { ${unsubRef}(); ${unsubRef} = null; } }, { once: true });`,
        `      return undefined;`,
      ].filter(Boolean);
    }

    let targetRpcMethod = name;
    if (schemaCallMethods.includes(name)) {
      targetRpcMethod = name;
    } else if (/dns/i.test(primaryCustom) && schemaCallMethods.includes("lookup") && /^(?:lookup|resolve|query)/i.test(name)) {
      targetRpcMethod = "lookup";
    } else if (schemaCallMethods.length === 1 && /^(?:read|get|check|status|snapshot|query|lookup|invoke)/i.test(name)) {
      targetRpcMethod = schemaCallMethods[0];
    }

    const isDnsTransport = primaryCustom === "host-dns-lookup" || /dns/i.test(primaryCustom);
    const payloadLines = isDnsTransport
      ? [
          `      const rawPayload = typeof args[0] === "string"`,
          `        ? { hostname: args[0], ...(typeof args[1] === "string" ? { recordType: args[1] } : (args[1] && typeof args[1] === "object" ? args[1] : {})) }`,
          `        : (args[0] && typeof args[0] === "object" && !Array.isArray(args[0]) ? { ...args[0] } : (args.length ? { args } : {}));`,
        ]
      : [
          `      const rawPayload = args.length === 0`,
          `        ? {}`,
          `        : (args.length === 1 && args[0] && typeof args[0] === "object" && !Array.isArray(args[0])`,
          `            ? { ...args[0] }`,
          `            : (typeof args[0] === "string" && args.length <= 2 && (!args[1] || typeof args[1] === "object")`,
          `                ? { value: args[0], ...(args[1] && typeof args[1] === "object" ? args[1] : {}) }`,
          `                : { args }));`,
        ];

    if (method.returnsPromise) {
      return [
        ...payloadLines,
        `      if (rawPayload?.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
        `      const { signal, ...rpcParams } = rawPayload || {};`,
        `      void signal;`,
        `      const res = await window.__specRuntimeCall(${JSON.stringify(primaryCustom)}, ${JSON.stringify(targetRpcMethod)}, rpcParams);`,
        `      if (res && typeof res === "object") {`,
        `        for (const k of Object.keys(${stateRef})) {`,
        `          if (!k.startsWith("__") && Object.prototype.hasOwnProperty.call(res, k)) ${stateRef}[k] = res[k];`,
        `        }`,
        `      }`,
        hasEventTarget ? `      ${dispatchExpr}("change", res);` : ``,
        `      return res;`,
      ].filter(Boolean);
    }

    return [
      ...payloadLines,
      `      if (rawPayload?.signal?.aborted) throw new DOMException("Aborted", "AbortError");`,
      `      const { signal, ...rpcParams } = rawPayload || {};`,
      `      void signal;`,
      `      return window.__specRuntimeCall(${JSON.stringify(primaryCustom)}, ${JSON.stringify(targetRpcMethod)}, rpcParams);`,
    ];
  }

  // Generic safe fallback returning a snapshot of current state without unauthorized transport calls.
  return [
    `      const out = {};`,
    `      for (const k of Object.keys(${stateRef})) {`,
    `        if (!k.startsWith("__")) out[k] = ${stateRef}[k];`,
    `      }`,
    `      return { ok: true, method: ${JSON.stringify(name)}, ...out };`,
  ];
}

function buildInitialStateEntries(contract, resolvedTransports) {
  const enumsByName = new Map((contract.enums || []).map((e) => [e.name, e.values || []]));
  const hasThermal = resolvedTransports.includes("macos-thermal");
  const hasHaptics = resolvedTransports.includes("macos-haptics");
  const hasLight = resolvedTransports.includes("macos-ambient-light");
  const hasBle = resolvedTransports.includes("ble-gatt");
  const hasAccelerator = resolvedTransports.includes("os-accelerator");
  const hasPresence = resolvedTransports.includes("os-presence");
  const hasMdns = resolvedTransports.includes("os-mdns");
  const hasAppIntents = resolvedTransports.includes("os-app-intents");
  const hasDisplayGeometry = resolvedTransports.includes("os-display-geometry");
  const hasAudioState = resolvedTransports.includes("os-audio-state");
  const hasBiometrics = resolvedTransports.includes("os-biometrics-attest");
  const hasDesktopShell = resolvedTransports.includes("os-desktop-shell");
  const hasLocalAiVision = resolvedTransports.includes("os-local-ai-vision");
  const hasFileWorkspace = resolvedTransports.includes("os-file-workspace");
  const hasContinuity = resolvedTransports.includes("os-continuity-network");
  const hasSecurityDevices = resolvedTransports.includes("os-security-devices");
  const hasWinShellNpu = resolvedTransports.includes("win-shell-npu");
  const hasLinuxPortal = resolvedTransports.includes("linux-portal-pipewire");
  const isPureJs = resolvedTransports.length === 0;

  const entries = new Map();
  if (hasThermal) {
    entries.set("state", '"nominal"');
    entries.set("thermalState", '"nominal"');
    entries.set("level", "0");
    entries.set("thermalLevel", "0");
    entries.set("lowPowerMode", "false");
    entries.set("powerSource", '"unknown"');
    entries.set("batteryPercent", "null");
    entries.set("charging", "false");
    entries.set("watching", "false");
    entries.set("active", "false");
    entries.set("recommendation", '"full-speed"');
  }
  if (hasHaptics) {
    entries.set("supportedPatterns", '["generic", "alignment", "levelChange"]');
    entries.set("patterns", '["generic", "alignment", "levelChange"]');
    entries.set("lastTriggerAt", "null");
  }
  if (hasLight) {
    entries.set("illuminance", "180");
    entries.set("level", '"indoor"');
    entries.set("brightnessStep", "0.6");
    entries.set("quantized", "true");
    entries.set("recommendedTheme", '"light-standard"');
    entries.set("active", "false");
  }
  if (hasBle) {
    entries.set("bpm", "null");
    entries.set("sensorContact", "null");
    entries.set("rrIntervals", "[]");
    entries.set("deviceName", "null");
    entries.set("active", "false");
  }
  if (hasAccelerator) {
    entries.set("tier", '"medium"');
    entries.set("recommendedModelGb", "4");
    entries.set("backend", '"cpu-only"');
    entries.set("unifiedMemory", "false");
    entries.set("quantized", "true");
    entries.set("platform", '"unknown"');
    entries.set("source", '"default"');
    entries.set("measuredAt", "null");
  }
  if (hasPresence) {
    entries.set("state", '"active"');
    entries.set("idleBucket", '"active"');
    entries.set("focusModeActive", "false");
    entries.set("screenLocked", "false");
    entries.set("quantized", "true");
    entries.set("watching", "false");
    entries.set("active", "false");
  }
  if (hasMdns) {
    entries.set("devices", "[]");
    entries.set("redactedIps", "true");
    entries.set("watching", "false");
    entries.set("active", "false");
  }
  if (hasAppIntents) {
    entries.set("actions", "[]");
    entries.set("lastActionAt", "null");
  }
  if (hasDisplayGeometry) {
    entries.set("screens", "[]");
    entries.set("screenCount", "0");
    entries.set("isMultiMonitor", "false");
    entries.set("hdrCapable", "false");
    entries.set("maxExtendedDynamicRange", "1");
    entries.set("watching", "false");
  }
  if (hasAudioState) {
    entries.set("outputRoute", '"built-in-speaker"');
    entries.set("inputDevice", '"Built-in Microphone"');
    entries.set("micMuted", "false");
    entries.set("spatialAudioSupported", "false");
    entries.set("sampleRateHz", "48000");
    entries.set("watching", "false");
  }
  if (hasBiometrics) {
    entries.set("algorithm", '"ES256"');
    entries.set("hardwareBackedAvailable", "false");
    entries.set("lastVerifiedAt", "null");
  }
  if (hasDesktopShell) {
    entries.set("dockProgress", "null");
    entries.set("badgeLabel", "null");
  }
  if (hasLocalAiVision) {
    entries.set("backend", '"apple-natural-language"');
    entries.set("maxInputBytes", "8192");
  }
  if (hasFileWorkspace) {
    entries.set("files", "[]");
  }
  if (hasContinuity) {
    entries.set("status", '"satisfied"');
    entries.set("interfaceClass", '"wifi"');
    entries.set("isExpensive", "false");
    entries.set("isConstrained", "false");
  }
  if (hasSecurityDevices) {
    entries.set("devices", "[]");
  }
  if (hasWinShellNpu) {
    entries.set("nativePlatform", '"win32"');
    entries.set("simulated", "true");
    entries.set("npuTier", '"copilot-plus-40tops"');
  }
  if (hasLinuxPortal) {
    entries.set("nativePlatform", '"linux"');
    entries.set("simulated", "true");
    entries.set("nodes", "[]");
  }
  if (isPureJs) {
    entries.set("status", '"idle"');
    entries.set("durationMs", "1500000");
    entries.set("elapsedMs", "0");
    entries.set("remainingMs", "1500000");
    entries.set("label", '"focus"');
    entries.set("__accumulatedMs", "0");
    entries.set("__startedAt", "null");
  }

  for (const attr of contract.attributes || []) {
    if (!entries.has(attr.name)) {
      entries.set(attr.name, defaultValueExprForType(attr.type, enumsByName));
    }
  }
  return entries;
}

export function synthesizeMockCustomIdl(spec, { resolvedTransports = [], idlContract = null, transportSchemas = [] } = {}) {
  const contract = idlContract || parseWebIdlContract(spec?.idl || "", { mount: spec?.mount || "" });
  const transports = Array.isArray(resolvedTransports) ? resolvedTransports : [];
  const isPureJs = transports.length === 0;
  if (
    isPureJs &&
    !contract.isConstructor &&
    [
      "navigator.signals",
      "navigator.taskPool",
      "navigator.domParts",
      "navigator.privateTelemetry",
      "navigator.modelContext",
    ].includes(String(spec?.mount || ""))
  ) {
    return synthesizePureSoftwareMock(spec);
  }
  const hasEventTarget = Boolean(contract.inheritsEventTarget);
  const stateEntries = buildInitialStateEntries(contract, transports);
  const stateLiteral = `{ ${[...stateEntries.entries()].map(([k, v]) => `${JSON.stringify(k)}: ${v}`).join(", ")} }`;
  const transportHelpers = buildTransportHelpersBlock(transports, hasEventTarget);

  const pureSnapshotHelper = isPureJs
    ? [
        `  function __snapshotPureState(st) {`,
        `    const liveDelta = st.status === "running" && st.__startedAt !== null ? Math.max(0, Date.now() - st.__startedAt) : 0;`,
        `    const elapsed = Math.min(Number(st.durationMs || 0) || Infinity, Number(st.__accumulatedMs || 0) + liveDelta);`,
        `    const duration = Number(st.durationMs || 0);`,
        `    const remaining = Math.max(0, duration - elapsed);`,
        `    st.elapsedMs = elapsed;`,
        `    st.remainingMs = remaining;`,
        `    if (st.status === "running" && duration > 0 && remaining === 0) {`,
        `      st.status = "completed";`,
        `      st.__accumulatedMs = duration;`,
        `      st.__startedAt = null;`,
        `    }`,
        `    const out = {};`,
        `    for (const k of Object.keys(st)) {`,
        `      if (!k.startsWith("__")) out[k] = st[k];`,
        `    }`,
        `    return out;`,
        `  }`,
      ]
    : [];

  if (contract.isConstructor) {
    const className =
      (spec?.mount || "CustomInterface").split(".").pop().replace(/[^A-Za-z0-9_$]/g, "") ||
      "CustomInterface";
    const lines = ["(() => {", ...transportHelpers, ...pureSnapshotHelper];
    lines.push(
      `  class ${className}${hasEventTarget ? " extends EventTarget" : ""} {`,
      `    #state = ${stateLiteral};`,
      `    #unsub = null;`,
      `    #cancelled = false;`,
      `    #initArgs = [];`,
      `    constructor(...args) {`,
      hasEventTarget ? `      super();` : ``,
      `      this.#initArgs = args;`,
      `    }`,
      `    #dispatch(type, detail) {`,
      hasEventTarget
        ? `      this.dispatchEvent(new CustomEvent(type, { detail }));`
        : `      void type; void detail;`,
      `    }`,
    );

    const seenProps = new Set(["constructor"]);
    for (const attr of contract.attributes || []) {
      const key = `${attr.isStatic ? "static:" : ""}${attr.name}`;
      if (seenProps.has(key)) continue;
      seenProps.add(key);
      if (attr.isStatic) {
        const initVal = stateEntries.get(attr.name) ?? "null";
        lines.push(`    static get ${attr.name}() { return ${initVal}; }`);
      } else {
        const reader =
          isPureJs && (attr.name === "elapsedMs" || attr.name === "remainingMs" || attr.name === "status")
            ? `return __snapshotPureState(this.#state)[${JSON.stringify(attr.name)}];`
            : `const v = this.#state[${JSON.stringify(attr.name)}]; return Array.isArray(v) ? v.slice() : v;`;
        lines.push(`    get ${attr.name}() { ${reader} }`);
        if (!attr.readonly) {
          lines.push(`    set ${attr.name}(val) { this.#state[${JSON.stringify(attr.name)}] = val; }`);
        }
      }
    }

    for (const method of contract.methods || []) {
      const key = `${method.isStatic ? "static:" : ""}${method.name}`;
      if (seenProps.has(key)) continue;
      seenProps.add(key);
      const asyncPrefix = method.returnsPromise ? "async " : "";
      if (method.isStatic) {
        lines.push(
          `    static ${asyncPrefix}${method.name}(...args) {`,
          `      return { ok: true, method: ${JSON.stringify(method.name)}, args };`,
          `    }`,
        );
      } else {
        const bodyLines = buildMethodBodyLines(method, {
          resolvedTransports: transports,
          hasEventTarget,
          stateRef: "this.#state",
          unsubRef: "this.#unsub",
          cancelRef: "this.#cancelled",
          dispatchExpr: "this.#dispatch.bind(this)",
          attributes: contract.attributes || [],
          transportSchemas,
        });
        lines.push(`    ${asyncPrefix}${method.name}(...args) {`, ...bodyLines, `    }`);
      }
    }

    lines.push("  }");
    lines.push(...buildMountAssignmentLines(spec.mount, className));
    lines.push("})();");
    return lines.filter((l) => l !== "").join("\n");
  }

  // Singleton object mounted on navigator.* or window.*
  const lines = [
    "(() => {",
    ...transportHelpers,
    ...pureSnapshotHelper,
    hasEventTarget ? "  const __target = new EventTarget();" : "",
    hasEventTarget
      ? "  const __dispatch = (type, detail) => { __target.dispatchEvent(new CustomEvent(type, { detail })); };"
      : "  const __dispatch = () => {};",
    `  const __state = ${stateLiteral};`,
    "  let __unsub = null;",
    "  let __cancelled = false;",
    "  const __api = {};",
  ];

  const definedProps = new Set();
  for (const attr of contract.attributes || []) {
    if (definedProps.has(attr.name)) continue;
    definedProps.add(attr.name);
    const reader =
      isPureJs && (attr.name === "elapsedMs" || attr.name === "remainingMs" || attr.name === "status")
        ? `return __snapshotPureState(__state)[${JSON.stringify(attr.name)}];`
        : `const v = __state[${JSON.stringify(attr.name)}]; return Array.isArray(v) ? v.slice() : v;`;
    if (attr.readonly) {
      lines.push(
        `  Object.defineProperty(__api, ${JSON.stringify(attr.name)}, { enumerable: true, configurable: true, get() { ${reader} } });`,
      );
    } else {
      lines.push(
        `  Object.defineProperty(__api, ${JSON.stringify(attr.name)}, { enumerable: true, configurable: true, get() { ${reader} }, set(val) { __state[${JSON.stringify(attr.name)}] = val; } });`,
      );
    }
  }

  for (const method of contract.methods || []) {
    if (definedProps.has(method.name)) continue;
    definedProps.add(method.name);
    const asyncPrefix = method.returnsPromise ? "async " : "";
    const bodyLines = buildMethodBodyLines(method, {
      resolvedTransports: transports,
      hasEventTarget,
      stateRef: "__state",
      unsubRef: "__unsub",
      cancelRef: "__cancelled",
      dispatchExpr: "__dispatch",
      attributes: contract.attributes || [],
      transportSchemas,
    });
    lines.push(`  __api[${JSON.stringify(method.name)}] = ${asyncPrefix}function(...args) {`, ...bodyLines, `  };`);
  }

  if (hasEventTarget) {
    lines.push(
      `  __api.addEventListener = __target.addEventListener.bind(__target);`,
      `  __api.removeEventListener = __target.removeEventListener.bind(__target);`,
      `  __api.dispatchEvent = __target.dispatchEvent.bind(__target);`,
    );
  }

  lines.push(...buildMountAssignmentLines(spec.mount, "__api"));
  lines.push("})();");
  return lines.filter((l) => l !== "").join("\n");
}

function buildCustomIdlSystemPrompt(spec, idlContract, resolvedTransports, router) {
  const schemasText = resolvedTransports
    .map((name) => router?.getTransportSchema(name))
    .filter(Boolean)
    .map((t) => `[${t.name} v${t.schemaVersion}] ${t.description}\n${t.schemaText}`)
    .join("\n\n");

  return [
    "You synthesize a self-contained browser JavaScript IIFE implementing a custom WebIDL API.",
    "Rules:",
    "1. Return ONLY raw JavaScript code wrapped in an IIFE (() => { ... })(). No markdown fences or commentary.",
    "2. Never use Node.js imports, fetch calls to host endpoints, eval, or Function constructors.",
    `3. Mount the implementation at ${spec.mount} via Object.defineProperty (creating intermediate namespace objects only if needed).`,
    idlContract.isConstructor
      ? `4. ${spec.mount} must be a constructor function / ES class with prototype methods and getters matching the WebIDL.`
      : `4. ${spec.mount} must be an object implementing every method, attribute, and EventTarget method in the WebIDL.`,
    resolvedTransports.length > 0
      ? `5. You may ONLY invoke these approved host transports via window.__specRuntimeCall / window.__specRuntimeSubscribe: ${resolvedTransports.join(", ")}. Never call any other transport.`
      : "5. Pure browser JavaScript mode: make ZERO calls to window.__specRuntimeCall or window.__specRuntimeSubscribe.",
    "6. Honor AbortSignal cleanly so aborting unsubscribes host streams immediately.",
    "7. Implement standard WebIDL TypeError and DOMException validation.",
    "",
    `Target mount: ${spec.mount}`,
    `Approved transports: ${resolvedTransports.length ? resolvedTransports.join(", ") : "(none — pure browser JavaScript)"}`,
    "Approved Transport RPC Schemas:",
    schemasText || "(none — pure browser JavaScript)",
  ].join("\n");
}

export async function synthesizeCustomIdl(
  spec,
  {
    router,
    llmOptions = {},
    env = process.env,
    useCache = true,
    cacheDir = DEFAULT_ARTIFACTS_DIR,
    savedIdlDir = DEFAULT_SAVED_IDL_DIR,
    activityBus = null,
  } = {},
) {
  if (!spec || typeof spec !== "object") {
    throw new Error("synthesizeCustomIdl requires a spec object");
  }
  const mount = assertValidMount(spec.mount);
  const idl = assertValidIdlText(spec.idl);
  const slug = spec.slug ? assertValidSlug(spec.slug) : null;
  const notes = String(spec.notes ?? "").trim();

  const start = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const idlContract = parseWebIdlContract(idl, { mount });
  const transportResolution = resolveCustomIdlTransports(
    { mount, idl, notes, transport: spec.transport },
    router,
  );
  const resolvedTransports = transportResolution.matchedTransports;
  const transportLabel = resolvedTransports.length ? resolvedTransports.join("+") : "pure-js";

  const job = activityBus?.createJob({
    kind: "custom-idl",
    mount,
    transport: transportLabel,
    format: "webidl",
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi,
    message: `Parsed WebIDL contract for ${mount} (${idlContract.methods.length} methods, ${idlContract.attributes.length} attributes)`,
  });

  try {
    const planObj = {
      status: resolvedTransports.length ? "matched" : "pure-js",
      path: mount,
      matchedTransports: resolvedTransports,
      mode: transportResolution.mode,
      rationale: transportResolution.rationale,
      idlContract,
    };
    job?.stage("plan", `Resolved transports for ${mount}: ${transportLabel} (${transportResolution.mode})`);
    job?.plan(planObj);

    const transportSchemaVersions = resolvedTransports.map((name) => {
      const schema = router?.getTransportSchema(name);
      return `${name}@${schema?.schemaVersion ?? "1"}`;
    });

    const specHash = sha256Hex(
      JSON.stringify({
        kind: "custom-idl",
        mount,
        idl,
        notes,
        resolvedTransports,
      }),
    );

    const artifactKey = sha256Hex(
      JSON.stringify({
        specHash,
        transportSchemaVersions,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi || null,
      }),
    );

    job?.stage(
      "cache-check",
      useCache ? `Checking artifact cache ${artifactKey.slice(0, 12)}...` : "Cache bypassed",
    );
    let cachedArtifact = useCache ? getCachedArtifact(artifactKey, cacheDir) : null;
    const cached = Boolean(cachedArtifact?.code);

    let code;
    let verification;
    let attempts = 1;
    let synthesisMs = 0;
    let generatedAt;
    let actualProvider = providerInfo.provider;
    let actualModel = providerInfo.model;

    if (cached) {
      code = cachedArtifact.code;
      verification = cachedArtifact.verification || { ok: true, passed: 0, failed: 0, assertions: [], error: null, durationMs: 0 };
      attempts = cachedArtifact.attempts || 1;
      synthesisMs = cachedArtifact.synthesisMs || 0;
      generatedAt = cachedArtifact.generatedAt || Date.now();
      actualProvider = cachedArtifact.provider || providerInfo.provider;
      actualModel = cachedArtifact.model || providerInfo.model;
      job?.stage("cache-hit", `Loaded verified WebIDL shim from cache (${actualProvider}/${actualModel})`);
      job?.codeDelta(code, 1);
      if (verification) job?.verify(verification, 1);
    } else if (providerInfo.provider === "mock") {
      const synthStart = Date.now();
      job?.stage("llm-connect", `Synthesizing ${mount} with offline deterministic mock`);
      code = synthesizeMockCustomIdl(
        { ...spec, mount, idl, notes },
        { resolvedTransports, idlContract, transportSchemas: transportResolution.transportSchemas },
      );
      job?.stage("streaming", `Streaming deterministic WebIDL shim for ${mount}`);
      job?.codeDelta(code, 1);
      job?.stage("verify", `Verifying ${mount} against WebIDL contract in isolated node:vm`);
      verification = await verifyCustomIdlShim(
        { ...spec, slug, mount, idl },
        code,
        {
          allowedTransports: resolvedTransports,
          idlContract,
          router,
          transportSchemas: transportResolution.transportSchemas,
        },
      );
      job?.verify(verification, 1);
      if (!verification.ok) {
        throw new Error(`Mock custom WebIDL verification failed for ${mount}: ${verification.error}`);
      }
      synthesisMs = Date.now() - synthStart;
      generatedAt = Date.now();
    } else {
      const synthStart = Date.now();
      const model = createModelInstance(providerInfo, env);
      const instructions = buildCustomIdlSystemPrompt(
        { ...spec, mount, idl, notes },
        idlContract,
        resolvedTransports,
        router,
      );
      const userPromptParts = [`Synthesize the browser shim for this WebIDL specification:\n\n${idl}`];
      if (notes) userPromptParts.push(`Implementation notes:\n${notes}`);
      const messages = [{ role: "user", content: userPromptParts.join("\n\n") }];

      const maxAttempts = 3;
      const apiTag = providerInfo.googleApi ? ` (${providerInfo.googleApi})` : "";
      let lastCode = "";
      let lastVerification = null;
      let succeeded = false;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        attempts = attempt;
        if (attempt > 1) job?.resetAttempt(attempt, maxAttempts);
        job?.stage(
          "llm-connect",
          `Connecting to ${providerInfo.provider}/${providerInfo.model}${apiTag} (attempt ${attempt}/${maxAttempts})`,
        );

        let seenReasoning = false;
        let seenText = false;
        const raw = await streamModelText({
          model,
          instructions,
          messages,
          onReasoningDelta: (chunk) => {
            if (!seenReasoning && chunk) {
              seenReasoning = true;
              job?.stage("reasoning", `${providerInfo.model} reasoning...`);
            }
            job?.reasoningDelta(chunk, attempt);
          },
          onTextDelta: (chunk) => {
            if (!seenText && chunk) {
              seenText = true;
              job?.stage("streaming", `Streaming JavaScript from ${providerInfo.model}...`);
            }
            job?.codeDelta(chunk, attempt);
          },
        });

        lastCode = stripCodeFences(raw);
        job?.stage("verify", `Verifying ${mount} against WebIDL contract in node:vm (attempt ${attempt}/${maxAttempts})`);
        lastVerification = await verifyCustomIdlShim(
          { ...spec, slug, mount, idl },
          lastCode,
          {
            allowedTransports: resolvedTransports,
            idlContract,
            router,
            transportSchemas: transportResolution.transportSchemas,
          },
        );
        job?.verify(lastVerification, attempt);
        if (lastVerification.ok) {
          succeeded = true;
          break;
        }

        messages.push(
          { role: "assistant", content: lastCode },
          {
            role: "user",
            content: `Verification failed with:\n${lastVerification.error}\nFix all assertion failures and return only valid raw JS code inside (() => { ... })().`,
          },
        );
      }

      if (!succeeded) {
        throw new Error(
          `LLM custom WebIDL synthesis (${providerInfo.provider}/${providerInfo.model}) failed verification after ${maxAttempts} attempts: ${lastVerification?.error}`,
        );
      }
      code = lastCode;
      verification = lastVerification;
      synthesisMs = Date.now() - synthStart;
      generatedAt = Date.now();
    }

    const resolveMs = Date.now() - start;
    const provenance = {
      artifactKey,
      specHash,
      mount,
      transport: transportLabel,
      resolvedTransports,
      format: "webidl",
      sourceKind: "custom-idl",
      mode: "custom-idl",
      slug,
      materialized: true,
      provider: actualProvider,
      model: actualModel,
      googleApi: providerInfo.googleApi || null,
      attempts,
      verification,
      synthesisMs,
      resolveMs,
      cached,
      generatedAt,
    };

    if (!cached && useCache) {
      putCachedArtifact(
        artifactKey,
        {
          ...provenance,
          code,
        },
        cacheDir,
      );
    }

    const lastSynthesis = {
      artifactKey,
      specHash,
      transport: transportLabel,
      resolvedTransports,
      provider: actualProvider,
      model: actualModel,
      googleApi: providerInfo.googleApi || null,
      attempts,
      verification,
      synthesisMs,
      cached,
      generatedAt,
      code,
      provenance,
    };

    let updatedRecord;
    if (slug) {
      const existing = getSavedIdlSpec(slug, savedIdlDir);
      updatedRecord = saveIdlSpec(
        {
          ...(existing || {}),
          slug,
          title: spec.title || existing?.title || slug,
          mount,
          transport: spec.transport ?? existing?.transport ?? "auto",
          idl,
          notes,
          sampleTest: spec.sampleTest ?? existing?.sampleTest ?? "",
          enabled: spec.enabled !== undefined ? Boolean(spec.enabled) : Boolean(existing?.enabled),
          lastSynthesis,
        },
        savedIdlDir,
      );
    } else {
      updatedRecord = {
        ...spec,
        mount,
        idl,
        notes,
        lastSynthesis,
      };
    }

    job?.stage("install", `Prepared verified WebIDL shim for ${mount} (${transportLabel})`);
    job?.complete({ status: "complete", cached, code, provenance });

    return {
      spec: updatedRecord,
      code,
      verification,
      provenance,
      resolvedTransports,
      idlContract,
      cached,
    };
  } catch (err) {
    job?.fail(err);
    throw err;
  }
}

const DRAFT_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "api",
  "app",
  "build",
  "by",
  "can",
  "checks",
  "check",
  "create",
  "for",
  "from",
  "get",
  "have",
  "i",
  "in",
  "interface",
  "into",
  "is",
  "it",
  "let",
  "me",
  "my",
  "need",
  "new",
  "of",
  "on",
  "or",
  "proposed",
  "simple",
  "spec",
  "that",
  "the",
  "this",
  "to",
  "want",
  "web",
  "webidl",
  "when",
  "which",
  "with",
]);

function extractPromptKeywords(prompt) {
  const words = String(prompt || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w && !DRAFT_STOP_WORDS.has(w) && w.length >= 2);
  const deduped = [];
  for (const w of words) {
    if (!deduped.includes(w)) deduped.push(w);
    if (deduped.length >= 3) break;
  }
  return deduped.length ? deduped : ["custom", "capability"];
}

function toCamelCaseId(words) {
  const clean = (words || []).map((w) => w.replace(/[^a-z0-9]/gi, "")).filter(Boolean);
  if (!clean.length) return "customCapability";
  const [first, ...rest] = clean;
  let out = first.toLowerCase() + rest.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join("");
  if (/^[0-9]/.test(out)) out = `api${out}`;
  if (FORBIDDEN_MOUNT_SEGMENTS.has(out)) out = `${out}Api`;
  return out;
}

function toPascalCaseId(words) {
  const camel = toCamelCaseId(words);
  return camel[0].toUpperCase() + camel.slice(1);
}

function normalizeDraftSlug(raw, fallbackWords) {
  let s = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!s || !SLUG_RE.test(s)) {
    s = (fallbackWords || ["custom", "capability"]).join("-").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 48) || "custom-capability";
  }
  return s;
}

function normalizeDraftMount(raw, fallbackWords) {
  const candidate = String(raw || "").trim();
  if (MOUNT_RE.test(candidate)) {
    const segs = candidate.split(".").slice(1);
    if (segs.every((s) => !FORBIDDEN_MOUNT_SEGMENTS.has(s))) {
      return candidate;
    }
  }
  return `navigator.${toCamelCaseId(fallbackWords)}`;
}

const PROMPT_TRANSPORT_RULES = [
  { pattern: /\b(thermal|temperature|cpu\s*heat|battery|power\s*mode|low\s*power|throttle)\b/i, transport: "macos-thermal" },
  { pattern: /\b(haptic|tactile|detent|trackpad|buzz|vibrate)\b/i, transport: "macos-haptics" },
  { pattern: /\b(ambient\s*light|lux|illuminance|brightness\s*sensor|room\s*light)\b/i, transport: "macos-ambient-light" },
  { pattern: /\b(heart\s*rate|bpm|ble|gatt|pulse\s*sensor)\b/i, transport: "ble-gatt" },
  { pattern: /\b(focus\s*mode|do\s*not\s*disturb|dnd|idle|presence|screen\s*lock)\b/i, transport: "os-presence" },
  { pattern: /\b(audio|headphone|spatial\s*audio|mute|microphone|head\s*pose)\b/i, transport: "os-audio-state" },
  { pattern: /\b(display|monitor|hdr|refresh\s*rate|edr|screen\s*geometry)\b/i, transport: "os-display-geometry" },
  { pattern: /\b(mdns|bonjour|local\s*service|lan\s*discovery|zeroconf)\b/i, transport: "os-mdns" },
  { pattern: /\b(notification|badge|dock|hotkey|tray|desktop\s*shell|progress\s*bar)\b/i, transport: "os-desktop-shell" },
  { pattern: /\b(touch\s*id|biometric|fingerprint|face\s*id|enclave)\b/i, transport: "os-biometrics-attest" },
  { pattern: /\b(finder|workspace\s*file|local\s*folder|sandboxed\s*file|directory)\b/i, transport: "os-file-workspace" },
  { pattern: /\b(ocr|vision|sentiment|language\s*detect|local\s*ai|summarize)\b/i, transport: "os-local-ai-vision" },
  { pattern: /\b(accelerator|metal|gpu\s*budget|npu|unified\s*memory)\b/i, transport: "os-accelerator" },
  { pattern: /\b(shortcut|app\s*intent|siri|workflow\s*action)\b/i, transport: "os-app-intents" },
  { pattern: /\b(handoff|continuity|universal\s*clipboard|airdrop)\b/i, transport: "os-continuity-network" },
  { pattern: /\b(security\s*key|fido|smart\s*card|yubikey|secure\s*element)\b/i, transport: "os-security-devices" },
];

const MISSING_HOST_HINT_RULES = [
  { pattern: /\b(dns|mx\s*record|txt\s*record|nameserver|whois)\b/i, matchedBy: "host-dns-lookup", idea: "Bounded DNS record lookup over audited ctx.dns.lookup returning A/AAAA/TXT/MX records" },
  { pattern: /\b(serial|uart|baud|com\s*port|arduino|usb|hid|raw\s*socket|tcp|udp)\b/i, matchedBy: null, idea: "Scoped hardware/network bridge over audited ctx.* primitives (or confirm WebSerial/WebUSB policy)" },
  { pattern: /\b(shell|cli|subprocess|process\s*list|sysctl|procfs|uptime)\b/i, matchedBy: "host-sys-uptime", idea: "Read-only host telemetry via audited ctx.readProcSys / ctx.runAllowlistedCli" },
];

function inferDraftPrimaryAction(prompt) {
  const lower = String(prompt || "").toLowerCase();
  if (/\b(queue|toast|alert|notify|enqueue|dispatch|message)\b/.test(lower)) {
    return { verb: "enqueue", argList: "DOMString message, optional {{PREFIX}}Options options = {}", sampleCallArgs: '"Check build status"' };
  }
  if (/\b(schedule|scheduler|task|job|worker|run)\b/.test(lower)) {
    return { verb: "schedule", argList: "DOMString taskName, optional {{PREFIX}}Options options = {}", sampleCallArgs: '"index-cache"' };
  }
  if (/\b(lookup|resolve|query|search|find|dns)\b/.test(lower)) {
    return { verb: "lookup", argList: "DOMString target, optional {{PREFIX}}Options options = {}", sampleCallArgs: '"example.org"' };
  }
  if (/\b(trigger|vibrate|detent|tap|play|pulse|beep)\b/.test(lower)) {
    return { verb: "trigger", argList: 'optional {{PREFIX}}Mode mode = "normal"', sampleCallArgs: '"normal"' };
  }
  if (/\b(eval|evaluate|check|classify|analyze|score|inspect)\b/.test(lower)) {
    return { verb: "evaluate", argList: "optional {{PREFIX}}Options options = {}", sampleCallArgs: "{}" };
  }
  return { verb: "read", argList: "optional {{PREFIX}}Options options = {}", sampleCallArgs: "{}" };
}

function draftMockWebIdlFromDescription(prompt, transportHint = "auto", transportSchemas = []) {
  const cleanPrompt = String(prompt || "").trim();
  const keywords = extractPromptKeywords(cleanPrompt);
  const pascal = toPascalCaseId(keywords);
  const camel = toCamelCaseId(keywords);
  const slug = normalizeDraftSlug(keywords.join("-"), keywords);
  const mount = `navigator.${camel}`;
  const titleWords = keywords.map((w) => w[0].toUpperCase() + w.slice(1));
  const title = `${titleWords.join(" ")} API`;

  const registered = new Set((transportSchemas || []).map((t) => String(t?.name || "").trim()).filter(Boolean));
  let chosenTransport = "pure-js";
  let rationale = "Generated a browser-only pure-js WebIDL contract because no OS bridge keywords were detected.";
  let needsNewHostTransport = false;
  let suggestedHostIdea = "";

  const normalizedHint = String(transportHint || "auto").trim();
  if (normalizedHint && normalizedHint !== "auto") {
    chosenTransport = normalizedHint;
    rationale = `Bound draft WebIDL to selected host transport '${normalizedHint}'.`;
  } else {
    const hostMatch = (transportSchemas || []).find(
      (s) => s?.name?.startsWith("host-") && cleanPrompt.toLowerCase().includes(s.name.replace(/^host-/, "").replace(/-/g, " ")),
    );
    if (hostMatch) {
      chosenTransport = hostMatch.name;
      rationale = `Matched existing hot-mounted transport '${hostMatch.name}' from prompt description.`;
    } else {
      const rule = PROMPT_TRANSPORT_RULES.find((r) => r.pattern.test(cleanPrompt) && registered.has(r.transport));
      if (rule) {
        chosenTransport = rule.transport;
        rationale = `Matched host transport '${rule.transport}' for hardware/OS signals referenced in prompt.`;
      }
    }
  }

  const missingHostRule = MISSING_HOST_HINT_RULES.find((r) => r.pattern.test(cleanPrompt));
  if (missingHostRule && (!missingHostRule.matchedBy || !registered.has(missingHostRule.matchedBy)) && chosenTransport === "pure-js") {
    needsNewHostTransport = true;
    suggestedHostIdea = missingHostRule.idea;
    rationale = "Prompt describes a host/network capability with no active host-* transport yet; generated a pure-js interface stub plus a host transport suggestion.";
  }

  const wantsWatch = /\b(watch|monitor|stream|subscribe|realtime|real-time|live|events?|poll|observer|focus|thermal|battery)\b/i.test(cleanPrompt);
  const action = inferDraftPrimaryAction(cleanPrompt);
  const argDecl = action.argList.replace(/\{\{PREFIX\}\}/g, pascal);
  const ifaceInheritance = wantsWatch ? `${pascal} : EventTarget` : pascal;

  const idlLines = [
    `enum ${pascal}Mode { "low", "normal", "high" };`,
    "",
    `dictionary ${pascal}Options {`,
    `  ${pascal}Mode mode = "normal";`,
    `  unsigned long intervalMs = 2000;`,
    "  AbortSignal signal;",
    "};",
    "",
    `dictionary ${pascal}Snapshot {`,
    "  boolean ok;",
    `  ${pascal}Mode mode;`,
    "  DOMString transport;",
    "  DOMString detail;",
    "  DOMHighResTimeStamp measuredAt;",
    "};",
    "",
    "[Exposed=Window]",
    `interface ${ifaceInheritance} {`,
    "  readonly attribute boolean ready;",
    wantsWatch ? "  readonly attribute boolean watching;" : "  readonly attribute DOMHighResTimeStamp lastUpdatedAt;",
    `  Promise<${pascal}Snapshot> ${action.verb}(${argDecl});`,
    ...(wantsWatch
      ? [
          `  Promise<undefined> watch(optional ${pascal}Options options = {});`,
          "  undefined stop();",
        ]
      : []),
    "};",
  ];

  const idl = idlLines.join("\n");
  const notes = [
    `Drafted from description: "${cleanPrompt.slice(0, 180)}".`,
    chosenTransport === "pure-js"
      ? "Runs in-browser without OS RPC unless rebound to a host transport."
      : `Routes privileged operations through registered transport '${chosenTransport}'.`,
    wantsWatch ? "Dispatches 'change' CustomEvent updates during watch() and cleans up on options.signal abort." : "",
  ]
    .filter(Boolean)
    .join(" ");

  const sampleTest = [
    `const res = await ${mount}.${action.verb}(${action.sampleCallArgs});`,
    `console.log(${JSON.stringify(`${pascal}.${action.verb}:`)}, res);`,
    "return res;",
  ].join("\n");

  return {
    slug,
    title,
    mount,
    transport: chosenTransport,
    idl,
    notes,
    sampleTest,
    rationale,
    needsNewHostTransport,
    suggestedHostIdea,
  };
}

export async function draftWebIdlFromDescription({
  prompt,
  transportHint = "auto",
  router = null,
  llmOptions = {},
  env = process.env,
  activityBus = null,
} = {}) {
  const cleanPrompt = typeof prompt === "string" ? prompt.trim() : "";
  if (!cleanPrompt) {
    throw new TypeError("Description prompt must be a non-empty string");
  }
  if (cleanPrompt.length > 4000) {
    throw new TypeError("Description prompt exceeds 4000 characters");
  }

  const availableTransports = router ? router.listTransports() : [];
  const availableSet = new Set(availableTransports);
  const transportSchemas = router ? router.listTransportSchemas() : [];
  const providerInfo = resolveProvider(env, llmOptions);
  const keywords = extractPromptKeywords(cleanPrompt);

  let rawDraft = null;
  if (providerInfo.provider !== "mock") {
    const job = activityBus?.createJob({
      kind: "idl-draft",
      mount: "draft",
      transport: String(transportHint || "auto"),
      format: "webidl",
      provider: providerInfo.provider,
      model: providerInfo.model,
      googleApi: providerInfo.googleApi,
      message: `Drafting WebIDL specification from description (${cleanPrompt.slice(0, 64)})`,
    });
    try {
      job?.stage("llm-connect", `Drafting WebIDL template with ${providerInfo.provider}/${providerInfo.model}...`);
      const catalogSummary = transportSchemas
        .map((t) => `- ${t.name}: ${t.description || ""} (methods: ${(t.methods || []).map((m) => m.name).join(", ") || "none"})`)
        .join("\n");
      const model = createModelInstance(providerInfo, env);
      const rawText = await streamModelText({
        model,
        instructions: [
          "You design proposed Web Platform APIs as clean, idiomatic W3C WebIDL interfaces.",
          "Return ONLY a valid JSON object (no markdown fences) with keys:",
          "  slug (kebab-case <= 48 chars), title, mount (navigator.<camel> or window.<camel>),",
          "  transport ('pure-js', 'auto', or one registered transport name from the catalog below),",
          "  idl (complete WebIDL with dictionaries/enums and at least one [Exposed=Window] interface with >= 1 method),",
          "  notes (concise implementation notes), sampleTest (2-4 JS lines testing the mount),",
          "  rationale (1 sentence explaining API + transport choice),",
          "  needsNewHostTransport (boolean), suggestedHostIdea (string, empty if not needed).",
          "Registered host transports:",
          catalogSummary || "(none — use pure-js unless suggesting a new host transport)",
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: `Description: ${cleanPrompt}\nRequested transport hint: ${transportHint || "auto"}`,
          },
        ],
        onTextDelta: (chunk) => job?.codeDelta(chunk, 1),
      });

      const parsed = JSON.parse(stripCodeFences(rawText));
      if (parsed && typeof parsed === "object" && typeof parsed.idl === "string") {
        const candidateSlug = normalizeDraftSlug(parsed.slug, keywords);
        const candidateMount = normalizeDraftMount(parsed.mount, keywords);
        let candidateTransport = String(parsed.transport || "pure-js").trim() || "pure-js";
        let extraNeedsHost = Boolean(parsed.needsNewHostTransport);
        let extraHostIdea = String(parsed.suggestedHostIdea || "").trim();

        if (candidateTransport !== "auto" && candidateTransport !== "pure-js" && !availableSet.has(candidateTransport)) {
          extraNeedsHost = true;
          if (!extraHostIdea) {
            extraHostIdea = `Host bridge '${candidateTransport}' for ${cleanPrompt.slice(0, 140)}`;
          }
          candidateTransport = "pure-js";
        }

        const candidateValidated = validateIdlSpecInput(
          {
            slug: candidateSlug,
            title: String(parsed.title || "").trim() || candidateSlug,
            mount: candidateMount,
            transport: candidateTransport,
            idl: parsed.idl,
            notes: String(parsed.notes || "").trim(),
            sampleTest: String(parsed.sampleTest || "").trim(),
            enabled: false,
          },
          availableTransports,
        );
        const candidateContract = parseWebIdlContract(candidateValidated.idl, { mount: candidateValidated.mount });
        if ((candidateContract.methods || []).length + (candidateContract.attributes || []).length > 0) {
          rawDraft = {
            ...candidateValidated,
            rationale: String(parsed.rationale || `Generated ${candidateValidated.mount} WebIDL draft via ${providerInfo.model}.`).trim(),
            needsNewHostTransport: extraNeedsHost,
            suggestedHostIdea: extraHostIdea,
          };
        }
      }
      job?.complete({ status: "complete", cached: false });
    } catch {
      rawDraft = null;
      job?.complete({ status: "complete", cached: true });
    }
  }

  if (!rawDraft) {
    rawDraft = draftMockWebIdlFromDescription(cleanPrompt, transportHint, transportSchemas);
  }

  const validated = validateIdlSpecInput(
    {
      slug: rawDraft.slug,
      title: rawDraft.title,
      mount: rawDraft.mount,
      transport: rawDraft.transport,
      idl: rawDraft.idl,
      notes: rawDraft.notes,
      sampleTest: rawDraft.sampleTest,
      enabled: false,
    },
    availableTransports,
  );
  const contract = parseWebIdlContract(validated.idl, { mount: validated.mount });

  return {
    draft: validated,
    rationale: rawDraft.rationale || "",
    needsNewHostTransport: Boolean(rawDraft.needsNewHostTransport),
    suggestedHostIdea: rawDraft.suggestedHostIdea || "",
    provider: providerInfo.provider,
    model: providerInfo.model,
    contract,
  };
}
