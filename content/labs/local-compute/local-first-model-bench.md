---
title: "local-first model latency & capability bench"
seotitle: "Local-First Model Latency & Capability Bench"
description: "Hardware/AI capability scanner racing compiled Wasm, JS CPU, WebGPU shaders, and Chrome Summarizer against a Cloudflare Worker /api/edge-baseline endpoint."
date: 2026-12-01T09:15:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Debates over \"run inference in the browser vs. call the cloud\" usually trade anecdotes instead of numbers on the hardware visitors actually own. Measuring real WebGPU, WebNN, Chrome Built-in AI (`Summarizer`/`LanguageModel`), compiled WebAssembly, and round-trip Edge Worker latency on the exact same workload reveals when local execution wins and when network round-trips dominate."
inspiration_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Running lightweight workloads directly on client WebAssembly, WebGPU, or Chrome Built-in AI (`LanguageModel`/`Summarizer`) beats edge round-trips on tail interactivity once shader warm-up and cold-load bytes are accounted for."
  confirm_signal: "Standardized workloads report warm client latency below `/api/edge-baseline` round-trip times on capable adapters while exporting reproducible client hardware capability profiles."
  falsify_signal: "Cold weight/shader warm-up latency or weak client GPUs erase local wins relative to fast streaming edge models."
open_questions:
  - "Where does cold-start + adapter warm-up cross over against streamed edge inference tokens for short vs. long inputs?"
  - "How consistently can feature detection route gracefully from WebGPU/Built-in AI down to compiled Wasm and Edge fallback?"
iterations:
  - date: "2026-12-01"
    summary: "Built hardware capability probe (`WebGPU`, `WebNN`, `LanguageModel`, `Summarizer`, Wasm) racing local compute against Worker `/api/edge-baseline`."
  - date: "2026-12-01"
    summary: "Reordered benchmark harness above setup docs, added Wasm and WebGPU cold setup latency tracking plus accurate edge-faster verdicts, integrated CSP-safe WGSL/JS/JSON DOM syntax highlighting, tightened 700px embed responsiveness, and routed static assets through the Worker with `Cache-Control: no-cache`."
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
  - "WebGPU"
  - "WebNN"
  - "Prompt LanguageModel API"
  - "Summarizer API"
  - "WebAssembly"
  - "Performance Timing"
related_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
graduated_post: ""
---

## What this lab tests

[Local-First Model Bench](https://local-first-model-bench.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/local-first-model-bench)) probes [`WebGPU`](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API), `WebNN`, built-in `LanguageModel`/`Summarizer`, and WebAssembly, racing standardized scoring workloads locally against a Cloudflare Worker `/api/edge-baseline` endpoint.
