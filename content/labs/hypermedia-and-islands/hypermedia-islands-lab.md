---
title: "hypermedia islands lab"
seotitle: "Hypermedia Islands Lab"
description: "Test four-way web links in the browser: pull slices of live HTTPS pages inline with a StretchText slider, track backlinks, share reading trails and audio ranges in plain URLs, and check what blocks cross-site extraction."
date: 2026-12-01T09:04:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Standard HTML links (`<a>`) only jump one way from page A to page B, dropping context when you leave. Readers cannot expand a cited paragraph inline, see which pages point back, or hand someone a multi-page reading trail and audio timestamp in a single portable link."
enables: "Pulling live excerpts across web pages with an inline [StretchText](https://en.wikipedia.org/wiki/StretchText) depth slider, deep-linking to exact sentences with [Text Fragments](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments) (`#:~:text=`), jumping directly to audio ranges with [Media Fragments](https://www.w3.org/TR/media-frags/) (`#t=`), and sharing whole research trails inside a `#trail=` URL hash without a backend database."
how_it_works:
  - "Pick a starting document in **Card A**, then click a live preset (`aifoc.us/hypermedia/`) or a built-in failure probe (**X-Frame-Options DENY**, **Empty JS-only SPA**, or a blocked private IP) to inspect headers and extractable text."
  - "Drag the **Depth (0–3)** slider in **A <- B Expand Cited Text Inline** to step smoothly from headline-only to full prose using CSS [View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API), or click any outbound link to pull it into Card B."
  - "Click the four link-direction tiles to log steps into a portable `#trail=` URL hash and click **Play Audio #t=0.4,1.6** to seek straight into a generated WAV clip."
  - "Verify an official signed receipt against the pinned key from `/.well-known/web-island.json` vs. a forged attacker key, then open **2. Publisher Traffic Simulator** to see how inline transclusion and paywalls affect referral traffic."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
hypothesis:
  claim: "Using standard URL fragments (`#:~:text=`, `#t=`, `#trail=`), streaming `HTMLRewriter` extraction, and pinned public-key receipts lets browsers compose four-direction links across pages without a central database or broken quotes."
  confirm_signal: "Live HTTPS pages load through the SSRF-guarded fetcher without punctuation corruption, StretchText depth sliders expand smoothly across levels 0–3, `#t=` seeks a real WAV audio clip, `#trail=` URLs round-trip cleanly, and forged attacker keys fail against the pinned manifest key."
  falsify_signal: "Real publisher sites that send `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`, or empty client-rendered SPA shells block framing or static text extraction—surfaced directly by the built-in block-test probes."
glossary:
  - term: "StretchText"
    href: "https://en.wikipedia.org/wiki/StretchText"
    summary: "An inline reading pattern where a headline expands in place into fuller paragraphs instead of sending the reader to another tab."
  - term: "URL Text Fragments (#:~:text=)"
    href: "https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments"
    summary: "A URL hash syntax that scrolls to and highlights a specific quoted phrase on the destination page."
  - term: "Media Fragments (#t=)"
    href: "https://www.w3.org/TR/media-frags/"
    summary: "A standard URL fragment format (such as `#t=0.4,1.6`) that addresses a start and end timestamp inside audio or video."
  - term: "View Transitions API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API"
    summary: "A browser API for animating DOM updates cleanly as StretchText sections expand or collapse."
  - term: "Cloudflare HTMLRewriter"
    href: "https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/"
    summary: "A streaming HTML parser on Cloudflare Workers that strips navigation chrome and extracts clean text without regex punctuation bugs."
  - term: "CSP frame-ancestors & X-Frame-Options"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors"
    summary: "HTTP response headers that let a site declare which external origins, if any, are allowed to embed its pages."
open_questions:
  - "How reliably do `#:~:text=` URL fragments survive dynamic layouts on real web articles?"
  - "Can `A <- B` publisher transclusion preserve origin citations automatically using RFC 9421 signatures?"
iterations:
  - date: "2026-12-01"
    summary: "Built 4-direction hypermedia workspace, SSRF-shielded `/api/fetch-doc` proxy, 4-mode `<web-island>` comparator, and PageRank/login-wall simulator."
  - date: "2026-12-01"
    summary: "Removed inline scripts from `/islands/seat-picker`, fixed opaque-origin `connect-src` CSP, added upstream framing/hydration diagnostics to `/api/fetch-doc`, added CSP-safe DOM syntax highlighting, and tuned 700px embed responsiveness with `no-cache` headers."
  - date: "2026-12-02"
    summary: "Removed the duplicate Tab 2 island bench (linking directly to `web-island-host-shell`), upgraded `/api/fetch-doc` to streaming `HTMLRewriter`, pinned JWK verification, fixed PageRank convergence math, added real `#t=` PCM WAV media anchors and XFO/SPA falsification probes, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "<web-island> multi-origin host shell"
    href: "/labs/hypermedia-and-islands/web-island-host-shell/"
    note: "Dedicated multi-origin `<web-island>` workbench (`/.well-known/web-island.json`, cross-origin seats Worker, batched WebMCP approval)."
  - title: "spatial canvas os"
    href: "/labs/hypermedia-and-islands/spatial-canvas-os/"
    note: "Imports `#trail=` hashes exported here directly onto a 2D spatial viewport."
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Adds cryptographic verification to quoted transcluded snippets."
live_url: "https://hypermedia-islands-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/hypermedia-islands-lab"
embed_height: 760
primitives:
  - "Text Fragments (#:~:text=)"
  - "Media Fragments (#t= PCM WAV)"
  - "HTMLRewriter"
  - "View Transitions API"
  - "Summarizer API"
  - "crypto.subtle ECDSA P-256"
graduated_post: ""
---

## Under the hood

[Hypermedia Islands Lab](https://hypermedia-islands-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/hypermedia-islands-lab)) pairs a browser-only four-way link surface with a Cloudflare Worker endpoint (`/api/fetch-doc`). The Worker validates every requested URL against an SSRF blocklist (rejecting HTTP, non-443 ports, private/loopback IP ranges, and unsafe redirects), caps reads at 512 KiB, strips navigation chrome with `HTMLRewriter`, and reports upstream `X-Frame-Options`, CSP `frame-ancestors`, and word-count hydration diagnostics.

In the browser, StretchText assigns each card a unique `view-transition-name` so [View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API) run without aborting, optional local `Summarizer` builds concise card previews when available, a synthesized 3-second PCM WAV `Blob` binds to `<audio controls>` for `#t=` seeking, and ECDSA P-256 receipts are verified strictly against the public key pinned from `/.well-known/web-island.json`. Multi-widget `<web-island>` composition lives in the companion [`web-island-host-shell`](/labs/hypermedia-and-islands/web-island-host-shell/) lab.
