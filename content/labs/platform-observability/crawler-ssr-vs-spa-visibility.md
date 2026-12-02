---
title: "crawler ssr vs. spa visibility"
seotitle: "Crawler SSR vs. SPA Visibility"
description: "SSRF-hardened streaming HTMLRewriter auditor comparing raw non-JS crawler extraction against browser-rendered text across SSR, Hydration-Heavy, Empty SPA, and Streaming-Falsify fixtures."
date: 2026-12-02T09:05:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "8. Crawler Visibility, Model Cutoffs & Quality Evals"
why: "Non-rendering HTTP crawlers (`ClaudeBot`, `GPTBot`, `CCBot`) read raw wire HTML without executing client-side JavaScript bundles, leaving empty SPA shells invisible in training corpora and live retrieval pipelines. Testing streaming `HTMLRewriter` extraction across curated SSR, hydration-heavy, empty-SPA, and streaming-deferred fixtures—plus any public HTTPS URL—makes crawler blindness measurable before a site ships."
inspiration_posts:
  - title: "does a url in a prompt steer an llm"
    href: "/influencing-model-output-with-urls/"
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
  - title: "please mind the model gap"
    href: "/please-mind-the-model-gap/"
hypothesis:
  claim: "Fetching raw HTML with a non-JS HTTP client and parsing it via streaming `HTMLRewriter` for empty application mounts (`#root`, `#app`, `#__next`, `<app-root>`) plus visible prose word count predicts non-rendering training-crawler blindness."
  confirm_signal: "Comparing `/fixtures/ssr` against `/fixtures/empty-spa` records `0` visible wire words inside `<div id=\"root\"></div>` while the rendered browser iframe displays ~185 words after `/fixtures/empty-spa.js` runs—mirroring empirical findings in [URLs in Models](/influencing-model-output-with-urls/) (`6%` bare-URL recall on 31 client-rendered pages vs. `55%` on 60 server-rendered sources; `0.45%` empty-mount floor across `1.04M` Common Crawl pages, rising to `2.5%–2.8%` among top-10k domains)."
  falsify_signal: "`/fixtures/streaming-falsify` pairs an empty `#root` mount with deferred server-rendered prose inside `<template hidden>` and serialized React Flight / `__NEXT_DATA__` payloads—causing naive empty-mount regexes to report false-positive SPA shells and naive tag-strippers to count JSON keys as visible prose."
open_questions:
  - "How accurately can streaming HTML parsers separate real server-rendered streaming `<template>` chunks from hidden metadata or unused hydration JSON?"
  - "When a site cannot rewrite its SPA shell immediately, does `Accept: text/markdown` content negotiation close the crawler visibility gap without duplicating URLs?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed SSRF-hardened Cloudflare Worker (`POST /api/audit-url`, `/api/audit-fixture`, `/api/analyze-html`) running streaming `HTMLRewriter` across four fixtures (`SSR Content-Rich`, `Hydration-Heavy RSC/JSON`, `Empty Client SPA Shell`, `Streaming/Deferred Ambiguous`) with live side-by-side raw crawler vs. browser iframe previews."
related_labs:
  - title: "hyper content negotiation lab"
    href: "/labs/web-protocols/hyper-content-negotiation-lab/"
    note: "Tests RFC 9110 `Accept: text/markdown` delivery as a compact server-rendered representation."
  - title: "model-gap live conformance probe"
    href: "/labs/platform-observability/model-gap-live-harness/"
    note: "Shows how crawler invisibility and stale training snapshots compound into outdated model code."
  - title: "evidence distiller & eval harness"
    href: "/labs/platform-observability/evidence-distiller-eval-harness/"
    note: "Distills rendered browser DOM and runtime fault state under 4 KB for automated eval scoring."
live_url: "https://crawler-ssr-vs-spa-visibility.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/crawler-ssr-vs-spa-visibility"
embed_height: 760
primitives:
  - "Cloudflare HTMLRewriter"
  - "Non-JS HTTP Crawler Audit"
  - "SSRF-Hardened Fetcher"
  - "DOM vs. Wire Word Diff"
graduated_post: ""
---

## What this lab tests

[Crawler SSR vs. SPA Visibility](https://crawler-ssr-vs-spa-visibility.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/crawler-ssr-vs-spa-visibility)) audits what non-rendering HTTP crawlers extract from raw HTML compared with what an interactive browser renders after JavaScript executes.

It ships four curated fixtures—`/fixtures/ssr` (`SSR Content-Rich`), `/fixtures/hydration-heavy` (`Hydration-Heavy RSC/JSON`), `/fixtures/empty-spa` (`Empty Client SPA Shell`), and `/fixtures/streaming-falsify` (`Streaming/Deferred Ambiguous` combining an empty `#root`, `<template hidden>` prose, and React Flight JSON)—alongside a pasted-HTML analyzer (`POST /api/analyze-html`) and an SSRF-hardened HTTPS URL auditor (`POST /api/audit-url` blocking private/loopback/metadata IPs, IPv6 literals, non-HTTPS schemes, and unsafe redirects).
