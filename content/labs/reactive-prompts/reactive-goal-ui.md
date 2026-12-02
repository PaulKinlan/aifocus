---
title: "backward-chaining goal-driven reactive ui"
seotitle: "Backward-Chaining Goal-Driven Reactive UI"
description: "Backward-chaining constraint solver that extracts canonical facts with human provenance pinning, renders minimal HTML forms and WebMCP tool schemas for missing inputs only, and selectively invalidates downstream outputs."
date: 2026-12-01T09:26:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Forward-push prompt pipelines re-run unrelated model calls whenever upstream text is reworded, while static multi-page wizards ask visitors to re-enter facts they already supplied in an initial prompt. A [backward-chaining](https://en.wikipedia.org/wiki/Backward_chaining) solver starts from the required output schema, diffs normalized facts with [Salsa early-cutoff](https://salsa-rs.github.io/salsa/overview.html) equality checks, renders HTML inputs strictly for the missing fields, and invalidates only downstream outputs that depend on a changed fact."
enables: "Minimal goal-driven forms that shrink as you supply facts in prose, zero-token reuse on paraphrases, selective cache preservation on single-field edits, provenance pinning so noisy extraction cannot overwrite human answers, and live [WebMCP](https://webmachinelearning.github.io/webmcp/) tool schemas synced to exact missing inputs."
how_it_works:
  - "In **3 Things To Try**, click **Extract & Render Minimal Form** to parse the Tokyo trip sentence so the generated form omits origin, destination, dates, and budget and asks strictly for `pace` and `international`."
  - "Click **Test Paraphrase Early Cutoff (0 Re-Runs)** to generate ready outputs and re-parse differently worded prose with the same facts, verifying 0 cached nodes are invalidated."
  - "In Tab 1, click **Change Destination: Tokyo -> Paris** (leaving `dates` and `budget` cached) and **Simulate Noisy Re-Extraction (Test Pin Guard)** to verify human-entered facts stay protected."
  - "Open Tab 2 (**Multi-Goal Workspace**) to switch between `Book a Trip`, `SEV-1 Incident Postmortem`, and `Web Feature Launch Readiness`, toggle conditional fields like `customerDataExposed`, and inspect the live **WebMCP Tool JSON Schema**."
inspiration_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
hypothesis:
  claim: "Backward-chaining from a target goal schema (`solveGoalFrontier`) renders smaller missing-input forms and invalidates fewer downstream computations on partial edits than forward-push prompt chains."
  confirm_signal: "Upfront prose eliminates already-supplied inputs from both the DOM form and WebMCP schema, paraphrased re-extraction triggers 0 invalidations, changing `destination` keeps `dates` and `budget` cached while invalidating `flightEstimate` and `itinerary`, and provenance pinning preserves human entries during noisy re-extraction."
  falsify_signal: "Noisy fact extraction creates oscillating forms where newly extracted values keep invalidating user-filled controls unless provenance tracking pins human edits, or densely coupled schemas force full-graph recomputes."
glossary:
  - term: "Backward Chaining"
    href: "https://en.wikipedia.org/wiki/Backward_chaining"
    summary: "Goal-driven evaluation that starts from required output deliverables and traces prerequisites backward to find the minimal missing inputs."
  - term: "Salsa Early-Cutoff Memoization"
    href: "https://salsa-rs.github.io/salsa/overview.html"
    summary: "Comparing canonicalized inputs before propagating invalidation so paraphrases with identical normalized facts reuse every cached artifact."
  - term: "WebMCP (navigator.modelContext)"
    href: "https://webmachinelearning.github.io/webmcp/"
    summary: "Browser API proposal for exposing page-scoped JSON Schema tools; here the tool schema updates live to request only currently missing fields."
  - term: "Fact Provenance Pinning"
    href: "https://en.wikipedia.org/wiki/Data_lineage"
    summary: "Tracking whether each fact came from automated parsing or human input so noisy re-extraction raises a conflict instead of overwriting human edits."
  - term: "Conditional Sub-Goal DAG"
    href: "https://en.wikipedia.org/wiki/Directed_acyclic_graph"
    summary: "An acyclic dependency graph where predicates like `international === true` dynamically add or prune required follow-up fields."
  - term: "AbortController"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/AbortController"
    summary: "Standard browser cancellation signal used to halt in-flight `/api/pull-goal-node` NDJSON streams on demand."
open_questions:
  - "How can canonical fact hashing combine browser built-in `LanguageModel` extraction with synchronous rule checks in < 50ms?"
  - "Can goal schemas automatically compile both these missing-input forms and WebMCP tool parameters (like `canonical-multimodal-ui`)?"
iterations:
  - date: "2026-12-01"
    summary: "Built 3-pack constraint solver (`Book a Trip`, `SEV-1 Postmortem`, `Launch Readiness`), canonical fact extractor, and progressive unlock endpoints."
  - date: "2026-12-01"
    summary: "Fixed Tab 2 CSS Grid `minmax(0, 1fr)` horizontal overflow and promoted code blueprints to top of page."
  - date: "2026-12-01"
    summary: "Reordered the backward-chaining solver ahead of setup docs for 700px embeds, added CSP-safe DOM syntax highlighting and keyboard tab navigation, and routed static assets through the Worker with `no-cache` headers."
  - date: "2026-12-02"
    summary: "Fixed fact provenance and deletion handling, added dynamic paraphrase early-cutoff checks, cycle detection guard, noisy-extraction falsification mode, live WebMCP schema output, `/api/health`, dark mode, `?embed=1` height bridging, and responsive `@container` diagrams."
related_labs:
  - title: "canonical multimodal ui"
    href: "/labs/hypermedia-and-islands/canonical-multimodal-ui/"
    note: "Tests schema-driven HTML + WebMCP generation from a single source definition."
  - title: "reactive prompt models rosetta stone"
    href: "/labs/reactive-prompts/reactive-prompt-rosetta/"
    note: "Compares forward push DAG strategies against this backward-chaining solver."
live_url: "https://reactive-goal-ui.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/reactive-goal-ui"
embed_height: 760
primitives:
  - "Backward-Chaining Solver"
  - "Conditional Sub-Goals"
  - "Selective Invalidation"
  - "Canonical Fact Diffing"
  - "WebMCP Schema Export"
graduated_post: ""
---

## Under the hood

[Reactive Goal UI](https://reactive-goal-ui.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-goal-ui)) shares one pure ESM solver (`public/lib/goal-solver.js`) between the browser workspace, Cloudflare Worker endpoints (`POST /api/extract-facts`, `POST /api/pull-goal-node`, `GET /api/health`), and Node tests.

Incoming prose is normalized into canonical leaf values with per-key provenance (`extracted` vs. `human`), diffed via `canonicalFactDiff()`, validated against dependency cycles (`detectGoalCycles()`), and solved into `missingLeaves`, `readyToPull`, `blocked`, and conditional sub-goals. The frontier drives both the generated HTML form and `compileFrontierWebMcpSchema()`, while `/api/pull-goal-node` returns HTTP `422` if prerequisites are unsatisfied and streams abort-aware NDJSON once a branch unlocks.

```js
const frontier = solveGoalFrontier("book-trip", extractedFacts, nodeCache, "destination");
// -> missingLeaves: ["pace", "international"] (renders only missing inputs)
// -> invalidated: ["flightEstimate", "itinerary"] (leaves dates, budget, pace cached)
```
