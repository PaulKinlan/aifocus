---
title: "hypermedia islands lab"
seotitle: "Hypermedia Islands Lab"
description: "SSRF-hardened HTMLRewriter HTTPS fetcher, StretchText depth slider, A + B context merger, shareable #trail= serializer, #t= PCM WAV audio anchors, XFO/SPA falsification probes, pinned JWK receipts, and PageRank simulator."
date: 2026-12-01T09:04:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "HTML standardized only one-way `A -> B` navigation links, leaving inline context expansion (StretchText), shareable reading trails, time-fragment media anchors, and framing/hydration falsification checks unstandardized. This lab tests four-direction hypermedia primitives directly over live HTTPS documents while linking out to `<web-island>` multi-origin composition."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
hypothesis:
  claim: "Implementing all four hypermedia directions (`A -> B`, `A <- B` StretchText/transclusion, `B -> A` backlinks, `B <- A` shareable `#trail=` hashes) over streaming `HTMLRewriter` extraction and pinned JWK receipts lets web documents compose context without origin collapse or link rot."
  confirm_signal: "Readers inspect live HTTPS documents inline via the SSRF-safe `HTMLRewriter` proxy, seek real `#t=` PCM WAV anchors, serialize shareable `#trail=` paths with Text Fragments, and verify pinned JWK signatures and fixed PageRank graph scores."
  falsify_signal: "CSPs, `X-Frame-Options` (`XFO`), and client-only SPA hydration shells prevent safe transclusion or StretchText across real public publisher origins, surfaced directly by the built-in XFO/SPA falsification probes."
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

## What this lab tests

HTML standardized `A -> B` navigation while leaving bidirectional inbound links (`B -> A`), inline StretchText transclusion (`A <- B`), shareable `#trail=` Memex paths (`B <- A`), and time-anchored media excerpts unresolved.

[Hypermedia Islands Lab](https://hypermedia-islands-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/hypermedia-islands-lab)) runs StretchText, [View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API), optional local `Summarizer`, [URL Text Fragments](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments), synthesized `#t=` PCM WAV audio anchors, an SSRF-shielded `HTMLRewriter` `/api/fetch-doc` proxy with built-in XFO and SPA falsification probes, pinned JWK receipts, and a corrected directed-graph PageRank simulator (with multi-origin `<web-island>` composition delegated to [`web-island-host-shell`](/labs/hypermedia-and-islands/web-island-host-shell/)).
