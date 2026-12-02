---
title: "reactive prompt models rosetta stone"
seotitle: "Reactive Prompt Models Rosetta Stone"
description: "Side-by-side harness running 7 reactive prompt engines (including a 6/6 Composed Reference engine) across 6 isolated torture tests plus a 5-node Spec-to-PRD synthesizer comparing calls, aborts, early cutoffs, glitches, and preserved edits."
date: 2026-12-01T09:23:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Choosing how to make prompts reactive is difficult when each abstraction lives in a separate blog post with a different example app. Running seven distinct reactive architectures—classic `@paulkinlan/reactive-prompt` `effect()`, Async Resource Signals with epoch barriers, WICG [`Observable`](https://wicg.github.io/observable/) (`switchMap` / `exhaustMap` / `concatMap`), Salsa-style JSON early-cutoff diffing, keyed Collection IVM, event-sourced human pinning, and a Composed Reference engine—against the exact same six torture tests and a 5-node Spec-to-PRD app isolates where each abstraction succeeds or fails."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
hypothesis:
  claim: "Replacing bare synchronous `effect()` subscriptions with async epoch barriers, cancelable observables, structural JSON early cutoff, keyed IVM, and event-sourced human pinning eliminates all five failure classes from `@paulkinlan/reactive-prompt`."
  confirm_signal: "Across identical 6-scenario torture tests and the 5-node Spec-to-PRD pipeline, naive `effect()` fails all five pathologies while specialized engines and Engine 7 (Composed Reference) record 0 glitches, 0 race corruptions, 0 jitter cascades, and preserved human edits (6/6 PASS)."
  falsify_signal: "Combined epoch barriers and structural early cutoff introduce deadlocks or fail to beat imperative request-cancellation wrappers in code simplicity."
open_questions:
  - "Can a single lightweight Web primitive combine Async Resource epochs, Salsa JSON cutoff, and human-pin conflict states in < 200 lines?"
  - "How does built-in `LanguageModel` local streaming latency shift the optimal cancellation policy (`switchMap` vs. `debounce`)?"
iterations:
  - date: "2026-12-01"
    summary: "Built 6-engine Rosetta Stone harness with 6 isolated failure-mode torture tests, 5-node Spec-to-PRD app, and live NDJSON worker stream."
  - date: "2026-12-01"
    summary: "Moved the 6-engine torture matrix and Spec-to-PRD workbench ahead of the setup blueprint, added DOM-only syntax highlighting for engine code and wire logs, tightened 700px embed wrapping, and applied no-cache headers across HTML, CSS, and JS assets."
  - date: "2026-12-02"
    summary: "Refactored into composable engine adapters, added Engine 7 (Composed Reference scoring 6/6 PASS) and shared `prompt-step-core`, switched to live Worker default with an auto-run 7x6 scorecard, and added dark mode, `?embed=1` height bridging, and responsive `@container` diagrams."
related_labs:
  - title: "declarative <ai-prompt> cells & pinning studio"
    href: "/labs/reactive-prompts/reactive-prompt-cells/"
    note: "Tests HTML custom-element encapsulation alongside DOM `MutationObserver` race and abort-storm comparators."
  - title: "backward-chaining goal-driven reactive ui"
    href: "/labs/reactive-prompts/reactive-goal-ui/"
    note: "Flips push DAGs around into pull-based minimal missing-input solvers."
live_url: "https://reactive-prompt-rosetta.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/reactive-prompt-rosetta"
embed_height: 760
primitives:
  - "Async Resource Signals"
  - "WICG Observable"
  - "Salsa Early-Cutoff"
  - "Collection IVM"
  - "Event-Sourced Pinning"
graduated_post: ""
---

## What this lab tests

[Reactive Prompt Rosetta Stone](https://reactive-prompt-rosetta.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-prompt-rosetta)) compares all seven engines (including the Composed Reference engine scoring 6/6) live over an abort-aware Cloudflare Worker NDJSON stream (`/api/prompt-step`) and feature-detected Chrome Built-in AI (`LanguageModel`), displaying an auto-run 7x6 scorecard alongside calls fired, aborted requests, early cutoffs, glitches, race corruptions, and preserved manual edits.

```js
// Async Resource epoch barrier + Salsa structural early-cutoff
const plan = createPromptResource({
  deps: [requirements, risks], // epoch join waits until both match generation v
  earlyCutoffKey: (json) => canonicalHash(json.fields), // ignores wording jitter
  run: (inputs, signal) => streamPromptStep("/api/prompt-step", inputs, { signal }),
});
```
