# 08. Transports & Runtime Boundaries

This document explains two foundational questions in [`experiments/spec-runtime/`](../../experiments/spec-runtime/README.md):

1. **What is a Transport?**
2. **What is built at runtime inside Chrome vs. what must already exist in Node?**

---

## 1. What is a Transport?

A **Transport** is a pre-written, pre-audited Node.js module in [`experiments/spec-runtime/src/transports/`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/transports/index.js) that exposes a narrow, fixed set of RPC methods and event subscriptions to a web page.

The prototype enforces a **Two-Half Security Split** between untrusted JavaScript running inside Chrome and trusted host code running in Node:

```mermaid
flowchart LR
  subgraph Browser["Untrusted Half: Chrome Renderer Sandbox"]
    Page["Web Page / App Code"]
    Shim["Runtime-Synthesized JS Shim\n(navigator.* or window.api.*)"]
    Bridge["CDP Runtime.addBinding\n(__specHostRpc)"]
    Page --> Shim --> Bridge
  end

  subgraph Host["Trusted Half: Node Host Process (Pre-Audited)"]
    Router["TransportRouter\n(src/transports/index.js)\nOrigin allowlist + Per-origin consent"]
    MW["Transport Middleware\n(src/transport-middleware.js)\nRecord/Replay + Faults + Entropy Telemetry"]
    Mod["Host Transport Module\n(src/transports/*.js)\nValidation + Quantization + Cooldowns + Blocklists"]
    OS["Fixed-argv Swift Helper / OS CLI\n(helpers/*.swift, pmset, ioreg, scutil, dns-sd)\nor Deterministic Host Simulator"]
    Router --> MW --> Mod --> OS
  end

  Bridge -- "JSON-RPC { transport, method, params }" --> Router
  OS -- "Quantized / sanitized JSON" --> Mod --> MW --> Router -- "Promise / Subscription Event" --> Bridge
```

### Why the Two Halves Stay Separate

- **Browser half (untrusted, runtime-synthesized):** JavaScript shims mounted on `navigator.*`, `window.*`, or `window.api.*` are synthesized on demand from `<script type="text/spec">`, SRI-pinned `<link rel="capability-spec">`, WebIDL Studio, or zero-declaration Proxy traps. This code runs exclusively inside Chrome's renderer sandbox. Even if a model emits buggy code or a page supplies adversarial spec text, the browser half has no direct access to the filesystem, shell, Bluetooth stack, or OS frameworks.
- **Host half (trusted, pre-audited):** Every privileged call crosses Chrome DevTools Protocol (`Runtime.addBinding` -> `__specHostRpc`) or local loopback HTTP (`POST /api/transport-call`) into `TransportRouter` (`src/transports/index.js`) and one of the registered Transport modules (`src/transports/*.js`). Before touching any OS binary or returning data, the host half enforces:
  - **Origin allowlists:** Rejects unapproved origins (`OriginNotAllowed`).
  - **Explicit per-origin consent:** Prompts in the CLI or browser Consent Action Banner unless `--auto-grant` / `SPEC_AUTO_GRANT=1` is enabled (`ConsentDenied` / `ConsentRevoked`).
  - **Transient user activation:** Gates actuation and sensitive writes (`macos-haptics`, `os-app-intents`, `os-biometrics-attest`, `os-audio-state.syncMicMute`, `win-shell-npu`) on `userActivation === true` (`UserActivationRequired`).
  - **Cooldowns and rate limits:** Enforces per-origin minimum intervals (for example 50 ms haptics cooldown, 500 ms biometric attestation cooldown).
  - **Host-side quantization and redaction:** Buckets raw lux readings to 5 discrete levels, quantizes thermal/accelerator/network outputs into coarse tiers, strips IP addresses/MACs/SSIDs from mDNS and network status, and omits calendar event titles.
  - **Path jailing and command blocklists:** Blocks path traversal (`PathEscapeError` on `../escape`), rejects disallowed shell commands (`shell.exec`, `powershell.exec`, `cmd.exe`), refuses reserved OS hotkeys (`Cmd+Q` -> `ReservedHotkeyError`), and refuses destructive hardware operations (`flashFirmware` -> `OperationRefused`) before touching the OS.

---

## 2. What Is Built at Runtime vs. What Must Already Exist in Node?

