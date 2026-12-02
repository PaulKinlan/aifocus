---
title: "web + ai spec polyfill testbed"
seotitle: "Web + AI Spec Polyfill Testbed"
description: "Conformance harness splitting Native vs. Polyfill pass scores across modular navigator.modelContext, unified <web-island> with ElementInternals, Connection-Allowlist: (); report-to=allowlist, and a 'What Polyfills Cannot Fake' prefetch probe."
date: 2026-12-01T09:13:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
aliases:
  - "/labs/hypermedia-and-islands/spec-polyfill-browser/"
why: "Proposed browser standards like `navigator.modelContext` (WebMCP), isolated `<web-island>` elements, and `Connection-Allowlist` sound good in explainer docs, but teams cannot tell how ergonomic or costly they are—or what JavaScript polyfills structurally cannot emulate—until running executable conformance assertions against them in a real browser."
inspiration_posts:
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
hypothesis:
  claim: "Exercising draft Web + AI browser proposals (`navigator.modelContext`, unified `<web-island>` + `ElementInternals`, and `Connection-Allowlist`) in executable conformance suites that separate Native vs. Polyfill pass scores surfaces naming conflicts and engine-only security boundaries far earlier than reading explainer docs."
  confirm_signal: "All modular conformance assertions execute reproducibly with `PerformanceObserver` timing, report accurate `isPolyfill` Native vs. Polyfill score splits, and verify live HTTP `Connection-Allowlist: (); report-to=allowlist` frame blocking."
  falsify_signal: "The 'What Polyfills Cannot Fake' prefetch probe proves JavaScript shims cannot intercept network-layer DNS prefetching, pre-connect handshakes, or cross-origin paint isolation that require native browser engine hooks."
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
graduated_post: ""
---

## What this lab tests

[Spec Polyfill Testbed](https://spec-polyfill-browser.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/spec-polyfill-browser)) runs structured conformance assertions with `PerformanceObserver` timing across modular polyfills for `navigator.modelContext`, a unified `<web-island>` custom element with `ElementInternals`, and a live HTTP `Connection-Allowlist: (); report-to=allowlist` probe. It fixes `isPolyfill` classification to report separate **Native** vs. **Polyfill** pass scores and includes a **"What Polyfills Cannot Fake"** prefetch probe highlighting where browser engine enforcement cannot be shimmed in JavaScript.
