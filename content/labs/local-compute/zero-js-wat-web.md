---
title: "live .wat-to-.wasm compiler & equivalence gate"
seotitle: "Live .wat-to-.wasm Compiler & Equivalence Gate"
description: "Compiles WebAssembly Text (.wat) to binary .wasm live in the browser and on a Cloudflare Worker, blocks bugs with an automated scalar and DOM-trace equivalence gate, and measures token cost and DOM-bridge speed against JavaScript."
date: 2026-12-01T09:14:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Generated JavaScript gets ambient access to `window`, `document`, and `fetch`, whereas WebAssembly modules get zero DOM or network access unless explicitly imported. If AI models generate compact WebAssembly Text (`.wat`) directly, we need to test whether automated checks can verify unreviewed stack code safely—and what the real token and runtime costs are."
enables: "Generated `.wat` safety checks with no external C or Rust build step: an automated oracle verifies both return values (`Wasm(x) === JS(x)`) and recorded `dom.paint_bar` host calls before anything runs or mutates the page, while quantifying when batched linear-memory buffers recover DOM-bridge speed."
how_it_works:
  - "Select a curated `.wat` preset or synthesize a module (`sum-squares`, `xor-checksum`, `threshold-count`, `collatz-steps`) to compile `.wat` to binary `.wasm` live in your browser and verify byte parity on the Worker."
  - "Click **Inject Bug** to introduce a semantic mismatch and watch the fail-closed scalar gate block execution and benchmarking."
  - "Open the **DOM Host-Import Boundary** preset and click **Inject DOM-Only Bug** to confirm that side-effect trace verification catches wrong `dom.paint_bar` calls even when the numeric return value matches."
  - "Inspect the **WAT vs. JS token multiplier** and **Cold vs. Warm Race** comparing per-bar host imports against a single batched linear-memory command buffer."
inspiration_posts:
  - title: "wat the heck: why ship javascript when nobody reads the code?"
    href: "/wat-the-heck/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
hypothesis:
  claim: "Compiling compact WebAssembly Text (`.wat`) directly to `.wasm` at runtime behind an automated `Wasm(x) === JS(x)` scalar and `dom.paint_bar` trace gate makes unreviewed generated code fail closed on semantic bugs without external compiler toolchains."
  confirm_signal: "Editable and synthesized `.wat` modules compile live to valid binary `.wasm`, fail closed whenever return values or `dom.paint_bar` call traces diverge from the JS oracle, and recover DOM-bridge throughput using a batched linear-memory command buffer."
  falsify_signal: "The WAT-to-JS token ratio shows verbose stack syntax costing more LLM output tokens than idiomatic JS, and unbatched host-import crossings or cold `.wat` parsing outweigh pure compute gains on short DOM-heavy tasks."
glossary:
  - term: "WebAssembly Text Format (.wat)"
    href: "https://webassembly.github.io/spec/core/text/index.html"
    summary: "The human-readable S-expression text format for WebAssembly modules that compiles directly into binary `.wasm`."
  - term: "WebAssembly (.wasm) Sandbox"
    href: "https://developer.mozilla.org/en-US/docs/WebAssembly"
    summary: "A portable binary execution format confined to linear memory with zero DOM or network access unless explicitly passed as host imports."
  - term: "Linear Memory Command Buffer"
    href: "https://developer.mozilla.org/en-US/docs/WebAssembly/Guides/JavaScript_interface/Memory"
    summary: "A shared `Int32Array` memory buffer where Wasm writes UI render commands in one batch so JS reads them in a single boundary crossing."
  - term: "CSP wasm-unsafe-eval"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src"
    summary: "A strict Content Security Policy directive allowing WebAssembly compilation without enabling unsafe dynamic JavaScript execution."
  - term: "Equivalence & Trace Oracle"
    href: "https://aifoc.us/wat-the-heck/"
    summary: "An automated reference test comparing both scalar outputs and side-effect call traces between Wasm and JavaScript before committing results."
open_questions:
  - "Which numerical/parsing tasks cross the Cold compile+run breakeven cleanly inside a Cloudflare Worker and browser tab?"
  - "Can automated equivalence testing synthesize property-based counterexamples rather than fixed static test vectors?"
iterations:
  - date: "2026-12-01"
    summary: "Built zero-dependency `.wat` S-expression compiler (client + worker), Spec-to-WAT synthesizer, JS oracle gate, Cold/Warm race, and DOM host-import stage."
  - date: "2026-12-01"
    summary: "Reordered workbench above setup docs, enforced a fail-closed equivalence gate with one-click bug injection, added CSP-safe WAT/JS/JSON DOM syntax highlighting, hardened 700px embed responsiveness, and routed static assets through the Worker with `Cache-Control: no-cache`."
  - date: "2026-12-02"
    summary: "Added `dom.paint_bar` trace equivalence gate, fair JS race alongside a batched linear-memory command buffer, live WAT/JS token multiplier, light-DOM `@container` architecture diagram (dropping `'unsafe-inline'` CSP), removed SSR compilation on `GET /`, and shipped dark mode and `?embed=1` height bridging."
related_labs:
  - title: "browser ephemeral vm"
    href: "/labs/browser-containment/browser-ephemeral-vm/"
    note: "Adds fuel metering and OPFS memory rollback around Wasm execution."
  - title: "local-first model latency & capability bench"
    href: "/labs/local-compute/local-first-model-bench/"
    note: "Benchmarks Wasm compute against WebGPU and edge inference round-trips."
live_url: "https://zero-js-wat-web.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/zero-js-wat-web"
embed_height: 760
primitives:
  - "WebAssembly Text (.wat)"
  - "Live S-Expression Compiler"
  - "Equivalence & Trace Test Gate"
  - "Batched Linear-Memory DOM Bridge"
  - "Invoker Commands"
graduated_post: ""
---

## Under the hood

[Live .wat-to-.wasm Compiler & Equivalence Gate](https://zero-js-wat-web.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/zero-js-wat-web)) runs a zero-dependency S-expression compiler (`public/lib/wat-compiler.js`) in both the browser and the Cloudflare Worker (`POST /api/compile-wat` and `/wasm/preset/:id.wasm`), with zero SSR compile work on `GET /` and strict CSP (`style-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`).

Before running any benchmark or rendering DOM bars, `public/app.js` executes every test vector against the JS reference oracle (`public/lib/wat-presets.js`) and compares both scalar return values and recorded `dom.paint_bar` host-import traces, failing closed on any divergence. The harness also reports comment-stripped WAT-to-JS token ratios and races allocation-free JS loops against per-bar host imports and a batched `Int32Array` linear-memory command buffer.
