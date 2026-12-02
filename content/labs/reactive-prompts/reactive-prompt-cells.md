---
title: "declarative <ai-prompt> cells & pinning studio"
seotitle: "Declarative <ai-prompt> Cells & Pinning Studio"
description: "HTML <ai-prompt> Custom Elements with form participation, content-addressed caching, human edit pinning, row-by-row table updates, and a live MutationObserver stream-race and 20-edit Abort-Storm comparator."
date: 2026-12-01T09:24:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
aliases:
  - "/labs/reactive-prompts/reactive-dom-signals-for-prompts/"
why: "Wiring prompts inside imperative `effect()` closures hides dependencies in JavaScript memory, leaks listeners when components unmount, fires model calls on every keystroke, lets slow out-of-order responses overwrite newer edits, and silently replaces text a user edited by hand. Writing each prompt as an `<ai-prompt>` [Custom Element](https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_custom_elements) with explicit HTML `watch`, `mode`, and `policy` attributes—paired with [`MutationObserver`](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver) DOM tracking and [`AbortController`](https://developer.mozilla.org/en-US/docs/Web/API/AbortController) teardown—makes the dependency graph inspectable in DevTools and puts cost, cancellation, and edit protection in plain markup."
enables: "HTML-native AI interfaces that avoid wasted tokens (through `debounce`, `manual`, and `frozen` gates, content-addressed undo caching, and row-by-row table updates), preserve human edits with side-by-side conflict resolution, prevent stale streaming responses from overwriting newer DOM state, and submit generated outputs inside standard `<form>` `FormData` via [`ElementInternals`](https://developer.mozilla.org/en-US/docs/Web/API/ElementInternals)."
how_it_works:
  - "In **3 Things To Try**, click **Run Cache Hit Sequence** to edit `#topic` and revert it, verifying identical prompts resolve from cache (`data-cache=\"hit\"`) with 0 network calls."
  - "Click **Run Pin & Conflict Demo** to save a manual edit on `#cell-outline`, change `#topic`, and resolve the side-by-side conflict banner with **Keep My Edit**, **Accept Regenerated**, or **Merge**."
  - "Open Tab 2 (**Cost-Gated Studio & Row-by-Row Table**) and click **Edit Row 2 Only** to see only that keyed row and the summary rollup recompute while untouched rows stay `cached`."
  - "Open Tab 3 (**Live DOM Edits, Stream Races & Abort-Storm**) to type into the `contenteditable` box (`MutationObserver`) and run both the **3-Edit Latency Race** and the **20-Edit Abort-Storm** comparing uncancelled `fetch()` against `AbortController` `switch` cancellation."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
hypothesis:
  claim: "Expressing prompt dependencies and execution gates (`auto`, `debounce`, `manual`, `frozen`, `switch`/`exhaust`/`concat`) as form-associated `<ai-prompt>` Custom Elements with `MutationObserver` watching and `AbortController` teardown eliminates listener leaks and out-of-order stream races while preserving manual human edits."
  confirm_signal: "Removing an `<ai-prompt>` node aborts active fetches in `disconnectedCallback()` with 0 leaked listeners, the `#topic-surface` comparator records 0 stale DOM overwrites across both 3-edit latency races and 20-edit Abort-Storm bursts, reverting an input hits content-addressed cache with 0 runner calls, and upstream edits open a `conflict` state instead of overwriting pinned text."
  falsify_signal: "Flat HTML attribute bindings become unwieldy for nested object schemas or deeply branching array rows compared to keyed JavaScript IVM collections, or cyclic `watch` references hang without an explicit cycle detector."
glossary:
  - term: "Custom Elements"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_custom_elements"
    summary: "Browser standard for registering custom HTML tags like `<ai-prompt>` with built-in connect and disconnect lifecycle callbacks."
  - term: "ElementInternals"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/ElementInternals"
    summary: "Web API that lets a Custom Element expose its current text output inside native `<form>` submissions and `FormData`."
  - term: "MutationObserver"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver"
    summary: "Browser observer that watches DOM text and attribute edits, allowing prompts to subscribe to `contenteditable` surfaces directly."
  - term: "AbortController"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/AbortController"
    summary: "Standard browser cancellation handle used to abort superseded streaming fetches before stale text reaches the DOM."
  - term: "Content-Addressed Caching"
    href: "https://en.wikipedia.org/wiki/Content-addressable_storage"
    summary: "Keying cached outputs by a hash of the resolved prompt and config so undo or duplicate inputs return immediately with zero tokens spent."
  - term: "Keyed Incremental View Maintenance (IVM)"
    href: "https://en.wikipedia.org/wiki/Materialized_view"
    summary: "Updating only the individual keyed table rows whose inputs changed rather than recomputing every row on every edit."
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

## Under the hood

[Declarative Prompt Cells](https://reactive-prompt-cells.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-prompt-cells)) pairs a form-associated `<ai-prompt>` Custom Element (`public/lib/ai-prompt-element.js`) with a pure graph scheduler (`public/lib/cell-engine.js`) and an abort-aware NDJSON streaming Cloudflare Worker (`POST /api/cell-run`).

Each cell hashes its resolved prompt text plus model/system configuration (`fnv1a64`) into `PromptCache`, detects circular `watch` graphs before execution (`detectCycles()`), queues concurrent updates under `switch`, `exhaust`, or FIFO `concat` policies, syncs its latest value into `ElementInternals.setFormValue()`, and tears down every `AbortController`, event listener, and `MutationObserver` inside `disconnectedCallback()`. This workbench also folds in the earlier DOM-signals experiment (redirected here from `/labs/reactive-prompts/reactive-dom-signals-for-prompts/`) as Tab 3's `#topic-surface` comparator and 20-edit Abort-Storm runner.

```html
<ai-prompt id="cell-brief" watch="#product, #audience" mode="auto" policy="switch">
  Draft an executive brief for ${#product} aimed at ${#audience}.
</ai-prompt>
<ai-prompt id="cell-faq" watch="#cell-brief" mode="manual" policy="concat">
  Generate customer FAQs from ${#cell-brief}.
</ai-prompt>
```
