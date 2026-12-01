---
title: "web + ai spec polyfill testbed"
seotitle: "Web + AI Spec Polyfill Testbed"
description: "15-assertion conformance suite benchmarking navigator.modelContext, <web-island> with ElementInternals, and Connection-Allowlist egress enforcement with PerformanceObserver timing."
date: 2026-12-01T09:13:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "Proposed browser standards like `navigator.modelContext` (WebMCP), isolated `<web-island>` elements, and `Connection-Allowlist` sound good in explainer docs, but teams cannot tell how ergonomic or costly they are until running real code against them. A live conformance harness tests those polyfills side by side in any current browser and measures exact overhead before engines ship everything natively."
inspiration_posts:
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
hypothesis:
  claim: "Exercising draft Web + AI browser proposals (`navigator.modelContext`, `<web-island>` + `ElementInternals`, and `Connection-Allowlist`) in executable polyfill test suites surfaces naming conflicts and security gaps far earlier than reading explainer docs."
  confirm_signal: "All 15 structured assertions execute reproducibly with `PerformanceObserver` timing across engines and verify live HTTP `Connection-Allowlist: ()` frame blocking."
  falsify_signal: "Polyfills diverge on subtle browser timing semantics (`Connection-Allowlist` pre-connection DNS blocking, native `<web-island>` cross-origin paint isolation) that JavaScript cannot replicate."
open_questions:
  - "Which polyfill assertions fail ONLY because of missing engine hooks (such as pre-connect allowlists or cross-origin intrinsic sizing)?"
  - "Can this testbed generate WPT-shaped conformance cases cleanly as drafts stabilize?"
iterations:
  - date: "2026-12-01"
    summary: "Shipped 15-assertion interactive polyfill suite across WebMCP, `<web-island>`, and `Connection-Allowlist` with live header probe."
  - date: "2026-12-01"
    summary: "Moved the 15-assertion conformance matrix and polyfill workbench ahead of setup docs for 700px embeds, added CSP-safe DOM syntax highlighting to code and JSON wire panes, hardened responsive wrapping, and routed all static assets through the Worker with `Cache-Control: no-cache` and 19 passing tests."
related_labs:
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Measures live browser support gaps against shipped platform baselines."
  - title: "agent containment lab"
    href: "/labs/browser-containment/agent-containment-lab/"
    note: "Tests deep `Connection-Allowlist` tiers with SQLite Durable Object canaries."
live_url: "https://spec-polyfill-browser.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/spec-polyfill-browser"
embed_height: 740
primitives:
  - "Custom Elements v1"
  - "ElementInternals"
  - "navigator.modelContext Polyfill"
  - "PerformanceObserver"
  - "Connection-Allowlist"
related_posts:
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
graduated_post: ""
---

## What this lab tests

[Spec Polyfill Testbed](https://spec-polyfill-browser.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/spec-polyfill-browser)) runs 15 structured assertions with `PerformanceObserver` timing across polyfilled `navigator.modelContext`, `<web-island>` with `ElementInternals`, and declarative `Connection-Allowlist` rules alongside a live HTTP `Connection-Allowlist: ()` probe.
