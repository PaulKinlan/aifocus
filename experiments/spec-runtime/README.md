# Spec Runtime Experiment (Interceptium/CDP + Narrow Hardware & OS Transports)

A local, runnable prototype implementing [06-runtime-capability-synthesis.md](../../docs/dev-trials/06-runtime-capability-synthesis.md), [07-webidl-api-studio-and-spec-labs.md](../../docs/dev-trials/07-webidl-api-studio-and-spec-labs.md) (WebIDL API Studio, Spec Labs, full 8-layer A–H native capability catalog & backlog, and Chrome DevRel DX Friction Log), and [browserless.md](../../content/posts/browserless.md), powered by **Vercel AI SDK 7 (`ai@^7.0.173`, `@ai-sdk/*@^4.0`)**.

Pages declare missing capabilities using inert `<script type="text/spec">` blocks, SRI-pinned `<link rel="capability-spec" integrity="sha384-...">`, lazy `<link rel="spec" data-mount="window.PressureObserver">`, or zero-declaration calls to `window.api.*`. An Interceptium-style CDP proxy (`Fetch.enable` response hook + `Runtime.addBinding` + `Runtime.evaluate`) streams synthesis stages, reasoning deltas, and generated JS via Vercel AI SDK 7 `streamText()` to both the CLI terminal and an in-browser **Live Activity HUD** (`/api/events` SSE), alongside an interactive **Synthesis Model Switcher** (`/api/config`) and **Show Experiment Code** inspector (`/api/demo-source`).

## Mental Model: What is a Transport? (Runtime JS vs. Host Node Code)

This workbench separates untrusted browser JavaScript from trusted host code across a **Two-Half Security Split** (see [08-transports-and-runtime-boundaries.md](../../docs/dev-trials/08-transports-and-runtime-boundaries.md) and [07-webidl-api-studio-and-spec-labs.md](../../docs/dev-trials/07-webidl-api-studio-and-spec-labs.md)):

- **Synthesized at runtime inside Chrome:** Browser-side WebIDL shims (`navigator.*`, `window.*`, `window.api.*`), pure-software browser primitives (`transport: "pure-js"`), CSS Paint Worklets / HTML-in-Canvas wrappers, and simulated HTTP response header policies (`evaluateCustomResponseHeaders`) are built on demand and run strictly inside Chrome's renderer sandbox.
- **Pre-written in Node (18 Built-In Transports) + Opt-In Modular Runtime Host Synthesis:** Any access to OS frameworks, Bluetooth, files, clipboard, mDNS, DNS, or native helpers crosses CDP (`Runtime.addBinding`) or direct HTTP (`POST /api/transport-call`) into a registered **Transport** module in `src/transports/*.js`. Built-in transports enforce origin allowlists, per-origin consent (`npm run start:auto` or the in-browser Consent Action Banner), transient `userActivation`, cooldowns, quantization, path jailing, and command blocklists. With `--allow-host-synthesis` (`npm run start:auto-host`), engineers can also draft, statically audit, 3-OS dry-run, explicitly approve, hot-mount, and export constrained `ctx.*` host transports (`src/host-primitives.js`, `src/host-synthesizer.js`, `/api/host-transports/*`) including `host-battery-health`, `host-system-locale`, `host-disk-pressure`, and `host-dns-lookup`.
- **Start Here, Live Inspection & Interactive IDE:** Open [`/`](./demos/index.html) for the **"Prototype a Brand-New API"** front-door composer, [`/about.html`](./demos/about.html) for the **"How It Works — Start Here"** interactive architecture guide, [`/window-api.html`](./demos/window-api.html) for the **Split-Pane Live App IDE & AI Demo Builder** (`src/ide-builder.js`, `/api/ide-*`), or inspect schemas and run live snippets via `GET /api/transports`, `POST /api/transport-call`, and `demos/api-playground.js`.

## Quickstart

