---
title: "reactive agent statecharts, blackboards & worker actors"
seotitle: "Reactive Agent Statecharts, Blackboards & Worker Actors"
description: "Head-to-head comparison of cyclic effect() loops against a guarded statechart reducer with read-only UI signals and a rule-driven blackboard running inside supervised Dedicated Web Workers."
date: 2026-12-01T09:25:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Building multi-step agent workflows (`Interviewer <-> Human <-> Fact-Checker`) on shared mutable signals and `effect()` callbacks mixes data with workflow control. Late async updates overwrite `##STOP##` text markers, trigger runaway ping-pong loops, leak inner listeners, and allow unverified drafts to publish. Separating workflow control into an explicit [Statechart](https://statecharts.dev/) reducer or a rule-matching [Blackboard](https://en.wikipedia.org/wiki/Blackboard_system) inside [Dedicated Web Workers](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers) keeps UI projection one-way and stops runaway cycles."
enables: "Multi-step browser agent workflows with hard phase and confidence guards (blocking premature publishing), deterministic replay from an immutable event log, and crash-isolated background Web Worker actors that restart failed tasks and quarantine poison pills."
how_it_works:
  - "In Tab 1 (**Side-by-Side Loop & Guard Comparison**), click **Run 3-Turn Loop (All 3 Engines)** and toggle **Async FactChecker Race** to see cyclic `effect()` hit the 8-tick safety cap while the Statechart and Blackboard finish cleanly."
  - "Click **Inject Premature Publish (Guard Test)** to fire `FINALIZE_DRAFT` mid-interview and compare how cyclic `effect()` corrupts state while the Statechart and Blackboard block it."
  - "Switch to Tab 2 (**Live Statechart, Blackboard & Worker Pool**) to step through the 6-state editorial desk, lower claim confidence below `0.60` to test clarification gating, and click **Replay From Event Log**."
  - "In the **Shared Blackboard** and **Dedicated Web Worker Actor Supervision** panes, inject a low-confidence claim, click **Crash Worker Mid-Rule & Recover**, or trigger **Inject Poison Pill (Dead-Letter Queue)** to watch `MessageChannel` worker restart and DLQ isolation."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Moving cyclic `Agent <-> Human <-> Verifier` control flow out of mutable `effect()` signals into an explicit finite statechart reducer or a fixed-point blackboard executed inside supervised Dedicated Web Workers eliminates runaway ping-pong loops while keeping UI projection reactive and one-way."
  confirm_signal: "Under identical 3-turn and low-confidence triggers, cyclic `effect()` hits the 8-tick guard cap and permits unguarded publishes, while `transition(state, event, ctx)` rejects illegal events deterministically, replays identically from its event log, and Worker actors recover from crashes or isolate poison pills in the dead-letter queue."
  falsify_signal: "Multi-step verification rules grow too rigid or verbose in explicit FSM state tables compared to declarative tuple-space blackboard rules."
glossary:
  - term: "Finite Statechart"
    href: "https://statecharts.dev/"
    summary: "An explicit specification of allowed states, events, and guards that blocks illegal out-of-order transitions deterministically."
  - term: "Blackboard Architecture (Tuple Space)"
    href: "https://en.wikipedia.org/wiki/Blackboard_system"
    summary: "A shared table of structured facts where independent rules fire on matching rows until no further updates apply (fixed point)."
  - term: "Dedicated Web Workers"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers"
    summary: "Browser background threads used here to isolate agent rule execution off the main UI thread so faults can be restarted cleanly."
  - term: "MessageChannel"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
    summary: "Browser API providing dedicated two-way message ports between the actor supervisor and each worker thread."
  - term: "Dead-Letter Queue (DLQ)"
    href: "https://en.wikipedia.org/wiki/Dead_letter_queue"
    summary: "A quarantine bucket for tasks that exceed the crash-retry limit so unrecoverable failures stop blocking healthy work."
  - term: "AbortController"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/AbortController"
    summary: "Standard browser cancellation signal used to halt in-flight `/api/agent-step` NDJSON streams immediately."
open_questions:
  - "When do tuple-space blackboards (`runBlackboardToFixedPoint`) outperform explicit hierarchical statecharts for opportunistic tool synthesis?"
  - "What supervision protocol cleanly replays unacknowledged Worker mailbox messages across tab reloads using OPFS?"
iterations:
  - date: "2026-12-01"
    summary: "Built side-by-side runner pitting cyclic `effect()` loops against deterministic FSM reducers and Worker-supervised blackboard predicates."
  - date: "2026-12-01"
    summary: "Refined 700px embed flow, added CSP-safe syntax highlighting and live statechart confidence-guard recovery, and routed static assets through the Worker with `no-cache` headers."
  - date: "2026-12-02"
    summary: "Wired `BLACKBOARD_RULES` directly into `worker-actor.js`, fixed the `##STOP##` async race and Download JSON blob export, updated `LanguageModel` `initialPrompts` handling, and added dark mode, `?embed=1` height bridging, and responsive `@container` diagrams."
related_labs:
  - title: "webrtc p2p agent swarm"
    href: "/labs/agent-meshes/webrtc-agent-swarm/"
    note: "Extends actor state separation across browser peers via CRDT logs."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Isolates plugin actors behind typed host slot contracts."
live_url: "https://reactive-agent-machines.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/reactive-agent-machines"
embed_height: 760
primitives:
  - "Finite Statecharts"
  - "Tuple-Space Blackboard"
  - "Dedicated Web Workers"
  - "MessageChannel Supervision"
graduated_post: ""
---

## Under the hood

[Reactive Agent Machines](https://reactive-agent-machines.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-agent-machines)) runs one shared pure ESM module (`public/lib/machines.js`) across the browser UI, Dedicated Web Workers (`/worker-actor.js`), and Node tests.

The statechart enforces allowed state-event pairs in `transition(state, event, ctx)` and projects frozen read-only UI flags (`deriveUiSignals()`) so the DOM cannot write back into control flow. In parallel, `runBlackboardWithActors()` dispatches matching `BLACKBOARD_RULES` into a 2-worker pool over `MessageChannel`, deduplicates firings by `(ruleId, tupleId, revision)`, restarts crashed workers up to the retry cap, and writes retry-exhausted tasks to `dead_letter` tuples.

```js
// Control flow sits in a pure reducer; UI reads derived state signals
const { nextState, valid, effects } = transition(machine.state, {
  type: "CONFIDENCE_LOW",
  claimId,
  confidence: 0.42,
});
// Guards reject illegal events rather than firing ambiguous effect() cycles
```
