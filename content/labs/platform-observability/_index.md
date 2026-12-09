---
title: "crawler visibility, model cutoffs & quality evals"
seotitle: "Crawler Visibility, Model Cutoffs & Quality Evals — Labs"
description: "Six browser and edge labs for measuring model training cutoffs against live browser features, capturing zero-SDK runtime fault bundles, testing draft web specs early, synthesizing CDP capability shims over narrow host transports, exposing non-JS crawler blind spots, and grading UI resilience under fault."
date: 2026-12-01T10:08:00Z
track_order: 8
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
---

Web applications built or evaluated with language models fail in four predictable gaps: static training cutoffs lag shipped [Baseline web features](https://web.dev/baseline), non-rendering crawlers skip client-side JavaScript shells, draft browser proposals hide engine-only boundaries until tested live, and raw DOM dumps overflow evaluation context budgets while brittle CSS selectors miss cosmetic cheats.

These six labs turn each gap into concrete, repeatable browser and edge measurements:

- **Catching stale training cutoffs:** probing 25 native browser APIs in your current tab against published model cutoffs and linting pasted code for removed draft shapes.
- **Portable runtime fault telemetry:** collecting [`PerformanceObserver`](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver) and [`ReportingObserver`](https://developer.mozilla.org/en-US/docs/Web/API/ReportingObserver) events inside a bounded ring buffer without heavyweight third-party SDKs.
- **Testing draft specs early:** running executable conformance suites across WebMCP, `<web-island>`, and `Connection-Allowlist` while separating native browser passes from JavaScript polyfill passes.
- **Synthesizing CDP capabilities on demand:** attaching Chrome DevTools Protocol proxies (`Fetch.enable` + `Runtime.addBinding`) over `PaulKinlan/spec-runtime` to compile inline WebIDL, SRI-pinned specs, lazy `Proxy` traps, and `window.api.*` calls against 18 audited host transports on a decoupled 5 × 5 Workers testbed.
- **Exposing JS-only crawler blind spots:** auditing raw non-JS wire HTML with streaming [`HTMLRewriter`](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/) beside a live browser render.
- **Grading UI quality by actual resilience:** compressing live geometry, [WCAG 2.1 contrast](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum.html), and fault survival under 4 KB so an isolated rubric separates genuine fixes from hollow cheats.