```bash
cd experiments/spec-runtime
npm install
npm run build-helpers
npm test

# Show full CLI usage, options, and detailed topic guides (models, demos, transports, host-synthesis, security, origin-trial, environment, examples, all)
node src/cli.js --help
node src/cli.js --help host-synthesis

# List supported providers, curated models, aliases, demo slugs, and transports
node src/cli.js --list-models
node src/cli.js --list-demos
node src/cli.js --list-transports

# Launch all demos interactively in Chrome with offline deterministic synthesis
npm run start:mock

# Launch with auto-granted host & browser permissions (--auto-grant / --grant-all-permissions / SPEC_AUTO_GRANT=1)
npm run start:auto
SPEC_AUTO_GRANT=1 node src/cli.js --mock --grant-all-permissions

# Launch with auto-grant + opt-in modular runtime host synthesis (--allow-host-synthesis / SPEC_ALLOW_HOST_SYNTHESIS=1)
npm run start:auto-host
node src/cli.js --mock --auto-grant --allow-host-synthesis

# Inject verified saved specs into an allowlisted origin (--target-url / --allow-origin)
node src/cli.js --mock --auto-grant --allow-origin=https://example.com --target-url=https://example.com/

# Stream raw generated JavaScript tokens directly to the terminal as the model writes them
GEMINI_API_KEY=... node src/cli.js --stream-code --auto-consent --demo=heart-rate

# Or use lazy/dynamic Proxy demos and switch models live in the browser bar
node src/cli.js --mock --auto-consent --demo=compute-pressure
node src/cli.js --mock --auto-consent --demo=window-api

# Use frontier models (defaults to gemini-4-hydrogen via Google Interactions API)
GEMINI_API_KEY=... node src/cli.js --allow-remote-specs --demo=compute-pressure
GEMINI_API_KEY=... node src/cli.js --model=carbon --demo=window-api
GEMINI_API_KEY=... node src/cli.js --google-api=generateContent --model=flash-lite --demo=heart-rate

# Or pick Anthropic / OpenAI / Groq / Ollama
ANTHROPIC_API_KEY=... node src/cli.js --model=opus --demo=window-api
OPENAI_API_KEY=...    node src/cli.js --model=sol --demo=compare-formats
GROQ_API_KEY=...      node src/cli.js --demo=haptics
```

## Supported Providers & Model Selection

Set `--provider=<name>`, `--model=<alias-or-id>` (or `SPEC_LLM_PROVIDER` / `SPEC_LLM_MODEL`), switch live from the browser bar on any page, or export one of:
- `GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` (`google`, default `gemini-4-hydrogen`, alias `hydrogen`; also `gemini-4-carbon` / `carbon`, `gemini-4-argon` / `argon`, `gemini-4-neon` / `neon`, `gemini-3.8-flash`, `gemini-3.5-flash-lite` / `flash-lite`). Uses `@ai-sdk/google` `.interactions(...)` by default (`--google-api=generateContent` overrides).
- `ANTHROPIC_API_KEY` (`anthropic`, default `claude-sonnet-5-5` / `sonnet`; also `claude-opus-5-5` / `opus`, `claude-fable-5-2` / `fable`, `claude-haiku-5-5` / `haiku`)
- `OPENAI_API_KEY` (`openai`, default `gpt-6.1-sol` / `sol`; also `gpt-6-astra` / `astra`, `gpt-6.1-terra` / `terra`, `gpt-6-luna` / `luna`)
- `GROQ_API_KEY` (`groq`, default `openai/gpt-oss-120b`; also `openai/gpt-oss-20b`, `qwen/qwen3-32b`, `meta-llama/llama-4-maverick-17b-128e-instruct`, `llama-3.3-70b-versatile`)
- `OLLAMA_BASE_URL` (`ollama`, default `qwen3-coder:latest`)
- No key / `--mock`: deterministic offline mock synthesizer for all demos

## 18 Host Transports (Layers A–H + Windows/Linux Specialists) & 6 Swift Helpers

