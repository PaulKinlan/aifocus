---
title: "reactive prompt models rosetta stone"
seotitle: "Reactive Prompt Models Rosetta Stone"
description: "Head-to-head benchmark running 7 reactive prompt engines (including a 6/6 Composed Reference engine) across 6 failure-mode stress tests and a live 5-node Spec-to-PRD pipeline."
date: 2026-12-01T09:23:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Standard UI signals assume synchronous, cheap, deterministic functions. When you wire slow, nondeterministic model calls into bare `effect()` chains, six concrete bugs appear: firing on empty `undefined` inputs, slow requests overwriting newer edits, torn diamond joins (`A->B,C->D`), downstream cascades from harmless rewording, overwritten human edits, and whole-list recomputes on single-row edits. Running seven reactive architectures—bare `effect()`, Async Resource epoch barriers, [WICG Observable](https://wicg.github.io/observable/), [Salsa early-cutoff](https://salsa-rs.github.io/salsa/) hashing, keyed Collection IVM, event-sourced human pinning, and a Composed Reference engine—on the exact same six tests shows precisely which mechanism solves each failure mode."
enables: "Race-free streaming UIs, prompt pipelines that avoid wasted tokens on paraphrases and single-row table edits, human overrides preserved in an auditable event log, and a verified 6/6 reference adapter (`composed-reference`) that combines all five safeguards without deadlocks."
how_it_works:
  - "On load, Tab 1 (**7-Engine × 6-Hazard Scorecard**) runs all six stress tests across all seven engines over live `POST /api/prompt-step` streams; click any row to inspect its code and tradeoffs."
  - "Click **Run Engine 7 Deadlock Fuzz Check** to interleave rapid edits, paraphrases, pins, and row updates against `composed-reference` and confirm deadlock-free settlement."
  - "Click **Run 5-Edit Race Burst** or toggle **WICG Operator** (`switchMap`, `exhaustMap`, `concatMap`, `mergeMap`) to compare cancellation, dropping, and FIFO queuing."
  - "Switch to Tab 2 (**5-Node Spec-to-PRD Live Pipeline**) to fire **Send Paraphrase (Test Early Cutoff)**, **Trigger Diamond Skew**, pin a manual edit in Node 1, edit a single row in Node 3, and scrub the event replay log."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
hypothesis:
  claim: "Replacing bare synchronous `effect()` subscriptions with async epoch barriers, cancelable observables, canonical JSON early-cutoff hashing, keyed row IVM, and append-only human pinning eliminates all six failure modes without introducing deadlocks."
  confirm_signal: "Across the 6-scenario torture suite and 5-node Spec-to-PRD app, `naive-effect` fails 0/6, single-mechanism engines isolate their target hazards, and Engine 7 (`composed-reference`) passes 6/6 with 0 glitches, 0 race corruptions, 0 lost human edits, and a clean deadlock fuzz run."
  falsify_signal: "Combining epoch barriers, stream cancellation, and structural early cutoff introduces deadlocks, livelocks, or drops human edits under interleaved updates."
glossary:
  - term: "WICG Observable"
    href: "https://wicg.github.io/observable/"
    summary: "Web platform proposal for native composable event streams with cancellation-aware concurrency operators (`switchMap`, `exhaustMap`, `concatMap`)."
  - term: "AbortController"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/AbortController"
    summary: "Standard browser cancellation signal used to abort superseded model requests before stale output overwrites newer state."
  - term: "Salsa Early-Cutoff Memoization"
    href: "https://salsa-rs.github.io/salsa/"
    summary: "Incremental computation technique that hashes normalized structured outputs and stops downstream re-runs when wording changes without changing meaning."
  - term: "Diamond Glitch & Epoch Barrier"
    href: "https://en.wikipedia.org/wiki/Reactive_programming"
    summary: "A torn state where a join node combines branch B from edit N with branch C from edit N-1; an epoch barrier waits until both branches match generation N."
  - term: "Keyed Incremental View Maintenance (IVM)"
    href: "https://en.wikipedia.org/wiki/Materialized_view"
    summary: "Keying list items individually so editing 1 row in an N-row collection recomputes only that row plus the summary rollup."
  - term: "Event Sourcing"
    href: "https://martinfowler.com/eaaDev/EventSourcing.html"
    summary: "Recording model outputs and human pins in an append-only event log so edits survive upstream updates and state replays deterministically."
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

## Under the hood

[Reactive Prompt Rosetta Stone](https://reactive-prompt-rosetta.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-prompt-rosetta)) shares one deterministic derivation and canonical-hashing module (`public/lib/prompt-step-core.js`) across the browser workbench, the Cloudflare Worker (`POST /api/prompt-step`), and Node tests.

Every engine in `public/lib/engines.js` implements the same `createEngineAdapter()` interface exposing five composable primitives—stream cancellation channel (`MiniObservable`), epoch join gate, canonical `schemaHash` cutoff verifier, keyed collection store, and append-only pin log—with zero engine-ID branching in the test harness or the 5-node Spec-to-PRD session.

```js
// Async Resource epoch barrier + Salsa structural early-cutoff
const plan = createPromptResource({
  deps: [requirements, risks], // epoch join waits until both match generation v
  earlyCutoffKey: (json) => canonicalHash(json.fields), // ignores wording jitter
  run: (inputs, signal) => streamPromptStep("/api/prompt-step", inputs, { signal }),
});
```
