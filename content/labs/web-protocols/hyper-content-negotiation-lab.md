---
title: "hyper content negotiation lab"
seotitle: "Hyper Content Negotiation Lab"
description: "Serves HTML, compact Markdown, Schema.org JSON-LD, and JSON from one canonical URL via HTTP Accept negotiation, with live HTMLRewriter extraction, strict 406 handling, and Vary cache-collapse probes."
date: 2026-12-01T09:11:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "Returning full styled HTML pages to AI agents and automated tools wastes context tokens on navigation menus and styles, and forces brittle scraping that drops code blocks and tables. Splitting formats onto separate `/api/*.md` URLs fragments canonical links and caches."
enables: "Cheap, structured Markdown and JSON-LD responses served directly from the same canonical article URL that humans visit—using streaming `HTMLRewriter` extraction and coarse `Vary: Accept` caching without breaking browsers."
how_it_works:
  - "Compare all four formats (`text/html`, `text/markdown`, `application/ld+json`, `application/json`) on `/docs/hyper-content-negotiation` to measure honest UTF-8 bytes, gzip bytes, and token savings."
  - "Fetch a live remote page (such as `https://aifoc.us/hyper-content-negotiation/`) through `/negotiate` and inspect the `HTMLRewriter` fidelity audit confirming code blocks, lists, and tables survive conversion."
  - "Send custom `Accept` headers and toggle **Strict RFC 9110 mode** (`?strict=1`) with `video/mp4` to observe `406 Not Acceptable` alongside alternate `Link` headers."
  - "Run `/api/cache-probe` to compare 10 cache lookups under `Vary: Accept` (4 bounded keys) against free-form `Accept-Prompt` headers that collapse CDN cache hit rates to 0%."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
hypothesis:
  claim: "Standard RFC 9110 `Accept` negotiation (`Vary: Accept`, `Content-Location`) on a single canonical URL cuts transfer bytes and tokens for automated readers without breaking human browsing or duplicating URL trees."
  confirm_signal: "`text/markdown` and `application/ld+json` measure lower UTF-8 bytes, real gzip bytes, and estimated tokens than non-duplicated HTML while retaining code blocks, lists, and tables, with `Vary: Accept` holding shared caches to 4 keys and strict mode returning `406 Not Acceptable` on unmatched types."
  falsify_signal: "Two failure modes bound the approach: lossy HTML extraction that strips `<pre>`, `<table>`, or list structure, and high-cardinality custom headers like `Accept-Prompt` that collapse CDN cache hit rates to 0% when added to `Vary`."
glossary:
  - term: "RFC 9110 Accept Header"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1"
    summary: "The standard HTTP request header listing preferred media types (such as `text/markdown` or `text/html`) ranked by `q` quality weights."
  - term: "Vary Header"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary"
    summary: "A response header telling shared CDN caches which request headers change the response—keeping it coarse (`Vary: Accept`) protects cache hit rates."
  - term: "Cloudflare HTMLRewriter"
    href: "https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/"
    summary: "A streaming HTML parser in Cloudflare Workers that extracts headings, code blocks, lists, and tables without fragile regex scraping."
  - term: "HTTP 406 Not Acceptable"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-15.5.7"
    summary: "The HTTP status code returned in strict negotiation mode when none of the client's requested `Accept` media ranges can be served."
  - term: "Content-Location & Link Alternates"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-8.7"
    summary: "HTTP response headers identifying the exact format returned and listing every alternate representation available for the same URL."
  - term: "Schema.org Article (JSON-LD)"
    href: "https://schema.org/Article"
    summary: "A linked-data JSON format exposing an article's title, author, sections, and references as typed machine-readable fields."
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

## Under the hood

[Hyper Content Negotiation Lab](https://hyper-content-negotiation-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/hyper-content-negotiation-lab)) runs an edge negotiator (`src/negotiate.ts` and `src/worker.ts`) serving both canonical [`/docs/hyper-content-negotiation`](https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/hyper-content-negotiation) resources and an SSRF-guarded `/negotiate?url=https://...` proxy.

The proxy uses Cloudflare's streaming [`HTMLRewriter`](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/) with named entity decoding (including `&mldr;`) to preserve `<pre>` code blocks, lists, and `<table>` data while reporting an honest extraction-fidelity audit and real origin gzip bytes. Each representation serializes article prose once (no triple prose duplication between HTML, `<head>` JSON-LD, and `articleBody`), emits `Vary: Accept`, `Content-Location`, and alternate `Link` headers, supports strict `406 Not Acceptable` mode (`?strict=1`), and exposes `/api/cache-probe` to demonstrate cache HIT/MISS collapse under free-form `Accept-Prompt` headers.
