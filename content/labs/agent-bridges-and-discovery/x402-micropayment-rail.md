---
title: "x402 micropayment rail"
seotitle: "The Signal Daily — x402 HTTP 402 Pay-Per-Article & Metered Briefing"
description: "Read The Signal Daily via live HTTP 402 Payment Required (x402 v2) flows: unlock a paywalled article for $0.001, stream a metered SSE briefing at $0.0005/section with early-stop partial settlement, and inspect WebCrypto ECDSA P-256 headers and SQLite Durable Object receipts."
date: 2026-12-02T09:13:00Z
weight: 60
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Single-visit readers and automated agents run straight into monthly subscription walls and manual API-key signups, while billing per section on live streaming responses collides with HTTP header ordering because response headers flush before the final delivered count is settled. Framing [x402 v2](https://www.x402.org/) [HTTP 402 Payment Required](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.3) as **The Signal Daily**—backed by live browser [WebCrypto ECDSA P-256](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign) signatures and a single-writer [Cloudflare Durable Object](https://developers.cloudflare.com/durable-objects/) SQLite ledger—tests what login-free pay-per-article unlocks and stop-early metered streams look like end to end."
enables: "Pay-per-article HTTP `402` unlocks (`$0.001`) and live metered [Server-Sent Events (SSE)](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events) market briefings (`$0.0005`/section) with zero logins, subscriptions, or exposed API keys, protected by single-debit [`Idempotency-Key`](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) reloads and exact partial settlement when a reader stops early."
how_it_works:
  - "Check **The Signal Daily** masthead and **Ephemeral WebCrypto P-256 Wallet** bar (`$0.050` starting balance) — your signing key stays in browser memory while balances and spent nonces live in the server's `PaymentLedger` SQLite Durable Object."
  - "On **Why Cities Are Turning Rail Yards Into Data Micro-Grids**, click **Pay $0.001 to Read Full Article — No Account Needed** to execute the live HTTP `402` challenge -> P-256 `PAYMENT-SIGNATURE` -> `200 OK` unlock, smoothly unblur the full report, and verify `$0` extra debit on idempotent reload."
  - "In **Global Infrastructure & Markets Live Briefing**, start the metered SSE stream (`$0.0005`/section) and click **Stop Reading Early & Settle Only What Arrived** mid-flight to verify that only delivered sections are charged and the unspent ceiling is released."
  - "Open the collapsible **Inspect HTTP 402 Wire Headers, Replay Attack (409) & SQLite PaymentLedger** drawer to run `409 NONCE_ALREADY_SETTLED` double-spend tests, compare warm Durable Object vs. 80 ms external RPC facilitator latency, and read raw signed HTTP header traces."
inspiration_posts:
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "the token salary"
    href: "/the-token-salary/"
  - title: "what token slinging taught me about ai costs"
    href: "/token-slinging/"
hypothesis:
  claim: "Pairing HTTP `402` price challenges (`PAYMENT-REQUIRED`) with WebCrypto ECDSA P-256 client authorizations (`PAYMENT-SIGNATURE`) and an atomic SQLite Durable Object ledger (`PaymentLedger`) handles both idempotent single-shot `exact` article unlocks and partial streaming metered `upto` SSE settlement cleanly."
  confirm_signal: "`GET /api/paid/article` settles `$0.001` (`1,000` atomic micro-units) once across network retries with matching `(Idempotency-Key, wallet, resource, scheme)`; `GET /api/paid/stream` bills strictly for delivered briefing sections (`500` micro-units each up to `$0.010`), emits a closing SSE `settlement` frame, and persists receipts at `GET /api/receipt/:nonce`; conflicting nonce reuse fails closed with `409 NONCE_ALREADY_SETTLED`."
  falsify_signal: "Under streaming `upto` SSE, HTTP headers flush before section 1 while total delivered units are still undetermined—requiring terminal SSE settlement events or `/api/receipt/:nonce` lookups rather than response headers—and an uncached 80 ms external facilitator RPC round-trip dominates fast edge latency compared with a warm Durable Object SQLite check."
glossary:
  - term: "x402 v2 Protocol"
    href: "https://www.x402.org/"
    summary: "An open HTTP micropayment protocol that passes machine-readable payment challenges (`PAYMENT-REQUIRED`), signed authorizations (`PAYMENT-SIGNATURE`), and receipts (`PAYMENT-RESPONSE`) in HTTP headers."
  - term: "HTTP 402 Payment Required (RFC 9110 §15.5.3)"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-15.5.3"
    summary: "The standard HTTP status code reserved for resources that require payment before returning a response."
  - term: "ECDSA P-256 (Web Crypto API)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign"
    summary: "A browser-native elliptic-curve signature algorithm used by the ephemeral wallet to bind each payment approval to a route, amount or ceiling, expiry, and unique nonce."
  - term: "Server-Sent Events (SSE)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events"
    summary: "An HTTP streaming format (`text/event-stream`) used to deliver metered briefing sections followed by a closing `settlement` receipt frame."
  - term: "Idempotency-Key Header"
    href: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/"
    summary: "A client-supplied header letting servers return a cached settlement receipt on retried requests or reloads instead of debiting twice."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Single-writer edge compute objects with embedded SQLite transactions (`transactionSync`) that enforce nonce uniqueness and atomic balance debits."
open_questions:
  - "Can HTTP/2 & HTTP/3 response trailers carry standard `PAYMENT-RESPONSE` receipts reliably through browser `fetch()` and reverse proxies?"
  - "How should browsers and automated clients bound cumulative spend across dozens of `402` micro-charges without popping a confirmation prompt on every `$0.001` fetch?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + SQLite Durable Object (`PaymentLedger`) implementing x402 v2 `PAYMENT-REQUIRED` / ECDSA P-256 `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE` across `exact` (`GET /api/paid/article`), streaming metered `upto` SSE (`GET /api/paid/stream`), `/facilitator/supported`, `/facilitator/verify`, `/facilitator/settle`, `409 NONCE_ALREADY_SETTLED` replay checks, and warm DO vs. 80 ms external RPC latency comparisons."
  - date: "2026-12-02"
    summary: "Rebuilt the front end as **The Signal Daily**, a realistic pay-per-article newspaper and live metered SSE intelligence briefing with an ephemeral WebCrypto P-256 wallet bar, blurred `$0.001` single-article paywall unlock with idempotent reload verification, stop-early partial SSE settlement, and a collapsible wire-header, `409` replay-attack, and SQLite ledger inspector drawer."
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

[The Signal Daily — x402 Micropayment Rail](https://x402-micropayment-rail.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/x402-micropayment-rail)) runs a Cloudflare Worker (`src/router.ts`) backed by a single-writer SQLite Durable Object (`PaymentLedger` in `src/ledger-core.ts`) with shared browser/server header encoding and P-256 signing in `public/lib/x402-protocol.js`:

- **`exact` pay-per-article unlock (`GET /api/paid/article`):** Returns HTTP `402` with a Base64-encoded JSON `PAYMENT-REQUIRED` header (`1,000` atomic micro-units / `$0.001`), verifies the browser wallet's WebCrypto ECDSA P-256 `PAYMENT-SIGNATURE`, commits the debit inside `transactionSync()` keyed by `nonce PRIMARY KEY`, returns the full report sections plus a `200 PAYMENT-RESPONSE` receipt, and serves cached receipts with zero additional debit on matching `Idempotency-Key` reloads while rejecting conflicting nonce reuse with `409 NONCE_ALREADY_SETTLED`.
- **`upto` live metered SSE briefing (`GET /api/paid/stream`):** Verifies the signed spend ceiling before flushing SSE headers, streams briefing dispatch sections at `500` micro-units (`$0.0005`) each, settles strictly delivered sections on normal completion, ceiling cap, or early reader stop (using `ctx.waitUntil` on stream disconnect), emits a terminal `event: settlement` frame, and persists the receipt at `GET /api/receipt/:nonce`.
- **Direct facilitator endpoints & latency probe:** Exposes `/facilitator/supported`, `/facilitator/verify` (with optional `simulateRpcMs` delay), and `/facilitator/settle` to measure warm local Durable Object settlement against an 80 ms external RPC round-trip.
