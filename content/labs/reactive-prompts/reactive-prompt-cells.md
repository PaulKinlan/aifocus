---
title: "declarative <ai-prompt> cells & pinning studio"
seotitle: "Declarative <ai-prompt> Cells & Pinning Studio"
description: "Declarative <ai-prompt> Web Components exposing watch, policy, and auto/debounce/manual/frozen gates alongside content-addressed caching, human pin conflict resolution, and keyed IVM tables."
date: 2026-12-01T09:24:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "5. Local Compute, Wasm & Zero-Framework UI"
why: "Imperative `effect()` subscriptions hide dependency edges inside JavaScript closures, leak listeners across re-renders, trigger unwanted token spend on every keystroke, and silently overwrite manual human edits when an upstream input changes. Treating every prompt as a spreadsheet cell encoded in HTML custom-element attributes makes the graph DevTools-inspectable, scopes cost policies (`auto`, `debounce`, `manual`, `frozen`), and preserves user edits via a `conflict` resolution state."
inspiration_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
hypothesis:
  claim: "Encoding prompt dependencies and execution gates (`auto`, `debounce`, `manual`, `frozen`, `switch`/`exhaust`) as `<ai-prompt>` custom elements eliminates listener leaks, exposes topology in DevTools, and protects manual human edits."
  confirm_signal: "Detaching an `<ai-prompt>` node aborts active fetches via `disconnectedCallback()`, identical prompt+config hashes hit content-addressed cache, and upstream changes enter `conflict` instead of overwriting pinned cells."
  falsify_signal: "HTML attribute bindings become unwieldy for nested object schemas or deeply branching array rows compared to keyed JS IVM collections."
open_questions:
  - "What HTML element API (`ElementInternals`, form participation, `shadowRoot`) makes `<ai-prompt>` drop cleanly into existing `<form>` flows?"
  - "What three-way merge UX works best when an upstream input changes underneath a human-pinned cell?"
iterations:
  - date: "2026-12-01"
    summary: "Implemented `<ai-prompt>` Web Component runtime, content-addressed cache, keep/accept/merge conflict states, and keyed Collection IVM table."
  - date: "2026-12-01"
    summary: "Moved the live `<ai-prompt>` workbench ahead of setup docs, added CSP-safe DOM syntax highlighting across setup snippets, live DOM snapshots, and wire/cache/scrubber inspectors, hardened 700px embed wrapping, and enforced no-cache headers across HTML, CSS, and JS assets."
related_labs:
  - title: "canonical multimodal ui"
    href: "/labs/hypermedia-and-islands/canonical-multimodal-ui/"
    note: "Explores declarative HTML custom elements and `FormData` contracts for both humans and tools."
live_url: "https://reactive-prompt-cells.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/reactive-prompt-cells"
embed_height: 760
primitives:
  - "Custom Elements (<ai-prompt>)"
  - "Content-Addressed Cache"
  - "Human Override Pinning"
  - "Keyed Collection IVM"
related_posts:
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
graduated_post: ""
---

## What this lab tests

[Declarative Prompt Cells](https://reactive-prompt-cells.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-prompt-cells)) implements `<ai-prompt>` Custom Elements wired with content-addressed caching (`hash(promptText, config)`), `disconnectedCallback()` `AbortController` teardown, human pin/conflict/merge controls, and keyed Collection IVM feature tables.

```html
<ai-prompt id="cell-brief" watch="#product, #audience" mode="auto" policy="switch">
  Draft an executive brief for ${#product} aimed at ${#audience}.
</ai-prompt>
<ai-prompt id="cell-faq" watch="#cell-brief" mode="manual" policy="exhaust">
  Generate customer FAQs from ${#cell-brief}.
</ai-prompt>
```
