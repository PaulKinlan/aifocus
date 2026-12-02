---
title: "attribution & metering protocol lab"
seotitle: "Attribution & Metering Protocol Lab"
description: "Issues signed HMAC-SHA256 quote receipts and Text Fragment links over verbatim aifoc.us passages, settles real sendBeacon clicks in SQLite vs. dark-traffic copy-paste loss, and models publisher economics."
date: 2026-12-01T09:22:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "When AI answer engines summarize publisher articles without sending verifiable referrals back, publishers pay crawl bandwidth costs with no feedback loop—pushing open sites toward blanket bot blocks or hard paywalls. Even when a link is shown, copy-paste tools routinely strip referral parameters into silent dark traffic."
enables: "Honest crawler attribution vs. dark-traffic measurement: publishers can mint single-use signed quote receipts paired with `#:~:text=` deep links, count real reader click-throughs via `navigator.sendBeacon()`, reject forged or replayed receipts, and test when open metered access outperforms paywalls."
how_it_works:
  - "Click **Issue Quoted Span** (`GET /api/quote/:docId`) to mint a signed `X-Attribution-Receipt` token and verbatim `#:~:text=` link over an `aifoc.us` paragraph while logging a read in SQLite."
  - "Click **Attributed Click (200)** to load `/articles/:docId?receipt=...#:~:text=...` in Pane 2, highlight the quoted text, and fire `navigator.sendBeacon()` to settle one verified click."
  - "Click **Stripped Copy (Dark)**, **Tamper (401)**, and **Replay (409)** to compare silent `unattributed_visits` dark traffic against cryptographic rejection and replay deduplication."
  - "Adjust the **3-Model Publisher Sustainability** sliders (or toggle **High Strip Loss** vs. **Healthy Metering**) to see how strip-on-copy rates shift the break-even curve against hard paywalls."
inspiration_posts:
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
hypothesis:
  claim: "Pairing signed `X-Attribution-Receipt` tokens with verbatim `#:~:text=` deep links and destination-page `navigator.sendBeacon()` settlement produces auditable read-to-click ratios without forcing binary crawler bans or hard paywalls."
  confirm_signal: "Clicking an attributed citation card navigates `/articles/:docId?receipt=...#:~:text=...`, highlights the quoted passage, and settles a single verified click in SQLite (`200`) while rejecting tampered tokens (`401`) and duplicate replays (`409`)."
  falsify_signal: "Sanitized copy-paste flows and Markdown link rewriters strip `?receipt=` and `#:~:text=`, landing readers on bare `/articles/:docId` as silent `unattributed_visits` dark traffic that erodes metered sustainability unless browsers preserve provenance natively."
glossary:
  - term: "navigator.sendBeacon()"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon"
    summary: "A browser API that transmits a small background POST payload to the origin server without blocking navigation or page rendering."
  - term: "URL Text Fragments (#:~:text=)"
    href: "https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments"
    summary: "A standard URL fragment that scrolls directly to and highlights the exact quoted sentence on the publisher's page."
  - term: "HMAC-SHA256 Receipts"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign"
    summary: "A keyed cryptographic hash binding a quote's `docId`, `spanHash`, `sessionId`, and unique `jti` so origins can detect tampering and replays."
  - term: "Cloudflare Durable Object (SQLite)"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "A single-writer stateful edge store that keeps HMAC secrets isolated and records reads, clicks, replays, and dark-traffic visits atomically."
  - term: "Dark Traffic & Strip-on-Copy"
    href: "https://aifoc.us/a-link-is-all-you-need/"
    summary: "Visits that reach a publisher without referral tokens after clipboard sanitizers or Markdown formatters remove query parameters and fragments."
open_questions:
  - "What lightweight token/receipt propagation mechanism survives copy-paste or markdown link serialization cleanly?"
  - "At what referral conversion rate (tested with the exposed economics sliders) do open publishers break even compared to blocking automated crawlers outright?"
iterations:
  - date: "2026-12-01"
    summary: "Built signed `/api/quote/:docId`, Durable Object SQLite `AttributionLedger`, `#:~:text=` link emitter, and 3-model economics simulator."
  - date: "2026-12-01"
    summary: "Reordered workbench ahead of setup docs, added a Durable Object-logged strip-on-copy falsification test and accurate route snippets, added CSP-safe DOM syntax highlighting across wire/ledger views, hardened 700px layout, and routed static assets with `no-cache` headers."
  - date: "2026-12-02"
    summary: "Upgraded to a live two-pane citation-to-article `sendBeacon` flow vs. dark-traffic copy falsification, exposed interactive publisher economics sliders, seeded verbatim `aifoc.us` article spans, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Proves quote integrity with publisher public keys via RFC 9421."
  - title: "hyper content negotiation lab"
    href: "/labs/web-protocols/hyper-content-negotiation-lab/"
    note: "Tests compact `text/markdown` representations alongside metered access."
  - title: "x402 micropayment rail"
    href: "/labs/agent-bridges-and-discovery/x402-micropayment-rail/"
    note: "Tests HTTP 402 exact and streaming metered settlement as an alternative publisher revenue rail."
live_url: "https://attribution-metering-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/attribution-metering-lab"
embed_height: 760
primitives:
  - "Text Fragments (#:~:text=)"
  - "navigator.sendBeacon"
  - "HMAC-SHA256 Receipts"
  - "Durable Object SQLite"
  - "Economics Simulator"
graduated_post: ""
---

## Under the hood

[Attribution & Metering Protocol Lab](https://attribution-metering-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/attribution-metering-lab)) runs a Cloudflare Worker backed by a per-session SQLite Durable Object (`AttributionLedger` in `src/ledger-core.ts`) that keeps HMAC-SHA256 signing secrets inside SQLite and exposes only compact `v1.<payloadB64>.<hmacB64>` tokens.

Calling `GET /api/quote/:docId` emits signed `X-Attribution-Receipt` headers and verbatim [`#:~:text=` Text Fragment](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments) links over curated `aifoc.us` spans. When Pane 2 navigates to `/articles/:docId`, `public/article-receiver.js` checks for `?receipt=`, highlights the cited span, and dispatches [`navigator.sendBeacon()`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon) to `/api/click-receipt` (`200` on first valid redemption, `409` on replay, `401` on tamper)—or logs silent dark traffic to `/api/unattributed-visit` when copy-paste stripping removes the receipt. Exposed economics sliders (`public/lib/economics.js`) let readers compare open crawling, hard paywalls, and metered referrals directly.
