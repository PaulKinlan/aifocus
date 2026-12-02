---
title: "web bot auth & aipref gate"
seotitle: "Web Bot Auth & aipref Gate"
description: "Authenticates automated crawlers with RFC 9421 Ed25519 request signatures and a SQLite Durable Object replay window, runs 5 live red-team attacks, and resolves conflicts across robots.txt, IETF aipref, Content-Signal, and RSL 1.0."
date: 2026-12-02T09:04:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "Publishers currently guess crawler identity from spoofable `User-Agent` strings and fragile IP allowlists while managing four overlapping preference formats (`robots.txt`, IETF `aipref` `Content-Usage`, `Content-Signal`, and RSL 1.0) that frequently contradict one another with no shared conflict rule."
enables: "Cryptographic crawler identity paired with explicit per-purpose access control: sites can allow verified real-time `ai-input` RAG grounding while blocking bulk `train-ai` crawls, stop replayed signatures with an atomic SQLite nonce window, or gate licensed access behind RSL 1.0 tokens."
how_it_works:
  - "Click **Sign & Fetch Allowed RAG (200)** to sign a live HTTP request in your browser with an Ed25519 key enrolled in `/.well-known/http-message-signatures-directory`."
  - "Click **Replay Captured Nonce (409)** to re-send the exact captured signature and watch the `ReplayGuard` SQLite Durable Object block the duplicate nonce."
  - "Run **Run All 5 Attacks** to verify that replayed nonces (`409`), tampered paths (`401`), unlisted rogue keys (`403`), expired timestamps (`401`), and disallowed `train-ai` purposes (`403`) all fail closed."
  - "Toggle `robots.txt`, `Content-Usage`, `Content-Signal`, and `RSL 1.0` rules in the **Policy Conflict Matrix Editor** and switch between the three precedence modes to see how contradictions resolve."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
hypothesis:
  claim: "Request-side RFC 9421 Ed25519 `Signature-Agent` verification backed by an atomic Durable Object replay ledger (`ReplayGuard`) authenticates automated crawlers without static IP lists, while explicit precedence rules are required to resolve contradictory `robots.txt`, `Content-Usage`, `Content-Signal`, and RSL 1.0 signals deterministically."
  confirm_signal: "Enrolled browser Ed25519 keys pass `/protected/article` for `ai-input` (`200`), all 5 red-team attacks fail closed (`409`, `401`, `403`, `401`, `403`), and the Policy Conflict Matrix flags pairwise contradictions across `restrictive-intersection`, `specific-overrides-robots`, and `license-aware` modes."
  falsify_signal: "Without a stateful nonce store (`ReplayGuard`), a captured valid RFC 9421 signature replays freely until expiry, and publishing conflicting `robots.txt`, `Content-Usage`, `Content-Signal`, and RSL 1.0 rules produces opposite crawl outcomes depending on which precedence rule a crawler picks."
glossary:
  - term: "IETF Web Bot Auth"
    href: "https://datatracker.ietf.org/wg/webbotauth/about/"
    summary: "An IETF working group standardizing cryptographic crawler authentication using RFC 9421 request signatures and `Signature-Agent` directories."
  - term: "IETF AI Preferences (aipref / Content-Usage)"
    href: "https://datatracker.ietf.org/wg/aipref/about/"
    summary: "A standardized HTTP header vocabulary letting publishers set distinct usage rules for `search`, `ai-input` (RAG), and `train-ai`."
  - term: "RFC 9421 HTTP Message Signatures"
    href: "https://www.rfc-editor.org/rfc/rfc9421"
    summary: "The HTTP signature specification binding `@authority`, `signature-agent`, `@method`, `@target-uri`, expiry, and a unique `nonce` to an Ed25519 signature."
  - term: "RFC 9309 robots.txt"
    href: "https://www.rfc-editor.org/rfc/rfc9309"
    summary: "The Robots Exclusion Protocol defining path-level allow and disallow directives for automated crawlers."
  - term: "RSL 1.0 (Really Simple Licensing)"
    href: "https://rslstandard.org/"
    summary: "A machine-readable licensing specification for declaring free, attribution-only, or pay-per-crawl terms alongside preference headers."
  - term: "Ed25519 & Sliding Replay Window"
    href: "https://datatracker.ietf.org/doc/html/rfc8032"
    summary: "A fast public-key signature algorithm paired with a Durable Object SQLite nonce table so captured valid signatures cannot be replayed."
