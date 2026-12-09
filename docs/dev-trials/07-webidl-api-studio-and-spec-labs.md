# 07. WebIDL API Studio, Spec Labs & 8-Layer Native Capability Catalog

Building on the runtime synthesis pipeline in [06-runtime-capability-synthesis.md](./06-runtime-capability-synthesis.md) and the multi-engine target architecture in [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md), this document details three additions to [`experiments/spec-runtime/`](../../experiments/spec-runtime/README.md):

1. **WebIDL API Studio** for Chrome/Blink engineers authoring, verifying, and hot-installing proposed WebIDL surfaces inside live Chromium documents.
2. **Spec Labs** organizing seven testing, analysis, and expanded CDP injection capabilities across three architectural layers.
3. An **8-layer macOS hardware, OS, and native app-layer integration catalog** plus a **cross-platform desktop harness matrix** (macOS, Windows, Linux) that keeps every privileged boundary narrow, consented, and auditable.

---

## 1. WebIDL API Studio for Chrome/Blink Engineers

Standard Blink prototyping requires writing `.idl`, `.mojom`, `RuntimeEnabledFeatures` entries, C++ bindings, and `web_tests` before testing API ergonomics on real sites. **WebIDL API Studio** (`src/idl-studio.js`, `/idl-studio.html`, `/api/idl-specs`) shortens the early design loop to seconds over stock Chrome for Testing + CDP ([01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md)):

- **Author & Starter Templates:** Engineers write WebIDL directly or start from **24 built-in starter templates** covering all **18 host transports** (16 macOS/cross-OS transports across Layers A–H plus 2 Windows/Linux platform-specialist transports `win-shell-npu` and `linux-portal-pipewire`) and **6 pure-software browser primitives** (`focus-timer`, `tc39-signals`, `task-scheduler-pool`, `dom-parts-template`, `local-dp-telemetry`, and `webmcp-tool-context`). Inputs are validated against strict slug rules (`/^[a-z0-9][a-z0-9-]{0,63}$/`), mount allowlists (`navigator.*` / `window.*`, blocking forbidden prototype/DOM segments), transport allowlists, and a 48 KB WebIDL size cap.
- **Persistent Workspace (`.cache/saved-idl/`):** Saved specs persist as JSON files under `experiments/spec-runtime/.cache/saved-idl/<slug>.json` alongside their latest verified synthesis artifact (`lastSynthesis`), provenance metadata, and sample test script. Editing `idl`, `mount`, or `transport` invalidates stale `lastSynthesis` records automatically.
- **Live Hot-Install via CDP:** Calling `window.__specRuntimeSynthesizeIdl(...)` over `Runtime.addBinding` parses the WebIDL contract (`parseWebIdlContract`), resolves allowlisted transports (`resolveCustomIdlTransports`), synthesizes the shim (offline deterministic `--mock` or Vercel AI SDK 7 streaming model), verifies all methods, attributes, `EventTarget` methods, and transport invariants in an isolated `node:vm` sandbox (`verifyCustomIdlShim`), and evaluates the verified shim directly into the open page via `Runtime.evaluate`.
- **Global Page Injection Toggle:** Toggling `enabled: true` on a saved spec registers it with `listEnabledSavedIdlInjections()`. During `Fetch.requestPaused`, the CDP harness injects enabled verified shims into navigated documents (skipping `/loading.html` and avoiding mounts already declared by the target page), enabling cross-page evaluation without modifying site HTML.
- **API Surface Invoker & Spec Export:** Studio exposes an interactive invoker to execute sample snippets against the live mounted interface, inspect provenance (`navigator.__specProvenance`), and export a portable `<script type="text/spec" data-mount="..." data-transport="..." data-format="webidl">` block (`exportSpecHtmlSnippet`).

---

## 2. Spec Labs: Seven Capabilities Across Three Layers

Spec Labs extends WebIDL API Studio into an end-to-end specification validation workbench structured into three layers:

```mermaid
flowchart TD
  subgraph L1["Layer 1: Transport Middleware"]
    M1["1. Hardware Trace Record/Replay + Fault Injection + Per-Origin IPC & Entropy Telemetry"]
  end

  subgraph L2["Layer 2: Studio Analysis Modes"]
    M2["2. Multi-Model Differential Interop + Independent Auto-WPT Generator"]
    M3["3. API Ergonomics A/B Bake-Off"]
    M4["4. Security, Privacy & Fingerprinting Boundary Fuzzer"]
    M5["5. Desire-Path Crystallizer + Multi-Engine Graduation Scaffolds (Blink, WPT, Ladybird, TinyBrowser)"]
  end

  subgraph L3["Layer 3: Expanded CDP Injection Surfaces"]
    M6["6. Origin Trial Simulator + Dedicated/Service Worker Exposure Verifier & Bridge"]
    M7["7. Shadow DOM Custom Element Synthesizer + Proposed HTTP Response Header Policy Evaluator"]
  end

  L1 --> L2
  L2 --> L3
```

### Layer 1 — Transport Middleware (`src/transport-middleware.js`, `src/transports/index.js`)

1. **Hardware Trace Record/Replay, Fault Injection & Per-Origin IPC/Entropy Telemetry:**
   - **Record/Replay:** Records every host RPC call and subscription emission with relative `offsetMs` into `.cache/traces/<slug>.json`. Deterministic replay returns captured responses and frame timings without touching live OS helpers, enabling reproducible regression tests and CI runs without physical BLE peripherals or MacBook trackpads.
   - **Deterministic Fault Presets (`FAULT_PRESETS`):** Injects repeatable edge conditions across transports: `thermal-ramp` (`nominal -> fair -> serious -> critical`), `ble-corrupt-16bit` (malformed short frames followed by valid 16-bit LE BPM + RR-interval packets and error events), `ambient-sweep` (cycles all 5 quantized lux buckets), `permission-revoked` (`ConsentRevoked`), and `ipc-latency-250ms`.
   - **Per-Origin IPC & Entropy Telemetry:** Tracks call frequency, error rates, and distinct serialized payload diversity per `(origin, transport)` pair so high-frequency polling or unquantized sensor leakage is visible immediately.

### Layer 2 — Studio Analysis Modes

2. **Multi-Model Differential Interop Detector & Independent Auto-WPT Generator (`src/interop-lab.js`):**
   - Generates Web Platform Tests (`testharness.js`) strictly from WebIDL, mount, notes, and transport schema—never showing implementation code to the test generator (`generateWptSuite`).
   - Synthesizes two independent implementations (Engine A and Engine B) and executes the identical WPT suite against both inside isolated `node:vm` sandboxes (`runWptSuiteAgainstShim`, `runDifferentialInterop`).
   - Offline `--mock` mode contrasts a `mock-strict` profile (strict enum `TypeError`, pre-aborted `AbortSignal` `AbortError`, watcher deduplication) against a `mock-permissive` profile so spec ambiguities surface even without remote API keys. Live mode runs distinct models (for example `gemini-4-hydrogen` vs. `claude-sonnet-5-5`) to locate underspecified WebIDL error conditions.

