---
title: "web bot auth & aipref gate"
seotitle: "Web Bot Auth & aipref Gate"
description: "Request-side RFC 9421 Ed25519 Signature-Agent verifier backed by a SQLite ReplayGuard Durable Object, 5 live red-team attacks, and an interactive robots.txt / IETF aipref (Content-Usage) / Content-Signal / RSL 1.0 policy conflict matrix."
date: 2026-12-02T09:04:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "Publishers currently guess crawler identity from spoofable `User-Agent` strings and IP allowlists while juggling four overlapping preference formats (`robots.txt`, IETF `aipref` `Content-Usage`, `Content-Signal`, and RSL 1.0) with no single conflict rule. Testing request-side RFC 9421 Ed25519 authentication against a stateful SQLite replay guard alongside an explicit multi-signal policy matrix reveals where cryptographic bot auth works and where preference layers contradict one another."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
hypothesis:
  claim: "Request-side RFC 9421 Ed25519 `Signature-Agent` verification backed by an atomic Durable Object replay ledger (`ReplayGuard`) authenticates automated crawlers without static IP lists, while explicit precedence modes are required to resolve contradictory `robots.txt`, IETF `aipref` (`Content-Usage`), `Content-Signal`, and RSL 1.0 declarations deterministically."
  confirm_signal: "Browser-generated Ed25519 keys enrolled in `/.well-known/http-message-signatures-directory` pass `/protected/article` cleanly, all 5 red-team attacks fail closed (`409 REPLAY_DETECTED`, `401 SIG_INVALID`, `403 KEY_UNTRUSTED`, `401 SIG_EXPIRED`, `403 AIPREF_DENIED`), and the Policy Conflict Matrix flags pairwise contradictions across all three precedence modes (`restrictive-intersection`, `specific-overrides-robots`, `license-aware`)."
  falsify_signal: "Without a stateful nonce store (`ReplayGuard`), a captured valid RFC 9421 signature replays until expiry, and publishing contradictory `robots.txt` + `Content-Usage` + `Content-Signal` + RSL 1.0 headers produces opposite crawl outcomes depending on which precedence rule a crawler implements."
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

## What this lab tests

[Web Bot Auth & aipref Gate](https://web-bot-auth-aipref-gate.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/web-bot-auth-aipref-gate)) tests the request-side half of [IETF Web Bot Auth](https://datatracker.ietf.org/wg/webbotauth/about/) alongside the [IETF AI Preferences (`aipref`)](https://datatracker.ietf.org/wg/aipref/about/) vocabulary:

- **Request-Side RFC 9421 Ed25519 Signing & `ReplayGuard` DO** — Generates an Ed25519 keypair in browser RAM via WebCrypto, enrolls only the public JWK in `/.well-known/http-message-signatures-directory`, signs requests over `("@authority" "signature-agent" "@method" "@target-uri")`, and validates an atomic sliding replay window in SQLite (`sig_nonces`).
- **5 Live Red-Team Attacks** — Runs replay (`409 REPLAY_DETECTED`), tampered signature (`401 SIG_INVALID`), unlisted rogue directory (`403 KEY_UNTRUSTED`), expired window (`401 SIG_EXPIRED`), and policy denial (`403 AIPREF_DENIED`) live against `/protected/article`, `/protected/ai-dataset`, and `/protected/robots-disallowed`.
- **Policy Conflict Matrix** — Evaluates `robots.txt` (RFC 9309), IETF `Content-Usage`, `Content-Signal`, and RSL 1.0 (`/rsl.json` JSON and XML) across three explicit precedence modes (`restrictive-intersection`, `specific-overrides-robots`, `license-aware`) with pairwise conflict diagnostics.
