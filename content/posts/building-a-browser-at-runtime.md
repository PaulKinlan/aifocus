---
title: building a browser at runtime
seotitle: ""
slug: building-a-browser-at-runtime
description: "An LLM is transforming the web, but not in the way most expect. We
  can redefine how the browser understands capabilities, exposing them
  dynamically on demand, and even generating them. This approach promises
  radical flexibility and new possibilities, but also introduces significant
  risks that browser engineers must address. The hope is that developers won’t
  need formal WebIDL or complex setups anymore. Just declare the
  capabilities needed, and the LLM builds the browser interface afterward."
date: 2026-12-11T10:21:52.776Z
draft: false
authors:
  - paulkinlan
---
On the open web, [the browser is the sandbox](/the-browser-is-the-sandbox/). Visiting a URL gives a site strict origin isolation, OPFS private storage, Dedicated Workers, and capability prompts without touching your machine. It's a key part of the [SLICE](https://paul.kinlan.me/slice-the-web/) principle.

But LLMs are an everything machine, and for me they fundamentally change the meaning of the web and browsers.

In [how might a browser be developed?](/how-might-a-browser-be-developed/), I looked at two timelines: a near-term future where coding models implement features against detailed specs and Web Platform Tests, and a far-term future where a minimal runtime generates missing capabilities from page intent on demand.

So, what if the page declared the capabilities it needed to operate and you had a sufficiently fast LLM to build the browser's interface to the operating system or software capability at the time of request... What might that enable?

I've found a way to test it out. The code and demo of it working is in [`PaulKinlan/spec-runtime`](https://github.com/PaulKinlan/spec-runtime), and it's generating browser features that the page needs in about 30 seconds.

Back in [how might a browser be developed?](/how-might-a-browser-be-developed/) I discussed taking [Fauxmium and Interceptium](/interception/) to an extreme where the browser starts with a minimal core and synthesizes missing Web APIs from a page's declarations or intent. This is that, and this post is my attempt to articulate how it all works.

To test it on something real on my Linux box (Omarchy on Hyprland), I decided on a question I've had for a long time: Why can't a website access my LLM subscription instead of the PromptAPI? So I opened `/build.html` and prompted it to expose the LLM providers and usage stats that Omarchy already tracks under `~/.local/state/omarchy/agents/usage/*.json`:

> Expose Omarchy's menu-bar LLM providers and usage status from `~/.local/state/omarchy/agents/usage/*.json` on `navigator.omarchyAgents` with `listProviders()` and `getUsageSummary()`, redacting any personal email addresses or tokens.

Because no built-in transport knew about Omarchy's usage files, `spec-runtime` scanned the host environment (`src/host-environment.js` and `src/host-guidance.js`), drafted a scoped `host-omarchy-agents` Node bridge, verified the generated `navigator.omarchyAgents` shim inside `node:vm`, auto-mounted both (`npm run start` enables `--allow-host-synthesis`), and rendered a live test app in about 27 seconds using `google/gemini-helium`. Clicking `listProviders()` read the real local provider stats (`agy`, `claude`, `codex`, `copilot`, and the rest) in `9ms` with email addresses and tokens stripped out.

{{< figure src="/images/building-a-browser-at-runtime/omarchy-llm-providers-demo.png" alt="Screenshot of spec-runtime Build Studio running on Omarchy Linux: a synthesized host-omarchy-agents bridge and navigator.omarchyAgents shim mounted live via google/gemini-helium, with listProviders() returning real Gemini and Claude usage stats in 9ms alongside the 5-stage synthesis Stream inspector and passing node:vm verification checks." caption="Running /build.html live on Omarchy Linux: prompting the runtime to expose local LLM provider stats synthesized both the host-omarchy-agents bridge and the navigator.omarchyAgents browser API, verified in node:vm and running in 9ms." >}}

