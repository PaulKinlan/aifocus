---
title: building a browser at runtime
seotitle: "Building a browser at runtime with CDP, WebIDL, and narrow OS transports"
slug: building-a-browser-at-runtime
description: "Turning 'what if the browser built missing APIs at request time' into a working prototype: CDP response interception, WebIDL and lazy Proxy synthesis, node:vm sandboxing, sha256 CSP patching, and 18 narrow host transports."
date: 2026-12-11T10:21:52.776Z
draft: true
authors:
  - paulkinlan
---

It's been on my mind for a while. What if the page declared the capabilities it needed and then a sufficiently fast LLM can build the browser's interface to the operating system or software capability at the time of request vs embedding it all in to one bloated binary.

Back in [how might a browser be developed?](/how-might-a-browser-be-developed/) I discussed taking [Fauxmium and Interceptium](/interception/) to an extreme where the browser starts with a minimal core and synthesizes missing Web APIs from a page's declarations or intent.

Well, here's a demo of that working ([`PaulKinlan/spec-runtime`](https://github.com/PaulKinlan/spec-runtime) and it's generating browser features that the page needs in about 30 seconds.

[TODO: Insert Screenshot]

{{< warning >}}This demo generates the interface to the OS at runtime from untrusted web page markup and JavaScript call sites. It should go without saying this is incredibly risky. Please treat it strictly as a local experimentation harness over [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing). <b>PLEASE do not</b> run this for anything other than demoing.{{</ warning >}}

