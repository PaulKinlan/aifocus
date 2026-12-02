---
title: "local-first model latency & capability bench"
seotitle: "Local-First Model Latency & Capability Bench"
description: "Hardware/AI capability scanner racing persistent WebGPU multi-workgroup sweeps (N=16..8192), compiled Wasm, JS CPU, WebNN, and Chrome LanguageModel/Summarizer against a Cloudflare Worker edge baseline with full-payload upload toggling and Nielsen latency thresholds."
date: 2026-12-01T09:15:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Debates over \"run inference in the browser vs. call the cloud\" usually trade anecdotes instead of numbers on the hardware visitors actually own. Measuring real persistent WebGPU shaders, WebNN, Chrome Built-in AI (`LanguageModel`/`Summarizer`), compiled WebAssembly, and round-trip Edge Worker latency (with optional full-payload upload) on the exact same workload reveals when local execution wins and when network round-trips dominate."
inspiration_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Running lightweight workloads directly on client WebAssembly, persistent `GPUDevice` WebGPU shaders, `WebNN`, or Chrome Built-in AI (`LanguageModel`/`Summarizer`) beats edge round-trips on tail interactivity once `coldSetupMs` shader/model warm-up and upload payload bytes are accounted for."
  confirm_signal: "Auto-run light benchmarks and `N=16..8192` multi-workgroup sweeps report warm client latency against Nielsen interaction thresholds (`100 ms` / `1000 ms`) alongside honest edge round-trip times (including full-payload upload toggling and coarse Worker clock clamping caveats)."
  falsify_signal: "Cold weight/shader warm-up (`coldSetupMs`) or weak client GPUs erase local wins at small `N` relative to fast streaming edge models."
open_questions:
  - "Where does `coldSetupMs` + adapter warm-up cross over against streamed edge inference tokens for short vs. long inputs?"
  - "How consistently can feature detection route gracefully from WebGPU/WebNN/Built-in AI down to compiled Wasm and Edge fallback?"
iterations:
  - date: "2026-12-01"
    summary: "Built hardware capability probe (`WebGPU`, `WebNN`, `LanguageModel`, `Summarizer`, Wasm) racing local compute against Worker `/api/edge-baseline`."
  - date: "2026-12-01"
    summary: "Reordered benchmark harness above setup docs, added Wasm and WebGPU cold setup latency tracking plus accurate edge-faster verdicts, integrated CSP-safe WGSL/JS/JSON DOM syntax highlighting, tightened 700px embed responsiveness, and routed static assets through the Worker with `Cache-Control: no-cache`."
  - date: "2026-12-02"
    summary: "Added full-payload upload toggle for `/api/edge-baseline`, reused a persistent `GPUDevice` across multi-workgroup `N=16..8192` sweeps, wired real `LanguageModel`/`WebNN` execution paths, surfaced `coldSetupMs` alongside Nielsen `100 ms`/`1000 ms` thresholds, enabled auto-run light benchmarking with honest Worker clock-clamping notes, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "live .wat-to-.wasm compiler & equivalence gate"
    href: "/labs/local-compute/zero-js-wat-web/"
    note: "Compiles lightweight zero-dependency Wasm routines cleanly on client CPU."
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Probes broader browser API support across model cutoffs."
live_url: "https://local-first-model-bench.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/local-first-model-bench"
embed_height: 740
primitives:
  - "WebGPU (Persistent GPUDevice)"
  - "WebNN"
  - "Prompt LanguageModel API"
  - "Summarizer API"
  - "WebAssembly"
  - "Performance Timing"
graduated_post: ""
---

## What this lab tests

[Local-First Model Bench](https://local-first-model-bench.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/local-first-model-bench)) runs an automatic light capability benchmark on load and probes [`WebGPU`](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) (reusing a persistent `GPUDevice` across multi-workgroup `N=16..8192` sweeps), `WebNN`, Chrome Built-in AI (`LanguageModel` / `Summarizer`), and WebAssembly against a Cloudflare Worker `/api/edge-baseline` endpoint—complete with a full-payload upload toggle, `coldSetupMs` tracking, Nielsen latency thresholds, and explicit notes on Cloudflare Worker `Date.now()` clock clamping.
