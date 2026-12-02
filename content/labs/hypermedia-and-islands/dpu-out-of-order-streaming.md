---
title: "dpu out-of-order streaming: 48 hours in lisbon live guide"
seotitle: "DPU Out-of-Order Streaming — 48 Hours in Lisbon Live Travel Guide"
description: "Stream a live 48 Hours in Lisbon travel guide over one Cloudflare Worker TransformStream using WICG Declarative Partial Updates, letting you feel layout shift (CLS > 0.1), mid-stream cursor survival vs. full-DOM clobbering, and setHTML() XSS blocking firsthand."
date: 2026-12-02T09:02:00Z
weight: 50
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Real consumer pages like travel guides mix instant edge-cached cards (Local Transit at 80 ms) with slow live APIs (Weather & Overview at 520 ms+). Blocking SSR stalls first paint until the slowest section finishes, while naive client JS full-DOM re-renders rebuild active inputs on every chunk—dropping your cursor and wiping unsaved text."
enables: "Streaming out-of-order HTML patches over a single HTTP response using [WICG Declarative Partial Updates](https://github.com/WICG/declarative-partial-updates) (`<?start id=\"...\"?>...<?end?>` + `<template for=\"...\">`) so edge-cached Local Transit paints at 80 ms, late top Weather slots into reserved heights with `CLS: 0.000`, your Lisbon packing-note cursor survives every patch, and hostile third-party ad chunks are stripped by [`setHTML()`](https://developer.mozilla.org/en-US/docs/Web/API/HTML_Sanitizer_API)."
how_it_works:
  - "Click **Stream Smoothly (Reserved Slot Heights)** to watch edge-cached Local Transit (`80 ms`) paint first at the bottom while slow Live Weather & Overview (`520 ms`) fills above with `CLS: 0.000` and zero focus drops."
  - "Click **Break It: Auto-Height (Watch Page Jump!)** to collapse unreserved skeletons so late upper sections shove settled lower cards downward (`CLS > 0.1` turns the scorecard badge bright red **Page Jumped!**)."
  - "Click **Break It: Full-Page JS Replace (Drop Cursor!)** to re-render the full article DOM naively while typing in the embedded **Type your Lisbon packing note while it loads** input, visibly dropping cursor focus and wiping typed text."
  - "Click **Inject Hostile Ad/Review XSS Chunk** to stream `?xss=1` attack markup (`<script>`, `onerror`, `javascript:` link) and verify `setHTML()` / allowlist sanitization strips every vector (`window.__pwned === undefined`), then expand **Customize Section Delays & Inspect Raw `<?start>`/`<template for>` Stream** to tune sliders and inspect raw chunks."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "what falling ai model latency means for the web"
    href: "/latency/"
  - title: "web components are packaging for ai-generated ui"
    href: "/elements/"
hypothesis:
  claim: "Streaming an immediate travel-guide HTML skeleton with `<?start id=\"...\"?>...<?end?>` markers and flushing sanitized `<template for=\"...\">` chunks in completion order over one `TransformStream` delivers fast first paint without client framework overhead, keeps active packing-note input focus intact, and strips injected ad/review XSS."
  confirm_signal: "The initial skeleton arrives in under `100 ms`; edge-cached Local Transit (`sec-conclusion` at `80 ms`) paints before slow Live Weather (`sec-intro` at `520 ms`) while landing in canonical reading order with `CLS: 0.000`; typing focus inside the packing-note `<input>` survives every patch; and the hostile ad XSS chunk leaves `window.__pwned === undefined`."
  falsify_signal: "Switching to **Break It: Auto-Height** lets late upper patches push settled Local Transit downward (`CLS > 0.1` captured live with a red **Page Jumped!** flag), while **Break It: Full-Page JS Replace** rebuilds the article subtree on every chunk, dropping active input focus and wiping unsaved text."
