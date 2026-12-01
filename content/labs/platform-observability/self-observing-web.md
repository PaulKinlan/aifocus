---
title: "self-observing web fault bundler"
seotitle: "Self-Observing Web Fault Bundler"
description: "Bounded fault ring buffer capturing live Long Animation Frames, layout shifts, HTTP 500 fetch errors, and CSP drops into exportable JSON regression bundles."
date: 2026-12-01T09:20:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. Self-Observing Web, Evaluation & Economics"
why: "Browser regressions—layout shifts, main-thread stalls, failed fetches, and CSP blocks—happen inside users' live tabs where automated test suites and coding models never see them unless someone manually copies console logs. Packaging live `PerformanceObserver` and `ReportingObserver` telemetry into a compact, reproducible fault bundle gives developers or debugging pipelines concrete runtime evidence in one JSON export."
inspiration_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
hypothesis:
  claim: "Capturing `PerformanceObserver` (LoAF/CLS), `ReportingObserver`, and failed `fetch()` telemetry in a bounded browser ring buffer emits compact JSON fault packets that make transient client regressions reproducible."
  confirm_signal: "Intentional layout shifts, main-thread stalls, HTTP 500s, and CSP blocks appear in strict causal order inside an exportable ring buffer JSON packet without bloating memory."
  falsify_signal: "Third-party cross-origin frames suppress timing/error detail below actionable thresholds, or noise floods the ring buffer before the real fault triggers."
open_questions:
  - "What sampling and deduplication window captures causal fault chains cleanly within ~2–4 KB JSON so it drops directly into a coding-agent context window?"
  - "Can browser `ReportingObserver` integrity prevent untrusted content from spoofing synthetic violation reports?"
iterations:
  - date: "2026-12-01"
    summary: "Built bounded LoAF/CLS/ReportingObserver/fetch ring buffer with deterministic JSON packet exporter and intentional fault triggers."
  - date: "2026-12-01"
    summary: "Reordered workbench around the hypothesis with live JSON byte-size and selectable ring-buffer capacity controls, unified CSP-safe DOM syntax highlighting across JSON/wire/policy/setup panels, routed static assets through the Worker for `no-cache` and strict CSP headers, and tightened 700px iframe responsiveness."
related_labs:
  - title: "permission replay debugger"
    href: "/labs/browser-containment/permission-replay-debugger/"
    note: "Focuses specifically on correlated permission queries and policy frame denials."
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Pairs runtime fault bundles with live feature-availability telemetry."
live_url: "https://self-observing-web.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/self-observing-web"
embed_height: 740
primitives:
  - "PerformanceObserver (LoAF/CLS)"
  - "ReportingObserver"
  - "Fetch Instrumentation"
  - "Trace Export"
related_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
graduated_post: ""
---

## What this lab tests

[Self-Observing Web](https://self-observing-web.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/self-observing-web)) instruments [`PerformanceObserver`](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver) (Long Animation Frames, CLS, resource timing), `ReportingObserver`, and `fetch()` telemetry inside a bounded ring buffer to emit exportable reproduction JSON packets on intentional fault triggers.
