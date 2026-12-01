---
title: "reactive dom signals for prompts"
seotitle: "Reactive DOM Signals for Prompts"
description: "Reactive 5-node DAG scheduler watching DOM edits via MutationObserver, preserving cached sibling nodes, and aborting stale NDJSON ReadableStream fetches via AbortController."
date: 2026-12-01T09:16:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "In multi-step generation workflows, editing a single word in one input field often re-runs the entire pipeline from scratch and wastes money, or produces stale out-of-order streams when two edits overlap. Modeling prompt pipelines as a reactive DOM signal graph automatically aborts obsolete in-flight `fetch()` streams via `AbortController` while reusing cached outputs from unaffected steps."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
hypothesis:
  claim: "Modeling multi-step prompt workflows as a dependency DAG triggered by DOM mutations prevents wasted sibling reruns via structured-clone caching and avoids stale race overwrites via `AbortController`."
  confirm_signal: "Rapid edits to one leaf input abort superseded in-flight `ReadableStream` requests while unaffected upstream sibling nodes report cache hits."
  falsify_signal: "Chained downstream prompts re-execute redundantly when upstream edits produce semantically identical JSON values or abort storms throttle edge limits."
open_questions:
  - "How far can structural early-cutoff diffing push cache hit rates across multi-turn document workflows?"
  - "Which parts of DOM observation belong in `MutationObserver` versus explicit custom elements like `<ai-prompt>`?"
iterations:
  - date: "2026-12-01"
    summary: "Built `MutationObserver` 5-node DAG scheduler with `structuredClone` memoization and NDJSON `AbortController` teardown."
  - date: "2026-12-01"
    summary: "Reordered the page around the hypothesis and live DAG demo, added CSP-safe DOM syntax highlighting for setup code and JSON inspectors, tightened 700px embed responsiveness, and enforced no-cache headers across HTML, CSS, and JS assets."
related_labs:
  - title: "reactive prompt models rosetta stone"
    href: "/labs/reactive-prompts/reactive-prompt-rosetta/"
    note: "Expands this initial prototype to benchmark six competing reactive abstractions side by side."
  - title: "declarative <ai-prompt> cells & pinning studio"
    href: "/labs/reactive-prompts/reactive-prompt-cells/"
    note: "Moves DAG wiring from JS glue directly into HTML custom-element attributes."
live_url: "https://reactive-dom-signals-for-prompts.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/reactive-dom-signals-for-prompts"
embed_height: 740
primitives:
  - "AbortController"
  - "MutationObserver"
  - "Structured Clone Cache"
  - "ReadableStream"
related_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
graduated_post: ""
---

## What this lab tests

[Reactive DOM Signals](https://reactive-dom-signals-for-prompts.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-dom-signals-for-prompts)) links `MutationObserver` text edits to a 5-node dependency DAG that caches unchanged sibling branches via `structuredClone` and aborts superseded `ReadableStream` responses through [`AbortController`](https://developer.mozilla.org/en-US/docs/Web/API/AbortController).