| Capability Category | Built at Runtime? | Execution Boundary & Notes |
| --- | --- | --- |
| **Pure software & browser-only APIs** (`focus-timer`, `tc39-signals`, `task-scheduler-pool`, `dom-parts-template`, `local-dp-telemetry`, `webmcp-tool-context`, CSS `paintWorklet`, Shadow DOM / `ElementInternals`, HTML-in-Canvas wrappers) | **Yes — 100% built at runtime** (`transport: "pure-js"`) | Runs strictly inside Chrome's renderer sandbox with zero Node RPC calls and zero host privileges. |
| **New JS / WebIDL API shapes & ergonomics over existing Transports** (redesigning `navigator.*` or `window.api.*` methods, `EventTarget` vs. callback `Observer`, `AbortSignal` flows) | **Yes — 100% built at runtime** | Synthesized in the browser half and verified in `node:vm` against fixed, pre-audited host RPC verbs. |
| **Proposed HTTP response headers** (`Capability-Policy`, `Permissions-Policy`, `Connection-Allowlist`, `Accept-CH`, `Sec-CH-*`) | **Yes — simulated at runtime** | Intercepted and evaluated during CDP `Fetch.requestPaused` via `evaluateCustomResponseHeaders` (`src/surface-synthesizer.js`), freezing `window.__specHeaderPolicy` before page scripts run. |
| **Brand-new OS, hardware, or server-side host capabilities** (new macOS/Windows/Linux system frameworks, raw peripheral access, host filesystem/IPC bindings) | **Off by default — pre-built in Node, or opt-in modular synthesis after human review** (`--allow-host-synthesis`) | Untrusted page loads never auto-generate or execute arbitrary Node/native code (blocking prompt-injected host RCE). New host capabilities either ship as reviewed `src/transports/*.js` modules, run inside isolated `L1.5` `bwrap`/WASI fenced sidecars ([03-native-escape-hatch.md](./03-native-escape-hatch.md)), or are drafted via the constrained `ctx.*` primitive kit and explicitly approved by a human before hot-mounting (Section 5). |

---

## 3. Anatomy of a Transport (`src/transports/*.js`)

Every Transport module exports an object (and factory function for unit tests) conforming to a uniform interface:

- `name`: Unique transport identifier (for example `"macos-haptics"` or `"os-desktop-shell"`).
- `schemaVersion`: Schema version (`1` / `"1"`).
- `description`: Short plain-text summary shown in `/api/transports` and consent prompts.
- `schemaText`: Canonical RPC verb and payload schema injected into browser-side synthesis prompts so synthesized shims call only real verbs and parameter names.
- `call(method, args)`: Async request/response handler validating arguments, enforcing security/rate/activation guards, and returning sanitized JSON.
- `subscribe(eventOrMethod, paramsOrHandler, maybeHandler, maybeSignal)` (optional): Streaming subscription handler returning an idempotent unsubscribe function.

### End-to-End Walkthrough: `os-desktop-shell.setDockProgress`

1. **Page / Playground Call:** Browser code calls either a synthesized WebIDL method (e.g. `navigator.desktopShell.setDockProgress({ progress: 0.65, badge: "2" })`), `window.__specRuntimeCall("os-desktop-shell", "setDockProgress", { progress: 0.65, badge: "2" })` over CDP, or the direct HTTP fallback `POST /api/transport-call` with `{ "transport": "os-desktop-shell", "method": "setDockProgress", "params": { "progress": 0.65, "badge": "2" } }`.
2. **Router Gate (`src/transports/index.js`):** `TransportRouter.call(origin, transportName, method, params)` checks the origin allowlist, looks up the registered transport in `DEFAULT_TRANSPORTS`, and enforces per-origin consent via `requireConsent(...)` (emitting `consent-granted`, `consent-auto-granted`, or prompting the browser Consent Banner / CLI).
3. **Middleware Hook (`src/transport-middleware.js`):** `createTransportMiddleware` intercepts the call to apply active fault presets (`FAULT_PRESETS` such as `permission-revoked` or `ipc-latency-250ms`), deterministic trace replay (`.cache/traces/<slug>.json`), trace recording, and per-origin IPC + Shannon entropy telemetry.
4. **Transport Execution (`src/transports/os-desktop-shell.js`):** Validates `progress` is `null` or a finite number in `[0, 1]` and `badge` length is `<= 8`, updates in-process dock state, notifies any `subscribe("dock", ...)` listeners, and returns `{ ok: true, progress: 0.65, badge: "2", ... }`. (In contrast, a native-backed transport such as `macos-haptics.perform` validates `pattern` and `userActivation === true`, checks its 50 ms cooldown, and spawns the fixed-argv binary `.cache/bin/haptics` compiled from `helpers/haptics.swift`.)
5. **Live Inspection & Direct Execution Endpoints (`src/demo-server.js`):**
   - `GET /api/transports` returns `{ ok: true, count: 18, transports: [{ name, schemaVersion, description, schemaText }, ...] }` for live schema inspection in `demos/api-playground.js` and WebIDL Studio.
   - `POST /api/transport-call` routes `{ transport, method, params }` through the exact same `TransportRouter.call(...)` origin/consent/middleware pipeline, returning HTTP `200` with `{ ok: true, transport, method, result, durationMs }` or `403`/`400` with `{ ok: false, error, code }` so playground snippets work identically with or without an attached CDP session.

