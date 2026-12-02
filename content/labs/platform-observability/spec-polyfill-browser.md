---
title: "web + ai spec polyfill testbed"
seotitle: "Web + AI Spec Polyfill Testbed"
description: "15-assertion conformance harness splitting Native vs. Polyfill pass scores across navigator.modelContext (WebMCP), <web-island> with ElementInternals, Connection-Allowlist: (); report-to=allowlist, and engine-gap falsification probes."
date: 2026-12-01T09:13:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
aliases:
  - "/labs/hypermedia-and-islands/spec-polyfill-browser/"
why: "Draft browser standards like [`navigator.modelContext`](https://webmachinelearning.github.io/webmcp/) (WebMCP), isolated `<web-island>` elements, and [`Connection-Allowlist`](https://wicg.github.io/connection-allowlists) read cleanly in markdown explainers, but API ergonomics, schema validation edge cases, and security boundaries remain hidden until teams execute concrete conformance checks in a real browser."
enables: "Testing draft browser specs early before engines ship native implementations. The testbed separates Native Browser Pass vs. Polyfill Pass scores, times polyfill overhead via [`PerformanceObserver`](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver), and demonstrates the exact boundary where JavaScript shims cannot emulate browser-engine isolation."
how_it_works:
  - "Click **Run Conformance Suite** to run all 15 assertions (5 per spec) and compare Native Browser Pass counts against Polyfill Pass counts."
  - "Click **Register & Execute Tool** (or edit the tool name, query, and `<web-island capabilities>` fields) to test JSON-Schema validation, `AbortSignal` cleanup, and `ElementInternals` form participation live."
  - "Test RFC 9651 fail-closed header parsing (`()`, malformed strings, `response-origin`) beside the live `GET /probe/connection-allowlist` edge iframe."
  - "Run the two **What Polyfills Cannot Fake** probes (`<link rel=\"prefetch\">` egress bypass and Shadow DOM vs. opaque `<iframe>`) and inspect `PerformanceObserver` marks in the Wire Inspector."
inspiration_posts:
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
hypothesis:
  claim: "Running executable 15-assertion conformance suites across draft Web + AI proposals (`navigator.modelContext`, `<web-island>` + `ElementInternals`, and `Connection-Allowlist`) with explicit Native vs. Polyfill score splits surfaces naming conflicts and engine-only security boundaries far earlier than reading explainer docs."
  confirm_signal: "All 15 assertions run reproducibly with `PerformanceObserver` mark/measure timing, report accurate Native vs. Polyfill score splits without miscounting shims as native, and verify live HTTP `Connection-Allowlist: (); report-to=allowlist` headers."
  falsify_signal: "The `<link rel=\"prefetch\">` and Shadow DOM vs. opaque `<iframe>` probes prove that JavaScript shims cannot block declarative browser prefetching, pre-connect handshakes, or cross-origin paint/DOM boundaries without native engine hooks."
open_questions:
  - "Which polyfill assertions fail ONLY because of missing engine hooks (such as pre-connect allowlists or cross-origin intrinsic sizing)?"
  - "Can this testbed generate WPT-shaped conformance cases cleanly as drafts stabilize?"
iterations:
  - date: "2026-12-01"
    summary: "Shipped 15-assertion interactive polyfill suite across WebMCP, `<web-island>`, and `Connection-Allowlist` with live header probe."
  - date: "2026-12-01"
    summary: "Moved the 15-assertion conformance matrix and polyfill workbench ahead of setup docs for 700px embeds, added CSP-safe DOM syntax highlighting to code and JSON wire panes, hardened responsive wrapping, and routed all static assets through the Worker with `Cache-Control: no-cache` and 19 passing tests."
  - date: "2026-12-02"
    summary: "Moved into Track 8 (`platform-observability`), fixed `isPolyfill` detection with explicit Native vs. Polyfill pass score splits, updated the live probe header to `Connection-Allowlist: (); report-to=allowlist`, unified `<web-island>` registration into modular polyfill files, added the 'What Polyfills Cannot Fake' prefetch probe, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Measures live browser support gaps against shipped platform baselines."
  - title: "agent containment lab"
    href: "/labs/browser-containment/agent-containment-lab/"
    note: "Tests deep `Connection-Allowlist` tiers with SQLite Durable Object canaries."
  - title: "<web-island> multi-origin host shell"
    href: "/labs/hypermedia-and-islands/web-island-host-shell/"
    note: "Runs real cross-origin `<web-island>` widgets over `MessageChannel`."
live_url: "https://spec-polyfill-browser.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/spec-polyfill-browser"
embed_height: 740
primitives:
  - "Custom Elements v1 (<web-island>)"
  - "ElementInternals"
  - "navigator.modelContext Polyfill"
  - "PerformanceObserver"
  - "Connection-Allowlist (report-to)"
  - "Prefetch Boundary Probe"
glossary:
  - term: "WebMCP (navigator.modelContext)"
    href: "https://webmachinelearning.github.io/webmcp/"
    summary: "A draft browser API allowing web pages to register structured, schema-validated tools that agents can invoke directly."
  - term: "Custom Elements & ElementInternals"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/ElementInternals"
    summary: "Standard DOM primitives letting custom elements participate in native form submission, constraint validation, and ARIA roles."
  - term: "Connection-Allowlist header"
    href: "https://wicg.github.io/connection-allowlists"
    summary: "A proposed HTTP header enforcing which network origins a document may contact at the browser networking layer, failing closed on `()` or syntax errors."
  - term: "RFC 9651 Structured Fields"
    href: "https://www.rfc-editor.org/rfc/rfc9651.html"
    summary: "The strict syntax specification for HTTP header inner lists and parameters used by `Connection-Allowlist`."
  - term: "PerformanceObserver marks & measures"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver"
    summary: "A browser timing API recording sub-millisecond durations for polyfill setup, schema validation, and policy checks."
  - term: "Speculative prefetch (<link rel=\"prefetch\">)"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/prefetch"
    summary: "A declarative browser fetch that bypasses JavaScript `fetch()` wrappers, exposing where only native engine enforcement holds."
graduated_post: ""
---

## Under the hood

[Spec Polyfill Testbed](https://spec-polyfill-browser.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/spec-polyfill-browser)) splits its modular polyfills across `public/lib/model-context.js`, `public/lib/web-island.js`, `public/lib/egress-guard.js`, and `public/lib/conformance-runner.js`. Every polyfill marks itself with `isPolyfill` so the conformance runner never mistakes a JavaScript shim for native engine support, outputting independent **Native Browser Pass** and **Polyfill Pass** totals.

On the edge, `src/worker.ts` serves `/api/specs`, `/island-frame` (a sandboxed `connect-src 'none'` iframe document), `/probe/connection-allowlist` (emitting `Connection-Allowlist: (); report-to=allowlist` and `Reporting-Endpoints`), `/api/egress-report` (with a streaming byte cap), and `/api/prefetch-canary` so the `<link rel="prefetch">` probe proves whether a declarative browser request still reached the origin despite JavaScript `guardedFetch()` enforcement.
