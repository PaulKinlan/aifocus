---
title: "local-first model latency & capability bench"
seotitle: "Local-First Model Latency & Capability Bench"
description: "Probes your browser's WebGPU, WebNN, Chrome Built-in AI, and WebAssembly capabilities and races them against a live Cloudflare Worker round-trip with full-payload upload toggling, GPU scale sweeps, and Nielsen latency budgets."
date: 2026-12-01T09:15:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Debates over running AI and compute in the browser versus calling the cloud usually rely on anecdotes instead of numbers measured on the hardware visitors actually own. Local execution skips network round-trips and upload bytes, but pays real cold setup costs to compile GPU shaders or initialize on-device sessions."
enables: "Real browser-vs-edge speed breakevens: web apps can probe hardware capabilities on load, route interactive work under Nielsen's `100 ms` threshold to Wasm, persistent WebGPU shaders, WebNN, or Chrome Built-in AI, and fall back cleanly to the edge when cold setup or weak GPUs erase local speedups."
how_it_works:
  - "Review the automatic hardware probe and baseline race on load, confirming identical FNV-1a checksums across JS CPU, Wasm, WebGPU, and `/api/edge-baseline`."
  - "Toggle **Upload full corpus in POST body** on and off, then click **Run Local vs. Edge Race** to see how real uplink payload bytes shift the local-vs-edge margin."
  - "Click **WebGPU N=16..8192 Scale Sweep** to measure where multi-workgroup WGSL GPU compute overtakes Wasm CPU after accounting for buffer readback."
  - "Run the **LanguageModel**, **WebNN**, or **Summarizer** buttons when supported in your browser, and compare cold setup plus warm latency against Nielsen's `100 ms` / `1,000 ms` thresholds."
inspiration_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Running lightweight workloads directly on client WebAssembly, persistent `GPUDevice` WebGPU shaders, WebNN, or Chrome Built-in AI beats edge HTTP round-trips on interactive latency once `coldSetupMs` warm-up and full-payload upload bytes are measured together."
  confirm_signal: "Auto-run races and `N=16..8192` WebGPU sweeps finish under `/api/edge-baseline` round-trip times and Nielsen's `100 ms` threshold with matching FNV-1a checksums—including full-payload upload bytes and honest Worker clock-clamping labels."
  falsify_signal: "Cold shader/session warm-up (`coldSetupMs`), small-batch GPU readback overhead, weak client GPUs, or unexposed browser APIs erase local wins relative to fast streaming edge endpoints."
glossary:
  - term: "WebGPU & WGSL Compute Shaders"
    href: "https://www.w3.org/TR/WGSL/"
    summary: "A browser GPU compute API executing WGSL shader kernels in parallel across workgroups—fast at larger batch sizes once pipeline setup completes."
  - term: "WebNN (Web Neural Network API)"
    href: "https://www.w3.org/TR/webnn/"
    summary: "A W3C API for running hardware-accelerated neural network graphs (such as `matmul + relu`) on a device's CPU, GPU, or NPU."
  - term: "Chrome Built-in AI (LanguageModel / Summarizer)"
    href: "https://developer.chrome.com/docs/ai/built-in"
    summary: "Browser-managed on-device model APIs that expose local text generation and summarization without shipping model weights per origin."
  - term: "Nielsen 100 ms & 1,000 ms Latency Thresholds"
    href: "https://www.nngroup.com/articles/response-times-3-important-limits/"
    summary: "Interaction benchmarks where responses under `100 ms` feel instantaneous and responses under `1,000 ms` preserve the user's flow."
  - term: "WebAssembly (dot_i32) & Cold Setup Cost"
    href: "https://developer.mozilla.org/en-US/docs/WebAssembly"
    summary: "Compiled browser CPU code whose one-time instantiation cost (`coldSetupMs`) is tracked separately from warm per-run execution time."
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

## Under the hood

[Local-First Model Bench](https://local-first-model-bench.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/local-first-model-bench)) executes deterministic micro-kernel workloads (`embedding-cosine-4k`, `doc-triage-2k`, `json-extract-batch`) in `public/lib/bench-suite.js` and verifies bit-identical 32-bit FNV-1a checksums across JS CPU, compiled WebAssembly (`dot_i32` with a reused `Int32Array` view), persistent-`GPUDevice` [WebGPU](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) (`@workgroup_size(64)` WGSL shaders across `N=16..8192`), and the Cloudflare Worker `POST /api/edge-baseline` endpoint.

The harness also probes and executes live [WebNN](https://www.w3.org/TR/webnn/) graphs and Chrome Built-in AI (`LanguageModel` streaming TTFT and `Summarizer`) when present, toggles full-corpus JSON uploads vs. ID-only requests, separates `coldSetupMs` from warm latency against [Nielsen's 100 ms / 1 s thresholds](https://www.nngroup.com/articles/response-times-3-important-limits/), and flags `edgeComputeClamped` honestly whenever Cloudflare Workers freezes `performance.now()` without I/O.