What would you actually do with this? A lot of the motivation came from building [Voicebox](https://github.com/PaulKinlan/voicebox) ([my voice harness is my new operating system](/voice-harness/)). Every time a web app needs something outside the browser sandbox (reading a host directory outside a picked folder handle, running a local CLI harness, driving Bluetooth hardware, or talking to Omarchy's LLM subscriptions) we have to fall back to the same naff escape hatch: ask the user to install a `localhost` daemon and pray CORS, TLS certificates, and auth tokens hold together. Chrome's [Local Network Access](https://developer.chrome.com/blog/local-network-access) work rightly cracks down on silent requests to `127.0.0.1` from public sites, leaving apps with extra permission prompts and no standard way to ask for a host.

`spec-runtime` tests one end of that problem by generating the missing browser API surface on demand, avoiding a separate Electron wrapper or browser extension for every small idea. It also gives browser engineers a fast loop to try a proposed API on real OS hardware and catch ergonomic breaks (`userActivation`, event ordering, permission prompts) before writing C++ in Blink.

{{< warning >}}This demo generates the interface to the OS at runtime from untrusted web page markup and JavaScript call sites. It should go without saying this is incredibly risky. Please treat it strictly as a local experimentation harness over [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing). <b>PLEASE do not</b> run this for anything other than demoing.{{</ warning >}}

I also made five independent static web apps ([`spec-runtime-standalone.kinlan-test.workers.dev`](https://spec-runtime-standalone.kinlan-test.workers.dev/) - you really need to use Chrome for Testing) across all the different ways that I experimented with creating APIs and browser features at runtime. While you can visit the page in each of the demos, you won't be able to use them, well, because the capabilities required don't exist in any browser. 

I tested 5 different ways to build a browser to match developer intent.

1. _Inline WebIDL (`<script type="text/spec" data-format="webidl">`)_ - the page ships a real `interface HeartRateMonitor : EventTarget { Promise<undefined> start(); }` in a `<script type="text/spec">` tag, and the runtime generates the `navigator.heartRate` browser shim wired to the pre-audited `ble-gatt` host transport that pipes Bluetooth `0x180D`/`0x2A37` packets. [Jump to details](#inline-webidl)
2. _Inline prose (`<script type="text/spec" data-format="prose">`)_ - you're not a Standards nerd, so skip the IDL and write plain English: "provide subtle macOS trackpad Force Touch haptic cues through `navigator.haptics` with `pulse(pattern)` accepting `generic`, `alignment`, or `levelChange`, enforce a 50ms cooldown, and reject unknown patterns with `TypeError`." The LLM produces the same browser shim wired to the pre-audited `macos-haptics` host transport as method 1. [Jump to details](#inline-prose)
3. _External SRI-pinned `<link rel="capability-spec">`_ - same idea, but the spec lives in its own file: `<link rel="capability-spec" href="./specs/ambient-light.spec" integrity="sha384-JuJ+...">` declares `navigator.ambientLight`, and the harness verifies that digest before synthesis so many origins can share one cached implementation. [Jump to details](#external-sri-link)
4. _Lazy `<link rel="spec">` (`window.PressureObserver`)_ - the same linked spec, but nothing is generated at page load. A `Proxy` sits at `window.PressureObserver` and only calls the LLM when page code runs `new PressureObserver(...).observe("cpu")`, hot-mounting the real class and replaying the call. [Jump to details](#lazy-link-spec)
5. _Zero-spec discovery (`window.api.*`)_ - why can't we just YOLO an API name and see if the LLM implements it? No tags at all: page code calls `await window.api.accelerator.getHardwareSummary()` and a recursive `Proxy` captures the path and argument shapes, plans a binding over the registered transports, then synthesizes and verifies it (hint: it works really well). [Jump to details](#zero-spec-discovery)

I also took it a bit further in two directions.

1. For any given Hugging Face model, can we build a browser API around it and get it running directly in the browser? In `/hf-api-studio.html`, you can search the live Hugging Face Hub, inspect a repo's metadata and ONNX files, and wrap it in a typed WebIDL API backed by one of three real execution runtimes (with no fake or simulated responses): in-browser `@huggingface/transformers` (WebGPU with WASM fallback), a custom WebGPU WGSL compute kernel with `onnxruntime-web`, or a server-proxied Hugging Face Inference Router endpoint (`/api/hf-models/infer`). Below, selecting `Xenova/all-MiniLM-L6-v2` from live Hub search mounts `navigator.ai.embedder` and runs real 384-dimensional embeddings and cosine similarity right inside Chrome.

{{< figure src="/images/building-a-browser-at-runtime/hf-model-studio-demo.png" alt="Screenshot of spec-runtime HF Model Studio searching live Hugging Face Hub for minilm, selecting Xenova/all-MiniLM-L6-v2, mounting navigator.ai.embedder with In-Browser Transformers.js, and returning real 384-dim embeddings with cosine similarity 0.478116 on WASM." caption="HF Model Studio (/hf-api-studio.html): live Hugging Face Hub search wrapping Xenova/all-MiniLM-L6-v2 as navigator.ai.embedder and executing real 384-dim embeddings in Chrome via @huggingface/transformers." >}}

2. I want to see whether new UI primitives can be prompted into existing pages. I do a lot of work with [HTML-in-Canvas](https://github.com/WICG/html-in-canvas) ([html-in-canvas.site](https://html-in-canvas.site)), and a question sits in the back of my head: how should we be developing CSS in the future?

The problem is that a new CSS primitive is expensive to try. You write an explainer, discuss it on mailing lists, add a property to Blink, and only then see how it feels in a real page. It's completely out of reach for the majority of developers. With LLMs and on-the-fly generation there is a question of: what primitives do we even need? Because HTML-in-Canvas lays out real DOM inside a `<canvas>` and exposes it as a snapshot per rendering update (`content="drawable"`, `paint`, `drawElementImage`, `captureElementImage`), the browser already contains both halves of the loop:

- **Retained mode:** the existing DOM and CSS layout engine, with its accessibility tree, focus handling, and hit testing.
- **Immediate mode:** the `paint` handler, which redraws the snapshot of each `drawable` subtree every frame and can place or transform it with `drawElementImage` and `updateElementGeometry`.

That combination means a new layout or graphical primitive can be generated without touching Blink, and now, I think, the intent of the design becomes more important than the platform capabilities that exist in the engine.

You can see this for yourself in `/primitive-lab.html`, where you can test four kinds of UI primitives: CSS layouts (masonry, radial command palette, split-pane, and live HTML-in-Canvas wave slicing via `ctx.drawElementImage`), new DOM elements, real `CSS.paintWorklet` and multi-layer `CSS.highlights` experiments, and pure-JS Web API proposals, with live CSS custom property sliders wired straight into the preview frame. Below is the 100,000-row `<virtual-list>` prototype jumped to row `#4,210`, keeping only 14 DOM row nodes mounted with `aria-setsize` and live latency bars.

{{< figure src="/images/building-a-browser-at-runtime/primitive-lab-virtual-list-demo.png" alt="Screenshot of spec-runtime Primitives & Canvas Lab running a 100,000-row virtual-list custom element prototype jumped to row #4,210, showing 14 mounted DOM nodes (99.99% skipped), live CSS custom property sliders for --row-height, --list-height, and --overscan, the JS prototype editor, and console telemetry." caption="Primitives & Canvas Lab (/primitive-lab.html): a 100,000-row <virtual-list> custom element jumped to #4,210 with only 14 DOM nodes mounted (99.99% skipped) and live CSS custom property sliders." >}}

What I was testing here was how _authoring intent_ changes latency, cacheability, and breakage rates, and broadly trying to answer the question: "Could generating a browser to match the page's intent be a thing?" And then: does a page need formal [WebIDL](https://webidl.spec.whatwg.org/), can plain English prose work, should external specs be pinned cryptographically, or can a page skip declarations altogether and just call `window.api.heartRate.watch(...)`?

While I think this is an incredibly novel approach that also scratched an itch, _and_ I also really enjoyed pushing on the idea of building a browser around a page at runtime (and it is what I think LLM apps will be doing because they will define the pages at runtime too), **I think this is a lot more useful for browser engineers** to quickly test a concept or an idea, or even how the developer-ergonomics might best be defined without having to commit it into a browser (heck, I suspect it's more agent-ergonomics). It turns hours or days of experimentation into minutes and it opens up opportunities for people who are not C or C++ engineers to tinker with ideas in Chromium.

If you are not interested in how it all works, I just want to leave you with a thought experiment: **Seeing what can be done now, what happens when LLMs get a lot faster and more intelligent and what does that mean for the web and the browser?** I have thoughts, hence this entire blog. I think the web and the industry that defines the specs aren't moving with the requisite speed or understanding of what is actually happening, and we're missing opportunities for more fundamental lower-level primitives.

Now... how does it all work?

Instead of forking Chromium and recompiling Blink for every experiment, the runtime sits right beside a stock [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing) binary over the [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) (`puppeteer-core`). You can split the whole architecture down the middle into an **untrusted browser half** (where LLM-generated JavaScript lives) and a **trusted Node host half** (where pre-audited capability enforcement and hardware calls live).

{{< figure src="/images/building-a-browser-at-runtime/architecture.svg" alt="Architecture diagram of Spec Runtime's Two-Half Security Split: an untrusted Chrome renderer sandbox runs synthesized JS shims injected by a CDP Fetch interception and node:vm verification harness, communicating across Runtime.addBinding to TransportRouter, 18 audited host transports, and 6 fixed-argv macOS Swift helpers." caption="The Two-Half Security Split: synthesized browser JS never touches raw OS APIs; every host call crosses Runtime.addBinding into pre-audited transports." >}}

Here is the actual request lifecycle from URL navigation to live hardware telemetry:

1. **Launch and attach CDP hooks (`src/cdp-harness.js`).** When you run `npm run demo`, the CLI auto-discovers the newest installed Chrome for Testing build and attaches to every page target with three CDP primitives:
   - `Runtime.addBinding({ name: "__specHostRpc" })`: creates the one-way message pipe from browser scripts back to Node.
   - `Page.addScriptToEvaluateOnNewDocument`: mounts the small client RPC helper (`window.__specRuntimeCall`) and the recursive `window.api` `Proxy` trap before any page script runs.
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
3. **Synthesize missing specs concurrently.** If a cold page declares multiple specs (`Pulse Cadence` needs `heartRate`, `haptics`, and `thermal`; `Studio Deck` uses six capabilities), `processHtmlDocument` runs them in parallel via `Promise.all` rather than serializing round trips. Synthesis uses Vercel AI SDK 7 (`streamText()`) across Gemini (defaulting to `gemini-helium` via Interactions API or `generateContent`), Claude, GPT, Groq, Ollama, or deterministic offline `--mock`, streaming stage telemetry over SSE (`/?inspector=stream`).
4. **Verify in `node:vm` before Chrome ever sees the code.** Before a generated script gets injected into Chrome, `verifier.js` executes it inside an isolated `node:vm` contract sandbox against mock transport handlers. It checks that the expected global (`navigator.heartRate`, `window.PressureObserver`, etc.) exists, exposes the declared methods and attributes, implements `EventTarget` + `AbortSignal` cleanup where specified, passes smoke invocations, and **only calls the bound transport(s)** declared for that capability. If verification fails, the harness feeds the exact failure back to the model for up to `3` synthesis attempts.
5. **Patch strict CSP headers without `'unsafe-inline'`.** Public sites (especially static hosts behind a CDN) often ship tight `Content-Security-Policy` headers and Brotli/gzip compression. `sanitizeInterceptedResponseHeaders()` computes the exact `sha256-...` digest of each injected `<script data-spec-mount>` block, appends only those hashes to `script-src` under [Content Security Policy Level 3](https://w3c.github.io/webappsec-csp/), and strips `content-length`, `content-encoding`, `transfer-encoding`, and `etag` before calling `Fetch.fulfillRequest` so Chrome decodes the modified HTML cleanly.
6. **Forward runtime calls across `__specHostRpc`.** Once the page runs, calling a synthesized method like `navigator.haptics.pulse("alignment")` dispatches JSON-RPC (`{ transport, method, params }`) through `Runtime.addBinding` into Node's `TransportRouter`.

The standalone web app harness tries to run the same app across all 5 ways of building an API dynamically so it's easier to compare and contrast the results.

## The Methods
I chose a number of different ways to have the page define the capabilities it needed, ranging from using the language a browser engineer already knows (IDL) all the way to "just fart out an API string and see if it works". The range of tests covers as much of the gamut of generation as I think possible, from building it all before running it, all the way to running it as it's requested.  

Every single method has a lot of drawbacks (while also being rather interesting if you ask me).

### 1. Inline WebIDL (`<script type="text/spec" data-format="webidl">`) {#inline-webidl}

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

Because WebIDL gives explicit method names, return signatures, and `EventTarget` inheritance, we can verify each generated interface reliably in `node:vm` and cache it cleanly by hash so that future runs are quicker.

### 2. Inline prose (`<script type="text/spec" data-format="prose">`) {#inline-prose}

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

It is quick to write, though without WebIDL signatures the first pass fails often enough that the retry loop actually matters.

### 3. External SRI-pinned `<link rel="capability-spec">` {#external-sri-link}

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

### 4. Lazy `<link rel="spec">` (`window.PressureObserver`) {#lazy-link-spec}

Compiling specs eagerly on HTML response slows down navigations when a user might never touch the feature. In `frame-governor/lazy-spec.html`, the page declares a lazy spec for [Compute Pressure Level 1](https://w3c.github.io/compute-pressure/):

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

### 5. Zero-spec discovery (`window.api.*`) {#zero-spec-discovery}

The fifth model removes every `<script type="text/spec">` and `<link>` tag from the HTML (`studio-deck/window-api.html`). Page code simply invokes an unannounced recursive [`Proxy`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Proxy) on `window.api.*`, for example:

```javascript
const gpu = await window.api.accelerator.getHardwareSummary();
const thermal = await window.api.thermal.read();
await window.api.localVision.analyzeText({ text });
```

On the first property call, the proxy captures the path segments (`["accelerator", "getHardwareSummary"]`), argument shapes, and surrounding inline `<script>` context from the DOM, sends a `discover-api` message to the host, and runs a Binding Planner (`src/api-discovery.js`) over registered transport schemas. Supported requests synthesize, verify in `node:vm`, and mount live; requests with no safe host transport (say `window.api.usb.flashRawFirmware()`) fail closed with `CapabilityUnavailableError`. Once a prototype settles down, you can export those discovered `window.api.*` "desire paths" straight into WebIDL Studio.

| Mode | Cold Page-Load Cost | Authoring Friction | Best Use Case |
| --- | --- | --- | --- |
| **Inline WebIDL (`text/spec`)** | High (synthesizes on load) | Medium | Formal API proposals & hardware protocols |
| **Inline Prose (`data-format="prose"`)** | High (synthesizes on load) | Low | Fast throwaway sketches |
| **External SRI `<link>`** | High on miss, shared across sites | Medium | Reusable shared capabilities |
| **Lazy `<link rel="spec">` `Proxy`** | **`0 ms`** (defers to first call) | Low–Medium | Rarely triggered APIs & zero-cost page loads |
| **Zero-spec `window.api.*` `Proxy`** | **`0 ms`** (discovers on call) | Zero in HTML | Discovering developer desire paths |

I also spent some time creating examples of capabilities that don't yet exist on the web and building the `transport` (i.e., the native bridge that works the same across OSes). While on one level this defeats the purpose of true capability generation, it really does speed up experimentation and allows you to build on top of it and extend or change it to your heart's content at runtime.

| Transport (`src/transports/`) | Host Helper / Probe | Primary Boundary / Guard |
| --- | --- | --- |
| `ble-gatt` | `helpers/ble-gatt.swift` (`CoreBluetooth`) + `0x180D`/`0x2A37` sim | Allowlisted GATT service/characteristic UUIDs; per-origin consent |
| `macos-haptics` | `helpers/haptics.swift` (`NSHapticFeedbackManager`) | Pattern allowlist (`generic`, `alignment`, `levelChange`), `userActivation`, `50 ms` cooldown |
| `macos-thermal` | `helpers/thermal.swift` (`ProcessInfo.thermalState`) + `pmset` | Discrete 4-level pressure tier + coarse battery telemetry |
| `macos-ambient-light` | `ioreg` ambient lux & display brightness | Host-quantized strictly to 5 lux buckets (`5`, `30`, `180`, `650`, `2500`) |
| `os-accelerator` | `helpers/macos-accelerator.swift` (`Metal`) | Quantized memory/model-GB tiers rather than raw byte sizes |
| `os-presence` | `defaults` + `ioreg` (macOS) / `loginctl` (Linux) | Coarse idle buckets (`active`, `1-5m`, `5-15m`, `15m+`) + boolean Focus state |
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

Many of you will know that I'm not a football fan, but my kids are... Anyway, that's enough shoehorning a metaphor from an area that I know nothing about (football) into one where I know enough to do damage (to be read as: I know as much about this as I do football). **Security**. 

Needless to say this entire project is full of risks and holes that the browser has been painstakingly (and painfully) working _against_ for three decades. I rail against Tag Manager and sites allowing any 3P code to run in 1P context. This is that on steroids. This entire project is letting you run untrusted content *from a web page* GENERATED BY AN LLM WITHOUT HUMAN REVIEW. We have an Uber remote code execution as a system service, or as I like to call it, URCEAASS, nice. So I did what all diligent people do. I spent a fair amount of time with my LLM talking about how we might protect users (and I even worked on a proposal - see the end of the blog), so I decided to at least document some of the considerations here.

Generating pure browser JavaScript (WebIDL shims, pure-JS APIs, CSS Paint Worklets, Custom Highlights, HTML-in-Canvas prototypes) does not hand a page OS privileges by itself. Every synthesized `<script>` still runs inside the origin's normal Chrome renderer sandbox with no direct filesystem, socket, or shell access.

The obvious attack on this half is prompt injection: a hostile page can slip instructions into `<script type="text/spec">` or prose descriptions to steer the model into writing bad JS. The worst outcome when the shim stays in Chrome should be code that already could have run as normal page JS, plus a `node:vm` verification step (`verifier.js`) that confirms the generated script only invokes the transport(s) bound to that declaration and cannot call out to another registered transport.

You cannot ask an LLM-generated shim to enforce privacy, rate limits, or path checks. Either the model forgets a check on one code path, or malicious page JS skips the shim altogether and calls `__specHostRpc` directly across `Runtime.addBinding`. Every guard has to run in Node before a transport touches the OS or returns data:

- **Fingerprinting and raw sensor/PII leakage:** `macos-ambient-light`, `os-accelerator`, and `os-presence` quantize raw readings into coarse buckets (`5`, `30`, `180`, `650`, `2500` lux, four GPU tiers, and four idle buckets) inside Node, while `os-mdns` and `os-continuity-network` strip raw IP addresses, MACs, and Wi-Fi SSIDs so they never enter renderer memory.
- **Consent bypass, key exfiltration, and spam:** `TransportRouter` enforces origin allowlists and per-origin consent grants before dispatching any RPC. `macos-haptics` and `os-biometrics-attest` require transient user activation and enforce `50 ms` / `500 ms` cooldowns, and `os-biometrics-attest` holds origin-scoped P-256 private keys inside `node:crypto` so they never cross into JS.
- **Filesystem escape and destructive OS actions:** `os-file-workspace` jails paths (`PathEscapeError` on `../` traversal) and restricts deletions to reversible Trash; `os-desktop-shell` blocks reserved OS shortcuts (`Cmd+Q` -> `ReservedHotkeyError`); `os-security-devices` rejects `flashFirmware`; `os-app-intents` and `win-shell-npu` block `shell.exec` and `powershell.exec`; and `os-local-ai-vision` caps input at `8,192` bytes offline.

`--allow-host-synthesis` ... a disaster movie in the making (but ooohhh so powerful) as it allows tools like `/build.html` to generate new `host-*` transports (such as `host-omarchy-agents`, `host-dns-lookup`, or `host-disk-pressure`). That intentionally lets the LLM cross into the trusted Node half and it requires user approval.

Did I say that this isn't secure? Let me say it again. Nothing about the experiment is secure, but it also has a number of other issues. Whilst the prototype works well enough to feel the ergonomics on my PC, it also shows what you can't do without changing the browser itself:

1. **`userActivation` over IPC can still be spoofed by a compromised renderer.** Right now the browser half passes `userActivation` metadata across CDP. The security fuzzer checks that generated shims respect `navigator.userActivation.isActive`, which catches accidental LLM mistakes, not malicious page scripts. In a real browser engine (`RenderFrameHost` or equivalent), activation checks and permission state live on the browser-process side of the pipe (similar in spirit to why [browser-environment-broker](/labs/delegated-authority/browser-environment-broker/) and [the browser is the sandbox](/the-browser-is-the-sandbox/) keep capability checks out of page JS).
2. **Blink internals, cross-origin iframes, and Workers.** A JS shim over CDP cannot fake declarative `<link rel="prefetch">` timing, CSS layout invalidation across sibling boxes, or opaque cross-origin frame guarantees. Supporting Dedicated and Service Workers cleanly also requires browser-process binding rather than page-context CDP hooks (Spec Labs currently simulates Worker exposure via a main-thread `postMessage` bridge).
3. **Cold latency, nondeterminism, and the unequal web.** Even with parallel `Promise.all` synthesis, a cold page hitting a live frontier model takes multiple seconds, whereas a disk-cache hit is `0 ms`. Runtime synthesis makes a great prototyping loop and desire-path detector, not a great per-pageview shipping mechanism for end users. For production browsers, you still want verified, signed specs and tests to graduate the winning `0.1%` into deterministic code.

Very close, but still far away from being able to completely build the browser on the fly.

So as I wrap up, what is my actual concrete set of proposals? If this were to be a thing, I've spent a lot of time thinking (and being egged on by my LLM that thinks I'm very clever and insightful) about my recent experiments. To enable runtime generation, we really do need a defined "Escape Hatch", and I think playing around with the concept of Environments might be an answer, where each environment can expose the capabilities of the system that it wants to expose. Environments could be managed by the user, the OS, the enterprise admin, etc., and because they are a browser-defined bridge they can be monitored (think malware detection, etc.).

When Voicebox outgrew its first local Node daemon across OPFS workspaces, Linux sandboxes, and remote boxes, a simpler model showed up in its codebase (`core/environment.ts` and `core/env-transport.ts`). The browser itself becomes one environment (`browser`) inside a user-managed list of typed execution hosts. Most tasks never need a local server at all because a Dedicated Worker over OPFS (or an in-browser Wasm Linux VM like [vm runtime mini-apps](/labs/browser-delivered-vms/vm-runtime-mini-apps/)) runs with zero install. When a task does need more than the tab, the same descriptor covers disposable local OS sandboxes (`fence`, such as Bubblewrap + `systemd-run` on Linux or Seatbelt/microVMs on macOS), explicitly flagged local bridges (`client-native`), and paired external hosts (`remote`).

Putting the browser in the middle of a `navigator.environments` API gives apps a single contract for talking to those hosts:

- **Key-pinned identity:** Pairings, approvals, and task logs bind to a handshake key (`key`), never mutable hostnames or `127.0.0.1` ports that another process can hijack on restart (`environment-key-mismatch`).
- **Probed boundaries:** Declaring `"sandboxed": true` in config proves nothing. In Voicebox, an environment's boundary stays `unmeasured` until a self-probe (`sandbox-probe/1`) checks real marker writes (`EROFS`/`EACCES`), `Seccomp`/`CapEff`, and namespaces, and the browser permission picker shows that probe report directly.
- **Enforced limits:** Wall-time, output-byte, and concurrency ceilings apply before dispatch (for example, `300s` and `64 KiB` for in-tab `browser` execution versus longer windows for fenced or remote builds), rejecting unbounded requests immediately (`unbounded-executor`).
- **Audited file transfers:** Moving files between OPFS, a local `fence`, and a `remote` host goes through self-verifying SHA-256 bundles (`voicebox-transport/1`) with fixed file/byte caps and hard blocks on path traversal (`outside-root`) and dotfile smuggling (`.env`, `.bashrc`, `.git`) on both export and import.
- **Browser-managed `MessagePort`s:** Because the browser creates the `MessagePort` itself after transient user activation, web origins never touch loopback ports, host tokens, or raw OS paths. Local OS processes also cannot spoof `Origin` or `Sec-Fetch-Site` headers over TCP to hit a daemon directly.

My LLM even suggested a minimal WebIDL shape based on the needs of the projects I've built recently:

```webidl
enum EnvironmentPlacement {
  "browser",        // In-tab Dedicated Worker + OPFS / Wasm VM
  "fence",          // Disposable local OS sandbox (L1.5 bwrap/systemd, microVM, Seatbelt)
  "client-native",  // User-approved local harness or hardware bridge (explicit not-earned flag)
  "remote"          // Paired external or cloud host pinned by handshake key
};

enum BoundaryLevel { "unmeasured", "not-earned", "L1", "L1.5" };

dictionary EnvironmentRequestOptions {
  required sequence<EnvironmentPlacement> placements;
  BoundaryLevel minBoundary = "L1";
  sequence<DOMString> capabilities = [];
  unsigned long long maxWallTimeMs = 30000;
  unsigned long maxOutputBytes = 65536;
};

[Exposed=Window, SecureContext]
interface EnvironmentHandle {
  readonly attribute DOMString key;
  readonly attribute DOMString label;
  readonly attribute EnvironmentPlacement placement;
  readonly attribute MessagePort port;
  readonly attribute EnvironmentBoundaryReport boundary;

  Promise<EnvironmentBoundaryReport> probeBoundary();
  Promise<object> exportBundle(optional sequence<DOMString> paths);
  Promise<undefined> importBundle(object transportBundle);
  Promise<undefined> revoke();
};

[Exposed=Window, SecureContext]
interface Environments {
  Promise<EnvironmentHandle> request(EnvironmentRequestOptions options);
  Promise<sequence<EnvironmentHandle>> getGranted();
};
```

There is already a standalone reference implementation in the [browser environment broker lab](/labs/delegated-authority/browser-environment-broker/) backed by a real Dedicated Worker, `MessageChannel` port transfers, non-extractable ECDSA P-256 key fingerprints, live `sandbox-probe/1` checks, and SHA-256 transfer-bundle verification.

Runtime synthesis of `navigator.omarchyAgents` or `navigator.heartRate` shows what developers and agents keep asking the browser for. A narrow `navigator.environments` broker underneath could stop the web from fracturing into a pile of ad-hoc `localhost` daemons. Maybe one day I can build a browser to truly match the intent of my page or your page, or any other page.
