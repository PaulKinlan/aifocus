# 06. Runtime Capability Synthesis Over Interceptium & CDP

In [how might a browser be developed?](/how-might-a-browser-be-developed/) (`../../content/posts/browserless.md`), the far-term thought experiment asks what changes when a runtime synthesizes missing browser capabilities on demand from page intent or hardware documentation—turning a minimal, sandboxed runtime into an engine that compiles requested APIs at load time rather than shipping every high-level Web API up front.

This plan and companion prototype ([`../../experiments/spec-runtime/`](../../experiments/spec-runtime/README.md)) implement a concrete **today-runnable** version of that architecture on top of Interceptium/CDP ([01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md)), narrow local OS transports ([03-native-escape-hatch.md](./03-native-escape-hatch.md)), and Tier 1 spec compilation ([05-llm-spec-prototyping-targets.md](./05-llm-spec-prototyping-targets.md)).

---

## 1. Comparing Capability Declaration Formats

How should a web document declare the APIs or hardware interfaces it requires before its modules run? Four HTML/HTTP declaration shapes solve different parts of the problem:

| Declaration Surface | Parse Timing | Expressiveness | Cross-Origin Caching & SRI | Security & Prompt-Injection Surface | Role Here |
| --- | --- | --- | --- | --- | --- |
| `<meta name="capability" content="...">` | Immediate (`<head>`) | Low (flat key/value string only; cannot hold WebIDL, binary packet docs, or assertions cleanly) | None | Minimal if restricted to registered names | Lightweight hint / telemetry tag only |
| `<script type="text/spec" ...>` | Immediate (`<head>` before author `<script type="module">`) | High (holds WebIDL blocks, hardware protocol descriptions, and inline executable assertions; completely inert in unpatched browsers) | Content hash per page only (inline text) | Direct untrusted author string if fed to a model with host privileges | **Primary authoring surface** for single-file prototypes and rapid iteration |
| `<link rel="capability-spec" href="..." integrity="sha384-...">` | Early (`<head>`, fetched once by interceptor) | High (same structured or prose format in an external `.spec` document) | **High** (shared cache key + exact [Subresource Integrity](https://w3c.github.io/webappsec-subresource-integrity/) digest match across sites) | Verified exact byte hash before synthesis or cache reuse | **Canonical shareable spec surface** for reproducible provenance |
| `<link rel="spec" href="..." data-mount="window.PressureObserver">` | Zero-block `<head>` placeholder (`new Proxy()`) | Very High (external W3C/WHATWG spec URLs or HTML drafts parsed for WebIDL + processing steps) | High (cached by extracted spec hash; optional SRI digest check) | Same-origin or allowlisted standards hosts (256 KB cap + `node:vm` verification) | **Lazy materialization** for large multi-section standards such as [W3C Compute Pressure](https://w3c.github.io/compute-pressure/) |
| `window.api.*` (zero declaration) | Page runtime call site (`new Proxy()` + `apply` trap) | Adaptive (captures dot-path, argument shapes, and caller context at invocation) | Content-addressed per call-site signature & transport schema version | Two-stage Binding Planner restricts generated JS to allowlisted transports (`unsupported` refusal otherwise) | **On-the-fly API discovery** & iterative prototyping before freezing into a `<script type="text/spec">` |
| HTTP `Link: <...>; rel="capability-spec"` | Response header arrival | High (external `.spec` target) | High (with `integrity` parameter / signed digest) | Same as external `<link>`, plus header-only injection | Future streaming optimization |

Combining **`<script type="text/spec">` and SRI-pinned `<link rel="capability-spec">`** directly addresses the reproducibility problem noted in [browserless.md](../../content/posts/browserless.md): pages using inline `<script type="text/spec">` iterate rapidly, while pages linking an integrity-pinned external `.spec` share one deterministic synthesized binding across origins and test runs.

### Example Inline WebIDL + Assertions Block

```html
<script type="text/spec"
        data-mount="navigator.heartRate"
        data-transport="ble-gatt"
        data-format="webidl">
interface HeartRateMonitor : EventTarget {
  readonly attribute unsigned short? bpm;
  readonly attribute boolean? sensorContact;
  Promise<undefined> start(optional HeartRateStartOptions options = {});
  undefined stop();
  object parseMeasurement(BufferSource rawBytes);
}
...
</script>
```

---

## 2. Two-Half Security Architecture & Runtime Pipeline

Giving an LLM access to generate code from untrusted HTML pages creates an obvious escalation risk ([intereception.md](../../content/posts/intereception.md)): adversarial page prose inside `<script type="text/spec">` could steer model output toward arbitrary host execution.

To eliminate that class of escalation, the runtime splits cleanly across an enforced privilege boundary:

1. **Pre-Audited Narrow Host Transports (Trusted Fixed Code):** Written and reviewed in Node + minimal fixed-argv native OS helpers (never model-generated). Each transport exposes only narrow, parameter-validated, rate-limited, origin-checked, and user-consented verbs (for example subscribing to Bluetooth GATT notifications, firing 3 allowlisted macOS haptic feedback patterns under `navigator.userActivation`, reading macOS thermal/battery snapshots, or reading pre-quantized ambient lux buckets).
2. **Synthesized Protocol Decoder & WebIDL Shim (Untrusted Sandbox Code):** Given only the page's spec block and the fixed transport RPC schema, the LLM synthesizes **pure browser JavaScript** (WebIDL interface + `DataView` binary decoder + `EventTarget` + `AbortSignal` cleanup). The generated module runs exclusively inside Chrome's renderer process (and an isolated `node:vm` pre-check before injection).
3. **Provenance Stamp (`navigator.__specProvenance`):** Every injected capability records `{ specHash, artifactKey, mount, transport, format, provider, model, integrity, assertions, generatedAt, cached }` alongside the stored disk artifact so bug reports remain replayable.

```mermaid
flowchart TD
  Resp["HTML Response"] --> Fetch["Interceptium CDP Fetch.enable (Response Stage)"]
  Fetch --> Extract["Parse <script type='text/spec'> and <link rel='capability-spec'> (verify SRI sha256/384/512)"]
  Extract --> Key["Compute content-addressed key: sha256(specHash + transportSchema + provider + model)"]
  Key --> Cache{"Verified Artifact on Disk?"}
  Cache -->|"Hit (< 5ms)"| Inject["Inject Shim + navigator.__specProvenance into <head>"]
  Cache -->|"Miss"| Synth["Vercel AI SDK / Mock Bridge: Generate Pure JS WebIDL Shim + Protocol Decoder"]
  Synth --> Verify["Execute Inline Contract Vectors inside Isolated node:vm Sandbox"]
  Verify -->|"Fail (retry <= 2)"| Synth
  Verify -->|"Pass"| Persist["Write Artifact + Provenance Manifest (.cache/artifacts/)"]
  Persist --> Inject
  Inject --> Renderer["Chrome for Testing Renderer (Main World)"]
  Renderer <-->|"Runtime.addBinding ('__specHostRpc') Origin-Checked + Consented"| Router["Audited Host Transport Router"]
  Router --> T1["ble-gatt (CoreBluetooth / 0x2A37 Simulator)"]
  Router --> T2["macos-haptics (NSHapticFeedbackManager, >= 50ms cooldown)"]
  Router --> T3["macos-thermal (ProcessInfo.thermalState + pmset -g batt)"]
  Router --> T4["macos-ambient-light (ioreg quantized to 5 lux buckets)"]
```

---

## 3. Four Hardware Capability Demos & Spec-Format Comparison

The runnable prototype in [`../../experiments/spec-runtime/`](../../experiments/spec-runtime/README.md) validates four distinct hardware surfaces plus a declaration-format side-by-side:

| Demo & Mount | Underlying Host Transport | Hardware Boundary Tested | Declaration Format Demonstrated |
| --- | --- | --- | --- |
| **BLE GATT Heart Rate Monitor** (`navigator.heartRate` / `window.api.heartRate`) | `ble-gatt`: CoreBluetooth helper (`180D`/`2A37`) + deterministic raw SIG `0x2A37` binary packet simulator | Runtime generation of binary GATT `DataView` protocol parsers (flags bit 0 `uint8`/`uint16` BPM, contact bits `1..2`, RR-intervals bit 4 in `1/1024s` units) + `AbortSignal` teardown without browser `WebBluetooth` | WebIDL (`demos/heart-rate.html`) vs. Prose (`demos/heart-rate-prose.html`) vs. Zero-Spec Proxy (`demos/heart-rate-proxy.html`) |
| **macOS Taptic Engine** (`navigator.haptics` / `window.api.haptics`) | `macos-haptics`: Compiled Swift `NSHapticFeedbackManager` helper + `userActivation` + `50ms` rate limit | Tactile physical verification directly on MacBook trackpads where desktop Chromium `navigator.vibrate()` is a no-op; tests transient user activation and abuse rate caps | Inline WebIDL (`demos/haptics.html`) vs. Zero-Spec Proxy (`demos/haptics-proxy.html`) |
| **System Thermal & Battery Telemetry** (`navigator.thermal` / `window.api.thermal`) | `macos-thermal`: `Foundation.ProcessInfo.processInfo.thermalState` + `pmset -g batt` | Adaptive canvas workload scaling particle count and frame budget in response to live host thermal pressure (`nominal`, `fair`, `serious`, `critical`) and battery state | Inline WebIDL (`demos/thermal.html`) vs. Zero-Spec Proxy (`demos/thermal-proxy.html`) |
| **Quantized Ambient Light** (`navigator.ambientLight` / `window.api.ambientLight`) | `macos-ambient-light`: `ioreg` ambient lux & display brightness quantized at the host boundary to 5 buckets (`5`, `30`, `180`, `650`, `2500` lux) | Enforcing anti-fingerprinting privacy quantization *inside* the host transport rather than asking untrusted page scripts to behave honestly | External SRI-pinned `<link rel="capability-spec" integrity="sha384-...">` (`demos/ambient-light.html`) vs. Zero-Spec Proxy (`demos/ambient-light-proxy.html`) |
| **W3C Compute Pressure** (`window.PressureObserver`) | `macos-thermal`: `ProcessInfo.thermalState` subscription (`nominal`..`critical`) | Deferred synthesis via JavaScript [`Proxy`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Proxy) (`construct`/`get` traps) that fetches and compiles the spec only when `observe("cpu")` runs | Lazy `<link rel="spec" data-mount="window.PressureObserver">` (`demos/compute-pressure.html` + `demos/specs/w3c-compute-pressure.spec.md`) |
| **Dynamic Discovery Playground** (`window.api.*`) | All 4 transports (`macos-thermal`, `macos-haptics`, `macos-ambient-light`, `ble-gatt`) plus multi-transport composition & explicit refusal | Automatically scraping surrounding page `<script>` context at unannounced `window.api.*` call sites to infer API shapes onto allowlisted host transports, refusing unbridged calls (`CapabilityUnavailableError`), and exporting frozen `<script type="text/spec">` blocks | Zero-declaration recursive `new Proxy()` (`demos/window-api.html`) |

### Measuring Format Tradeoffs (`compare-formats.html`)
Comparing `heart-rate.html` (`data-format="webidl"`), `heart-rate-prose.html` (`data-format="prose"`), and `ambient-light.html` (`<link rel="capability-spec" integrity="sha384-...">`) over `/api/provenance` captures:
- First-attempt pass rate in the isolated `node:vm` verifier (and retry frequency).
- Cold synthesis duration vs. `< 5ms` disk cache hit latency.
- Exact byte-digest provenance across page loads.

---

## 4. Prototype Implementation Layout

All executable code lives self-contained under [`../../experiments/spec-runtime/`](../../experiments/spec-runtime/README.md) with isolated dependencies on **Vercel AI SDK 7** (`ai@^7.0.173`, `@ai-sdk/*@^4.0`) and **zero** edits to the root Hugo site `package.json`:

- **Frontier defaults & Google Interactions API:** Defaults to `gemini-4-hydrogen` via `@ai-sdk/google` `.interactions(...)` (`--google-api=generateContent` overrides), `claude-sonnet-5-5` / `claude-opus-5-5`, `gpt-6.1-sol` / `gpt-6-astra`, `openai/gpt-oss-120b`, or `qwen3-coder:latest` on Ollama — plus deterministic offline `--mock`.
- **Real-time streaming & visibility:** Uses AI SDK 7 `streamText()` piped through a shared Activity Event Bus ([`src/activity-bus.js`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/activity-bus.js)) to both a live CLI tree/spinner reporter ([`src/cli-reporter.js`](https://github.com/PaulKinlan/spec-runtime/blob/main/src/cli-reporter.js), supporting `--stream-code`) and an in-browser **Live Activity HUD** over Server-Sent Events (`/api/events`), including a cold-start [`demos/loading.html`](https://github.com/PaulKinlan/spec-runtime/blob/main/demos/loading.html) progress screen and out-of-band terminal consent notifications.
- **Live model switching & source transparency:** Every demo page mounts a live **Synthesis Model Switcher** (`/api/config`) and a tabbed **Show Experiment Code** inspector (`/api/demo-source`) revealing the declarative `<script type="text/spec">` / `<link rel="spec">` input, unmodified page author script, synthesized output, and pre-audited host transport contract.

```text
experiments/spec-runtime/
├── package.json
├── README.md
├── helpers/                     # Fixed-argv macOS Swift helpers (CoreBluetooth, AppKit haptics, ProcessInfo thermal)
├── demos/                       # Interactive demo pages + W3C/SRI specs + live Activity HUD, model switcher & source inspector
└── src/
    ├── activity-bus.js          # Shared event bus tracking synthesis jobs, reasoning/code deltas, verification & consent
    ├── cli-reporter.js          # Terminal spinner, stage tree, and optional --stream-code output
    ├── build-helpers.js         # Compiles Swift helpers into .cache/bin/ on macOS
    ├── cache.js                 # Content-addressed artifact store (.cache/artifacts/)
    ├── spec-parser.js           # parse5 spec extraction, HTML spec digestion, SRI verification & <head> injection
    ├── proxy-shells.js          # Lazy <link rel="spec"> Proxy shell and recursive window.api.* Proxy generator
    ├── api-discovery.js         # Binding Planner + streaming synthesizer mapping dynamic calls to audited transports
    ├── verifier.js              # Isolated node:vm WebIDL, Compute Pressure & Binding Plan security verifier
    ├── llm-bridge.js            # Vercel AI SDK 7 streamText() provider router, 2026 model catalog/aliases, Interactions API
    ├── pipeline.js              # Eager, lazy Proxy, and dynamic API discovery orchestration
    ├── cdp-harness.js           # Chrome for Testing + CDP Fetch.enable + Runtime.addBinding + Runtime.evaluate
    ├── demo-server.js           # HTTP/SSE server for demos, /specs/, /api/events, /api/activity, /api/config, /api/demo-source
    ├── cli.js                   # Runner (--mock, --provider, --model, --google-api, --stream-code, --list-models, --demo, --auto-consent, --allow-remote-specs)
    └── transports/              # Pre-audited ble-gatt, macos-haptics, macos-thermal, macos-ambient-light
```

See [experiments/spec-runtime/README.md](../../experiments/spec-runtime/README.md) for quickstart commands.