open_questions:
  - "How should edge caches handle signed `Signature-Agent` requests without collapsing CDN hit rates on public articles?"
  - "Which conflict precedence rule (`restrictive-intersection` vs. `license-aware`) will dominate when `Content-Usage` and RSL 1.0 disagree?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + SQLite `ReplayGuard` Durable Object hosting RFC 9421 self-signed `/.well-known/http-message-signatures-directory`, unlisted rogue directory fixture, WebCrypto Ed25519 browser signing workbench, 5 live red-team attacks, and live `robots.txt` / IETF `aipref` (`Content-Usage`) / `Content-Signal` / RSL 1.0 conflict matrix."
related_labs:
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Tests response-side RFC 9421 Ed25519 origin signatures over quoted passages."
  - title: "agent well-known audit lab"
    href: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/"
    note: "Audits `/.well-known/http-message-signatures-directory`, `/.well-known/aipref`, and 10 other agent discovery endpoints."
  - title: "x402 micropayment rail"
    href: "/labs/agent-bridges-and-discovery/x402-micropayment-rail/"
    note: "Pairs policy-gated crawler access with HTTP 402 exact and metered settlement."
live_url: "https://web-bot-auth-aipref-gate.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/web-bot-auth-aipref-gate"
embed_height: 780
primitives:
  - "RFC 9421 HTTP Message Signatures (Signature-Agent)"
  - "WebCrypto Ed25519"
  - "IETF aipref (Content-Usage)"
  - "Content-Signal"
  - "RSL 1.0"
  - "RFC 9309 robots.txt"
  - "Durable Object SQLite (ReplayGuard)"
graduated_post: ""
---

## Under the hood

[Web Bot Auth & aipref Gate](https://web-bot-auth-aipref-gate.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/web-bot-auth-aipref-gate)) tests the request-side half of [IETF Web Bot Auth](https://datatracker.ietf.org/wg/webbotauth/about/) alongside [IETF AI Preferences (`aipref`)](https://datatracker.ietf.org/wg/aipref/about/):

- **Request-Side RFC 9421 Ed25519 Signing & `ReplayGuard` DO** — Generates an Ed25519 keypair in browser RAM via WebCrypto, enrolls only the public JWK in `/.well-known/http-message-signatures-directory` (persisted in SQLite `ReplayGuard`), signs requests over `("@authority" "signature-agent" "@method" "@target-uri")`, and enforces an atomic sliding replay window in SQLite (`sig_nonces`).
- **5 Live Red-Team Attacks** — Runs replay (`409 REPLAY_DETECTED`), tampered authority/path (`401 SIG_INVALID`), unlisted rogue directory (`403 KEY_UNTRUSTED`), expired timestamp (`401 SIG_EXPIRED`), and disallowed purpose (`403 AIPREF_DENIED`) live against `/protected/article`, `/protected/ai-dataset`, and `/protected/robots-disallowed`.
- **Policy Conflict Matrix** — Shares `public/lib/policy-matrix.js` between browser and edge to evaluate [RFC 9309 `robots.txt`](https://www.rfc-editor.org/rfc/rfc9309), IETF `Content-Usage`, `Content-Signal`, and [RSL 1.0](https://rslstandard.org/) (`/rsl.json` JSON and XML) across `restrictive-intersection`, `specific-overrides-robots`, and `license-aware` precedence modes.
