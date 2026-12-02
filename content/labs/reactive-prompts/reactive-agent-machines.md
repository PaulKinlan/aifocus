---
title: "reactive agent statecharts, blackboards & worker actors"
seotitle: "Reactive Agent Statecharts, Blackboards & Worker Actors"
description: "Head-to-head comparison of cyclic effect loops against deterministic FSM reducers + read-only UI signals and fixed-point blackboard predicates dispatched over a supervised Dedicated Worker pool."
date: 2026-12-01T09:25:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Building multi-step workflows with `reactive-agent` mixed data values and workflow control flow inside shared signals (such as passing `##STOP##` sentinel strings), causing cyclic `effect()` ping-pong loops between interviewer, human, and verification steps. Separating workflow control into an explicit statechart or tuple-space blackboard while projecting UI views through read-only signals eliminates illegal state transitions and runaway feedback cycles."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Moving cyclic `Agent <-> Human <-> Verifier` control flow out of `effect()` signals into explicit finite statecharts or fixed-point blackboards inside Dedicated Workers eliminates runaway ping-pong loops while keeping UI projection reactive."
  confirm_signal: "Under identical confidence/rejection triggers, cyclic `effect()` exceeds bounded step limits while pure `transition(state, event, ctx)` statecharts reject illegal events deterministically and Worker actors recover cleanly after simulated crashes."
  falsify_signal: "Multi-step verification rules grow too rigid in explicit FSM transitions compared to pure tuple-space predicates or unbounded event loops."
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

## What this lab tests

[Reactive Agent Machines](https://reactive-agent-machines.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-agent-machines)) runs cyclic `effect()` loops head-to-head against a pure FSM reducer (`transition(state, event, ctx)`) and a Rete/Linda tuple-space blackboard (`BLACKBOARD_RULES` evaluated to fixed point inside `/worker-actor.js`) executed in a supervised Dedicated Web Worker pool over `MessageChannel`.

```js
// Control flow sits in a pure reducer; UI reads derived state signals
const { nextState, valid, effects } = transition(machine.state, {
  type: "CONFIDENCE_LOW",
  claimId,
  confidence: 0.42,
});
// Guards reject illegal events rather than firing ambiguous effect() cycles
```