3. **API Ergonomics A/B Bake-Off (`src/ergonomics-lab.js`):**
   - Benchmarks two competing WebIDL designs against an identical developer task (`runErgonomicsBakeOff`), with built-in presets comparing `EventTarget` vs. callback `Observer` (`thermal-eventtarget-vs-observer`) and `AsyncIterator`/pull vs. `EventTarget` watch (`light-pull-vs-stream`).
   - Measures consumer lines of code, branch count, total host IPC calls, `AbortSignal` adoption, error handling, and leaked active subscriptions after teardown without mutating `.cache/saved-idl/`.

4. **Security, Privacy & Fingerprinting Boundary Fuzzer (`src/security-fuzzer.js`):**
   - Runs five isolated `node:vm` probes against a synthesized shim (`runBoundaryAudit`): `cross-origin-iframe`, `missing-user-activation`, `hidden-background-tab`, `rapid-abuse-loop` (20 tight-loop calls), and `entropy-fingerprinting` (Shannon entropy in bits/sample across repeated reads).
   - Verifies zero host calls escape `allowedTransports`, generates a red-team consumer probe (`adversarialSnippet`), computes a structured risk score (`low` / `medium` / `high`), and outputs concrete WebIDL hardening hints (`[SecureContext]`, `[PermissionsPolicy="..."]`, rate-limit and quantization bounds).

