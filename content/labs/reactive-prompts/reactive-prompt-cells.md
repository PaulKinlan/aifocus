---
title: "declarative <ai-prompt> cells & pinning studio"
seotitle: "Declarative <ai-prompt> Cells & Pinning Studio"
description: "Declarative <ai-prompt> Web Components exposing watch, policy, FIFO concat, cycle guards, and ElementInternals alongside content-addressed caching, human pin conflicts, keyed IVM tables, and a MutationObserver Naive-Race vs. Controlled-Abort + 20-edit Abort-Storm comparator."
date: 2026-12-01T09:24:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
aliases:
  - "/labs/reactive-prompts/reactive-dom-signals-for-prompts/"
why: "Imperative `effect()` subscriptions hide dependency edges inside JavaScript closures, leak listeners across re-renders, overwrite newer DOM state during out-of-order stream races, trigger unwanted token spend on every keystroke, and silently overwrite manual human edits when an upstream input changes. Treating every prompt as a spreadsheet cell encoded in HTML custom-element attributes—paired directly with `MutationObserver` DOM signal watching and side-by-side race/abort-storm verification—makes the graph DevTools-inspectable, scopes cost policies (`auto`, `debounce`, `manual`, `frozen`), and preserves user edits via a `conflict` resolution state."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
hypothesis:
  claim: "Encoding prompt dependencies and execution gates (`auto`, `debounce`, `manual`, `frozen`, `switch`/`exhaust`/`concat`) as `<ai-prompt>` custom elements with `MutationObserver` DOM watching and `AbortController` teardown eliminates listener leaks and out-of-order stream races while protecting manual human edits."
  confirm_signal: "Detaching an `<ai-prompt>` node aborts active fetches via `disconnectedCallback()`, the `#topic-surface` `MutationObserver` comparator records zero stale DOM overwrites across both inverted-latency races and 20-edit Abort-Storm bursts, identical prompt+config hashes hit content-addressed cache, and upstream changes enter `conflict` instead of overwriting pinned cells."
  falsify_signal: "HTML attribute bindings become unwieldy for nested object schemas or deeply branching array rows compared to keyed JS IVM collections, or cyclic `watch` references hang evaluation without an explicit cycle guard."
open_questions:
  - "What HTML element API (`ElementInternals`, form participation, `shadowRoot`) makes `<ai-prompt>` drop cleanly into existing `<form>` flows?"
  - "What three-way merge UX works best when an upstream input changes underneath a human-pinned cell?"
iterations:
  - date: "2026-12-01"
    summary: "Implemented `<ai-prompt>` Web Component runtime, content-addressed cache, keep/accept/merge conflict states, and keyed Collection IVM table."
  - date: "2026-12-01"
    summary: "Moved the live `<ai-prompt>` workbench ahead of setup docs, added CSP-safe DOM syntax highlighting across setup snippets, live DOM snapshots, and wire/cache/scrubber inspectors, hardened 700px embed wrapping, and enforced no-cache headers across HTML, CSS, and JS assets."
  - date: "2026-12-02"
    summary: "Consolidated `reactive-dom-signals-for-prompts` into this workbench by adding `#topic-surface` `MutationObserver` wiring, a side-by-side Naive Race vs. Controlled Abort comparator, and a 20-edit Abort-Storm torture runner; fixed `#tone` selector collision, added FIFO `concat` queuing, cycle detection guard, `ElementInternals` form participation, dark mode, `?embed=1` height bridging, and responsive `@container` diagrams."
related_labs:
  - title: "reactive prompt models rosetta stone"
    href: "/labs/reactive-prompts/reactive-prompt-rosetta/"
    note: "Benchmarks the underlying reactive engines across 6 isolated failure-mode torture tests."
  - title: "canonical multimodal ui"
    href: "/labs/hypermedia-and-islands/canonical-multimodal-ui/"
    note: "Explores declarative HTML custom elements and `FormData` contracts for both humans and tools."
live_url: "https://reactive-prompt-cells.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/reactive-prompt-cells"
embed_height: 760
primitives:
  - "Custom Elements (<ai-prompt>)"
  - "ElementInternals"
  - "MutationObserver"
  - "AbortController"
  - "Content-Addressed Cache"
  - "Human Override Pinning"
  - "Keyed Collection IVM"
graduated_post: ""
---

## What this lab tests

[Declarative Prompt Cells](https://reactive-prompt-cells.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-prompt-cells)) implements `<ai-prompt>` Custom Elements with `ElementInternals` form participation, fixed `#tone` selector scoping, FIFO `concat` policy queuing, dependency cycle detection, content-addressed caching (`hash(promptText, config)`), `disconnectedCallback()` `AbortController` teardown, human pin/conflict/merge controls, and keyed Collection IVM feature tables.

It also incorporates the earlier DOM-signals experiment (redirected here from `/labs/reactive-prompts/reactive-dom-signals-for-prompts/`): live `#topic-surface` `MutationObserver` DOM edits drive a side-by-side **Naive Race vs. Controlled Abort** comparator and a 20-edit **Abort-Storm** stress test proving zero stale overwrites under inverted network latencies.

```html
<ai-prompt id="cell-brief" watch="#product, #audience" mode="auto" policy="switch">
  Draft an executive brief for ${#product} aimed at ${#audience}.
</ai-prompt>
<ai-prompt id="cell-faq" watch="#cell-brief" mode="manual" policy="concat">
  Generate customer FAQs from ${#cell-brief}.
</ai-prompt>
```
