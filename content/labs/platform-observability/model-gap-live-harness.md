---
title: "model-gap live conformance probe"
seotitle: "Model-Gap Live Conformance Probe"
description: "In-browser probe across 25 native web primitives plus a live Connection-Allowlist iframe check scored against selectable model cutoffs (2024-06 to 2026-06) with stale-vs-native code diffs."
date: 2026-12-01T09:21:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. Self-Observing Web, Evaluation & Economics"
why: "Code generated from older training cutoffs routinely emits verbose JavaScript polyfills where modern browsers already provide native HTML, CSS, and HTTP APIs (`commandfor`, CSS anchor positioning, `:has()`, `Connection-Allowlist`). This lab probes 25 native APIs live inside your browser against selectable training cutoffs from `2024-06` through `2026-06`."
inspiration_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
hypothesis:
  claim: "Evaluating generated UI code against live browser runtime checks cleanly exposes how far static training cutoffs (`2024-06`..`2026-06`) lag shipped native primitives like `commandfor`, CSS anchor positioning, and `Connection-Allowlist`."
  confirm_signal: "The live 25-API probe highlights multiple native features active in the visitor's browser that older training cutoffs omit in favor of heavyweight JavaScript workarounds."
  falsify_signal: "Newly shipped platform primitives lack sufficient cross-engine Baseline coverage (`Firefox`/`Safari`), forcing polyfills regardless of model training cutoff."
open_questions:
  - "Which newly shipped HTML/CSS APIs produce the biggest token-count reduction per screen when coding models switch away from legacy JS patterns?"
  - "Can live browser probe exports feed directly into automated coding-agent context packs (like `modern-web-guidance`)?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed 25-API browser detector + live `/probe/allowlist` header test scored across 4 selectable model cutoffs (`2024-06`..`2026-06`)."
  - date: "2026-12-01"
    summary: "Refined top-to-bottom hypothesis flow with Baseline vs. non-Baseline KPI splits, added CSP-safe DOM syntax highlighting across diffs/wire/JSON views, routed static assets through the Worker for tightened CSP and `no-cache` headers, and hardened 700px iframe layout."
related_labs:
  - title: "web + ai spec polyfill testbed"
    href: "/labs/hypermedia-and-islands/spec-polyfill-browser/"
    note: "Tests pre-shipped spec explainers alongside already-shipped features probed here."
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures live runtime faults caused by stale APIs and layout shifts."
live_url: "https://model-gap-live-harness.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/model-gap-live-harness"
embed_height: 760
primitives:
  - "Feature Detection Matrix"
  - "Connection-Allowlist Header Probe"
  - "MDN / web-features Data"
  - "Structured Output Checks"
related_posts:
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
graduated_post: ""
---

## What this lab tests

Code generation models trained on older snapshots omit recently shipped browser features (`commandfor`, CSS anchor positioning, `:has()`, OPFS, [`Connection-Allowlist`](https://chromestatus.com/feature/5175745573945344)) and emit heavyweight legacy polyfills instead. How large is that gap inside *your current browser* right now?

[Model-Gap Live Harness](https://model-gap-live-harness.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/model-gap-live-harness)) probes 25 native platform features in real time—including a live [`Connection-Allowlist`](https://model-gap-live-harness.kinlan-test.workers.dev/probe/allowlist) header test iframe—and scores *your browser's runtime support* against selectable training cutoffs (`2024-06`, `2025-03`, `2025-11`, `2026-06`), showing deprecated model snippets alongside native APIs.