I also made five independent static web apps ([`spec-runtime-standalone.kinlan-test.workers.dev`](https://spec-runtime-standalone.kinlan-test.workers.dev/)) across all the different ways that I experimented with creating APIs and browser features at runtime. While you visit the page in each of the demos, you won't be able to use them, well, because the capabilities required don't exist in any browser. 

Just follow the instructions below.

{{< demo src="https://spec-runtime-standalone.kinlan-test.workers.dev/" title="Spec Runtime 5 x 5 Standalone Matrix" height="720" caption="Five static web applications implemented across five capability synthesis methods (25 standalone pages on Cloudflare Workers with zero workbench code). In a stock browser each page falls back cleanly; attach local Spec Runtime over CDP and it synthesizes the APIs live." >}}

## Five ways a page can ask for an API

One of the things I wanted to test directly was how _authoring intent_ changes latency, cacheability, and breakage rates. Does a page need formal [WebIDL](https://webidl.spec.whatwg.org/), can plain English prose work, should external specs be pinned cryptographically, or can a page skip declarations altogether and just call `window.api.heartRate.watch(...)`?

{{< figure src="/images/building-a-browser-at-runtime/synthesis-lifecycle.svg" alt="Two materialization paths: eager inline WebIDL, prose, and SRI-linked specs compile concurrently during CDP Response interception before page load; lazy link rel=spec and zero-spec window.api Proxy defer synthesis to first API call with 0 ms initial load cost." caption="Eager response-stage compilation vs. 0 ms cold-load lazy and recursive Proxy materialization." >}}

That is why the standalone testbed builds all five apps across all five mechanisms (`5 × 5 = 25` pages) — every page runs the exact same UI against a different HTML contract.

### 1. Inline WebIDL (`<script type="text/spec" data-format="webidl">`)

In [how might a browser be developed?](/how-might-a-browser-be-developed/), I picked on Bluetooth heart-rate monitors (`0x180D` / `0x2A37`). In `pulse-cadence/webidl.html`, the page declares a formal `HeartRateMonitor` interface alongside a three-line hardware note right in `<head>`:

```html
<script type="text/spec"
        data-mount="navigator.heartRate"
        data-transport="ble-gatt"
        data-format="webidl">
interface HeartRateMonitor : EventTarget {
  readonly attribute unsigned short? bpm;
  readonly attribute boolean? sensorContact;
  readonly attribute sequence<double> rrIntervals;
  object parseMeasurement(BufferSource rawBytes);
  Promise<undefined> start(optional HeartRateStartOptions options = {});
  undefined stop();
}
// Bluetooth SIG 0x180D / 0x2A37 binary packet parsing via ble-gatt
</script>
```

Because WebIDL gives explicit method names, return shapes, and `EventTarget` inheritance, `node:vm` verification matches on the first pass reliably and caches cleanly by hash.

### 2. Inline prose (`<script type="text/spec" data-format="prose">`)

The second variant drops WebIDL completely (`quiet-breath/prose.html`) and writes plain English instructions:

```html
<script type="text/spec"
        data-mount="navigator.haptics"
        data-transport="macos-haptics"
        data-format="prose">
Provide subtle macOS trackpad Force Touch haptic cues through navigator.haptics
with pulse(pattern) accepting "generic", "alignment", or "levelChange", plus
playPattern(patterns, intervalMs, options) and stop(). Route cues to
macos-haptics perform({ pattern, userActivation }), enforce transient
userActivation and a 50ms cooldown, and reject unknown pattern names with TypeError.
</script>
```

Authoring friction is near zero, though without formal WebIDL signatures, verification failures are common enough that retry loops earn their keep.

### 3. External SRI-pinned `<link rel="capability-spec">`

Inline specs drift as soon as two pages copy-paste them. Putting the spec at a URL solves reuse, and adding [Subresource Integrity](https://w3c.github.io/webappsec-subresource-integrity/) fixes provenance (`lumen-folio/sri-link.html`):

```html
<link rel="capability-spec"
      href="./specs/ambient-light.spec"
      integrity="sha384-JuJ+Fj6min0bIz6Sl5C7yVicE2nkN2sjy9XiGnZcIzmg/U66tN+Mxmz60MHS4T/4"
      data-mount="navigator.ambientLight"
      data-transport="macos-ambient-light"
      data-format="webidl">
```

During response interception, the harness fetches `./specs/ambient-light.spec`, verifies the exact `sha384-...` digest before synthesis, and refuses non-loopback third-party spec URLs unless `--allow-remote-specs` is enabled. Every origin linking that exact digest shares one cached, verified implementation.

### 4. Lazy `<link rel="spec">` (`window.PressureObserver`)

Compiling specs eagerly on HTML response slows down cold navigation when a user might never touch the feature. In `frame-governor/lazy-spec.html`, the page declares a lazy spec for [Compute Pressure Level 1](https://w3c.github.io/compute-pressure/):

```html
<link rel="spec"
      href="./specs/compute-pressure.spec.md"
      data-mount="window.PressureObserver"
      data-transport="macos-thermal"
      data-format="spec-doc">
```

At page load, `pipeline.js` does **zero LLM calls (`0 ms`)** and mounts a tiny `Proxy` shell at `window.PressureObserver`. Only when page code actually calls `new PressureObserver(...).observe("cpu")` does the proxy trap trigger `window.__specRuntimeMaterialize()`, fetch `./specs/compute-pressure.spec.md`, synthesize and verify the full class, hot-mount it via `Runtime.evaluate`, and replay the call.

Two subtle bugs showed up immediately when testing real apps with lazy proxies:

- Events wired before first call (`navigator.heartRate.addEventListener("reading", ...)`) were lost if the lazy shell didn't queue `addEventListener`/`removeEventListener` and attach them onto the real materialized object afterward.
- Calling `navigator.haptics.pulse("alignment")` on a cold lazy proxy yields across an async CDP round trip before the real shim runs, by which time Chrome's transient `navigator.userActivation.isActive` window can expire. Capturing `navigator.userActivation.isActive` synchronously inside the proxy trap on click keeps the legitimate user gesture intact while the security fuzzer still flags any shim that spoofs activation when it was `false`.

### 5. Zero-spec discovery (`window.api.*`)

The fifth model removes every `<script type="text/spec">` and `<link>` tag from the HTML (`studio-deck/window-api.html`). Page code simply invokes an unannounced recursive [`Proxy`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Proxy) on `window.api.*` — for example:

```javascript
const gpu = await window.api.accelerator.getHardwareSummary();
const thermal = await window.api.thermal.read();
await window.api.localVision.analyzeText({ text });
```

On the first property call, the proxy captures the path segments (`["accelerator", "getHardwareSummary"]`), argument shapes, and surrounding inline `<script>` context from the DOM, sends a `discover-api` message to the host, and runs a Binding Planner (`src/api-discovery.js`) over registered transport schemas. Supported requests synthesize, verify in `node:vm`, and mount live; requests with no safe host transport (say `window.api.usb.flashRawFirmware()`) fail closed with `CapabilityUnavailableError`. Once a prototype settles down, you can export those discovered `window.api.*` "desire paths" straight into WebIDL Studio.

| Mode | Cold Page-Load Cost | Authoring Friction | Provenance / Caching | Best Use Case |
| --- | --- | --- | --- | --- |
| **Inline WebIDL (`text/spec`)** | High (synthesizes on load) | Medium | Per-spec hash; strict contract checks | Formal API proposals & hardware protocols |
| **Inline Prose (`data-format="prose"`)** | High (synthesizes on load) | Low | Higher variance / more retries | Fast throwaway sketches |
| **External SRI `<link>`** | High on miss, shared across sites | Medium | `sha384` pinned across origins | Reusable shared capabilities |
| **Lazy `<link rel="spec">` `Proxy`** | **`0 ms`** (defers to first call) | Low–Medium | Shared `specHash` once materialized | Rarely triggered APIs & zero-cost page loads |
| **Zero-spec `window.api.*` `Proxy`** | **`0 ms`** (discovers on call) | Zero in HTML | Ephemeral plan; exportable to WebIDL | Discovering developer desire paths |

## How it actually works

Instead of forking Chromium and recompiling Blink for every experiment, the runtime sits right beside a stock [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing) binary over the [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) (`puppeteer-core`). You can split the whole architecture down the middle into an **untrusted browser half** (where LLM-generated JavaScript lives) and a **trusted Node host half** (where pre-audited capability enforcement and hardware calls live).

{{< figure src="/images/building-a-browser-at-runtime/architecture.svg" alt="Architecture diagram of Spec Runtime's Two-Half Security Split: an untrusted Chrome renderer sandbox runs synthesized JS shims injected by a CDP Fetch interception and node:vm verification harness, communicating across Runtime.addBinding to TransportRouter, 18 audited host transports, and 6 fixed-argv macOS Swift helpers." caption="The Two-Half Security Split: synthesized browser JS never touches raw OS APIs; every host call crosses Runtime.addBinding into pre-audited transports." >}}

Here is the actual request lifecycle from URL navigation to live hardware telemetry:

1. **Launch and attach CDP hooks (`src/cdp-harness.js`).** When you run `npm run demo`, the CLI auto-discovers the newest installed Chrome for Testing build and attaches to every page target with three CDP primitives:
   - `Runtime.addBinding({ name: "__specHostRpc" })` — creates the one-way message pipe from browser scripts back to Node.
   - `Page.addScriptToEvaluateOnNewDocument` — mounts the small client RPC helper (`window.__specRuntimeCall`) and the recursive `window.api` `Proxy` trap before any page script runs.
   - `Fetch.enable` with `requestStage: "Response"` scoped to allowlisted origins (`http://127.0.0.1:4174`, `https://spec-runtime-standalone.kinlan-test.workers.dev`, and any `--allow-origin`).

```javascript
await client.send("Runtime.addBinding", { name: "__specHostRpc" });
await client.send("Page.addScriptToEvaluateOnNewDocument", { source: CLIENT_BOOTSTRAP_SCRIPT });
const fetchPatterns = getInterceptableOrigins().map((orig) => ({
  urlPattern: `${orig}/*`,
  resourceType: "Document",
  requestStage: "Response",
}));
await client.send("Fetch.enable", { patterns: fetchPatterns });
```

2. **Parse specs and check the content-addressed cache.** On an intercepted HTML document response, `parse5` extracts any capability declarations (`<script type="text/spec">`, `<link rel="capability-spec">`, or `<link rel="spec">`). Non-2xx responses (like Cloudflare's trailing-slash redirects) pass straight through via `Fetch.continueResponse`. For 200 HTML responses, eager specs compute a cache key over `(specHash, transport, schemaVersion, provider, model)`. Cache hits come back from `.cache/artifacts/` in `0 ms` of LLM time.
3. **Synthesize missing specs concurrently.** If a cold page declares multiple specs (`Pulse Cadence` needs `heartRate`, `haptics`, and `thermal`; `Studio Deck` uses six capabilities), `processHtmlDocument` runs them in parallel via `Promise.all` rather than serializing round trips. Synthesis uses Vercel AI SDK 7 (`streamText()`) across Gemini (Interactions API or `generateContent`), Claude, GPT, Groq, Ollama, or deterministic offline `--mock`, streaming stage telemetry over SSE (`/?inspector=stream`).
4. **Verify in `node:vm` before Chrome ever sees the code.** Before a generated script gets injected into Chrome, `verifier.js` executes it inside an isolated `node:vm` contract sandbox against mock transport handlers. It checks that the expected global (`navigator.heartRate`, `window.PressureObserver`, etc.) exists, exposes the declared methods and attributes, implements `EventTarget` + `AbortSignal` cleanup where specified, passes smoke invocations, and **only calls the bound transport(s)** declared for that capability. If verification fails, the harness feeds the exact failure back to the model for up to `3` synthesis attempts.
5. **Patch strict CSP headers without `'unsafe-inline'`.** Public sites (especially static hosts behind a CDN) often ship tight `Content-Security-Policy` headers and Brotli/gzip compression. `sanitizeInterceptedResponseHeaders()` computes the exact `sha256-...` digest of each injected `<script data-spec-mount>` block, appends only those hashes to `script-src` under [Content Security Policy Level 3](https://w3c.github.io/webappsec-csp/), and strips `content-length`, `content-encoding`, `transfer-encoding`, and `etag` before calling `Fetch.fulfillRequest` so Chrome decodes the modified HTML cleanly.
6. **Forward runtime calls across `__specHostRpc`.** Once the page runs, calling a synthesized method like `navigator.haptics.pulse("alignment")` dispatches JSON-RPC (`{ transport, method, params }`) through `Runtime.addBinding` into Node's `TransportRouter`.



## The Two-Half Security Split (and what runs where)

If you let an untrusted web page prompt an LLM into generating Node code with OS access, you have basically built remote code execution as a browser feature. Keeping the split strict makes the threat model much more concrete:

- **Built at runtime inside Chrome (`navigator.*`, `window.api.*`, `pure-js`, CSS substrates):** WebIDL shims, pure-software JS APIs (`tc39-signals`, `task-scheduler-pool`, `dom-parts-template`, `local-dp-telemetry`, `webmcp-tool-context`), and visual/layout prototypes in `primitive-lab.html` built over [HTML-in-Canvas](https://github.com/WICG/html-in-canvas) (`layoutsubtree`, `drawElementImage`), the [CSS Painting API](https://drafts.css-houdini.org/css-paint-api-1/) (`CSS.paintWorklet`), `CSS.highlights`, and `ElementInternals` stay 100% inside the renderer sandbox with zero Node IPC. Proposed HTTP headers can also be simulated during `Fetch.requestPaused` (`evaluateCustomResponseHeaders`).
- **Pre-written and audited in Node (`18` built-in transports + `6` macOS Swift helpers):** Anything touching Bluetooth, Taptic hardware, thermal telemetry, Metal, CoreGraphics, NaturalLanguage, files, or network status crosses `Runtime.addBinding` into a registered transport in `src/transports/`.

Crucially, **privacy and safety rules live on the host side of the pipe**, not in the LLM-generated shim:

- **Quantization stays on the host:** `macos-ambient-light` reads display/sensor values via `ioreg` in Node and quantizes them into 5 coarse buckets (`5`, `30`, `180`, `650`, `2500` lux) before anything returns across CDP. A buggy or adversarial browser shim never sees raw sensor floats.
- **Consent and cooldowns stay on the host:** `TransportRouter` enforces origin allowlists and per-origin consent grants; `macos-haptics` checks transient activation and a `50 ms` cooldown; `os-biometrics-attest` holds origin-scoped P-256 keys inside `node:crypto` behind a `500 ms` cooldown so private keys never enter JS.
- **Jails and blocklists stay on the host:** `os-file-workspace` throws `PathEscapeError` on `../` traversal and restricts deletions to reversible Trash; `os-local-ai-vision` enforces an `8,192`-byte offline cap; `os-mdns` strips raw IPs; `os-desktop-shell` blocks reserved OS shortcuts (`Cmd+Q` -> `ReservedHotkeyError`); `os-security-devices` refuses firmware flashing (`OperationRefused`).
- **New host bridges stay off by default:** Opt-in `--allow-host-synthesis` lets developers draft custom `host-*` transports (like `host-dns-lookup` or `host-disk-pressure`), but they run inside a separate Node VM with only a frozen `ctx.*` kit (`runAllowlistedCli`, `readProcSys`, `dns.lookup`, `jailFs`, `quantize`) after passing static AST auditing, a 3-OS dry-run, and explicit human approval.

{{< details "All 18 built-in host transports and their primary boundaries" >}}
| Transport (`src/transports/`) | Host Helper / Probe | Primary Boundary / Guard |
| --- | --- | --- |
| `ble-gatt` | `helpers/ble-gatt.swift` (`CoreBluetooth`) + `0x180D`/`0x2A37` sim | Allowlisted GATT service/characteristic UUIDs; per-origin consent |
| `macos-haptics` | `helpers/haptics.swift` (`NSHapticFeedbackManager`) | Pattern allowlist (`generic`, `alignment`, `levelChange`), `userActivation`, `50 ms` cooldown |
| `macos-thermal` | `helpers/thermal.swift` (`ProcessInfo.thermalState`) + `pmset` | Discrete 4-level pressure tier + coarse battery telemetry |
| `macos-ambient-light` | `ioreg` ambient lux & display brightness | Host-quantized strictly to 5 lux buckets (`5`, `30`, `180`, `650`, `2500`) |
| `os-accelerator` | `helpers/macos-accelerator.swift` (`Metal`) | Quantized memory/model-GB tiers rather than raw byte sizes |
| `os-presence` | `defaults` + `ioreg` (macOS) / `loginctl` (Linux) | Coarse idle buckets (`active`, `1-5m`, `5m+`) + boolean Focus state |
| `os-mdns` | `dns-sd` / `avahi-browse` (`live`) or simulator | Allowlisted service types only; redacted LAN IP addresses |
| `os-app-intents` | `shortcuts list` + scoped built-in actions | Action allowlist (refuses `shell.exec`), `userActivation`, zero calendar titles |
| `os-display-geometry` | `helpers/macos-display.swift` (`AppKit` / `CoreGraphics`) | Quantized EDR headroom buckets and coarse display metrics |
| `os-audio-state` | `system_profiler` audio metadata | Anonymized audio route IDs; `userActivation` required for `syncMicMute` |
| `os-biometrics-attest` | Host `node:crypto` P-256 / ES256 signing | Non-exportable origin keys, `userActivation`, `500 ms` cooldown |
| `os-desktop-shell` | Dock badge/progress, hotkey registry & notifications | Reserved hotkey blocklist (`Cmd+Q` -> `ReservedHotkeyError`), badge caps |
| `os-local-ai-vision` | `helpers/macos-vision.swift` (`NaturalLanguage`) | Offline-only processing; `8,192`-byte input cap (`InputTooLarge`) |
| `os-file-workspace` | Jailed host workspace | Strict containment (`PathEscapeError`), reversible Trash only |
| `os-continuity-network` | `scutil` network flags + concealed clipboard | Coarse reachability flags only (zero IPs/MACs/SSIDs) |
| `os-security-devices` | FIDO2 / SmartCard inventory + presence check | Refuses raw/destructive commands (`flashFirmware` -> `OperationRefused`) |
| `win-shell-npu` | Guarded Windows `pnputil` probe + cross-host sim | Jump List & Action allowlists (`ActionNotAllowed` on `powershell.exec`) |
| `linux-portal-pipewire` | Guarded `gdbus` / `pw-dump` / `wayland-info` + sim | Portal capability flags and anonymized PipeWire nodes (zero MACs) |
{{</ details >}}

## Turning experiments into real specs

Launching against an external site opens two tabs in the same Chrome for Testing window: Tab 1 on the site being tested, and Tab 2 on the local Workbench (`http://127.0.0.1:4174/?inspector=stream`). Because CDP attaches to every target, clicking around the public Workers demos streams live parsing, model tokens, `node:vm` checks, and host RPC events side-by-side.

A lot of the value once synthesis works is the tooling around closing the loop back to real standards work:

- **WebIDL Studio & `/build.html`:** Describe a capability by text or speech and generate all 5 declaration formats plus a runnable test app and optional `host-*` transport together.
- **Security Boundary Audit (`/spec-labs.html`):** Probes synthesized shims in adversarial sandbox states — cross-origin iframes, inactive `userActivation`, hidden tabs (`visibilityState === "hidden"`), rapid burst abuse, and unquantized float leaks — catching cases where a shim ignores the activation state or tries to fake `userActivation: true`.
- **Trace Record/Replay & Differential Interop:** Captures real hardware runs under `.cache/traces/` so flaky hardware faults (`permission-revoked`, `ipc-latency-250ms`) replay deterministically, alongside differential checks comparing implementations across formats (building directly on the Native vs. Polyfill checks in the [web + ai spec polyfill testbed](/labs/platform-observability/spec-polyfill-browser/)).
- **Graduation to Engine:** Takes observed `window.api.*` desire paths, crystallizes them into formal WebIDL, and generates Blink, WebKit, or Gecko implementation scaffolds (plus minimal WPT suites) once an API earns real usage.
- **Why standalone origins matter (`please mind the model gap`):** Running the 5 × 5 testbed decoupled from the workbench forces the runtime to survive real HTTPS origins, CDN compression, and strict CSP — and surfaces where language models lag recent Web APIs, which pairs with [please mind the model gap](/please-mind-the-model-gap/).

## Running it locally

If you want to run the exact demo against the live Cloudflare Workers matrix yourself:

```bash
git clone https://github.com/PaulKinlan/spec-runtime.git
cd spec-runtime
npm install
npm run build-helpers
npm test

# Open Chrome for Testing with the public 5x5 matrix (Tab 1) + Workbench Live Stream on :4174 (Tab 2)
# Uses GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY / GROQ_API_KEY / OLLAMA_BASE_URL if set, or add --mock
npm run demo

# Deterministic offline fallback
npm run demo:mock
```

## What still breaks (and what a real engine would need)

The prototype works well enough to make the ergonomics real on a laptop, and just as importantly it shows very clearly where a CDP harness runs out of road:

1. **`userActivation` over IPC can still be spoofed by a compromised renderer.** Right now the browser half passes `userActivation` metadata across CDP. The security fuzzer checks that generated shims respect `navigator.userActivation.isActive`, which catches accidental LLM mistakes, not malicious page scripts. In a real browser engine (`RenderFrameHost` or equivalent), activation checks and permission state live on the browser-process side of the pipe — similar in spirit to why [browser-environment-broker](/labs/delegated-authority/browser-environment-broker/) and [the browser is the sandbox](/the-browser-is-the-sandbox/) keep capability checks out of page JS.
2. **Blink internals, cross-origin iframes, and Workers.** A JS shim over CDP cannot fake declarative `<link rel="prefetch">` timing, CSS layout invalidation across sibling boxes, or opaque cross-origin frame guarantees. Supporting Dedicated and Service Workers cleanly also requires browser-process binding rather than page-context CDP hooks (Spec Labs currently simulates Worker exposure via a main-thread `postMessage` bridge).
3. **Cold latency, nondeterminism, and the unequal web.** Even with parallel `Promise.all` synthesis, a cold page hitting a live frontier model takes multiple seconds, whereas a disk-cache hit is `0 ms`. Runtime synthesis makes a great prototyping loop and desire-path detector, not a great per-pageview shipping mechanism for end users — for production browsers, you still want verified, signed specs and tests to graduate the winning `0.1%` into deterministic code.

I came away from building this much more convinced that the gap between "a developer has a concrete capability hunch" and "testing that hunch on real web apps with real hardware telemetry" does not need a full Chromium C++ branch on day one. Put a narrow, pre-audited transport split behind CDP and `node:vm`, test it across real HTTPS origins, keep what survives, and delete the rest.