glossary:
  - term: "WICG Declarative Partial Updates (DPU)"
    href: "https://github.com/WICG/declarative-partial-updates"
    summary: "A web proposal for updating named HTML regions in place with `<?start id=\"...\"?>...<?end?>` markers and streamed `<template for=\"...\">` patches without client frameworks."
  - term: "HTML Sanitizer API (setHTML)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/HTML_Sanitizer_API"
    summary: "A browser API that safely parses untrusted HTML, stripping `<script>` tags, inline `on*` handlers, and `javascript:` links before DOM insertion."
  - term: "Cumulative Layout Shift (CLS)"
    href: "https://web.dev/articles/cls"
    summary: "A Core Web Vital measuring unexpected page movement; scores under `0.1` confirm reserved placeholder heights prevented late upper chunks from pushing settled content down."
  - term: "Long Animation Frames (LoAF)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongAnimationFrameTiming"
    summary: "A `PerformanceObserver` entry that flags rendering stalls over 50 ms, helping compare surgical range patching against full-DOM replacements."
  - term: "TransformStream"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/TransformStream"
    summary: "A Web Streams API used by the Cloudflare Worker to flush the initial guide skeleton immediately and write out-of-order HTML patches over one HTTP response."
  - term: "Cache-Control: no-transform & X-Accel-Buffering: no"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control#no-transform"
    summary: "HTTP response headers instructing reverse proxies not to buffer or rewrite streamed chunks until EOF."
open_questions:
  - "How does native browser `<template for>` patching compare with Comment-range polyfill overhead when dozens of small token patches arrive per second?"
  - "What minimum CSS `min-height` / `contain-intrinsic-size` reservation strategy prevents CLS when generated section lengths vary widely?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker `TransformStream` endpoint (`/stream/article`) streaming out-of-order `<?start>`/`<?end>` + `<template for>` patches with `setHTML()` / allowlist XSS sanitization, live `PerformanceObserver` CLS/LoAF telemetry, mid-stream `<input>` focus preservation vs. full-DOM re-render comparator, dark mode, and `?embed=1` height bridging."
  - date: "2026-12-02"
    summary: "Rebuilt the UI as a live **48 Hours in Lisbon** streaming travel guide with 4 top-of-article mode buttons (Smooth Reserved DPU, Auto-Height CLS Jump, Full-Page JS Replace Cursor Drop, Hostile Ad/Review XSS Injection), a 4-card visual scorecard with a red **Page Jumped!** CLS flag, an embedded packing-note typing box, and a collapsible latency-slider and raw wire-stream inspector drawer."
related_labs:
  - title: "hypermedia islands lab"
    href: "/labs/hypermedia-and-islands/hypermedia-islands-lab/"
    note: "Tests StretchText and View Transitions for client-side document expansion."
  - title: "declarative <ai-prompt> cells & pinning studio"
    href: "/labs/reactive-prompts/reactive-prompt-cells/"
    note: "Streams NDJSON updates into HTML custom elements with `AbortController` race protection."
  - title: "self-observing web fault bundler"
    href: "/labs/platform-observability/self-observing-web/"
    note: "Captures CLS and Long Animation Frame regressions in a bounded JSON ring buffer."
live_url: "https://dpu-out-of-order-streaming.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/dpu-out-of-order-streaming"
embed_height: 760
primitives:
  - "WICG Declarative Partial Updates"
  - "TransformStream"
  - "HTML Sanitizer API (setHTML)"
  - "PerformanceObserver (CLS / LoAF)"
  - "Comment Range Patching"
graduated_post: ""
---

## Under the hood

[48 Hours in Lisbon — Live DPU Streaming Travel Guide](https://dpu-out-of-order-streaming.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/dpu-out-of-order-streaming)) streams live responses from a Cloudflare Worker `TransformStream` (`GET /stream/article?delays=520,380,260,160,80`) with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`. The Worker flushes an immediate travel-guide HTML skeleton with `<?start id="..."?>...<?end?>` markers and then pushes `<template for="..." patch-mode="replace">` chunks as parallel section timers finish—delivering edge-cached Local Transit (`80 ms`) first while Live Lisbon Weather (`520 ms`) fills the top slot last.

In the browser, `public/lib/dpu-stream.js` reads chunks incrementally via `fetch().body.getReader()`, sanitizes each patch through native `Element.prototype.setHTML()` when available (falling back to a strict `DOMParser` allowlist importer with zero dangerous HTML sinks), and replaces only the DOM nodes inside the matching Comment range. Switching to **Break It: Full-Page JS Replace** runs the exact same live stream through full-container DOM replacement so visitors directly experience cursor focus loss and wiped text in the embedded Lisbon packing-note box, while **Break It: Auto-Height** removes placeholder height reservations so live `PerformanceObserver` `layout-shift` entries cross `0.1` and flag **Page Jumped!**.
