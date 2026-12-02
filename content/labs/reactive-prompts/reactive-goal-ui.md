---
title: "backward-chaining goal-driven reactive ui"
seotitle: "Backward-Chaining Goal-Driven Reactive UI"
description: "Constraint solver that extracts canonical facts with provenance tracking, renders HTML inputs strictly for the minimal missing frontier, guards against cycles and noisy extraction, exports live WebMCP schemas, and unlocks ready sections progressively."
date: 2026-12-01T09:26:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Forward push graphs re-run entire pipelines whenever an upstream variable changes, while static multi-page forms ask visitors for details they already supplied in an initial prompt. A backward-chaining constraint solver starts from the desired output schema, diffs against already-extracted facts, renders HTML inputs strictly for the minimal missing frontier, and invalidates only transitive dependents when one requirement changes."
inspiration_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
hypothesis:
  claim: "Backward-chaining from a target goal schema (`solveGoalFrontier`) renders smaller missing-input forms and invalidates fewer downstream computations on partial edits than forward-push prompt chains."
  confirm_signal: "Supplying upfront natural-language facts eliminates already-known questions from the DOM, and changing `destination` preserves cached `dates` and `budget` artifacts while selectively invalidating `flightEstimate` and `itinerary`."
  falsify_signal: "Noisy fact extraction creates oscillating forms where newly extracted fields keep invalidating user-filled controls unless explicit fact provenance pins human edits."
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

## What this lab tests

[Reactive Goal UI](https://reactive-goal-ui.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-goal-ui)) extracts structured facts via `/api/extract-facts` (or local `LanguageModel`) with provenance tracking so human-entered fields survive noisy re-extraction, computes `missingLeaves`, `readyToPull`, and conditional sub-goals dynamically across three constraint schemas (`Book a Trip`, `SEV-1 Incident Postmortem`, `Web Feature Launch Readiness`), guards against dependency cycles, exports live WebMCP tool schemas, applies dynamic paraphrase early cutoff, and progressively unlocks ready sections on `/api/pull-goal-node`.

```js
const frontier = solveGoalFrontier("book-trip", extractedFacts, nodeCache, "destination");
// -> missingLeaves: ["pace", "international"] (renders only missing inputs)
// -> invalidated: ["flightEstimate", "itinerary"] (leaves dates, budget, pace cached)
```
