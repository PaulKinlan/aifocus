---
title: "attribution & metering protocol lab"
seotitle: "Attribution & Metering Protocol Lab"
description: "Two-pane citation-to-article workbench issuing signed X-Attribution-Receipt headers over verbatim aifoc.us spans, recording sendBeacon referrals vs. dark-traffic copy falsification in a SQLite Durable Object, and exposing publisher economics sliders."
date: 2026-12-01T09:22:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "When answer engines ingest and summarize publisher articles without sending verifiable referrals or attribution signals back, publishers are left paying crawl bandwidth costs with no feedback loop, driving them toward hard paywalls and crawler blocks. This lab prototypes lightweight cryptographic quote receipts (`X-Attribution-Receipt` + `#:~:text=` links) across verbatim `aifoc.us` spans and tests whether metered referral attribution survives real copy-paste flows."
inspiration_posts:
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
hypothesis:
  claim: "Issuing signed `X-Attribution-Receipt` headers paired with `#:~:text=` deep links creates verifiable referral and audit signals that support metered discovery without forcing sites into binary crawler bans or hard paywalls."
  confirm_signal: "`/api/quote/:docId` issues verifiable HMAC receipts over verbatim `aifoc.us` spans that settle cleanly inside the Durable Object `AttributionLedger` via real two-pane citation-to-article `navigator.sendBeacon()` clicks, separating verified referrals from unsigned replays."
  falsify_signal: "Strip-on-copy URL transformations and dark-traffic copy-paste flows discard `#:~:text=` parameters and receipt tokens, showing zero attributable click signal on the origin ledger unless browsers preserve provenance natively."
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

## What this lab tests

[Attribution & Metering Protocol Lab](https://attribution-metering-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/attribution-metering-lab)) issues cryptographically signed `X-Attribution-Receipt` headers and [`#:~:text=` Text Fragment](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments) links over verbatim `aifoc.us` spans from `/api/quote/:docId`. A live two-pane citation-to-article flow fires `navigator.sendBeacon()` clicks into the Durable Object SQLite ledger (`AttributionLedger`) side by side against dark-traffic copy falsification, paired with exposed sliders for modeling publisher monetization curves.