---

## 4. How to Add a New Transport (Checklist)

1. **Create the host module (`src/transports/<name>.js`):**
   - Export a factory (`create<Name>Transport`) and default instance with `name`, `schemaVersion`, `description`, `schemaText`, `call(method, args)`, and optional `subscribe(...)`.
   - Enforce strict argument validation, allowlists/blocklists, quantization, cooldowns, and `userActivation` checks inside the host module.
   - If calling a native macOS framework, add a fixed-argv Swift source under `helpers/<helper>.swift`, register it in `src/build-helpers.js`, and provide a clean cross-host simulator fallback for non-macOS systems.
2. **Register in the router (`src/transports/index.js`):**
   - Import and add the transport to `DEFAULT_TRANSPORTS` so `TransportRouter`, `GET /api/transports`, `POST /api/transport-call`, and `/api/permissions` expose it automatically.
3. **Add VM verification mocks (`src/verifier.js` and `src/devrel-packet.js`):**
   - Add deterministic mock RPC handlers in `createSandbox` (`src/verifier.js`) so synthesized WebIDL shims and `window.api.*` plans verify cleanly in isolated `node:vm` sandboxes without touching live OS state.
4. **Add mock synthesis & starter WebIDL (`src/llm-bridge.js`, `src/api-discovery.js`, `src/idl-studio.js`):**
   - Wire deterministic offline `--mock` synthesis, `window.api.*` binding-plan keywords, and a starter template in `STARTER_IDL_TEMPLATES` (`src/idl-studio.js`).
5. **Add unit tests (`tests/`):**
   - Test happy paths, boundary refusals (invalid arguments, `UserActivationRequired`, cooldowns, path/command blocklists), subscription teardown, and router consent enforcement under `node --test`.

---

## 5. Opt-In Modular Runtime Host Synthesis, 2-Half Co-Synthesis & Live App IDE

For rapid developer-side prototyping of new host capabilities without hand-wiring boilerplate first, `experiments/spec-runtime/` provides an **opt-in** modular host synthesis pipeline gated behind `--allow-host-synthesis` (`SPEC_ALLOW_HOST_SYNTHESIS=1` or `npm run start:auto-host`) and explicit human approval.

### Cross-Platform `ctx.*` Primitive Kit ([`src/host-primitives.js`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/host-primitives.js))

Runtime-synthesized host transports never receive raw `fs`, `child_process`, `net`, or `process` access. Instead, `createHostPrimitiveContext` injects a frozen, narrow `ctx` capability kit:

- `ctx.platform` — read-only OS/architecture metadata (`os`, `arch`) for cross-platform branching.
- `ctx.runAllowlistedCli(bin, args, opts)` — runs fixed-argv commands strictly from `SAFE_CLI_ALLOWLIST` while blocking shells and dangerous binaries (`BLOCKED_CLI_BINS`).
- `ctx.readProcSys(filePath)` — reads allowlisted Linux `/proc` and `/sys` telemetry paths (`ALLOWED_PROCSYS_PREFIXES`) with path-escape rejection.
- `ctx.state` — scoped per-transport in-memory key-value store.
- `ctx.jailFs` — path-jailed file access restricted inside the transport's isolated scratch root.
- `ctx.crypto` — scoped hashing and signing helpers without exposing host secrets.
- `ctx.quantize` — bucketing and clamping helpers to cap fingerprinting entropy.
- `ctx.requireUserActivation(params)` & `ctx.enforceCooldown(key, ms)` — reusable transient activation and per-origin rate-limit guards.
- `ctx.redactNetworkPii(value)` — strips raw IP addresses, MACs, and SSIDs from output payloads.
- `ctx.dns.lookup(hostname, { recordType })` — bounded DNS resolver enforcing strict hostname syntax (`InvalidHostname`, rejecting URL schemes, raw IPv4/IPv6, and control chars), allowlisted record types (`A`, `AAAA`, `TXT`, `MX`; `InvalidRecordType` otherwise), a 3000 ms timeout, and a 32-record cap.

