---
title: "model-gap live conformance probe"
seotitle: "Model-Gap Live Conformance Probe"
description: "Live in-browser probe of 25 native web features scored against published model training cutoffs (model-gap.json), paired with a pasteable stale-code linter, a live <button commandfor> dialog check, and /probe/allowlist vs. /probe/control iframes."
date: 2026-12-01T09:21:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
why: "Language models are trained on frozen snapshots of web documentation and code. When browsers ship newer built-in HTML, CSS, and security features after a model's cutoff date—such as [`commandfor`](https://developer.mozilla.org/en-US/docs/Web/API/Invoker_Commands_API), [CSS anchor positioning](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_anchor_positioning), `:has()`, or [`Connection-Allowlist`](https://chromestatus.com/feature/5175745573945344)—generated code still emits heavy JavaScript polyfills or removed draft APIs like `window.ai.*`."
enables: "Catching stale LLM training data directly against the live browser running right now. Teams can measure how many [Baseline web features](https://web.dev/baseline) a chosen model cutoff misses, lint generated code snippets for deprecated shapes before shipping, and export a JSON capability report to feed into coding-agent context packs."
how_it_works:
  - "Open the live `<button commandfor>` native `<dialog closedby=\"any\">` check to test zero-JavaScript modal controls directly in your browser."
  - "Switch between preset cutoffs (`2024-06` through `2026-06`) or published models from bundled `model-gap.json` to compare how many of the 25 probed features sit past a model's cutoff."
  - "Paste generated JavaScript, HTML, or CSS (or load one of the three built-in samples) into the Stale-Code Linter to catch removed APIs (`window.ai.*`, `systemPrompt`, `requestAdapterInfo()`, `inset-area`) alongside native replacements supported here."
  - "Inspect the paired `/probe/allowlist` vs. `/probe/control` iframe results and side-by-side Stale vs. Native code diffs, or export the JSON capability report."
inspiration_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
  - title: "how fast do ai models go stale?"
    href: "/model-half-life/"
hypothesis:
  claim: "Probing 25 native web features live in the visitor's browser and comparing ship dates against published model cutoffs (`model-gap.json`) directly quantifies how far static training snapshots lag shipped browser primitives."
  confirm_signal: "The 25-feature runtime matrix (including the live `<button commandfor>` dialog and paired `/probe/allowlist` vs. `/probe/control` iframes) plus the Stale-Code Linter identify multiple native features active in this browser that older model cutoffs omit or replace with deprecated patterns."
  falsify_signal: "Newly shipped single-engine features still lack cross-engine Baseline support across Firefox and Safari, requiring progressive fallbacks regardless of a model's training cutoff—surfaced explicitly by the Baseline vs. non-Baseline KPI split."
open_questions:
  - "Which newly shipped HTML/CSS APIs produce the biggest token-count reduction per screen when coding models switch away from legacy JS patterns?"
  - "Can live browser probe exports feed directly into automated coding-agent context packs (like `modern-web-guidance`)?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed 25-API browser detector + live `/probe/allowlist` header test scored across 4 selectable model cutoffs (`2024-06`..`2026-06`)."
  - date: "2026-12-01"
    summary: "Refined top-to-bottom hypothesis flow with Baseline vs. non-Baseline KPI splits, added CSP-safe DOM syntax highlighting across diffs/wire/JSON views, routed static assets through the Worker for tightened CSP and `no-cache` headers, and hardened 700px iframe layout."
  - date: "2026-12-02"
    summary: "Bundled `aifocus/static/model-gap.json` directly for canonical Baseline alignment, added a Pasteable Stale-Code Linter, added a live `<button commandfor>` dialog probe and paired `/probe/control` frame alongside `/probe/allowlist`, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "web + ai spec polyfill testbed"
    href: "/labs/platform-observability/spec-polyfill-browser/"
    note: "Tests pre-shipped spec explainers alongside already-shipped features probed here."
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures live runtime faults caused by stale APIs and layout shifts."
  - title: "crawler ssr vs. spa visibility"
    href: "/labs/platform-observability/crawler-ssr-vs-spa-visibility/"
    note: "Measures how non-rendering crawlers miss client-rendered docs and platform specs before training cutoffs."
live_url: "https://model-gap-live-harness.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/model-gap-live-harness"
embed_height: 760
primitives:
  - "Feature Detection Matrix"
  - "Invoker Commands (<button commandfor>)"
  - "Connection-Allowlist Header Probe (/probe/allowlist & /probe/control)"
  - "Bundled model-gap.json (web-features)"
  - "Stale-Code Linter"
glossary:
  - term: "Baseline web features"
    href: "https://web.dev/baseline"
    summary: "Web Platform capabilities supported across Chrome, Edge, Firefox, and Safari, marked as Newly Available or Widely Available."
  - term: "Training cutoff"
    href: "https://aifoc.us/please-mind-the-model-gap/"
    summary: "The final date represented in a model's pretraining corpus; browser APIs shipped afterward are absent from base model weights."
  - term: "Invoker Commands (commandfor)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Invoker_Commands_API"
    summary: "Declarative HTML button attributes that open or close a target `<dialog>` or popover without custom click-listener JavaScript."
  - term: "CSS Anchor Positioning"
    href: "https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_anchor_positioning"
    summary: "Native CSS properties that position tooltips and menus relative to an anchor element without JavaScript scroll listeners."
  - term: "Connection-Allowlist header"
    href: "https://chromestatus.com/feature/5175745573945344"
    summary: "An HTTP response header that restricts outbound network connections at the browser engine layer."
  - term: "Progressive enhancement"
    href: "https://developer.mozilla.org/en-US/docs/Glossary/Progressive_Enhancement"
    summary: "Building core functionality for all browsers while adopting newer native APIs when runtime feature detection succeeds."
graduated_post: ""
---

## Under the hood

[Model-Gap Live Harness](https://model-gap-live-harness.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/model-gap-live-harness)) bundles `aifocus/static/model-gap.json` into a pure-JS catalog (`public/lib/feature-catalog.js`) and executes non-mutating synchronous DOM/CSS probes plus async availability refinements (`PublicKeyCredential` PRF, `Summarizer`, `LanguageModel`, WebGPU adapters) directly inside the visitor's browser tab.

To avoid false positives from offline sessions or content blockers when testing HTTP `Connection-Allowlist`, the Cloudflare Edge Worker (`src/worker.ts`) serves two paired hidden iframes: `/probe/allowlist` (emitting `Connection-Allowlist: (); report-to=gap-probe`) and `/probe/control` (omitting the header). Both run `/lib/allowlist-probe.js` against `/api/probe-noop` with a matching `runId`; enforcement is confirmed only when the control iframe succeeds with HTTP 200 while the allowlist iframe is blocked. Alongside the matrix, `public/lib/stale-code-linter.js` scans pasted snippets for deprecated patterns (`window.ai.*`, `systemPrompt`, `requestAdapterInfo()`, `inset-area`, legacy Speculation Rules) and cross-references each match against live browser support.
