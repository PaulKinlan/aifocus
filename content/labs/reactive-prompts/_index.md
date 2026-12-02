---
title: "reactive prompt architectures"
seotitle: "Reactive Prompt Architectures — Labs"
description: "Testing HTML prompt cells, seven reactive prompt runtimes, guarded agent statecharts, and backward-chaining goal forms against the failure modes of synchronous effect() loops."
date: 2026-12-01T10:02:00Z
track_order: 2
layer: "5. Local Compute, Wasm & Zero-Framework UI"
---

Synchronous UI signal libraries assume computations are fast, deterministic, and acyclic. Slow, nondeterministic model calls break those assumptions: prompts fire on empty inputs, slow responses overwrite newer edits, reworded text triggers wasteful downstream cascades, manual human edits get clobbered, and bidirectional agent loops spin out of control.

These four labs isolate those failure modes from [@paulkinlan/reactive-prompt](https://github.com/PaulKinlan/reactive-prompt) and [@paulkinlan/reactive-agent](https://github.com/PaulKinlan/reactive-agent), then test browser-native replacements—declarative Custom Elements (`<ai-prompt>`), cancelable [WICG Observables](https://wicg.github.io/observable/), [Salsa-style early-cutoff memoization](https://salsa-rs.github.io/salsa/), guarded [Statecharts](https://statecharts.dev/) and Worker-backed blackboards, and backward-chaining goal forms that export live [WebMCP](https://webmachinelearning.github.io/webmcp/) schemas.
