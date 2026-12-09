---
title: "accelerating dev trials: inverting how web platform features get designed and tested"
slug: accelerating-dev-trials
description: "Building on how browsers might be developed: inverting the spec process with high-volume Dev Trials, automated stress apps, proxy and renderer prototyping, and safe native escape hatches."
date: 2026-12-04T22:55:00Z
draft: true
authors:
  - paulkinlan
---

In [how might a browser be developed?](/how-might-a-browser-be-developed/), I looked at two timelines: a near-term future where coding models implement features against detailed specs and Web Platform Tests, and a far-term future where a minimal runtime generates missing capabilities from page intent on demand.

After talking with Amit about accelerating Chrome Dev Trials, a missing middle stage came into focus. Right now, code generation is nearly free across most of software development. Open source projects and app ecosystems are flooded with pull requests, and Chrome engineers are using coding models to build huge components quickly, including a new WebAssembly engine built in roughly a week. Yet Chrome is still not seeing hundreds or thousands of candidate web platform features land behind local flags for developers to try.

If generating an implementation is no longer the scarce resource, we should examine what is actually holding the experimentation funnel back and whether we can invert how browser features get designed, tested, and validated.

## Inverting the spec process

Today, Chrome separates [Dev Trials](https://www.chromium.org/blink/launching-features/) from [Origin Trials](https://developer.chrome.com/docs/web-platform/origin-trials). An Origin Trial ships in production to live sites behind an origin token and rightly clears a high bar: privacy and security review, formal explainers, metrics, and cross-vendor engagement with Firefox and Safari so temporary experiments do not cement proprietary lock-in on the open web.

A Dev Trial sits much earlier. It ships code behind a local flag (`RuntimeEnabledFeatures`) in Canary or Dev builds for opt-in local testing. It does not touch default web browsing or ask end users to flip flags to view ordinary sites.

Amit drew a useful analogy: treat Dev Trials like an app-store submission queue and Origin Trials like the published store. Today the pipeline writes a formal markdown explainer first, debates abstract edge cases on mailing lists, and only then builds the prototype behind a flag. Inverting that order shifts the first public artifact from prose to runnable code:

1. Turn a concrete feature request or design hunch directly into a local prototype behind a flag.
2. Put that working Dev Trial in front of web developers and coding tools to design in the open against real behavior.
3. Let 99.9% of experiments stall, evolve, or get deleted once their flaws are obvious, and promote only the ~0.1% that earn clear developer demand and clean semantics toward Origin Trials and multi-vendor standardization.

Next week we plan to audit one concrete feature request end to end to measure where time actually goes across writing the code, compiling Chromium, passing OWNERS/process checks, and getting a developer to toggle the flag and report useful bugs.

## Stress-testing an API with hundreds of apps

Generating code cheaply changes evaluation as much as implementation. Once an experimental API is callable in a browser, you can generate hundreds of small web applications around that single surface to probe ergonomics, accessibility, security boundaries, and compositor cost.

Building [HTML-in-Canvas](https://html-in-canvas.page/) demos made that pattern concrete: pushing hundreds of varied examples through one API reveals rough edges in event routing, focus handling, and layout invalidation faster than reading an explainer twice.

Raw demo count is not enough on its own, though. Without automated checks, coding models generate visually impressive happy paths that repeat the same boilerplate and hide subtle resource leaks or broken keyboard navigation. You need structured stress harnesses paired with automated telemetry extraction, similar to the bounded evaluation packets in the [evidence distiller and eval harness](/labs/platform-observability/evidence-distiller-eval-harness/) and conformance splits in the [web + ai spec polyfill testbed](/labs/platform-observability/spec-polyfill-browser/). Running competing API designs (for instance declarative attributes vs. imperative registration) against forced failure modes like mobile viewports, screen readers, CSP restrictions, and rapid mount/unmount cycles surfaces real spec defects instead of showcase confetti.

## Testing outside Chromium: proxies, renderers, and native escape hatches

Both of us noted the obvious bottleneck: Chromium is huge. Compiling, rebasing, and navigating Blink ownership makes fast iteration expensive even when models write the C++ quickly. Before investing in full Chromium CLs, three layers let us prototype outside the monolith first.

### Layer 1: Proxy and DevTools Protocol harnesses

In [intercepting the web with an llm](/interception/), I built [Fauxmium](https://github.com/PaulKinlan/fauxmium) and [Interceptium](https://github.com/PaulKinlan/interceptium) on [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing) over the [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/). That same pattern turns a stock browser into an experimentation harness: intercept network responses to rewrite HTML/CSS or add experimental HTTP headers, inject `document_start` WebIDL shims before page scripts execute, and record clean telemetry over an extension or CDP binding.

I turned that into a working workbench in [`PaulKinlan/spec-runtime`](https://github.com/PaulKinlan/spec-runtime) (documented in the [spec runtime lab](/labs/platform-observability/spec-runtime/)) and tested it against a decoupled 5 × 5 static app matrix on Cloudflare Workers ([`spec-runtime-standalone.kinlan-test.workers.dev`](https://spec-runtime-standalone.kinlan-test.workers.dev/)). In a stock browser every demo degrades cleanly as an inert page with zero workbench code; when attached over CDP `Fetch.enable`, the proxy intercepts responses on real HTTPS origins, injects runtime-synthesized shims verified in an isolated `node:vm` contract sandbox, caches compiled artifacts by `(specHash, transport, schemaVersion, provider, model)`, and appends exact `sha256` script hashes to strict `Content-Security-Policy` headers without loosening `'unsafe-inline'`.

Each of the five applications runs across five declaration and materialization paths on the same underlying capability workload:

| Declaration / Discovery Mode | Mechanism | Measured Tradeoff |
| --- | --- | --- |
| **Inline WebIDL (`<script type="text/spec">`)** | Formal [WebIDL](https://webidl.spec.whatwg.org/) block compiled concurrently on response | High first-attempt contract pass rate; upfront parse/synthesis cost on cold load |
| **Inline Prose (`<script type="text/spec" data-format="prose">`)** | Natural-language specification compiled at response time | Lowest authoring friction; higher variance without WebIDL signatures |
| **External SRI `<link rel="capability-spec">`** | Remote/same-origin `.spec` fetched and verified against `sha384-...` [SRI](https://w3c.github.io/webappsec-subresource-integrity/) digest | Single shared cache key and cryptographic pinning across origins |
| **Lazy `<link rel="spec">` `Proxy`** | Lightweight `Proxy` at the mount point (`window.PressureObserver`, [Compute Pressure Level 1](https://w3c.github.io/compute-pressure/)) | `0 ms` page-load synthesis cost; materializes only on first API invocation while preserving `userActivation` |
| **Zero-spec `window.api.*` `Proxy`** | Recursive `Proxy` capturing unannounced call shapes & call-site context | Exposes developer "desire paths" automatically, refusable per-call, exportable back to frozen WebIDL |

Proxies test HTTP negotiation, header policies, JS ergonomics, and content transformations cleanly. Their boundary shows up just as clearly: a JS shim over CDP cannot reliably fake speculative browser prefetch behavior (`<link rel="prefetch">`), layout engine invalidation, or live DOM-to-GPU compositing. Testing where proxies break tells you quickly whether a proposal really needs native engine changes or only needs better protocol conventions.

### Layer 2: Changing the renderer

When an experiment genuinely touches layout, paint, or compositor behavior, we can escalate along four progressively deeper paths instead of immediately forking Blink:

1. Use existing Blink extension surfaces such as [HTML-in-Canvas](https://github.com/WICG/html-in-canvas) (`layoutsubtree` / `drawElementImage`), the [CSS Painting API](https://drafts.css-houdini.org/css-paint-api-1/) (`CSS.paintWorklet`), `CSS.highlights`, Custom Elements with `ElementInternals`, and WebGL/WebGPU overlays where sibling layout is unchanged (prototyped directly in `spec-runtime`'s `primitive-lab.html`).
2. Run a Wasm layout/paint shadow renderer inside the page (managed by the proxy) synced to an inert accessibility DOM subtree for screen readers and hit testing.
3. Prototype C++ or Rust renderer changes inside a smaller browser engine such as Servo or Ladybird where compile cycles stay short, or stream rendered frames from a sidecar engine process into Chrome over local WebTransport for side-by-side comparison.
4. Longer term, test whether Canary/Dev builds could load isolated, capability-declared renderer/WebIDL packs via one narrow engine seam rather than compiling thousands of permanent entries into `runtime_enabled_features.json5`.

### Layer 3: Bridging out to environments and the native system

Many capability gaps sit outside the renderer entirely: local hardware, host filesystems, compilers, and external agent harnesses. In [my voice harness is my new operating system](/voice-harness/), [Voicebox](https://github.com/PaulKinlan/voicebox) began with a local Node daemon and quickly evolved a cleaner abstraction in its codebase: the browser is simply one host (`browser`) alongside disposable local sandboxes (`fence`, built on Bubblewrap + `systemd-run` with observed `sandbox-probe/1` checks) and paired hosts (`server`). Files never cross trust zones via shared live directory handles; they move as audited SHA-256 bundles (`voicebox-transport/1`) that reject dotfiles and path traversal on both export and import, and tasks execute under explicit placement deadlines and output caps. Meanwhile [vm runtime mini-apps](/labs/browser-delivered-vms/vm-runtime-mini-apps/) pulled the Linux layer directly inside a Dedicated Worker.

[`PaulKinlan/spec-runtime`](https://github.com/PaulKinlan/spec-runtime) applies that boundary split directly over CDP `Runtime.addBinding`: untrusted synthesized renderer JS shims never touch OS APIs directly and instead call 18 pre-audited Node host transports (backed on macOS by 6 fixed-argv Swift helpers covering CoreBluetooth GATT, AppKit haptics, `ProcessInfo` thermal telemetry, Metal accelerator budgets, CoreGraphics HDR display geometry, and NaturalLanguage text analysis). Every host transport enforces origin allowlists, explicit consent, cooldowns, coarse bucket quantization, and path jailing (`PathEscapeError`), while opt-in `--allow-host-synthesis` restricts custom `host-*` modules to a frozen `ctx.*` VM sandbox gated by static AST auditing, 3-OS dry-runs, and explicit human approval. Spec Labs then runs automated security boundary fuzzing (probing `userActivation` spoofing, cross-origin framing, and hidden-tab polling) and graduates verified contracts into engine scaffolds.

Instead of forcing every developer to reinvent `localhost` auth tokens around Chrome [Local Network Access](https://developer.chrome.com/blog/local-network-access) prompts, those primitives point straight toward a standardized Web Environment API (`navigator.environments`): an origin requests capabilities against a minimum verified boundary (`L1.5` or `browser`), the user chooses an environment through a browser picker without exposing raw loopback ports or keys, and the page receives a scoped, revocable `MessagePort`. We put together a runnable reference prototype of that broker in the [browser environment broker lab](/labs/delegated-authority/browser-environment-broker/), and it gives Dev Trials backed by local harnesses or native adapters a concrete escape-hatch contract to test before modifying stable browser binaries.

## Four problems that show up at 1,000 Dev Trials

Suppose the experimentation bottleneck opens and Chrome can land or side-load a thousand experimental features. Four structural problems appear immediately.

### 1. Compiled-in flag bloat and merge contention

Thirty compiled-in `RuntimeEnabledFeatures` entries barely move binary size or build queues. A thousand permanent experimental branches touching shared `Document`, `Element`, and `LayoutObject` headers slow down merges, bloat binaries, and create combinatoric interactions across flags. High-volume Dev Trials likely need modular boundaries and strict automatic expiry dates so unpromoted trials disappear cleanly rather than rotting in tree.

### 2. Discovery and the 0.1% signal-to-noise problem

Scrolling a flat list on `chrome://flags` fails long before a thousand flags. Worse, if generating a Dev Trial and writing 500 demo apps becomes cheap, generating synthetic "+1" engagement and plausible demo noise is also cheap. An experimental "submission queue" needs intent-based matching (paste the task or code snippet you want to build, get matching trials scoped only to local dev origins) paired with graduation signals that resist gaming: distinct live test domains, verified minimal bug reproductions, and native-vs-polyfill deltas.

### 3. Anti-lock-in guardrails and shared executable explainers

Shipping runnable Chrome code before spec consensus understandably worries Firefox, Safari, and independent contributors about de facto Google lock-in. Any code-first Dev Trial workflow has to pair each prototype with hard anti-lock-in rules: automatic expiration windows, a zero-engine-change polyfill or proxy harness runnable across browsers from day one, and automated generation of WebIDL contracts plus downloadable [Web Platform Tests](https://web-platform-tests.org/) directly from the trial's behavior.

### 4. Closing the model gap for fast-moving trials

In [please mind the model gap](/please-mind-the-model-gap/) and the [model-gap live conformance probe](/labs/platform-observability/model-gap-live-harness/), we measured how poorly language models code against APIs shipped after their training cutoff. If Chrome runs hundreds of short-lived Dev Trials, models will have zero training examples for any of them. Publishing each trial alongside a single-URL machine-readable contract (WebIDL, minimal examples, WPT assertions, and `/agents.md` usage instructions) lets both developers and their coding agents pick up a brand-new Dev Trial in one HTTP fetch.

## Next experiments and interactive ideas

With the CDP synthesis workbench running in [`PaulKinlan/spec-runtime`](https://github.com/PaulKinlan/spec-runtime) and documented in the [spec runtime lab](/labs/platform-observability/spec-runtime/), two interactive site tools remain to make these bottlenecks inspectable directly inside this essay:

1. A Bridge vs. Blink classifier where you select or describe a web platform feature (HTTP header, CSS surface, DOM widget, hardware access, or paint composite) and see whether a Proxy/CDP shim handles it faithfully or hits an engine-only boundary.
2. A 1,000-trial discovery and collision simulator modeling flat `chrome://flags` lists vs. intent search, subsystem collision growth across concurrent flags, and synthetic-demo noise vs. high-signal graduation metrics.