### Draft -> Static Audit -> 3-OS Dry-Run -> Human Approval & Hot-Mount ([`src/host-synthesizer.js`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/host-synthesizer.js))

1. **Starter Blueprints & Free-Form Drafting (`POST /api/host-transports/draft`):** Four built-in blueprints (`host-battery-health`, `host-system-locale`, `host-disk-pressure`, and `host-dns-lookup`) plus free-form custom idea synthesis (`synthesizeHostTransport` auto-deriving valid `host-<slug>` names when omitted) emit constrained `ctx.*` handler code stored as an unapproved draft (`approved: false`) in `.cache/runtime-transports/`.
2. **Static Security Audit (`auditHostTransportSource`):** Rejects forbidden Node imports, dynamic code evaluation, shell access, and undeclared globals before execution.
3. **3-OS `node:vm` Dry-Run (`verifyHostTransport`):** Executes the drafted transport inside isolated `node:vm` sandboxes simulating `darwin`, `linux`, and `win32` (including mocked `dnsImpl` nominal and `ENOTFOUND` fallback checks for `host-dns-lookup`) to verify structured outputs and graceful error handling.
4. **Explicit Human Approval & Hot-Mount Gate (`POST /api/host-transports/install`):** Requires `--allow-host-synthesis` or explicit `userApproved: true` (otherwise returning HTTP `403 HostSynthesisDisabled`), re-runs both static audit and 3-OS verification (failing closed with HTTP `400` on any error), compiles via `compileRuntimeTransport`, and registers the transport dynamically via `router.registerTransport(compiled, { runtimeSynthesized: true })` without colliding with any of the 18 built-in transports (`BuiltInTransportConflict`).
5. **1-Click Graduation Export & Uninstall:** `GET /api/host-transports/:name/export` emits a standalone permanent module (`src/transports/<name>.js`) ready for code review and git commit; `DELETE /api/host-transports/:name` unregisters the runtime transport and removes its manifest cleanly while protecting all 18 built-in transports (`BuiltInTransportProtected`).

### 2-Half Co-Synthesis in WebIDL Studio ([`/idl-studio.html`](https://github.com/PaulKinlan/spec-runtime/blob/main/demos/idl-studio.html))

Starting from the `/` **"Prototype a Brand-New API"** composer (`?idea=...&mode=host`) or directly inside WebIDL Studio, engineers can co-synthesize both halves in one workflow: draft, audit, dry-run, and approve a `host-*` transport in the integrated Runtime Host Transport Builder drawer, select the newly hot-mounted transport (loaded dynamically from `GET /api/transports`), and synthesize + mount the corresponding browser-side WebIDL API (`navigator.*` / `window.*`) immediately. Once hot-mounted, `api-discovery.js` also matches dynamic calls such as `window.api.network.dns.lookup("paul.kinlan.me")` against `host-dns-lookup` while continuing to refuse unbridged unsafe calls (`usb.flashRawFirmware()`, `shell.exec()`).

### Split-Pane Live App IDE & AI Demo Builder ([`/window-api.html`](https://github.com/PaulKinlan/spec-runtime/blob/main/demos/window-api.html), [`src/ide-builder.js`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/ide-builder.js))

`/window-api.html` pairs a split-pane HTML/CSS/JS + `<script type="text/spec">` editor and sandboxed live preview with an AI Demo Builder backed by `src/ide-builder.js`:

