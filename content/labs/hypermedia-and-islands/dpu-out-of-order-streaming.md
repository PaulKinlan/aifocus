---
title: "dpu out-of-order streaming workbench"
seotitle: "DPU Out-of-Order Streaming Workbench"
description: "Cloudflare Worker TransformStream workbench testing WICG Declarative Partial Updates (<?start>/<?end> + <template for>) streamed out of order with setHTML() sanitization, live CLS/LoAF observers, and mid-stream focus preservation."
date: 2026-12-02T09:02:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Multi-section AI-assisted pages combine fast cached summaries with slow upstream tool or model calls. Waiting for the slowest top section stalls first paint, while naive client-side full-DOM re-renders clobber active text inputs and add framework weight. Testing WICG Declarative Partial Updates (`<?start id=\"...\"?>...<?end?>` + `<template for=\"...\">`) over a real chunked Worker `TransformStream` measures whether surgical HTML patching preserves input focus, bounds CLS, and strips untrusted XSS chunks."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
hypothesis:
  claim: "Streaming an immediate HTML skeleton with `<?start id=\"...\"?>...<?end?>` markers and flushing `<template for=\"...\">` chunks out of order over one Worker `TransformStream` lowers Time-to-First-Contentful-Section with zero client framework JS, preserves active input focus, and neutralizes injected XSS payloads via `setHTML()` / strict allowlist sanitization."
  confirm_signal: "Skeleton TTFB stays under `100 ms`; fast lower sections (`sec-conclusion` at `80 ms`) paint before slow upper sections (`sec-intro` at `520 ms`) while landing in canonical reading order; focus inside the mid-stream `<input>` survives every surgical patch; and an adversarial XSS chunk leaves `window.__pwned === undefined`."
  falsify_signal: "Switching to Unreserved Auto-Height causes late upper patches to shift settled lower sections downward (`CLS > 0.1` captured by `PerformanceObserver`), while the eager JS full-DOM re-render baseline churns the subtree and drops active input focus."
open_questions:
  - "How does native browser `<template for>` patching compare with Comment-range polyfill overhead when dozens of small token patches arrive per second?"
  - "What minimum CSS `min-height` / `contain-intrinsic-size` reservation strategy prevents CLS when generated section lengths vary widely?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker `TransformStream` endpoint (`/stream/article`) streaming out-of-order `<?start>`/`<?end>` + `<template for>` patches with `setHTML()` / allowlist XSS sanitization, live `PerformanceObserver` CLS/LoAF telemetry, mid-stream `<input>` focus preservation vs. full-DOM re-render comparator, dark mode, and `?embed=1` height bridging."
related_labs:
  - title: "hypermedia islands lab"
    href: "/labs/hypermedia-and-islands/hypermedia-islands-lab/"
    note: "Tests StretchText and View Transitions for client-side document expansion."
  - title: "declarative <ai-prompt> cells & pinning studio"
    href: "/labs/reactive-prompts/reactive-prompt-cells/"
    note: "Streams NDJSON updates into HTML custom elements with `AbortController` race protection."
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures CLS and Long Animation Frame regressions in a bounded JSON ring buffer."
live_url: "https://dpu-out-of-order-streaming.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/dpu-out-of-order-streaming"
embed_height: 760
primitives:
  - "WICG Declarative Partial Updates"
  - "TransformStream"
  - "HTML Sanitizer API (setHTML)"
  - "PerformanceObserver (CLS / LoAF)"
  - "Comment Range Patching"
graduated_post: ""
---

## What this lab tests

[DPU Out-of-Order Streaming Workbench](https://dpu-out-of-order-streaming.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/dpu-out-of-order-streaming)) exercises [WICG Declarative Partial Updates](https://github.com/WICG/declarative-partial-updates) over a live Cloudflare Worker `TransformStream` (`/stream/article?delays=520,380,260,160,80`). The Worker flushes an immediate HTML skeleton containing `<?start id="..."?>...<?end?>` boundaries and streams `<template for="..." patch-mode="replace">` chunks in parallel completion order with `Cache-Control: no-cache, no-transform`.

Readers can toggle between **Reserved Height** vs. **Unreserved Auto-Height** (triggering real `CLS > 0.1` measurements via `PerformanceObserver`), compare surgical DPU patching against an eager JS full-DOM re-render while typing in a mid-stream `<input>` to verify focus survival, and inject an adversarial XSS chunk (`<script>`, `on*`, `javascript:`) stripped by `setHTML()` / strict allowlist sanitization.
