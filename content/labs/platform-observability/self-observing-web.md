---
title: "self-observing web fault bundler"
seotitle: "Self-Observing Web Fault Bundler"
description: "Bounded fault ring buffer capturing Long Animation Frames, CLS, HTTP 500 fetch errors, CSP drops, Cross-Origin Opaque Faults, 10-Event Noise Floods, Severity-Pinning Deduplicator output, and persisted /api/report-collector telemetry."
date: 2026-12-01T09:20:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
why: "Browser regressions—layout shifts, main-thread stalls, failed fetches, and CSP blocks—happen inside users' live tabs where automated test suites and coding models never see them unless someone manually copies console logs. Packaging live `PerformanceObserver` and `ReportingObserver` telemetry into a compact, severity-pinned fault bundle gives developers or debugging pipelines concrete runtime evidence in one JSON export."
inspiration_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
hypothesis:
  claim: "Capturing `PerformanceObserver` (LoAF/CLS), `ReportingObserver`, and failed `fetch()` telemetry inside a bounded ring buffer with severity-pinning deduplication and a persisted `/api/report-collector` emits compact JSON fault packets that keep critical client regressions reproducible."
  confirm_signal: "Intentional layout shifts, main-thread stalls, HTTP 500s, and CSP blocks survive a 10-Event Noise Flood via the Severity-Pinning Deduplicator, persist to `/api/report-collector`, and export in strict causal order without bloating memory."
  falsify_signal: "Third-party cross-origin frames (demonstrated by the Cross-Origin Opaque Fault probe) suppress timing and error detail below actionable thresholds, and naive FIFO ring buffers without severity pinning drop root-cause faults during noisy bursts."
open_questions:
  - "What sampling and deduplication window captures causal fault chains cleanly within ~2–4 KB JSON so it drops directly into a coding-agent context window?"
  - "Can browser `ReportingObserver` integrity prevent untrusted content from spoofing synthetic violation reports?"
iterations:
  - date: "2026-12-01"
    summary: "Built bounded LoAF/CLS/ReportingObserver/fetch ring buffer with deterministic JSON packet exporter and intentional fault triggers."
  - date: "2026-12-01"
    summary: "Reordered workbench around the hypothesis with live JSON byte-size and selectable ring-buffer capacity controls, unified CSP-safe DOM syntax highlighting across JSON/wire/policy/setup panels, routed static assets through the Worker for `no-cache` and strict CSP headers, and tightened 700px iframe responsiveness."
  - date: "2026-12-02"
    summary: "Added Cross-Origin Opaque Fault probe, 10-Event Noise Flood trigger, Severity-Pinning Deduplicator, persisted `/api/report-collector` endpoint, dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "permission replay debugger"
    href: "/labs/delegated-authority/permission-replay-debugger/"
    note: "Focuses specifically on correlated permission queries and `Permissions-Policy` frame denials."
  - title: "evidence distiller & eval harness"
    href: "/labs/platform-observability/evidence-distiller-eval-harness/"
    note: "Distills DOM/computed-style/geometry/fault evidence under 4 KB for automated behavior-under-fault rubric grading."
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Pairs runtime fault bundles with live feature-availability telemetry."
live_url: "https://self-observing-web.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/self-observing-web"
embed_height: 740
primitives:
  - "PerformanceObserver (LoAF/CLS)"
  - "ReportingObserver"
  - "Reporting-Endpoints (/api/report-collector)"
  - "Severity-Pinning Deduplicator"
  - "Fetch Instrumentation"
  - "Trace Export"
graduated_post: ""
---

## What this lab tests

[Self-Observing Web](https://self-observing-web.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/self-observing-web)) instruments [`PerformanceObserver`](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver) (Long Animation Frames, CLS, resource timing), `ReportingObserver`, persisted `/api/report-collector` reports, and `fetch()` telemetry inside a bounded ring buffer with a **Severity-Pinning Deduplicator**. It includes live falsification triggers for a **Cross-Origin Opaque Fault** and a **10-Event Noise Flood** to test whether critical faults survive ring-buffer churn inside compact JSON packets.
