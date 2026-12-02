---
title: "backward-chaining goal-driven reactive ui"
seotitle: "Meridian Travel: Backward-Chaining Goal-Driven Reactive UI"
description: "Meridian Travel freeform and voice booking UI driven by a backward-chaining constraint solver: extracts canonical filters with human provenance pinning, renders minimal missing-input forms and WebMCP tool schemas, and preserves unchanged filters from cache across follow-up edits."
date: 2026-12-01T09:26:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Static multi-page booking wizards ask visitors to re-enter facts they already stated in a single sentence or voice utterance, while forward-push prompt chains re-run unrelated model calls and clobber manual edits whenever phrasing changes. A [backward-chaining](https://en.wikipedia.org/wiki/Backward_chaining) solver starts from the required booking or action schema, diffs normalized facts with [Salsa early-cutoff](https://salsa-rs.github.io/salsa/overview.html) equality checks, renders HTML inputs strictly for the remaining missing fields, preserves unchanged filter chips from cache on follow-up edits, and gates destructive actions behind explicit confirmation."
enables: "Freeform text and Web Speech API voice search compiled into editable filter chips, minimal missing-input micro-forms, selective cache preservation on follow-up edits, human provenance pinning so re-typed prose never overwrites manual chip adjustments, guarded action confirmation cards, and live [WebMCP](https://webmachinelearning.github.io/webmcp/) tool schemas synced to exact missing inputs."
how_it_works:
  - "Click **Lisbon weekend < £500** (`Weekend in Lisbon from London in May under £500, direct flights only`) to generate editable filter pills (`From: LHR`, `To: LIS`, `Month: May`, `Max: £500`, `Direct only`), filter live Lisbon flight cards, and ask strictly for `Cabin class` and `Return flexibility` in **Still needed**."
  - "Click **Swap -> Barcelona + surfboard** (`Actually make it Barcelona, 2 adults, bringing a surfboard`) to swap the destination to `To: BCN`, conditionally add `Sports equipment: Surfboard` hold fees, and keep `From: LHR`, `Month: May`, `Max: £500`, and `Direct only` marked **Kept from cache**."
  - "Click any filter chip (such as `Max: £500`) to adjust and **Pin** it, then re-type conflicting prose to verify the provenance guard preserves your manual edit with 0 silent overwrites."
  - "Click **Greece family holiday**, **Check in BA452**, and **Cancel REF-8821** to inspect holiday package cards (asking only for `Child age`), pre-filled online check-in (asking only for the 6-character booking ref), and a guarded cancellation card that never auto-submits."
  - "Switch extraction engines between **Instant Local Parser** (`<10 ms` live-as-you-type), **Chrome Built-in AI (`LanguageModel`)**, **Port Authority AI Router** (`https://llmchannel.dev/router.js`, open full screen when embedded), and **Local Ollama** (`http://localhost:11434`), or expand **Under the hood** for the paraphrase 0-re-run test, SEV-1/Launch conditional DAGs, and live WebMCP JSON Schema."
inspiration_posts:
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "the projects behind my ai focus posts"
    href: "/projects/"
hypothesis:
  claim: "Backward-chaining from a target goal or action schema renders smaller missing-input forms and reuses more cached filter and derived state across conversational edits than static wizards or forward-push prompt chains."
  confirm_signal: "Upfront text or voice prose eliminates already-supplied inputs from both the DOM micro-form and WebMCP schema, follow-up edits mark unchanged pills `Kept from cache`, paraphrased re-extraction triggers 0 invalidations, human DOM edits stay `Pinned` against conflicting text, and destructive actions require explicit confirmation."
  falsify_signal: "Noisy fact extraction creates oscillating forms where newly extracted values keep invalidating user-filled controls unless provenance tracking pins human edits, or densely coupled schemas force full-graph recomputes."
glossary:
  - term: "Backward Chaining"
    href: "https://en.wikipedia.org/wiki/Backward_chaining"
    summary: "Goal-driven evaluation that starts from required booking or action deliverables and traces prerequisites backward to find only the missing inputs."
  - term: "Salsa Early-Cutoff Memoization"
    href: "https://salsa-rs.github.io/salsa/overview.html"
    summary: "Comparing canonicalized inputs before propagating invalidation so unchanged filters and paraphrases with identical normalized facts reuse cached state."
  - term: "WebMCP (navigator.modelContext)"
    href: "https://webmachinelearning.github.io/webmcp/"
    summary: "Browser API proposal for exposing page-scoped JSON Schema tools; here both the Meridian Travel and solver pack tool schemas update live to request only currently missing fields."
  - term: "Fact Provenance Pinning"
    href: "https://en.wikipedia.org/wiki/Data_lineage"
    summary: "Tracking whether each chip came from automated parsing or manual human input so conflicting prose raises a review banner instead of overwriting human edits."
  - term: "Web Speech API (SpeechRecognition)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API"
    summary: "Browser voice-to-text interface streaming interim and final transcripts directly into the travel parser when supported and permitted."
  - term: "Port Authority AI Router"
    href: "https://port-authority.dev/ai-router/"
    summary: "Browser `MessagePort` router (`https://llmchannel.dev/router.js`) giving a page OpenAI-compatible Chat Completions access to a user's chosen model without exposing API keys."
  - term: "AbortController"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/AbortController"
    summary: "Standard browser cancellation signal used to halt in-flight `/api/pull-goal-node` NDJSON streams on demand."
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
  - date: "2026-12-02"
    summary: "Rebuilt the consumer UI as Meridian Travel — a freeform text and Web Speech API voice flight, holiday package, online check-in, and guarded refund booking app with editable `Pinned` and `Kept from cache` filter chips, 5 one-click presets, optional Built-in AI / Port Authority / Ollama engine switcher, and a collapsible technical solver and WebMCP inspector drawer."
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
embed_allow: "language-model; microphone; clipboard-write"
primitives:
  - "Backward-Chaining Solver"
  - "Conditional Sub-Goals"
  - "Selective Invalidation"
  - "Canonical Fact Diffing"
  - "WebMCP Schema Export"
graduated_post: ""
---

## Under the hood

[Meridian Travel (`reactive-goal-ui`)](https://reactive-goal-ui.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/reactive-goal-ui)) pairs a pure ESM travel intent parser and cache/provenance reconciler (`public/lib/travel-engine.js`) with the shared backward-chaining solver (`public/lib/goal-solver.js`) across the browser UI, Cloudflare Worker endpoints (`POST /api/extract-facts`, `POST /api/pull-goal-node`, `GET /api/health`), and Node tests.

Freeform text or Web Speech API transcripts are normalized into canonical travel filters with per-key provenance (`extracted` vs. `human`), diffed against prior state so unchanged chips stay marked `Kept from cache`, and matched to flight cards, holiday packages, online check-in, or guarded cancel/refund views. The missing frontier drives both the compact **Still needed** micro-form and `compileTravelWebMcpSchema()`, while the collapsible **Under the hood** drawer preserves the full 3-pack DAG solver, paraphrase 0-re-run verification, noisy extraction pin guard, and `/api/pull-goal-node` abort-aware NDJSON stream.

```js
const parsed = parseTravelUtterance("Actually make it Barcelona, 2 adults, bringing a surfboard", "flight-search");
const next = reconcileTravelState(prevState, parsed, rawText, "Instant Local", 0.3);
// -> next.reusedFromCache: ["origin", "month", "maxBudget", "directOnly"]
// -> next.missingFieldIds: ["cabinClass", "returnFlexibility"]
```
