---
title: "x402 micropayment rail"
seotitle: "x402 Micropayment Rail"
description: "Test pay-per-request HTTP 402 flows (x402 v2) with browser ECDSA P-256 signatures, Idempotency-Key retries, streaming SSE chunk metering, and an atomic SQLite Durable Object ledger."
date: 2026-12-02T09:13:00Z
weight: 60
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Monthly subscriptions and manual API-key signups break one-off automated requests, while charging per chunk on streaming responses runs straight into HTTP header ordering because response headers flush before the final chunk count is established. Implementing the [x402 v2](https://www.x402.org/) [HTTP 402 Payment Required](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.3) flow with real [WebCrypto ECDSA P-256](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign) signatures and a single-writer [Cloudflare Durable Object](https://developers.cloudflare.com/durable-objects/) SQLite ledger tests both fixed-price single-shot billing and partial streaming settlement."
enables: "Pay-per-request HTTP `402` access for articles (`$0.001`) and metered [Server-Sent Events (SSE)](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events) streams (`$0.0005`/chunk) without subscriptions or long-lived bearer keys, with single-debit [`Idempotency-Key`](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) retries and exact partial charges when a stream stops early."
how_it_works:
  - "Click **Run 1-Click exact Flow ($0.001)** to trigger an unpaid `402` challenge on `/api/paid/article`, sign a `PAYMENT-SIGNATURE` header with your browser P-256 key, and receive `200 OK` plus a `PAYMENT-RESPONSE` receipt."
  - "In **Pay-Per-Chunk SSE Stream (`upto` Scheme)**, toggle **Abort Mid-Stream** (or click **Abort Active Stream Now** mid-flight) to verify that authorizing a `$0.010` ceiling and stopping after 3 chunks debits strictly `$0.0015` and releases `$0.0085`."
  - "Run the **4 Failure & Latency Tests** to verify single-debit idempotent retries, `409 NONCE_ALREADY_SETTLED` double-spend blocks, low-balance `402` rejections, and warm Durable Object vs. 80 ms external RPC verification latency."
  - "Switch tabs in **Decoded x402 Headers & Wire Trace** and watch the **SQLite Settlement Ledger** update live with every committed nonce."
inspiration_posts:
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "the token salary"
    href: "/the-token-salary/"
  - title: "what token slinging taught me about ai costs"
    href: "/token-slinging/"
hypothesis:
  claim: "Pairing HTTP `402` price challenges (`PAYMENT-REQUIRED`) with WebCrypto ECDSA P-256 client authorizations (`PAYMENT-SIGNATURE`) and an atomic SQLite Durable Object ledger (`PaymentLedger`) handles both idempotent single-shot `exact` charges and partial streaming metered `upto` SSE settlement cleanly."
  confirm_signal: "`GET /api/paid/article` settles `$0.001` (`1,000` atomic micro-units) once across network retries with matching `(Idempotency-Key, wallet, resource, scheme)`; `GET /api/paid/stream` bills strictly for delivered chunks (`500` micro-units each up to `$0.010`), emits a closing SSE `settlement` frame, and persists receipts at `GET /api/receipt/:nonce`; conflicting nonce reuse fails closed with `409 NONCE_ALREADY_SETTLED`."
  falsify_signal: "Under streaming `upto` SSE, HTTP headers flush before chunk 1 while total delivered units are still undetermined—requiring terminal SSE settlement events rather than response headers—and an uncached 80 ms external facilitator RPC round-trip dominates fast edge latency compared with a warm Durable Object SQLite check."
glossary:
  - term: "x402 v2 Protocol"
    href: "https://www.x402.org/"
    summary: "An open HTTP micropayment protocol that passes machine-readable payment challenges, signed authorizations, and receipts in HTTP headers."
  - term: "HTTP 402 Payment Required (RFC 9110 §15.5.3)"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-15.5.3"
    summary: "The standard HTTP status code reserved for resources that require payment before returning a response."
  - term: "ECDSA P-256 (Web Crypto API)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign"
    summary: "A browser-native elliptic-curve signature algorithm used to bind each payment approval to a route, amount or ceiling, expiry, and unique nonce."
  - term: "Server-Sent Events (SSE)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events"
    summary: "An HTTP streaming format (`text/event-stream`) used here to deliver metered response chunks followed by a closing `settlement` receipt frame."
  - term: "Idempotency-Key Header"
    href: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/"
    summary: "A client-supplied header letting servers return a cached settlement receipt on retried requests instead of debiting twice."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Single-writer edge compute objects with embedded SQLite transactions that enforce nonce uniqueness and atomic balance debits."
open_questions:
  - "Can HTTP/2 & HTTP/3 response trailers carry standard `PAYMENT-RESPONSE` receipts reliably through browser `fetch()` and reverse proxies?"
  - "How should automated clients bound cumulative spend across dozens of `402` micro-charges without popping a confirmation prompt on every `$0.001` fetch?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + SQLite Durable Object (`PaymentLedger`) implementing x402 v2 `PAYMENT-REQUIRED` / ECDSA P-256 `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE` across `exact` (`GET /api/paid/article`), streaming metered `upto` SSE (`GET /api/paid/stream`), `/facilitator/supported`, `/facilitator/verify`, `/facilitator/settle`, `409 NONCE_ALREADY_SETTLED` replay checks, and warm DO vs. 80 ms external RPC latency comparisons."
related_labs:
  - title: "attribution & metering protocol lab"
    href: "/labs/web-protocols/attribution-metering-lab/"
    note: "Compares HTTP 402 per-request settlement against signed referral attribution receipts."
  - title: "passkey attenuated capabilities"
    href: "/labs/delegated-authority/passkey-agent-caps/"
    note: "Enforces hardware-backed dollar spend caps inside a Durable Object ledger."
  - title: "web bot auth & aipref gate"
    href: "/labs/web-protocols/web-bot-auth-aipref-gate/"
    note: "Combines crawler authentication with RSL 1.0 licensing and `Content-Usage` preference headers."
live_url: "https://x402-micropayment-rail.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/x402-micropayment-rail"
embed_height: 780
primitives:
  - "HTTP 402 Payment Required (x402 v2)"
  - "WebCrypto ECDSA P-256 (PAYMENT-SIGNATURE)"
  - "Streaming SSE Metered Settlement (upto)"
  - "Idempotency-Key & Nonce Replay Ledger"
  - "Durable Object SQLite (PaymentLedger)"
graduated_post: ""
---

## Under the hood

[x402 Micropayment Rail](https://x402-micropayment-rail.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/x402-micropayment-rail)) runs a Cloudflare Worker (`src/router.ts`) backed by a single-writer SQLite Durable Object (`PaymentLedger` in `src/ledger-core.ts`) with shared browser/server header encoding and P-256 signing in `public/lib/x402-protocol.js`:

- **`exact` fixed-price settlement (`GET /api/paid/article`):** Returns HTTP `402` with a Base64-encoded JSON `PAYMENT-REQUIRED` header (`1,000` atomic micro-units / `$0.001`), verifies the client's WebCrypto ECDSA P-256 `PAYMENT-SIGNATURE`, commits the debit inside `transactionSync()` keyed by `nonce PRIMARY KEY`, and returns cached `200 PAYMENT-RESPONSE` receipts on matching `Idempotency-Key` retries while rejecting conflicting nonce reuse with `409 NONCE_ALREADY_SETTLED`.
- **`upto` streaming metered SSE (`GET /api/paid/stream`):** Verifies the signed spend ceiling before flushing SSE headers, streams chunks at `500` micro-units (`$0.0005`) each, settles strictly delivered units on normal completion, ceiling cap, or mid-stream abort, emits a terminal `event: settlement` frame, and persists the receipt at `GET /api/receipt/:nonce`.
- **Direct facilitator endpoints & latency probe:** Exposes `/facilitator/supported`, `/facilitator/verify` (with optional `simulateRpcMs` delay), and `/facilitator/settle` to measure warm local Durable Object settlement against an 80 ms external RPC round-trip.
