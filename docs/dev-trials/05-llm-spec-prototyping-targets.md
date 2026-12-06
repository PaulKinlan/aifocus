# 05. LLM Spec-Prototyping Targets & Two-Tier Spec Compiler Loop

When automating web specification prototyping (reading a [WHATWG](https://spec.whatwg.org/) or [W3C](https://www.w3.org/TR/) draft and synthesizing a runnable prototype plus test cases), browser "hackability" splits along two axes:

1. **Spec surface area:** Whether the proposal is a JS/WebIDL API, HTTP header, or HTML/CSS syntactic feature vs. a privileged OS/hardware bridge vs. a core HTML parser, CSS layout, stacking-context, or compositor primitive.
2. **Edit-to-test iteration latency:** Milliseconds for runtime script and proxy injection vs. a few seconds for privileged browser-chrome JS reloads vs. tens of seconds for incremental C++ or Rust engine builds.

Across current open engines and automation protocols, **Ladybird** is the strongest engine-level C++/Rust synthesis target, **Chromium + CDP / WebDriver BiDi** gives the fastest zero-compile runtime harness, and **Firefox Nightly** fills the middle ground for privileged JS and system/hardware integration.

## Target Comparison Matrix

| Approach / Browser | Best Spec Targets | Edit-to-Test Latency | Automation & Context Characteristics |
| --- | --- | --- | --- |
| **[Ladybird](https://github.com/LadybirdBrowser/ladybird)** (`LibWeb` / `LibJS`) | Engine-level HTML, CSS, DOM, parser, and layout specs | `~5-20s` (incremental build) | Highest C++/Rust synthesis accuracy: numbered spec steps sit verbatim in comments directly above code, and class names match spec nouns 1:1. |
| **Chromium via [CDP](https://chromedevtools.github.io/devtools-protocol/) / [WebDriver BiDi](https://w3c.github.io/webdriver-bidi/)** | WebIDL JS APIs, Custom Elements, HTTP/header specs, CSS Paint/Layout Worklets, [HTML-in-Canvas](https://github.com/WICG/html-in-canvas) | `< 100ms` (zero compile) | Fastest iteration loop: generated TypeScript/JS shims, AST/PostCSS rewrites, and network hooks apply live without touching Chromium C++. |
| **[Firefox Nightly](https://firefox-source-docs.mozilla.org/contributing/build/artifact_builds.html)** (Experiments / Artifact Builds) | Privileged system/hardware APIs, browser-chrome integration, OS bridges | `~1-3s` (`./mach build faster` or hot-reload) | Pre-built CI binaries skip C++ compilation while giving privileged JS parent/child scripts direct XPCOM and OS access. |
| **[Servo](https://github.com/servo/servo)** | Isolated CSS layout algorithms, parallel rendering, WebGPU/Crypto primitives | `~15-45s` (incremental Rust build) | Modular Rust crates isolate layout and rendering well, though Rust borrow-checker constraints across cyclic DOM graphs raise retry counts during automated edit loops. |
| **[TinyBrowser](https://tinybrowser.ericc.ch/)** ([GitHub](https://github.com/ericc-ch/tinybrowser), Blitz + Taffy + Stylo + QuickJS-ng) | Embeddable WebIDL/DOM verification, WASI browser-in-a-browser previews, lightweight Rust host bindings | `< 100ms` (CDP/BiDi shim) or `~5-15s` (Rust crate rebuild) | `~19 MB` native Rust binary plus WASI Preview 2 (`@tinybrowser/wasm`) component embeddable in web browsers or Node; speaks native CDP and W3C WebDriver Classic/BiDi without a JIT compiler. |

---

## 1. Engine-Level Target: Ladybird (`LibWeb` & `LibJS`)

When a proposal changes parser states, cascade resolution, stacking contexts, or core DOM invariants that cannot be emulated safely in JavaScript, [Ladybird](https://github.com/LadybirdBrowser/ladybird) maps closely to how specification-guided code generation operates:

- **Literal 1:1 Spec-to-Code Mapping:** Ladybird's style conventions place numbered algorithm steps from WHATWG, W3C, and ECMAScript specs verbatim into inline comments immediately above the C++ or Rust implementation lines, flagging deliberate browser-compatibility or temporary deviations with `// AD-HOC:` markers. File and class names mirror modern spec terminology (`Navigable`, `HTMLParser`, `Transferable`) rather than legacy multi-decade abstractions across Blink or WebKit.
- **Manageable Context Footprint:** At roughly 1/50th the C++ line count of Chromium and 1/15th of WebKit, an entire subsystem (such as `LibWeb/CSS` or `LibJS`) fits within retrieved model context without trailing multi-process Mojo IPC, feature-flag macros, or Origin Trial registration boilerplate.
- **Built-In Conformance Loop:** Ladybird's test pipeline is structured around [Web Platform Tests (WPT)](https://web-platform-tests.org/). An automated agent can read spec text, patch `LibWeb` plus `.idl` bindings, run the relevant WPT suite headlessly, and iterate deterministically against assertion failures.

## 2. Zero-Compile Target: Chromium + CDP / WebDriver BiDi Injection Harness

For evaluating API ergonomics and real-site compatibility within seconds rather than waiting on compiler toolchains, running a stock [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing) binary behind [CDP](https://chromedevtools.github.io/devtools-protocol/) or [WebDriver BiDi](https://w3c.github.io/webdriver-bidi/) avoids engine builds entirely (detailed in [01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md)):

- **Pre-Document WebIDL & Prototype Synthesis:** `Page.addScriptToEvaluateOnNewDocument` injects spec-compliant JS or Wasm shims onto `window`, `Navigator.prototype`, or `Element.prototype` (in main or isolated worlds, across subframes via `Target.setAutoAttach`) before any author script runs.
- **Syntax, HTML, and Header Rewriting:** Features that plain DOM polyfills miss—new HTTP request/response headers, proposed HTML tags/attributes, or experimental CSS syntax—are transformed in flight via `Fetch.enable` using generated AST or PostCSS passes before Blink parses the response.
- **Rendering & Compositing Without Blink Patches:** Combining [CSS Houdini](https://drafts.css-houdini.org/) surfaces (`CSS.paintWorklet`, `CSS.registerProperty`, CSS Typed OM, and flag-gated Layout Worklets) with [HTML-in-Canvas](./02-changing-the-renderer.md#tier-2-html-in-canvas-programmable-subtree-renderer-zero-engine-compile) lets JS and WGSL/GLSL control pixels, transforms, shaders, and hit-tested subtrees while keeping Blink layout and accessibility live.

## 3. The Privileged JS Middle Ground: Firefox Nightly

When a spec requires host/system access (raw sockets, hardware enumeration, OS files, or cross-origin privileges) that unprivileged CDP page scripts cannot obtain directly—and before investing in a custom pipe sidecar ([03-native-escape-hatch.md](./03-native-escape-hatch.md))—Firefox Developer Edition and Nightly expose two zero-C++-compile mechanisms:

- **WebExtensions Experiments (`extensions.experiments.enabled = true`):** Unsigned "Experiment" extensions declare a JSON API schema paired with privileged parent/child JS scripts. Those scripts access Firefox's internal XPCOM and system modules directly, wiring experimental `browser.*` or injected page APIs into content documents at runtime with zero C++ build steps.
- **[Artifact Builds (`--enable-artifact-builds`)](https://firefox-source-docs.mozilla.org/contributing/build/artifact_builds.html):** Configuring `ac_add_options --enable-artifact-builds` in `mozconfig` pulls pre-compiled C++/Rust binaries from Mozilla CI into `mozilla-central` and lets `./mach build faster` repack local JS, HTML, CSS, and chrome-glue edits in `~1-3s`. Note the exact compiler boundary: adding or changing `.webidl` interface files still forces a local C++ bindings build, whereas WebExtensions Experiments and privileged JS hooks avoid it.

## 4. Embeddable Micro-Engine Target: TinyBrowser

**[TinyBrowser](https://tinybrowser.ericc.ch/)** ([`github.com/ericc-ch/tinybrowser`](https://github.com/ericc-ch/tinybrowser)) assembles a minimal Rust browser engine from Blitz (HTML/DOM), Taffy (flexbox/grid layout), Servo's Stylo (CSS selector matching and cascade), and QuickJS-ng (ECMAScript runtime without a JIT compiler). It ships both as a `~19 MB` native binary and as a WASI Preview 2 WebAssembly component (`@tinybrowser/wasm`) that runs inside Node or inside an existing web browser while speaking native [CDP](https://chromedevtools.github.io/devtools-protocol/) and [W3C WebDriver Classic/BiDi](https://w3c.github.io/webdriver-bidi/). For automated specification prototyping, that combination covers three gaps left between Chromium and Ladybird:

1. **Zero-Install WebAssembly Browser-in-a-Browser WebIDL Previews:** Packaging `@tinybrowser/wasm` inside a web-based spec studio lets reviewers execute proposed WebIDL bindings, DOM mutations, and CSS rules inside an isolated WASI engine directly in a documentation tab—without downloading a full Chrome for Testing binary or spinning up a remote container.
2. **Real DOM/Stylo/QuickJS-ng Verification Replacing Mocked `node:vm` Sandboxes:** Fast `node:vm` verifiers mock `navigator`, `HTMLElement`, `ShadowRoot`, and `EventTarget` in JavaScript, which misses real DOM tree mutations, attribute reflection, style resolution, and spec-accurate event bubbling. Driving TinyBrowser over its native CDP or WebDriver BiDi interface verifies synthesized WebIDL shims and Custom Elements against a real HTML/Stylo/QuickJS-ng document in milliseconds per run.
3. **Small-Footprint Rust + QuickJS-ng Host-Binding Prototyping Without a JIT Compiler:** Because QuickJS-ng is an interpreter with a compact C/Rust FFI surface and no JIT compiler or multi-process Mojo IPC layer, generated Rust host-binding modules (registering a WebIDL interface on `navigator` or `window` and forwarding narrowed async host traits) compile cleanly for both native binaries and WASI Preview 2 targets.

---

## Practical Architecture: Two-Tier "Spec Compiler" Loop

Instead of standardizing on one browser binary for every draft spec, route incoming specifications by surface area through two tiers (with Firefox Nightly serving privileged OS/chrome experiments in between):

```mermaid
flowchart TD
  Spec["WHATWG / W3C Spec Text + WPT Suite"] --> Classify{"Requires new parser, cascade, stacking context, or non-JS layout invariant?"}
  Classify -->|"No (DOM/WebIDL, HTTP headers, syntax rewrites, Paint/Layout Worklet, HTML-in-Canvas)"| T1["Tier 1: Chromium + CDP / BiDi Harness (~2s turnaround)"]
  Classify -->|"Needs OS/XPCOM privileges in JS without C++ WebIDL bindings"| T15["Firefox Nightly: WebExtension Experiment or Artifact Build (~1-3s turnaround)"]
  Classify -->|"Yes (core HTML parser, CSS layout tree, native compositor)"| T2["Tier 2: Warm Ladybird Container with ccache/sccache (~30s turnaround)"]

  T1 --> Output1["Emits devtrial.json pack (documentStartShim + Fetch AST/PostCSS rewrites) in live Chromium"]
  T15 --> Output15["Loads unsigned Experiment schema or ./mach build faster chrome bundle"]
  T2 --> Output2["Patches LibWeb + .idl inside L1.5 fence, runs headless WPT, launches/streams binary"]
```

1. **Tier 1 — Runtime Spec Shim (Chromium + CDP Proxy, `~2s` turnaround):** Feed the Bikeshed/Markdown spec source and baseline WPT cases into a coding agent to generate a `devtrial.json` pack ([01-proxy-and-cdp-harness.md](./01-proxy-and-cdp-harness.md)): `addScriptToEvaluateOnNewDocument` for WebIDL/DOM interfaces, `Fetch` AST/PostCSS transforms for HTTP/HTML/CSS syntax, and `Runtime.addBinding` pipe bridges where native browser state is required. Developers test immediately in a live Chromium window or shareable preview proxy.
2. **Tier 2 — True Engine Patch (Warm Ladybird Container, `~30s` turnaround):** When a spec alters intrinsic layout, stacking contexts, cascade inheritance, or parser states where JS/AST shimming fails fidelity checks ([02-changing-the-renderer.md](./02-changing-the-renderer.md)), drop to a warm `ccache`/`sccache` container with Ladybird checked out (optionally isolated inside a Voicebox `L1.5` `fence` per [03-native-escape-hatch.md](./03-native-escape-hatch.md)). Because Ladybird's `.idl` codegen and verbatim spec comments follow mechanical conventions, an automated loop can patch `LibWeb`, run headless WPT suites to verify conformance, and stream or launch the patched binary for external stress testing ([04-test-matrix-and-labs-plan.md](./04-test-matrix-and-labs-plan.md)).