- **Five Zero-`innerHTML` Starters (`IDE_DEMO_STARTERS`):** `dns-inspector`, `haptic-bpm-pad`, `ambient-focus-timer`, `desktop-build-hud`, and `local-ai-scratchpad`.
- **Prompt-Driven Generation & Storage (`/api/ide-*`):**
  - `GET /api/ide-demos` lists starter and saved mini-apps (`.cache/ide-demos/`).
  - `POST /api/ide-generate` generates a complete mini-app for `apiStyle: "proxy"` (`window.api.*`) or `"spec"` (`<script type="text/spec">`) using live schemas from `router.listTransportSchemas()` (including hot-mounted `host-*` transports).
  - `POST /api/ide-demos` and `DELETE /api/ide-demos/:id` persist and delete saved demos while enforcing strict slugs, 64 KB per-field caps, `PathEscapeError` guards, and zero `innerHTML`/`outerHTML`/`insertAdjacentHTML` sinks (`ForbiddenDomSink`).
  - `POST /api/ide-export` exports a portable standalone `<slug>.html` file.

---

## 6. Complete Reference Table of All 18 Built-In Registered Transports

All 18 transports are registered in `DEFAULT_TRANSPORTS` (`experiments/spec-runtime/src/transports/index.js`). Six optional macOS Swift binaries compile via `npm run build-helpers` (`src/build-helpers.js`).

### Baseline Hardware Transports (4)

| Transport (`src/transports/`) | Layer | Live OS Helper / CLI Used | Simulator / Fallback Behavior | Primary Guards |
| --- | --- | --- | --- | --- |
| `ble-gatt` (`ble-gatt.js`) | H | `helpers/ble-gatt.swift` (`CoreBluetooth`, `.cache/bin/ble-gatt`) | Built-in `0x180D`/`0x2A37` HR packet simulator | Allowlisted GATT service/char UUIDs; per-origin consent |
| `macos-haptics` (`macos-haptics.js`) | H | `helpers/haptics.swift` (`AppKit`, `.cache/bin/haptics`) | Simulated trigger result when non-darwin or helper unavailable | Allowlisted patterns (`generic`, `alignment`, `levelChange`), `userActivation === true`, 50 ms cooldown |
| `macos-thermal` (`macos-thermal.js`) | H | `helpers/thermal.swift` (`Foundation`, `.cache/bin/thermal`) + `pmset` | Deterministic thermal/battery snapshot fallback | 4 discrete thermal levels (`nominal`..`critical`), coarse battery percent |
| `macos-ambient-light` (`macos-ambient-light.js`) | H | `ioreg` (AppleLMU / display brightness) | Deterministic quantized indoor bucket fallback | Host-side quantization strictly to 5 lux buckets (`5`, `30`, `180`, `650`, `2500`) |

### Cross-OS Layers A–H Transports (12)

