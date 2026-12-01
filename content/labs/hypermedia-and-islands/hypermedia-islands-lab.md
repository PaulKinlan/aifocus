---
title: "hypermedia islands lab"
seotitle: "Hypermedia Islands Lab"
description: "SSRF-hardened live HTTPS fetcher, StretchText depth slider, A + B context merger, shareable #trail= serializer, 4-mode <web-island> bench with ECDSA P-256 receipts, and PageRank simulator."
date: 2026-12-01T09:04:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "HTML standardized only one-way `A -> B` navigation links, leaving inline context expansion (StretchText), shareable reading trails, and capability-isolated multi-origin widgets unstandardized. This lab tests four-direction hypermedia primitives alongside four `<web-island>` embedding modes side by side."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
hypothesis:
  claim: "Implementing all four hypermedia directions (`A -> B`, `A <- B` StretchText/transclusion, `B -> A` backlinks, `B <- A` shareable `#trail=` hashes) alongside isolated `MessageChannel` islands lets web documents compose context without origin collapse or link rot."
  confirm_signal: "Readers inspect live HTTPS documents inline via SSRF-safe proxy, serialize shareable `#trail=` paths with Text Fragments, and compare all four widget embedding modes without leaking host globals."
  falsify_signal: "CSPs, `X-Frame-Options`, and dynamic JS hydration prevent safe transclusion or StretchText across real public publisher origins."
open_questions:
  - "How reliably do `#:~:text=` URL fragments survive dynamic layouts on real web articles?"
  - "Can `A <- B` publisher transclusion preserve origin citations automatically using RFC 9421 signatures?"
iterations:
  - date: "2026-12-01"
    summary: "Built 4-direction hypermedia workspace, SSRF-shielded `/api/fetch-doc` proxy, 4-mode `<web-island>` comparator, and PageRank/login-wall simulator."
  - date: "2026-12-01"
    summary: "Removed inline scripts from `/islands/seat-picker`, fixed opaque-origin `connect-src` CSP, added upstream framing/hydration diagnostics to `/api/fetch-doc`, added CSP-safe DOM syntax highlighting, and tuned 700px embed responsiveness with `no-cache` headers."
related_labs:
  - title: "<web-island> multi-origin host shell"
    href: "/labs/hypermedia-and-islands/web-island-host-shell/"
    note: "Deep-dives into multi-origin discovery (`/.well-known/web-island.json`) and batched WebMCP approval."
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Adds cryptographic verification to quoted transcluded snippets."
live_url: "https://hypermedia-islands-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/hypermedia-islands-lab"
embed_height: 760
primitives:
  - "Text Fragments (#:~:text=)"
  - "View Transitions API"
  - "Summarizer API"
  - "MessageChannel"
  - "ResizeObserver"
  - "crypto.subtle ECDSA P-256"
related_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
graduated_post: ""
---

## What this lab tests

HTML standardized `A -> B` navigation while leaving bidirectional inbound links (`B -> A`), inline StretchText transclusion (`A <- B`), shareable `#trail=` Memex paths (`B <- A`), and capability-isolated cross-origin widgets unresolved.

[Hypermedia Islands Lab](https://hypermedia-islands-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/hypermedia-islands-lab)) runs StretchText, [View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API), optional local `Summarizer`, [URL Text Fragments](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments), `#t=` Web Audio anchors, and an SSRF-shielded `/api/fetch-doc` proxy alongside a 4-mode component bench and directed-graph PageRank simulator.
