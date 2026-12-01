---
title: "signed web citations"
seotitle: "Signed Web Citations"
description: "Origin edge signer attaching HTTP Message Signatures over exact DOM blocks plus an in-browser verifier matching Text Fragment quotes to publisher keys."
date: 2026-12-01T09:12:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "When an application summarizes or quotes an article, readers currently have no cryptographic proof that the quoted excerpt matches what the publisher actually served. This lab signs origin bytes using RFC 9530 `Content-Digest` and RFC 9421 HTTP Message Signatures and verifies them directly inside the browser via `crypto.subtle.verify()`."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
hypothesis:
  claim: "Combining RFC 9530 `Content-Digest` and RFC 9421 HTTP Message Signatures lets browsers verify offline or in-tab that a quoted passage or transcluded card matches exact origin bytes served by the publisher."
  confirm_signal: "Origin signatures validate via browser `crypto.subtle.verify()` against `/.well-known/http-message-signatures-directory`, and altering a single word highlights the diff and invalidates the signature immediately."
  falsify_signal: "Dynamic ad wrappers, CDN HTML rewrites, or minor whitespace normalization break byte-level `Content-Digest` checks across real websites unless canonical block spans are signed independently."
open_questions:
  - "Can canonical text-fragment spans or block-level digests survive CMS template tweaks better than whole-body signatures?"
  - "What minimal key-discovery UX lets any reader inspect publisher signature validity without trusting an intermediary aggregator?"
iterations:
  - date: "2026-12-01"
    summary: "Built edge RFC 9421 + RFC 9530 signer, `/.well-known/http-message-signatures-directory`, and live browser tamper verifier."
  - date: "2026-12-01"
    summary: "Wired `/.well-known` JWK discovery, signed per-paragraph `X-Block-Digests` with a CDN wrapper/whitespace falsification test, LCS word diffs, CSP-safe syntax highlighting, 700px layout fixes, and Worker CSP/`no-cache` headers."
related_labs:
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
  - "RFC 9421 HTTP Message Signatures"
  - "Content-Digest SHA-256"
  - "crypto.subtle"
  - "#:~:text="
related_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
graduated_post: ""
---

## What this lab tests

When downstream tools summarize pages or transclude snippets, readers currently lack cryptographic proof that quoted spans match what the origin actually served.

[Signed Web Citations](https://signed-web-citations.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/signed-web-citations)) emits real [RFC 9530 `Content-Digest`](https://www.rfc-editor.org/rfc/rfc9530) (`SHA-256`) and [RFC 9421 HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421) headers (`Signature-Input`, `Signature`) over origin payloads paired with [`/.well-known/http-message-signatures-directory`](https://signed-web-citations.kinlan-test.workers.dev/.well-known/http-message-signatures-directory). Mutating a single word highlights the exact diff and causes browser `crypto.subtle.verify()` to fail.
