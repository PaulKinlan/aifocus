---
title: "signed web citations"
seotitle: "Signed Web Citations"
description: "Origin edge signer persisting Ed25519 keys in a SigningKeyStore Durable Object, emitting RFC 9421 ;req HTTP Message Signatures and DOM block HTML digests, and verifying Rogue-Key, Bad-Sig, and Wrong-Path falsification probes in the browser."
date: 2026-12-01T09:12:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "When an application summarizes or quotes an article, readers currently have no cryptographic proof that the quoted excerpt matches what the publisher actually served. This lab signs origin bytes and exact DOM block HTML using Durable Object-persisted Ed25519 keys, RFC 9530 `Content-Digest`, and RFC 9421 HTTP Message Signatures (with `;req` request-target binding), and verifies them directly inside the browser via `crypto.subtle.verify()`."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
hypothesis:
  claim: "Combining RFC 9530 `Content-Digest`, RFC 9421 HTTP Message Signatures (with `;req` path binding), and persistent origin-hosted `/.well-known/http-message-signatures-directory` Ed25519 keys lets browsers verify that a quoted passage or DOM block matches exact origin bytes served by the publisher."
  confirm_signal: "Origin signatures validate via browser `crypto.subtle.verify()` solely against the DO-persisted `/.well-known/http-message-signatures-directory` (with no self-asserted `X-Signature-Key-Jwk` header), while altering a single word, substituting a Rogue Key, corrupting signature bytes (Bad-Sig), or replaying across a Wrong Path fails verification deterministically."
  falsify_signal: "Dynamic ad wrappers, CDN HTML rewrites, or minor whitespace normalization break whole-body `Content-Digest` checks across real websites unless canonical DOM block spans are signed independently."
open_questions:
  - "Can canonical text-fragment spans or block-level digests survive CMS template tweaks better than whole-body signatures?"
  - "What minimal key-discovery UX lets any reader inspect publisher signature validity without trusting an intermediary aggregator?"
iterations:
  - date: "2026-12-01"
    summary: "Built edge RFC 9421 + RFC 9530 signer, `/.well-known/http-message-signatures-directory`, and live browser tamper verifier."
  - date: "2026-12-01"
    summary: "Wired `/.well-known` JWK discovery, signed per-paragraph `X-Block-Digests` with a CDN wrapper/whitespace falsification test, LCS word diffs, CSP-safe syntax highlighting, 700px layout fixes, and Worker CSP/`no-cache` headers."
  - date: "2026-12-02"
    summary: "Persisted Ed25519 keys in a SQLite `SigningKeyStore` Durable Object, deleted the insecure `X-Signature-Key-Jwk` header, upgraded signing to exact DOM block HTML and RFC 9421 `;req` request-target binding, added live Rogue-Key, Bad-Sig, and Wrong-Path falsification probes, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "web bot auth & aipref gate"
    href: "/labs/web-protocols/web-bot-auth-aipref-gate/"
    note: "Applies RFC 9421 Ed25519 signatures on the incoming request side with a DO replay guard."
  - title: "attribution & metering protocol lab"
    href: "/labs/web-protocols/attribution-metering-lab/"
    note: "Connects cryptographic quote provenance with referral click verification."
  - title: "hypermedia islands lab"
    href: "/labs/hypermedia-and-islands/hypermedia-islands-lab/"
    note: "Transcludes quoted passages using `#:~:text=` and StretchText."
live_url: "https://signed-web-citations.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/signed-web-citations"
embed_height: 740
primitives:
  - "RFC 9421 HTTP Message Signatures (;req)"
  - "Ed25519 (Durable Object SigningKeyStore)"
  - "Content-Digest SHA-256"
  - "crypto.subtle"
  - "#:~:text="
graduated_post: ""
---

## What this lab tests

When downstream tools summarize pages or transclude snippets, readers currently lack cryptographic proof that quoted spans match what the origin actually served.

[Signed Web Citations](https://signed-web-citations.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/signed-web-citations)) persists publisher Ed25519 keys in a SQLite Durable Object (`SigningKeyStore`), serves them strictly from [`/.well-known/http-message-signatures-directory`](https://signed-web-citations.kinlan-test.workers.dev/.well-known/http-message-signatures-directory) (with `X-Signature-Key-Jwk` removed), signs DOM block HTML and whole payloads with [RFC 9530 `Content-Digest`](https://www.rfc-editor.org/rfc/rfc9530) (`SHA-256`) and [RFC 9421 HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421) (`;req` request-target binding), and provides live **Rogue-Key**, **Bad-Sig**, and **Wrong-Path** falsification probes alongside word-level tamper diffs.