| Transport (`src/transports/`) | Layer | Live OS Helper / CLI Used | Simulator / Fallback Behavior | Primary Guards |
| --- | --- | --- | --- | --- |
| `os-app-intents` (`os-app-intents.js`) | A, C, E | `shortcuts` (`shortcuts list` on macOS) + in-process built-in actions | Simulated built-in actions (`calendar.readFreeBusyWindow`, `clipboard.copyConcealed`, `quicklook.describeFileType`, `shortcut.previewRun`) | Action allowlist (refuses `shell.exec`), `userActivation === true`, zero calendar titles |
| `os-local-ai-vision` (`os-local-ai-vision.js`) | B | `helpers/macos-vision.swift` (`NaturalLanguage`, `.cache/bin/macos-vision`) | Deterministic in-process NLP/OCR/translation fixture fallback | 8 KB input cap (`InputTooLarge`), fixture allowlist (`spec-card`, `receipt`, `terminal-log`), zero network egress |
| `os-file-workspace` (`os-file-workspace.js`) | D | Deterministic in-process host simulation (jailed workspace directory) | Jailed workspace read/write/tags/QuickLook/Trash/restore in host process | Strict path jailing (`PathEscapeError`), Title Case Finder tag allowlist, reversible Trash only |
| `os-mdns` (`os-mdns.js`) | E | `dns-sd` (macOS) / `avahi-browse` (Linux) when `mode: "live"` | Built-in sanitized LAN service simulator (`mode: "simulator"`) | Allowlisted service types (`_http._tcp`, `_ipp._tcp`, `_matter._tcp`, `_airplay._tcp`, `_raop._tcp`, `_googlecast._tcp`), redacted IPs |
| `os-continuity-network` (`os-continuity-network.js`) | E, G | `scutil` (macOS reachability/network state) | Deterministic in-process network path, Handoff, and concealed clipboard simulation | Coarse network booleans only (zero IPs/MACs/SSIDs), concealed/transient clipboard write-only |
| `os-desktop-shell` (`os-desktop-shell.js`) | F | Deterministic in-process host simulation | In-process dock progress/badge, global hotkey registry (`triggerHotkey`), and notification dispatch | Reserved OS hotkey blocklist (`Cmd+Q` -> `ReservedHotkeyError`), badge cap (`<= 8` chars), duplicate ID guard |
| `os-display-geometry` (`os-display-geometry.js`) | F | `helpers/macos-display.swift` (`AppKit` + `CoreGraphics`, `.cache/bin/macos-display`) | Deterministic primary display geometry/HDR fallback | Quantized EDR headroom buckets and coarse display metadata |
| `os-biometrics-attest` (`os-biometrics-attest.js`) | G | Deterministic in-process host simulation (`node:crypto` P-256 / ES256) | Origin-scoped non-exportable P-256 key generation and challenge signing in host process | `userActivation === true`, 500 ms per-origin cooldown, private key never crosses into JS |
| `os-accelerator` (`os-accelerator.js`) | H | `helpers/macos-accelerator.swift` (`Metal`, `.cache/bin/macos-accelerator`) | Cross-platform quantized tier fallback (`low`/`medium`/`high`/`ultra`) | Coarse memory/model-GB buckets instead of raw hardware byte counts |
| `os-presence` (`os-presence.js`) | H | `defaults` + `ioreg` (macOS) / `loginctl` + `gdbus` (Linux) | Deterministic coarse presence/idle/Focus state fallback | Coarse idle buckets (`active`, `1-5m`, `5m+`), boolean Focus/lock flags only |
| `os-audio-state` (`os-audio-state.js`) | H, C | `system_profiler` (macOS audio metadata) | Deterministic anonymized audio route & mic-mute state fallback | Anonymized device IDs, discrete sample rates, `userActivation === true` for `syncMicMute` |
| `os-security-devices` (`os-security-devices.js`) | H | Deterministic in-process host simulation | Anonymized FIDO2/SmartCard inventory (`fido2-usb-01`) & presence verification | Refuses destructive/raw operations (`flashFirmware` -> `OperationRefused`), blocks keyboard/mouse HID classes |

### Windows & Linux Platform-Specialist Transports (2)

| Transport (`src/transports/`) | Target OS | Live OS Helper / CLI Used | Cross-Host Simulator Behavior | Primary Guards |
| --- | --- | --- | --- | --- |
| `win-shell-npu` (`win-shell-npu.js`) | `win32` | Guarded `pnputil` probe on Windows + in-process WinRT/shell state | Explicit `{ nativePlatform: "win32", hostPlatform, simulated: true }` on macOS/Linux | `WIN_PROGRESS_STATES` validation, allowlisted Jump List & App Actions (`ActionNotAllowed` on `powershell.exec`), `userActivation === true`, Recall-excluded write-only clipboard |
| `linux-portal-pipewire` (`linux-portal-pipewire.js`) | `linux` | Guarded `gdbus`, `pw-dump`, `wayland-info` probes on Linux | Explicit `{ nativePlatform: "linux", hostPlatform, simulated: true }` on macOS/Windows | Sandbox/portal capability flags only, anonymized PipeWire nodes (zero serials/MACs), bounded MPRIS metadata |

---

## 7. Related Documents

- [03-native-escape-hatch.md](./03-native-escape-hatch.md) — Native privilege boundaries, `L1.5` `bwrap` fenced sidecars, and `navigator.environments`.
- [06-runtime-capability-synthesis.md](./06-runtime-capability-synthesis.md) — Core runtime synthesis pipeline and two-half security architecture.
- [07-webidl-api-studio-and-spec-labs.md](./07-webidl-api-studio-and-spec-labs.md) — WebIDL API Studio, Spec Labs, full Layer A–H backlog, platform specialists, and pure-software primitives.
- [`demos/about.html`](https://github.com/PaulKinlan/spec-runtime/blob/main/demos/about.html) — Interactive in-browser **"How It Works — Start Here"** guide to the two-half architecture.
- [experiments/spec-runtime/README.md](../../experiments/spec-runtime/README.md) — Quickstart commands, HTTP endpoints, and full 23-page demo index.