All **18 narrow host transports** live under `src/transports/` (16 macOS/cross-OS transports across Layers A–H plus 2 Windows/Linux platform-specialist transports with cross-host simulation), backed by **6 optional macOS Swift helpers** compiled via `npm run build-helpers` (`src/build-helpers.js` -> `.cache/bin/`), alongside **24 built-in WebIDL starter templates** (18 host transports + 6 pure-software browser primitives). See [07-webidl-api-studio-and-spec-labs.md](../../docs/dev-trials/07-webidl-api-studio-and-spec-labs.md#3-eight-layer-macos-hardware-os--native-app-layer-integrations-catalog) for the complete Layer A–H specification, Windows/Linux specialist design, pure-software primitives, and remaining native helper backlog.

| Layer / Platform | Host Transport(s) (`src/transports/`) | Compiled macOS Swift Helper (`helpers/`) | Key Boundary / Guard |
| --- | --- | --- | --- |
| **A — App Intents** | `os-app-intents` (`os-app-intents.js`) | — (`shortcuts list` + built-in actions) | Allowlisted action IDs + user activation; refuses `shell.exec` |
| **B — Local AI & Vision** | `os-local-ai-vision` (`os-local-ai-vision.js`) | `macos-vision.swift` (`NaturalLanguage`, `Foundation`) | 8 KB input cap (`InputTooLarge`); zero network egress |
| **C — Personal Data** | `os-app-intents` (`calendar.readFreeBusyWindow`), `os-audio-state` (`os-audio-state.js`) | — | 30-min free/busy slots with zero event titles; anonymized audio route state |
| **D — File Workspace** | `os-file-workspace` (`os-file-workspace.js`) | — | Jailed workspace + `PathEscapeError` guard; reversible Trash/restore |
| **E — Continuity & LAN** | `os-mdns` (`os-mdns.js`), `os-continuity-network` (`os-continuity-network.js`) | — | Allowlisted mDNS types with redacted IPs; concealed/transient clipboard |
| **F — Desktop Shell & Display** | `os-desktop-shell` (`os-desktop-shell.js`), `os-display-geometry` (`os-display-geometry.js`) | `macos-display.swift` (`AppKit`, `CoreGraphics`, `Foundation`) | Global hotkey allowlist (`ReservedHotkeyError`); quantized HDR headroom |
| **G — Identity & Network** | `os-biometrics-attest` (`os-biometrics-attest.js`), `os-continuity-network` (`readNetworkPath`) | — | Origin-scoped non-exportable keys; coarse network flags (zero IPs/MACs/SSIDs) |
| **H — Media, Compute & Sensors** | `ble-gatt`, `macos-haptics`, `macos-thermal`, `macos-ambient-light`, `os-accelerator`, `os-presence`, `os-audio-state`, `os-security-devices` | `ble-gatt.swift`, `haptics.swift`, `thermal.swift`, `macos-accelerator.swift` | Per-origin consent, transient activation + 50 ms haptics cooldown, 5 quantized lux buckets, firmware-flash refusal (`OperationRefused`) |
| **Windows Specialist (`win32`)** | `win-shell-npu` (`win-shell-npu.js`) | — (cross-host simulator on non-Windows) | Taskbar overlay/Jump List allowlist, WinRT App Actions (`ActionNotAllowed` on `powershell.exec`), quantized Copilot+ NPU/DirectML tier, Recall-excluded clipboard |
| **Linux Specialist (`linux`)** | `linux-portal-pipewire` (`linux-portal-pipewire.js`) | — (guarded `gdbus`/`pw-dump` + cross-host simulator) | `xdg-desktop-portal` capability discovery, anonymized PipeWire nodes (zero serials/MACs), Wayland protocol flags, D-Bus MPRIS metadata |

## Demos Included (27 Pages)

- **Start Here, Docs, Workbench, Spec Engineering & Primitives:**
  - `/` (`index.html`): **"Prototype a Brand-New API"** front-door composer (routing browser-only or 2-half host ideas into Studio), direct launchers to Live App IDE & How It Works, and reference capabilities dashboard + Live Activity HUD + model switcher + source inspector
  - `/about.html`: **"How It Works — Start Here"** interactive guide explaining the Two-Half Security Split, runtime browser JS vs. Node host transports, and opt-in modular host synthesis
  - `/build.html`: **"Start Here -> Build"** capability suite generator (`src/suite-builder.js`, `/api/build-suite`) producing inline WebIDL, inline Prose, SRI `<link>`, lazy `<link>`, zero-spec `window.api.*` Proxy, optional audited `host-*` transport, verified browser shim, and a live playable preview from one text or speech prompt
  - `/docs.html`: **Full Documentation & Architecture Reference** covering WebIDL drafting, DOM/CSS layout & capability prototyping, Hugging Face -> Web APIs, Transports, Diagnostics & AI Assist, and CLI options
  - `/transports.html`: **All Host Transports Directory** listing all registered transports (#1–#18 plus runtime `host-*`), live permissions, and expandable RPC schemas with direct Studio/Playground links
  - `/idl-studio.html`: WebIDL API Studio with plain-English **Describe -> Draft WebIDL Template**, **24 built-in starter templates**, syntax-highlighted code editors (`code-editor.js`), integrated Runtime Host Transport Builder (`/api/host-transports/*`), auto-generated interactive Live Demo IDE, and spec export
  - `/hf-api-studio.html`: **Hugging Face Model -> Proposed Web API Studio** (`src/hf-api-studio.js`, `/api/hf-models/*`) inspecting [webai.show](https://webai.show/) and Hugging Face Hub models to design typed W3C-style WebIDL APIs (`navigator.ai.*`) backed by simulated inference or live `@huggingface/transformers` (WebGPU/WASM) with an embedded Live Interactive Demo preview
  - `/window-api.html`: **Split-Pane Live App IDE & AI Demo Builder** (`src/ide-builder.js`, `/api/ide-demos`, `/api/ide-generate`, `/api/ide-export`) with 5 zero-`innerHTML` starter mini-apps (`dns-inspector`, `haptic-bpm-pad`, `ambient-focus-timer`, `desktop-build-hud`, `local-ai-scratchpad`), live preview + console, recursive `window.api.*` discovery, and Crystallize-to-WebIDL Studio handoff
  - `/spec-labs.html`: 7-tab Spec Engineering Labs (Transport Sim & Faults, Interop Detector, Ergonomics A/B, Security Boundary Audit, Graduate to Engine, Surfaces & Origin Trial, and Chrome DevRel DX Friction & Review Rehearsal)
  - `/os-capabilities.html`: 6-tab live Zero-Spec `window.api.*` playground exercising all 14 extended OS/platform-specialist transports (`Compute & Sensing`, `Discovery & Intents`, `Security & Shell`, `Local AI, Files & Continuity`, `Windows & Linux Specialists`) plus **Tab 6: Build Host Transport (Runtime)** (`/api/host-transports/*`)
  - `/primitive-lab.html`: Zero-OS-bridge Primitives & Canvas Lab using HTML-in-Canvas (`layoutsubtree` / `drawElementImage`), `CSS.paintWorklet`, `CSS.highlights`, and `ElementInternals` as a rendering substrate to prototype future CSS layout, paint, animation, and UI proposals (`canvas-slot`, `dom-lens`, `physical-ui`, `paint-worklet-bevel`, `selection-fx`) without recompiling Blink C++, alongside live capability detection and 5 pure-software browser primitives (`tc39-signals`, `task-scheduler-pool`, `dom-parts-template`, `local-dp-telemetry`, `webmcp-tool-context`)
  - `/loading.html`: Synthesizing interstitial rendered while eager specs compile on first navigation
- **Four Real-World Multi-API App Testbeds:**
  - `/app-workout.html`: BLE Heart Rate + Haptics + Thermal + Audio State (`os-audio-state.syncMicMute`) + Wake Lock / Visibility / `prefers-reduced-motion` + async `UserActivationRequired` probe and embedded DX Friction Reporter
  - `/app-reader.html`: SRI-pinned Ambient Light + OS Presence + Display Geometry + Local AI Vision + `prefers-color-scheme` / `forced-colors` precedence
  - `/app-ai-studio.html`: Accelerator Budget + Thermal + Local AI Vision (8 KB `InputTooLarge` guard) + Jailed File Workspace (`PathEscapeError` guard) + browser hardware signals + End-User Cost & Control Ledger
  - `/app-desk-control.html`: mDNS + Presence + App Intents + Desktop Shell (`ReservedHotkeyError` guard) + Continuity/Network + Biometrics Attestation + Security Devices (`OperationRefused` guard) + Haptics + `BroadcastChannel` + Transport Sim fault recovery
- **Baseline Hardware, Proxy & Format Comparison Demos:**
  - `/heart-rate.html`, `/heart-rate-proxy.html`, & `/heart-rate-prose.html`: BLE GATT Heart Rate Monitor (`navigator.heartRate` WebIDL vs. zero-spec `window.api.heartRate` Proxy vs. prose spec)
  - `/haptics.html` & `/haptics-proxy.html`: macOS Force Touch Taptic Engine (`navigator.haptics` WebIDL vs. zero-spec `window.api.haptics` Proxy)
  - `/thermal.html` & `/thermal-proxy.html`: macOS Thermal Pressure & Battery Telemetry (`navigator.thermal` WebIDL vs. zero-spec `window.api.thermal` Proxy)
  - `/ambient-light.html` & `/ambient-light-proxy.html`: Host-quantized Ambient Light (SRI-pinned `<link rel="capability-spec" integrity="sha384-...">` vs. zero-spec `window.api.ambientLight` Proxy)
  - `/compute-pressure.html`: W3C Compute Pressure Level 1 (`window.PressureObserver`) via lazy `<link rel="spec">` + `new Proxy()` trap materialization
  - `/compare-formats.html`: Side-by-side latency, SRI provenance, and assertion verification comparison over `/api/provenance`

## Standalone Deployable Web Apps (`standalone-apps/`)

Five completely independent static web applications (`pulse-cadence`, `quiet-breath`, `lumen-folio`, `frame-governor`, and `studio-deck`, plus the portal `standalone-apps/index.html`) live under [`standalone-apps/`](./standalone-apps/README.md) with zero references to `workbench.js`, `shared.css`, or workbench HTTP endpoints. Serve them on an isolated static origin (`npm run serve:standalone` -> `http://127.0.0.1:4173`) or deploy them online, then launch Chrome with `--target-url=... --allow-origin=...` so Spec Runtime synthesizes their capabilities dynamically over CDP.
