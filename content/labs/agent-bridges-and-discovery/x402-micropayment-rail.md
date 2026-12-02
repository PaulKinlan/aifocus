---
title: "x402 micropayment rail"
seotitle: "x402 Micropayment Rail"
description: "Cloudflare Worker + SQLite Durable Object (PaymentLedger) implementing x402 v2 HTTP 402 flows (PAYMENT-REQUIRED -> WebCrypto ECDSA P-256 PAYMENT-SIGNATURE -> PAYMENT-RESPONSE) for single-shot exact charges and streaming metered upto SSE settlement."
date: 2026-12-02T09:13:00Z
weight: 60
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Subscription walls and API-key signup flows break automated single-request retrieval, while billing per chunk on streaming responses runs straight into HTTP header ordering: response headers flush before final chunk counts are known. Testing the x402 v2 HTTP `402 Payment Required` flow end to end with real WebCrypto ECDSA P-256 signatures and an atomic SQLite Durable Object ledger exposes both idempotent single-shot (`exact`) billing and streaming metered (`upto`) settlement constraints."
inspiration_posts:
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "the token salary"
    href: "/the-token-salary/"
  - title: "what token slinging taught me about ai costs"
    href: "/token-slinging/"
hypothesis:
  claim: "HTTP `402` challenge headers (`PAYMENT-REQUIRED`) paired with WebCrypto ECDSA P-256 client authorizations (`PAYMENT-SIGNATURE`) and a single-writer Durable Object SQLite ledger (`PaymentLedger`) support both idempotent single-shot `exact` charges and partial streaming metered `upto` SSE settlement."
  confirm_signal: "`GET /api/paid/article` settles `$0.001` (`1,000` atomic micro-units) idempotently across retries with matching `(Idempotency-Key, wallet, resource, scheme)`; `GET /api/paid/stream?chunks=N&abortAfter=M` bills strictly for delivered chunks (`500` micro-units each up to `$0.010`) and emits a verifiable terminal SSE `settlement` frame persisted at `GET /api/receipt/:nonce`; and nonce reuse with mismatched parameters fails closed with `409 NONCE_ALREADY_SETTLED`."
  falsify_signal: "Under streaming `upto` SSE, HTTP response headers flush before chunk 1 while final usage is still unknown (requiring terminal SSE settlement frames or HTTP trailers), and an uncached external facilitator RPC check (80 ms simulated) dominates fast edge origin latency compared with a warm single-DO SQLite lookup."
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

## What this lab tests

[x402 Micropayment Rail](https://x402-micropayment-rail.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/x402-micropayment-rail)) implements the [x402 v2](https://www.x402.org/) HTTP `402 Payment Required` handshake (`PAYMENT-REQUIRED` -> WebCrypto ECDSA P-256 `PAYMENT-SIGNATURE` -> `PAYMENT-RESPONSE`) against a single-writer SQLite Durable Object (`PaymentLedger`):

- **`exact` Single-Shot Settlement (`GET /api/paid/article`)** — Charges `1,000` atomic micro-units (`$0.001`), replays idempotently on network retries with matching `(Idempotency-Key, wallet, resource, scheme)`, and fails closed with `409 NONCE_ALREADY_SETTLED` on conflicting nonce reuse.
- **`upto` Streaming Metered SSE (`GET /api/paid/stream?chunks=N&abortAfter=M`)** — Authorizes up to a `$0.010` ceiling, charges `500` micro-units per delivered chunk (billing only delivered chunks on mid-stream abort), emits a terminal SSE `settlement` frame once final usage is known, and stores durable receipts at `GET /api/receipt/:nonce`.
- **Facilitator & Latency Comparison** — Exposes `/facilitator/supported`, `/facilitator/verify`, and `/facilitator/settle` alongside a live comparison between warm Durable Object verification and an 80 ms external RPC facilitator round-trip.