5. **Desire-Path Crystallizer & Multi-Engine Graduation Scaffold Exporter (`src/spec-graduation.js`):**
   - **Desire-Path Crystallizer (`crystallizeDesirePaths`):** Clusters live zero-declaration `window.api.*` calls into a validated WebIDL specification (`slug`, `mount`, `transport`, dictionaries, enums, `EventTarget`/`AbortSignal` signatures, `sampleTest`, and `explainerMarkdown`).
   - **Multi-Engine Graduation Exporter (`generateEngineScaffolds`):** Exports starter patch sets for four targets from one validated WebIDL spec:
     - **Chromium / Blink (`blink`):** `third_party/blink/renderer/modules/<snake>/<snake>.idl`, `third_party/blink/public/mojom/<snake>/<snake>.mojom` (narrowed transport verbs, never arbitrary OS escapes), and a `runtime_enabled_features.json5` entry.
     - **Web Platform Tests (`wpt`):** `idlharness.https.window.js` and `functional.https.window.js`.
     - **Ladybird `LibWeb` (`ladybird`):** `Libraries/LibWeb/<Pascal>/<Pascal>.idl` and `.cpp` with verbatim numbered spec-step placeholders and `// AD-HOC:` transport markers.
     - **TinyBrowser Rust + QuickJS-ng (`tinybrowser`):** `crates/tinybrowser-js/src/bindings/<snake>.rs` registering the WebIDL object onto QuickJS-ng `navigator`/`window` over narrowed async host bridge traits compatible with native builds and WASI Preview 2 `@tinybrowser/wasm`.
   - **Verifier Roadmap (`@tinybrowser/wasm`):** The current verifier tier runs in fast mocked `node:vm` sandboxes. Because [TinyBrowser](./05-llm-spec-prototyping-targets.md#4-embeddable-micro-engine-target-tinybrowser) compiles Blitz (DOM), Taffy (layout), Stylo (CSS), and QuickJS-ng into a WASI Preview 2 component (`@tinybrowser/wasm`) speaking native CDP/BiDi, replacing mocked DOM/Worker globals with an embedded `@tinybrowser/wasm` instance enables real HTML parsing, selector matching, attribute reflection, and event dispatch inside Node or browser-hosted spec previews without launching a full Chromium binary.

### Layer 3 — Expanded CDP Injection Surfaces (`src/surface-synthesizer.js`)

6. **Origin Trial Simulator & Worker Exposure Verifier:**
   - **Origin Trial Bundle (`validateTargetOrigin`, `buildOriginTrialBundle`):** Validates target origins strictly (`https://...` or loopback `http://127.0.0.1[:port]` / `http://localhost[:port]`; rejects `javascript:`, `data:`, `file:`, non-loopback `http:`, wildcards, and embedded credentials). Produces a self-contained IIFE for `Page.addScriptToEvaluateOnNewDocument` that installs verified `lastSynthesis.code` entries, isolates per-shim exceptions, applies optional override snippets, and records `{ targetOrigin, installedMounts, visibilityState, cspMetaPresent, installedAt }` to `window.__specOriginTrialDiagnostics`.
   - **Worker Exposure Verifier & RPC Bridge (`verifyWorkerExposure`, `buildWorkerBridgeSnippet`):** Executes a shim inside a Worker-only `node:vm` sandbox (`WorkerGlobalScope`, `self`, `globalThis`, `WorkerNavigator` without `userActivation`, and no `window`, `document`, or `HTMLElement` globals). Combines static code analysis (`window.`, `document.`, `HTMLElement`, `navigator.userActivation`, `CustomEvent`) with runtime execution and smoke invocations to report `{ workerCompatible, errors, warnings, mainThreadAssumptions, assertions }`. `buildWorkerBridgeSnippet(mount)` generates a main-thread `Worker` + `postMessage` proxy forwarding allowlisted host RPC calls and cleaning up subscriptions on worker termination or error.

7. **Shadow DOM Custom Element Synthesizer & Proposed HTTP Response Header Policy Evaluator:**
   - **Custom Element Synthesizer (`synthesizeElementSpec`, `verifyCustomElementCode`):** Strictly validates custom element tag names against the WHATWG HTML rule (`/^[a-z][a-z0-9._-]*-[a-z0-9._-]*$/` excluding reserved MathML/SVG names such as `annotation-xml`, `color-profile`, `font-face`, and `missing-glyph`). Synthesizes self-contained IIFEs using `attachShadow({ mode: "open" })`, `attachInternals?.()`, `observedAttributes`, and `customElements.define(...)`, enforcing DOM construction exclusively through `document.createElement`, `textContent`, `setAttribute`, and `replaceChildren`. Both static analysis and runtime DOM-mock property traps reject any HTML string-injection sink.
   - **Proposed HTTP Response Header Policy Evaluator (`evaluateCustomResponseHeaders`):** Case-insensitively matches proposed response headers (`Capability-Policy`, `Permissions-Policy`, `Accept-CH`, `Sec-CH-*`) against `{ name, directive, action }` rules, computes structured `policyFlags` (`headers`, `actions`, `allowed`, `denied`, `clientHints`), and emits a pre-document IIFE that deep-freezes `window.__specHeaderPolicy` (`configurable: false, writable: false`) before author scripts execute.

---

## 3. Eight-Layer macOS Hardware, OS & Native App-Layer Integrations Catalog

Building from the initial four hardware transports (`ble-gatt`, `macos-haptics`, `macos-thermal`, `macos-ambient-light`), `experiments/spec-runtime/` now ships **18 host transports** (16 macOS/cross-OS transports spanning Layers A–H plus 2 Windows/Linux platform-specialist transports in Section 4B) and **6 compiled macOS Swift helpers**, alongside the remaining cataloged native backlog.

Every transport in this catalog follows the same two-half security invariant defined in [06-runtime-capability-synthesis.md](./06-runtime-capability-synthesis.md#2-two-half-security-architecture--runtime-pipeline) and [03-native-escape-hatch.md](./03-native-escape-hatch.md): **fixed-argv compiled native helpers, picker-first mediation, host-side quantization, explicit per-origin consent, and zero raw script or shell injection**.

### Layer A–H Implementation Status & Native Backlog

`experiments/spec-runtime/` currently implements **18 host transports** (`experiments/spec-runtime/src/transports/`: 16 macOS/cross-OS transports mapped to Layers A–H below + 2 Windows/Linux specialist transports in Section 4B) backed by **6 compiled macOS Swift helpers** (`experiments/spec-runtime/helpers/`), surfaced in `demos/os-capabilities.html` (5 tabs) and the 4 multi-API testbeds (`demos/app-*.html`). The remaining cataloged macOS/OS primitives are tracked explicitly as a native backlog below.

| Layer | Implemented Transport(s), Helpers & UI Surfaces | Cataloged Native Backlog (Not Yet Implemented as Native Helpers) |
| --- | --- | --- |
| **Layer A — App Intents & Automation** | `src/transports/os-app-intents.js` (`os-app-intents`, allowlisted actions + macOS `shortcuts list`); UI: `demos/os-capabilities.html` Tab 2 (`Discovery & Intents`), `demos/app-desk-control.html` | Native `AppIntents.framework` / `Shortcuts` / `ScriptingBridge` / `CoreSpotlight` Swift bridge |
| **Layer B — On-Device AI, Vision & Speech** | `src/transports/os-local-ai-vision.js` (`os-local-ai-vision`) + `helpers/macos-vision.swift` (`NaturalLanguage`, `Foundation`); UI: `demos/os-capabilities.html` Tab 4 (`Local AI, Files & Continuity`), `demos/app-reader.html`, `demos/app-ai-studio.html` | Native `FoundationModels`, `CoreML` `.mlmodelc` runner, `Vision` image buffers, `Speech` (`SFSpeechRecognizer`) |
| **Layer C — Personal Data & App Scopes** | `src/transports/os-app-intents.js` (`calendar.readFreeBusyWindow` quantized 30-min slots, zero titles) and `src/transports/os-audio-state.js` (`os-audio-state`); UI: `demos/os-capabilities.html` Tabs 1 & 2, `demos/app-desk-control.html` | Native `EventKit`, `ContactsUI` (`CNContactPicker`), `PhotosUI` (`PHPickerViewController`) pickers |
| **Layer D — File System, Sync & Finder** | `src/transports/os-file-workspace.js` (`os-file-workspace`, jailed workspace, Finder tag metadata, QuickLook type metadata, reversible Trash/restore, `PathEscapeError` guard); UI: `demos/os-capabilities.html` Tab 4 (`Local AI, Files & Continuity`), `demos/app-ai-studio.html` | Native `FileProvider` sync state, `QuickLookThumbnailing` raster thumbnails, `FSEvents` |
| **Layer E — Continuity & Local Discovery** | `src/transports/os-mdns.js` (`os-mdns`, IP-redacted allowlisted services), `src/transports/os-continuity-network.js` (`os-continuity-network`, Handoff activity + concealed clipboard), `src/transports/os-app-intents.js` (`clipboard.copyConcealed`); UI: `demos/os-capabilities.html` Tabs 2 & 4, `demos/app-desk-control.html` | Continuity Camera sheet, AirDrop / `NSSharingServicePicker` |
| **Layer F — Desktop Shell & Display UX** | `src/transports/os-desktop-shell.js` (`os-desktop-shell`, dock progress, global hotkeys + `ReservedHotkeyError`, native notifications) and `src/transports/os-display-geometry.js` (`os-display-geometry`) + `helpers/macos-display.swift` (`AppKit`, `CoreGraphics`, `Foundation`); UI: `demos/os-capabilities.html` Tabs 1 & 3, `demos/app-reader.html`, `demos/app-desk-control.html` | `NSStatusBar`, `WidgetKit`, `ScreenCaptureKit`, `NSServices`, `AXUIElement` |
| **Layer G — Identity, Keys & Network Path** | `src/transports/os-biometrics-attest.js` (`os-biometrics-attest`, origin-scoped verification/signing) and `src/transports/os-continuity-network.js` (`readNetworkPath`, coarse flags with zero IPs/MACs/SSIDs); UI: `demos/os-capabilities.html` Tabs 3 & 4, `demos/app-desk-control.html` | Native `LocalAuthentication` Touch ID Swift helper, Secure Enclave Keychain, `PassKit` Wallet |
| **Layer H — Pro Media, Compute & Sensors** | `src/transports/ble-gatt.js` (`helpers/ble-gatt.swift`), `src/transports/macos-haptics.js` (`helpers/haptics.swift`), `src/transports/macos-thermal.js` (`helpers/thermal.swift`), `src/transports/macos-ambient-light.js`, `src/transports/os-accelerator.js` (`helpers/macos-accelerator.swift`), `src/transports/os-presence.js`, `src/transports/os-audio-state.js`, `src/transports/os-security-devices.js`; UI: hardware/proxy demos, `demos/os-capabilities.html` Tabs 1 & 3, `demos/app-workout.html`, `demos/app-reader.html`, `demos/app-ai-studio.html`, `demos/app-desk-control.html` | `CoreMIDI` 2.0 UMP, live `CMHeadphoneMotionManager` Swift helper, native `CryptoTokenKit` / `IOHIDManager` |

### Layer A: App Intents, Shortcuts & Native App Composition

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Typed App Actions | `AppIntents.framework` (`AppIntent`, `AppEntity`, `AppShortcutsProvider`) | App Sandbox + explicit intent declaration; no arbitrary process spawning | Expose `listDeclaredIntents()` (allowlisted bundle IDs + parameter schemas) and `invokeIntent(id, typedParams)` gated by user activation + confirmation dialog. |
| User Automation Workflows | `Shortcuts` (`Shortcuts` URL/XPC runner, `shortcuts list/run` allowlist) | Automation TCC (`NSAppleEventsUsageDescription`) + user-selected shortcut | Picker-first grant returning an opaque handle for one user-chosen shortcut with JSON input/output schema; never accept raw shortcut source or arbitrary names. |
| Structured Native App Control | `ScriptingBridge` (`SBApplication` with generated typed headers) | Per-target-app Automation TCC (`kTCCServiceAppleEvents`) | Compile narrow per-app adapters (e.g., Keynote slide state, Mail draft composer) exposing 3–5 fixed verbs; never pass raw AppleScript/JXA strings. |
| Local Item Discovery | `CoreSpotlight` (`CSSearchableIndex`, `CSUserQuery`) | App-scoped index by default; full Spotlight requires user-mediated picker | Host-side search picker returning selected item metadata (title, UTI, opaque token) rather than streaming unredacted index results to web origins. |

### Layer B: On-Device Apple Intelligence, Vision, Speech & Language

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| On-Device Foundation Models | `FoundationModels` (`SystemLanguageModel`, `LanguageModelSession`, guided `@Generable` output) | On-device execution; system model availability and entitlement check | Fixed RPC methods (`availability()`, `generateStructured(prompt, jsonSchema, budget)`) with token/time quotas, `AbortSignal`, and no host filesystem/tool access. |
| Hardware-Accelerated Inference | `CoreML` (`MLModel`, `MLComputeUnits`, Neural Engine / Metal) | Local model bundle verification (SHA-256 digest) | Load only pre-verified `.mlmodelc` packages by digest; validate tensor shapes and cap memory/execution time per inference call. |
| Image OCR, Barcodes & Saliency | `Vision` (`VNRecognizeTextRequest`, `VNDetectBarcodesRequest`, `VNGenerateForegroundInstanceMaskRequest`) | Operates on caller-supplied image buffers; no ambient screen/camera capture | Accept bounded `ArrayBuffer`/PNG/JPEG payloads (size cap) and return structured bounding boxes/text strings with zero network egress. |
| Local Translation & NLP | `Translation` (`TranslationSession`), `NaturalLanguage` (`NLLanguageRecognizer`, `NLTagger`, `NLEmbedding`) | On-device language pack availability | Stateless text-in/text-out verbs (`detectLanguage`, `translate`, `tokenize`, `embed`) with byte limits and rate limits. |
| Speech Recognition & Synthesis | `Speech` (`SFSpeechRecognizer`, on-device `requiresOnDeviceRecognition = true`), `AVSpeechSynthesizer` | Microphone + Speech Recognition TCC (`NSSpeechRecognitionUsageDescription`) | Explicit on-device-only flag, visible recording indicator, user activation required to start, and immediate teardown on `AbortSignal` or tab hide. |

### Layer C: Personal Data & Apple App Scopes

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Calendar Free/Busy & Event Creation | `EventKit` (`EKEventStore`, write-only `requestWriteOnlyAccessToEvents`) | Calendar TCC (write-only vs. full access) | Default to **free/busy window quantization** (e.g., 15-minute busy booleans with zero titles/attendees) and host-mediated event-creation sheets rather than raw calendar dumps. |
| Contact Selection | `ContactsUI` (`CNContactPicker`) / `Contacts` | Picker-mediated selection avoids broad Contacts TCC grant | Picker-first RPC (`pickContacts({ fields: ["name", "email"] })`) returning only user-checked fields for selected contacts; never expose `enumerateContacts`. |
| Photo & Video Selection | `PhotosUI` (`PHPickerViewController`) | Out-of-process system picker; zero Photos library TCC required | Open system picker with media-type and selection count caps; stream selected assets via scoped temporary blobs with stripped EXIF/GPS unless explicitly opted in. |
| Music & Audio Recognition | `MusicKit`, `MPNowPlayingInfoCenter`, `ShazamKit` (`SHSession`) | Media & Apple Music TCC; Microphone TCC for ShazamKit | Read-only quantized playback metadata (`playing` state, duration bucket) or single-shot user-initiated `identifyTrack()` returning catalog ID only. |

### Layer D: File System, Cloud Sync & Finder

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Cloud Storage Sync Status | `FileProvider` (`NSFileProviderManager`, sync state queries) | App Group / user-granted security-scoped bookmarks | Query sync/eviction state (`local`, `cloud-only`, `syncing`) only for handles already granted via an OS file picker. |
| Finder Tags & Extended Attributes | `NSURLTagNamesKey`, `getxattr` / `setxattr` (allowlisted `com.apple.metadata:_kMDItemUserTags`) | Security-scoped URL for user-chosen file/folder | Restrict `xattr` reads/writes strictly to Finder tag lists on user-picked handles; block arbitrary quarantine or executable attribute modification. |
| Native Thumbnails & Quick Look | `QuickLookThumbnailing` (`QLThumbnailGenerator`), `QLPreviewPanel` | Runs thumbnail extensions out-of-process; scoped to picked handles | Return bounded raster thumbnails (`maxWidth <= 512`) or open modal `QLPreviewPanel` for an opaque file handle without revealing full host paths. |
| Scoped Directory Watch | `FSEvents` (`FSEventStreamCreate` on security-scoped directory) | User-chosen directory via `NSOpenPanel` | Emit relative path change events (`created`, `modified`, `renamed`, `deleted`) coalesced at `>= 250ms` latency; auto-stop on `AbortSignal` or unload. |
| Safe Deletion | `FileManager.default.trashItem(at:resultingItemURL:)` | Security-scoped handle + user confirmation | Reversible move-to-Trash verb only; never expose permanent `unlink`/`rm -rf` over arbitrary paths. |

### Layer E: Continuity, Cross-Device & Local Ecosystem

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Cross-Device Handoff | `NSUserActivity` (`isEligibleForHandoff`, `webpageURL`, bounded `userInfo`) | Requires HTTPS origin + Apple ID Handoff enabled | Allow origins to publish only their own `https:` URL plus a small JSON state object (`<= 4 KB`); never read other apps' activities. |
| Concealed & Transient Clipboard | `NSPasteboard` (`org.nspasteboard.ConcealedType`, `org.nspasteboard.TransientType`, `changeCount`) | macOS pasteboard access notices + user activation | Write-only `writeSensitiveText(text, { concealed: true, ttlMs })` under transient user activation so password managers and clipboard histories skip recording; never poll reads in background. |
| Continuity Camera | `NSResponder.validRequestor` / Continuity Camera import menu (`Import from iPhone/iPad`) | System-mediated capture UI; no persistent macOS camera TCC | Trigger native OS capture sheet (`captureDocumentScan()` / `capturePhoto()`) returning a single raster/PDF blob after user confirmation. |
| AirDrop & System Share Sheet | `NSSharingService` / `NSSharingServicePicker` | Out-of-process share picker; target device list never exposed to web | Invoke anchored share sheet with bounded title/URL/file payload under user activation; return only `{ completed: boolean }`. |
| Local Service Discovery | `Network.framework` (`NWBrowser` for Bonjour/mDNS `_service._tcp`) | Local Network TCC (`NSLocalNetworkUsageDescription`) | Restrict service types to an explicit allowlist and mediate selection through a host device picker so pages cannot fingerprint all LAN hosts. |

### Layer F: Desktop Shell, Windowing & System UX

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Menu Bar Status Item | `NSStatusBar` / `NSStatusItem` | Per-origin icon/menu budget; cleared on page unload | Fixed-schema status item (monochrome template icon, short title `<= 16` chars, static menu items emitting click events); no arbitrary AppKit views. |
| Dock Badge & Attention | `NSApplication.dockTile` (`badgeLabel`, `requestUserAttention`) | Bounded string (`<= 8` chars); rate-limited attention bounce | `setBadge(text)` / `clearBadge()` tied to origin lifecycle; cleared when tab closes. |
| Desktop Widgets | `WidgetKit` (`WidgetCenter.shared.reloadTimelines`) | App Group shared snapshot JSON | Write a bounded declarative widget snapshot (`<= 16 KB`, schema-validated) and trigger rate-limited timeline reloads. |
| Global Shortcuts | `CGEvent` / `Carbon` `RegisterEventHotKey` (or `MASShortcut`-style registration) | User-confirmed shortcut binding; no global keylogging | Register only explicit chord combinations approved in a host confirmation sheet; deliver boolean activation events, never raw keystrokes. |
| System Services Menu | `NSServices` (`NSApplication.servicesProvider`) | User explicitly selects text/file and invokes service | Forward only the user-selected payload when the user triggers the registered service item. |
| Window & Display Capture | `ScreenCaptureKit` (`SCContentSharingPicker`, `SCStream`) | Screen Recording TCC + mandatory system picker | Picker-only stream selection (`SCContentSharingPicker`) with OS capture indicator and automatic pause on revocation. |
| Display Notch & EDR Headroom | `NSScreen` (`auxiliaryTopLeftArea`, `safeAreaInsets`, `maximumExtendedDynamicRangeColorComponentValue`) | Quantized display geometry & EDR buckets | Quantize EDR headroom (`1.0`, `1.5`, `2.0`, `4.0+`) and safe-area inset ratios to prevent high-entropy monitor fingerprinting. |
| Accessibility Inspection | `AXUIElement` (opt-in assistive tooling only) | Accessibility TCC (`AXIsProcessTrusted`) | Restricted exclusively to explicit developer/assistive debugging profiles with per-session consent; disabled by default in standard web origins. |

### Layer G: Identity, Credentials, Wallet & Network State

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Local Biometric Verification | `LocalAuthentication` (`LAContext.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics)`) | Biometric prompt with origin + reason string shown by OS | Single-shot `verifyUserPresence(reason)` returning `{ verified: boolean, biometryType: "present" | "none" }` without leaking raw biometric data or hardware IDs. |
| Hardware-Backed Keys & Keychain | `Security.framework` (`SecKeyCreateRandomKey` on Secure Enclave, `SecItem*`) | Per-origin Keychain access group + user presence ACL | Origin-scoped non-exportable key handles (`createKey`, `sign(keyId, challenge)`, `deleteKey`); private key material never crosses into JS. |
| Wallet & Pass Provisioning | `PassKit` (`PKAddPassesViewController`, `PKPaymentAuthorizationController`) | System modal sheet + signed pass/merchant verification | Sheet-mediated pass preview/addition (`presentPass(signedPkpassBytes)`) returning `{ added: boolean }` without enumerating existing Wallet passes. |
| Network Path & Cost State | `Network.framework` (`NWPathMonitor`: `isExpensive`, `isConstrained`, `status`) | Coarse quantized network flags | Expose only coarse booleans (`online`, `expensive`, `constrained`, `interfaceBucket`)—never SSIDs, BSSIDs, IP addresses, or routing tables. |

### Layer H: Pro Media, Compute & Hardware Sensors

| Capability | macOS Frameworks & Primitives | TCC / Sandbox Boundary | Narrow Audited Host-Transport Design |
| --- | --- | --- | --- |
| Pro Audio Routing & Low-Latency I/O | `CoreAudio` (`AudioObjectGetPropertyData`, aggregate device sample-rate/buffer queries) | Microphone TCC for capture; picker-scoped device handles | Expose anonymized device handles (`device-1`) and discrete supported sample rates (`44100`, `48000`, `96000`) after user selection. |
| MIDI 2.0 Universal MIDI Packets | `CoreMIDI` (`MIDIClientCreateWithBlock`, `MIDIProtocolID._2_0`, UMP endpoints) | Explicit SysEx / MIDI 2.0 per-origin consent | Stream UMP packets for user-selected endpoints only, with per-endpoint disconnect cleanup and `AbortSignal`. |
| Spatial Headphone Motion | `CoreMotion` (`CMHeadphoneMotionManager`) | Motion & Fitness TCC + user activation | Rate-capped (`<= 60 Hz`), rounded quaternion orientation stream paused automatically when tab visibility is `hidden`. |
| Metal Unified Memory Budget | `Metal` (`MTLDevice.recommendedMaxWorkingSetSize`, `currentAllocatedSize`) | Coarse memory pressure buckets | Quantize working-set headroom into coarse buckets (`low`, `moderate`, `high`, `abundant`) instead of exact byte totals to limit hardware fingerprinting. |
| User Presence, Idle & Focus State | `CGSessionCopyCurrentDictionary`, `IOHIDSystem` `HIDIdleTime`, Focus/DND status | Coarse state buckets; minimum idle threshold (`>= 60s`) | Report only `{ locked: boolean, idleBucket: "active" | "idle-1m" | "idle-5m+", focusActive: boolean }`—never exact keystroke timestamps or Focus mode names. |
| Baseline Hardware Transports | `ProcessInfo.thermalState` + `pmset`, `NSHapticFeedbackManager`, `ioreg` ambient lux, `CoreBluetooth` (`180D`/`2A37`) | Per-origin consent, `userActivation` + 50 ms cooldown for haptics, 5 lux buckets | Implemented alongside 12 extended `os-*.js` transports and 2 Windows/Linux specialist transports (18 transports + 6 Swift helpers total) in `experiments/spec-runtime/src/transports/` and `experiments/spec-runtime/helpers/`. |
| Smart Cards & Raw HID Peripherals | `CryptoTokenKit` (`TKSmartCardSlotManager`), `IOKit` `IOHIDManager` | Input Monitoring / SmartCard reader consent + VID/PID picker | Picker-only device selection filtered by declared usage page / AID; block keyboard/mouse HID usage pages to prevent keylogging. |

---

## 4. Cross-Platform Demo Harness Matrix (macOS vs. Windows vs. Linux)

To keep synthesized WebIDL specs portable across Chromium desktop platforms, each host transport should present an identical JSON-RPC schema while swapping only the OS helper backend:

| Capability Domain | macOS Helper Backend | Windows Helper Backend (WinRT / Win32) | Linux Helper Backend (D-Bus / Portals / Kernel) | Shared Transport Invariant |
| --- | --- | --- | --- | --- |
| **Thermal & Power** (`macos-thermal` -> `host-thermal`) | `ProcessInfo.thermalState` + `pmset -g batt` | `Windows.System.Power.PowerManager` + WMI/thermal zone (`CallNtPowerInformation`) | `/sys/class/thermal/thermal_zone*` + UPower D-Bus (`org.freedesktop.UPower`) | Normalize to 4 discrete levels (`nominal`, `fair`, `serious`, `critical`) + coarse battery percent. |
| **Tactile / Haptics** (`macos-haptics` -> `host-haptics`) | `NSHapticFeedbackManager` (Force Touch trackpad) | `SimpleHapticsController` (`Windows.Devices.Haptics`) / `XInputSetState` | `evdev` force-feedback (`FF_RUMBLE` / `FF_PERIODIC`) on permitted controller/touchpad | Allowlisted discrete patterns only; require `userActivation` and `>= 50ms` host cooldown. |
| **Ambient Light** (`macos-ambient-light` -> `host-ambient-light`) | `ioreg` AppleLMU / display brightness | `Windows.Devices.Sensors.LightSensor` | `iio-sensor-proxy` D-Bus (`net.hadess.SensorProxy.LightLevel`) | Quantize raw lux to 5 coarse buckets (`5`, `30`, `180`, `650`, `2500`) inside the host helper. |
| **BLE GATT** (`ble-gatt`) | `CoreBluetooth` (`CBCentralManager`) + 0x2A37 simulator | `Windows.Devices.Bluetooth.GenericAttributeProfile` (`GattDeviceService`) | BlueZ D-Bus (`org.bluez.Adapter1`, `GattCharacteristic1`) | Allowlisted service/characteristic UUIDs + deterministic offline simulator fallback. |
| **App Intents & Automation** | `AppIntents.framework`, `Shortcuts`, typed `ScriptingBridge` | App Actions on Windows (`AppActionProvider`) / COM typed adapters | Freedesktop D-Bus activation / `xdg-desktop-portal` intent actions | Typed allowlisted verbs with picker confirmation; zero raw shell/script execution. |
| **On-Device ML, Vision & Speech** | `FoundationModels`, `CoreML`, `Vision`, `Speech` | Windows AI Foundry / DirectML / `Windows.Media.Ocr` / `SpeechRecognizer` | ONNX Runtime (Vulkan/ROCm/CPU), PipeWire + local Whisper/Vosk daemon | Bounded input sizes, explicit local-only execution mode, `AbortSignal` cancellation. |
| **Personal Data Pickers** | `EventKit` free/busy, `CNContactPicker`, `PHPickerViewController` | `ContactPicker`, `AppointmentManager`, `FileOpenPicker` | `xdg-desktop-portal` FileChooser + Evolution Data Server free/busy bridge | Picker-first mediation returning only selected fields/windows; no bulk enumeration. |
| **File System, Sync & Trash** | `FileProvider`, `QuickLookThumbnailing`, `FSEvents`, `trashItem` | Cloud Filter API (`CfApi`), `IShellItemImageFactory`, `ReadDirectoryChangesW`, `IFileOperation` Recycle Bin | `gio trash`, `org.freedesktop.thumbnails.Thumbnailer1`, `inotify` / `fanotify` | Security-scoped user-picked handles only; reversible Trash only. |
| **Continuity, Clipboard & mDNS** | `NSUserActivity`, `NSPasteboard` concealed/transient, `NWBrowser` | `ClipboardContentOptions` (`IsAllowedInHistory = false`), `DeviceInformation` DNS-SD | Wayland/X11 clipboard (`x-kde-passwordManagerHint`), Avahi D-Bus (`org.freedesktop.Avahi`) | Sensitive clipboard write-only with history-exclusion hint; picker-mediated mDNS discovery. |
| **Shell, Tray, Capture & EDR** | `NSStatusBar`, `ScreenCaptureKit`, `NSScreen` EDR | `Shell_NotifyIcon`, `Windows.Graphics.Capture`, `DisplayInformation.GetAdvancedColorInfo()` | StatusNotifierItem D-Bus, `org.freedesktop.portal.ScreenCast` + PipeWire, Wayland `wp_color_management_v1` | System picker for screen capture; quantized display EDR/safe-area buckets. |
| **Biometrics, Keys & Network Path** | `LocalAuthentication`, Secure Enclave `SecKey`, `NWPathMonitor` | `UserConsentVerifier` (Windows Hello), CNG/TPM KSP, `NetworkInformation.GetInternetConnectionProfile()` | `fprintd` / Polkit, TPM2 PKCS#11 / `org.freedesktop.secrets`, NetworkManager `Metered` D-Bus | Non-exportable origin-scoped keys; coarse network cost/status booleans only. |
| **Pro Audio, MIDI 2.0, HID & SmartCard** | `CoreAudio`, `CoreMIDI` 2.0, `IOHIDManager`, `CryptoTokenKit` | WASAPI, Windows MIDI Services (MIDI 2.0 UMP), Win32 Raw Input / HID, `winscard.dll` | PipeWire, ALSA UMP (`snd_ump`), `hidraw` via portal, `pcscd` (PC/SC) | User-picked device handles, keyboard/mouse HID exclusion, automatic teardown on unload. |

### 4B. Platform-Specialist Capabilities (Windows & Linux — No Forced Lowest-Common-Denominator)

Cross-platform web APIs benefit from shared transport contracts where OS semantics align, but desktop platforms also expose distinct OS primitives that do not need forced lowest-common-denominator parity before prototyping. Platform-specialist transports execute natively when running on their target OS (`nativePlatform`) and expose an explicit `{ simulated: true, nativePlatform, hostPlatform }` cross-host simulator on other operating systems so WebIDL ergonomics, permission boundaries, and failure modes remain testable from any developer workstation without crashing.

- **Windows Specialist Transport (`win-shell-npu`, `experiments/spec-runtime/src/transports/win-shell-npu.js`, `demos/os-capabilities.html` Tab 5):**
  - **Implemented surface:** Taskbar progress overlay & badge (`IShellTaskbarList3` semantics: `setTaskbarOverlay` validating `WIN_PROGRESS_STATES`, `0..1` progress bounds, and 8-character badge caps), allowlisted Jump List tasks (`setJumpList` enforcing `WIN_ALLOWED_APP_ACTIONS` and rejecting arbitrary executables with `ActionNotAllowed`), WinRT App Actions (`listAppActions` / `invokeAppAction` gated by transient `userActivation` and refusing unlisted commands such as `powershell.exec` or `cmd.exe`), quantized Copilot+ NPU / DirectML budget (`readNpuBudget` reporting coarse `none` / `baseline` / `copilot-plus-40tops` tiers), and write-only Recall-excluded clipboard (`writeRecallExcludedClipboard` setting `IsAllowedInHistory = false`, `IsRoamable = false`, `excludeFromRecall = true` under user activation with zero prior-clipboard leakage).
  - **Cataloged Windows-only native backlog:** Windows Hello `UserConsentVerifier` + TPM KSP attestation, Cloud Filter `CfApi` hydration state, Windows Ink (`InkCanvas` / `InkStroke`), and WinUI Acrylic/Mica backdrop cues.
- **Linux Specialist Transport (`linux-portal-pipewire`, `experiments/spec-runtime/src/transports/linux-portal-pipewire.js`, `demos/os-capabilities.html` Tab 5):**
  - **Implemented surface:** `xdg-desktop-portal` capability discovery (`getPortalCapabilities` reporting sandbox mode `flatpak`/`snap`/`host` and portal availability), anonymized PipeWire media graph inspection (`listPipeWireNodes` via guarded `pw-dump` / simulator with zero hardware serial numbers or MAC addresses), Wayland protocol capability flags (`readWaylandSession`: `wp_color_management_v1`, `ext-idle-notify-v1`, fractional scale), and D-Bus MPRIS media metadata publication (`publishMprisMetadata`).
  - **Cataloged Linux-only native backlog:** `systemd-run --user` + `bwrap` fenced sidecars ([03-native-escape-hatch.md](./03-native-escape-hatch.md)), `xdg-desktop-portal` ScreenCast / GlobalShortcuts / Secret / FileChooser native bridges, `evdev` controller force-feedback, `v4l2loopback` virtual sinks, and `org.freedesktop.secrets`.

---

## 5. Chrome DevRel DX Friction Log, Feature Packets & Multi-API App Testbeds

Single-API quickstart demos confirm basic happy-path binding, but realistic web applications combine multiple capabilities under changing visibility, permission, accessibility, and user-activation states. To surface integration defects early, `experiments/spec-runtime/` implements the persistent Feature Packet, Friction Log, and Pre-Review Rehearsal loop defined in [chrome-devrel-skill](https://github.com/paulkinlan/chrome-devrel-skill) (`src/devrel-packet.js`) alongside four multi-API application testbeds.

### Persistent Feature Packets & Exact Friction-Log Arithmetic (`src/devrel-packet.js`)

- **Feature Packet Store (`.cache/devrel-packets/<slug>.json`):** `createEmptyFeaturePacket`, `listFeaturePackets`, `getFeaturePacket`, `saveFeaturePacket`, and `recordFrictionItem` persist `schemaVersion: 1` packets keyed by strict slug (`/^[a-z0-9][a-z0-9-]{0,63}$/`). Every packet tracks all 10 canonical readiness dimensions (`problemValidity`, `endUserImpact`, `developerDemand`, `apiErgonomics`, `interoperability`, `accessibilityPrivacySecurity`, `frameworkServerIntegration`, `docsAndSamples`, `supportability`, `measurement`) initialized to `"unknown"` and restricted to `["supported", "partial", "unknown", "contradicted", "not-relevant"]`. `recordFrictionItem` assigns sequential stable IDs (`FRIC-001`, `FRIC-002`, ...) and appends each update to `history[]`.
- **Exact Friction-Log Denominators (`computeFrictionDenominators`):** Enforces strict separation between observed test evidence and unverified concerns:
  - Items with `sourceClass === "hypothesis/question"` remain strictly outside all execution denominators and are counted separately in `hypothesesCount`.
  - Observed inventory checks (`discovered-during-run` and `external-report` items with `testResult`) obey `inventoryTotal = pass + fail + blocked` and `inventoryTested = pass + fail`.
  - Resolution tracking obeys `resolved = verified`: items marked `open`, `disputed`, `fixed-unverified`, `blocked`, `decision-required`, or `accepted-risk` never enter the `resolved` count.
- **Automated 9-Check DX Integration Runner (`runDxFrictionCheck`):** Evaluates a synthesized shim in isolated `node:vm` sandboxes across nine integration checks:
  1. `discovery-feature-detection` — verifies clean absent-feature detection prior to load and full declared WebIDL surface presence after installation.
  2. `setup-permissions-denial` — verifies that denied host consent rejects with a structured `Error`/`DOMException` instead of silently succeeding or leaking handles.
  3. `first-success` — runs a baseline contract invocation against allowlisted transports.
  4. `lifecycle-abort-teardown` — verifies `AbortSignal` abort and idempotent `stop()`/`disconnect()` teardown leave zero active subscriptions.
  5. `cross-api-visibility` — probes subscription behavior when `document.visibilityState === "hidden"`.
  6. `cross-api-a11y-media` — checks runtime `matchMedia` handling or documented guidance for `forced-colors: active` and `prefers-reduced-motion: reduce`.
  7. `cross-api-user-activation` — flips `navigator.userActivation.isActive` from `true` to `false` across an async boundary (simulating actuation called from a BLE notification, timer tick, or observer callback) and records concrete cross-API friction when actuation fails with `UserActivationRequired` or bypasses activation checks.
  8. `edge-malformed-input` — verifies invalid enum values and null/malformed required arguments reject with `TypeError`.
  9. `fallback-graceful-degradation` — verifies structured `Error`/`TypeError`/`DOMException` recovery with zero leaked handles when a host backend is unavailable.
- **Pre-Review Rehearsal (`buildReviewRehearsal`):** Assembles a three-group benefit-cost ledger (`endUsers`, `developers`, `implementers`), six review-perspective matrices (`accessibility`, `privacyAndDataProtection`, `securityAndAbuse`, `standardsAndInteroperability`, `engineeringAndOperations`, `enterprise`), and honest `readinessUpdate` statuses using only observed evidence. Every rehearsal output explicitly sets `status: "pre-review-hypothesis"` and `isFormalApproval: false`, leaving untested dimensions `"unknown"` rather than substituting automated sandbox runs for formal accessibility, privacy, security, standards, or enterprise review.

### Four Real-World Multi-API App Testbeds

To evaluate cross-API ergonomics beyond isolated hardware demos, four multi-API application testbeds exercise concurrent transports, permission revocation, accessibility preferences, and async activation boundaries together:

| App Testbed | Composed Transports & Web APIs | Primary Cross-API Friction & DX Scenarios Exercised |
| --- | --- | --- |
| **`app-workout.html`** | `ble-gatt` + `macos-haptics` + `macos-thermal` + `os-audio-state` (`syncMicMute`) + `navigator.wakeLock` + `document.visibilityState` + `prefers-reduced-motion` | Asynchronous 750 ms callback probe triggers trackpad actuation (`macos-haptics.perform`) or mic mute (`os-audio-state.syncMicMute`) after transient user activation expires (`UserActivationRequired` trap) and logs directly to the embedded DX Friction Reporter; combines live BLE HR sparkline, Wake Lock, visibility pause/resume, thermal throttling, and reduced-motion cue downgrading. |
| **`app-reader.html`** | SRI-pinned `macos-ambient-light` + `os-presence` + `os-display-geometry` + `os-local-ai-vision` + `prefers-color-scheme` / `forced-colors` | Quantized ambient-light theme adaptation yields to OS `prefers-color-scheme` and `forced-colors: active` precedence, tames HDR display headroom, collapses distractions on OS Focus/DND transitions, and invokes local reading-level/entity helpers without network egress. |
| **`app-ai-studio.html`** | `os-accelerator` + `macos-thermal` + `os-local-ai-vision` (8 KB cap test) + `os-file-workspace` (jailed workspace + `PathEscapeError` test) + `deviceMemory` / `hardwareConcurrency` / `Save-Data` | Pairs quantized unified-memory/accelerator budgets and thermal snapshots with `InputTooLarge` (`> 8192 B`) and `PathEscapeError` (`../escape`) guard tests, reversible Trash/restore, browser hardware signals, and an inline End-User Cost & Control Ledger. |
| **`app-desk-control.html`** | `os-mdns` + `os-presence` + `os-app-intents` + `os-desktop-shell` + `os-continuity-network` + `os-biometrics-attest` + `os-security-devices` + `macos-haptics` + `BroadcastChannel` + Transport Sim fault recovery | Combines IP-redacted mDNS discovery, zero-title free/busy calendar windows, dock progress and hotkey registration (`ReservedHotkeyError` guard), zero-IP/MAC/SSID network path + concealed clipboard, attestation with haptic acknowledgement, FIDO2 presence vs. `flashFirmware` refusal (`OperationRefused`), multi-tab `BroadcastChannel` sync, and live Transport Sim fault injection/recovery. |

---

## 6. Pure Software Browser Primitives & CSS / UI Prototyping via HTML-in-Canvas

Not every web platform proposal requires a privileged host or OS transport. Future CSS layout, paint, animation, and UI proposals—alongside pure-JavaScript state and scheduling APIs—can be prototyped directly inside stock Chromium documents with zero OS bridge and without recompiling Blink C++.

### Prototyping Future CSS Layout, Paint & UI via HTML-in-Canvas & CSS Paint (`demos/primitive-lab.html`, `src/surface-synthesizer.js`)

HTML-in-Canvas (`<canvas content="drawable" layoutsubtree>`, `drawElementImage`, `updateElementGeometry`), `CSS.paintWorklet`, `CSS.registerProperty`, CSS Custom Highlights (`CSS.highlights`), and `ElementInternals` serve as a **rendering substrate** that lets teams prototype nearly any future CSS layout, paint, animation, or UI feature inside stock Chrome without recompiling Blink C++. Connecting Tiers 1–3 of [02-changing-the-renderer.md](./02-changing-the-renderer.md) with the component pattern catalog from [html-in-canvas.page](https://html-in-canvas.page/), [`src/surface-synthesizer.js`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/surface-synthesizer.js) exports `CSS_PRIMITIVE_PRESETS` and `synthesizeCssPrimitiveSpec` (surfaced interactively in [`demos/primitive-lab.html`](https://github.com/PaulKinlan/spec-runtime/blob/main/demos/primitive-lab.html)). All five presets validate WHATWG custom element tag names, reject CSS custom-property injection, enforce zero `innerHTML`/`outerHTML`/`insertAdjacentHTML` sinks in static and `node:vm` checks, and pair progressive enhancement with explicit fallback behavior:

| Preset | Substrate Mode | Rendering Substrate & Fallback Pattern |
| --- | --- | --- |
| **`canvas-slot`** | `html-in-canvas` | Shadow DOM adoption (`<canvas content="drawable" layoutsubtree>` wrapping `<div drawable><slot></slot></div>`), `ctx.drawElementImage(...)`, `canvas.onpaint`, and `showPlain()` fallback when `HTML-in-Canvas` is unavailable. |
| **`dom-lens`** | `html-in-canvas` | Interactive magnifier lens (`--lens-zoom`, `--lens-radius`, `--lens-mode`) syncing hit-testing via `canvas.updateElementGeometry` with `showPlain()` fallback. |
| **`physical-ui`** | `html-in-canvas` | Spring/cloth mesh deformation around live controls (`--spring-stiffness`, `--spring-damping`, `--mesh-amplitude`) with `canvas.updateElementGeometry` and automatic static `showPlain()` fallback under `prefers-reduced-motion: reduce`. |
| **`paint-worklet-bevel`** | `paint-worklet` | Typed properties registered via `CSS.registerProperty(...)` (`--bevel-radius`, `--bevel-accent`) paired with `CSS.paintWorklet` (`registerPaint(...)` via `Blob` URL) and plain CSS border/background fallback when `CSS.paintWorklet` is absent. |
| **`selection-fx`** | `custom-highlight` | Non-destructive text styling via `CSS.highlights` (`new Highlight(range)` + `::highlight(...)` stylesheet rules) and `ElementInternals`-compatible custom elements with clean fallback when `CSS.highlights` is absent. |

### Five Software-Only Browser Primitives (Zero OS Bridge)

Alongside pure-JS `focus-timer`, WebIDL API Studio (`STARTER_IDL_TEMPLATES`) and `demos/primitive-lab.html` include five software-only browser primitive templates that require zero host IPC:

- **`tc39-signals`:** Reactive state/computed/watcher graph for evaluating TC39 Signals ergonomics, cycle handling, and teardown without framework build steps.
- **`task-scheduler-pool`:** Prioritized asynchronous task scheduling pool with `AbortSignal` cancellation and concurrency bounds.
- **`dom-parts-template`:** Declarative DOM Part / template binding over live nodes using `document.createElement` and text nodes with zero HTML-string sinks.
- **`local-dp-telemetry`:** Client-side local differential-privacy telemetry enforcing a cumulative epsilon privacy budget and rejecting exhausted queries with `BudgetExceededError`.
- **`webmcp-tool-context`:** Tool registration and structured invocation prototype (`navigator.modelContext`) exposing an explicit `isPolyfill` flag so conformance suites can separate native browser behavior from polyfill behavior, connecting directly to the polyfill observability methodology in `/labs/platform-observability/spec-polyfill-browser/`.

---

## 7. Related Documents

- [01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md) — Interceptium/CDP response rewriting and `Runtime.addBinding` mechanics.
- [03-native-escape-hatch.md](./03-native-escape-hatch.md) — Privilege boundaries for native host helpers.
- [05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md) — Target matrix across Ladybird, Chromium + CDP/BiDi, Firefox Nightly, Servo, and TinyBrowser.
- [06-runtime-capability-synthesis.md](./06-runtime-capability-synthesis.md) — Core spec-runtime pipeline, declaration formats, and baseline hardware demos.
- [experiments/spec-runtime/README.md](../../experiments/spec-runtime/README.md) — Quickstart commands and local demo reference.
