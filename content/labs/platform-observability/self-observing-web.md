---
title: "self-observing web fault bundler"
seotitle: "Self-Observing Web Fault Bundler"
description: "Zero-SDK client fault ring buffer capturing Long Animation Frames, CLS, HTTP 500 fetch failures, CSP violations, Cross-Origin Opaque Faults, 10-Event Noise Floods, Severity-Pinning Deduplication, and persisted /api/report-collector batches."
date: 2026-12-01T09:20:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
why: "Main-thread freezes, sudden layout shifts, HTTP 500 API failures, and Content-Security-Policy blocks occur inside users' live browser tabs and vanish before anyone opens DevTools. Without structured client evidence, developers and coding pipelines are left reconstructing bugs from screenshots or vague reports."
enables: "Portable client fault telemetry without heavyweight third-party SDKs. By feeding native [`PerformanceObserver`](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver) and [`ReportingObserver`](https://developer.mozilla.org/en-US/docs/Web/API/ReportingObserver) streams into a bounded, severity-pinned ring buffer, any web page can export one compact JSON fault bundle ready for issue trackers or debugging context windows."
how_it_works:
  - "Click triggers 1–4 in the workbench to generate a live 120ms Long Animation Frame, an unexpected layout shift (after Blink's 500ms input window), a real HTTP 500 response, and a blocked CSP fetch—then inspect the compiled JSON bundle."
  - "Lower ring-buffer capacity to `8 slots`, trigger a high-severity HTTP 500 fault, and run **Flood 10 Noisy Events** first in FIFO mode (watching the root fault get evicted) and then with **Severity-Pinning Deduplicator** enabled."
  - "Trigger button 5 (**Cross-Origin Opaque Fault**) to observe how browser isolation strips HTTP status codes and timing details when `Timing-Allow-Origin` is absent."
  - "Inspect persisted browser violation batches via **Inspect Edge Collector (`/api/report-collector`)** or download the deterministic JSON fault packet."
inspiration_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
hypothesis:
  claim: "Wiring native browser observers (`PerformanceObserver` for LoAF/CLS, `ReportingObserver`, runtime error handlers, and instrumented `fetch()`) into a fixed-size ring buffer with severity-pinning deduplication produces compact, reproducible JSON fault packets without memory leaks or third-party SDKs."
  confirm_signal: "Intentional layout shifts, main-thread stalls, HTTP 500 responses, and CSP blocks survive a 10-event noise flood under severity pinning, persist to `/api/report-collector`, and export in strict causal sequence."
  falsify_signal: "Cross-origin opaque frames without `Timing-Allow-Origin` (trigger 5) redact HTTP status and timing detail below actionable thresholds, and plain FIFO ring buffers overwrite earlier root-cause faults during noisy bursts unless severity pinning is active."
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
glossary:
  - term: "Long Animation Frames (LoAF)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongAnimationFrameTiming"
    summary: "Performance entries emitted when a rendering frame exceeds 50 ms, identifying scripts that block main-thread responsiveness."
  - term: "Cumulative Layout Shift (CLS)"
    href: "https://web.dev/articles/cls"
    summary: "A visual stability metric quantifying unexpected viewport movement caused by unreserved DOM insertions."
  - term: "ReportingObserver"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/ReportingObserver"
    summary: "A native browser interface delivering CSP violations, deprecations, and browser interventions directly to page code."
  - term: "Reporting-Endpoints header"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Reporting-Endpoints"
    summary: "An HTTP response header configuring where the browser asynchronously POSTs violation and crash reports."
  - term: "Ring buffer & severity pinning"
    href: "https://en.wikipedia.org/wiki/Circular_buffer"
    summary: "A fixed-capacity circular queue capping memory usage; severity pinning prevents low-severity bursts from evicting critical faults."
  - term: "Timing-Allow-Origin"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Timing-Allow-Origin"
    summary: "An HTTP header required before browsers expose fine-grained timing details on cross-origin resources."
graduated_post: ""
---

## Under the hood

[Self-Observing Web](https://self-observing-web.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/self-observing-web)) separates pure telemetry compilation (`public/lib/fault-bundle.js`) from live browser observer wiring (`public/app.js`) and real fault endpoints (`src/worker.ts`). Inside the tab, `PerformanceObserver` subscribes to `long-animation-frame` (with a `longtask` fallback), `layout-shift`, and `resource` entries, paired with `ReportingObserver`, `securitypolicyviolation`, `unhandledrejection`, `console.error`, and a thin `fetch()` wrapper.

Events enter an `O(1)` ring buffer (`createRingBuffer(64)`, resizable live to `16` or `8` slots) that tracks monotonic sequence numbers (`seq`), eviction counts (`droppedHighSeverityCount`), and optional severity-pinning deduplication. On the edge, `src/worker.ts` serves real fault routes (`/api/fault/500`, `/api/fault/slow`, `/api/fault/opaque-frame`, `/api/fault/opaque-resource`), emits strict `Content-Security-Policy` plus absolute `Reporting-Endpoints` headers inspected live via `HEAD /`, and stores bounded 64 KiB `POST /api/report-collector` batches inspectable at `GET /api/report-collector/recent`.
