---
title: "hyper content negotiation lab"
seotitle: "Hyper Content Negotiation Lab"
description: "Edge Worker serving /docs/:slug and an SSRF-guarded HTMLRewriter /negotiate proxy across text/html, text/markdown, application/ld+json, and application/json with strict 406 handling, real remote Gzip, and /api/cache-probe Vary collapse testing."
date: 2026-12-01T09:11:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "Returning full styled HTML pages to automated readers wastes tokens on navigation chrome and forces brittle scraping instead of structured data. This lab tests real HTTP `Accept` content negotiation (`Vary: Accept`) returning HTML, Markdown, JSON-LD, or JSON cleanly from one canonical URL."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
hypothesis:
  claim: "Standard RFC 9110 `Accept` negotiation (`Vary: Accept`) on a single canonical URL shrinks automated retrieval payloads significantly without breaking human HTML browsing or duplicating URL trees."
  confirm_signal: "`text/markdown` and JSON-LD representations measure lower wire bytes (including real remote Gzip measurements) and estimated tokens than full `text/html` without inflated prose duplication, while preserving `Vary: Accept`, strict `406 Not Acceptable` rejection on unsupported types, and alternate `Link` discovery headers."
  falsify_signal: "Fine-grained custom modality headers (such as `Accept-Prompt`) tested via `/api/cache-probe` fragment CDN caches (`Vary` cache collapse) or reveal too much fingerprinting surface."
open_questions:
  - "Where should negotiation draw the line between coarse standard media types (`text/markdown`, `application/ld+json`) and parameter-heavy headers?"
  - "How well do SSRF-guarded negotiation proxies interact with sites that return different content to bots than browsers?"
iterations:
  - date: "2026-12-01"
    summary: "Shipped `/docs/*` canonical endpoint, SSRF-hardened `/negotiate` HTTPS inspector, byte/token savings breakdown, and code blueprint."
  - date: "2026-12-01"
    summary: "Reordered workbench around hypothesis/confirm/falsify signals with live `Accept-Prompt` cache-collapse testing, CSP-safe syntax highlighting across all wire/code views, 700px responsive layout fixes, and `no-cache` static asset headers."
  - date: "2026-12-02"
    summary: "Removed inflated triple prose counting for honest byte/token ratios, upgraded HTML extraction to `HTMLRewriter` with `&mldr;` entity handling, added live `/api/cache-probe` Vary collapse endpoint, added real remote Gzip byte reporting, enforced strict HTTP `406` on unsupported `Accept` headers, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "attribution & metering protocol lab"
    href: "/labs/web-protocols/attribution-metering-lab/"
    note: "Pairs compact content negotiation with signed referral/usage receipts."
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Signs negotiated content payloads with RFC 9421 HTTP Message Signatures."
  - title: "web bot auth & aipref gate"
    href: "/labs/web-protocols/web-bot-auth-aipref-gate/"
    note: "Pairs origin content negotiation with request-side RFC 9421 bot authentication and `Content-Usage` policies."
live_url: "https://hyper-content-negotiation-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/hyper-content-negotiation-lab"
embed_height: 760
primitives:
  - "HTTP Accept Header"
  - "Vary: Accept"
  - "HTTP 406 Not Acceptable"
  - "HTMLRewriter"
  - "Link Headers"
  - "text/markdown"
  - "application/ld+json"
graduated_post: ""
---

## What this lab tests

Serving monolithic rendered HTML to both visual browsers and automated retrieval pipelines bloats token budgets and mixes chrome with primary content. Does standard [RFC 9110 `Accept` content negotiation](https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1) solve this from one canonical URL?

[Hyper Content Negotiation Lab](https://hyper-content-negotiation-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/hyper-content-negotiation-lab)) serves canonical [`/docs/hyper-content-negotiation`](https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/hyper-content-negotiation) resources plus an SSRF-hardened `HTMLRewriter` `/negotiate?url=https://...` proxy (with `&mldr;` entity decoding, real remote Gzip measurements, strict `406 Not Acceptable` negotiation, and honest non-duplicated prose counting), returning `text/html`, compact `text/markdown`, `application/ld+json` ([Schema.org](https://schema.org/Article)), or `application/json` while exercising `/api/cache-probe` to measure `Vary` cache collapse.
