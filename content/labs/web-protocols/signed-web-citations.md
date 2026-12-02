---
title: "signed web citations"
seotitle: "Signed Web Citations"
description: "Signs web articles and individual HTML paragraph blocks with persistent Ed25519 keys and RFC 9421 HTTP Message Signatures, then lets your browser verify quotes and catch tampering or rogue-key attacks."
date: 2026-12-01T09:12:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "4. Network Stack, Content Negotiation & Protocols"
why: "When an AI assistant or aggregator quotes a web article, readers have no proof that the quote matches what the publisher actually served. Once a passage is copied into a summary, any intermediary can silently alter a word or drop context without the reader noticing."
enables: "Verifiable AI quotes and tamper-evident citations that any browser can check locally using native `crypto.subtle.verify()` against a publisher's public `/.well-known` key directory—even when a CDN wraps the surrounding HTML page with ads or scripts."
how_it_works:
  - "Start at the live flow chart at the top of the demo: four stages (publisher origin, untrusted intermediary, three browser verification gates, verdict) with Yes/No decision gates and colour-coded outcome branches."
  - "Fetch a live signed HTML article from `/api/articles/:id`; the browser loads the publisher's Ed25519 public key only from `/.well-known/http-message-signatures-directory` (Gate 1 checks the `kid` against `Signature-Input`)."
  - "Click **Verify Authentic** to watch Gates 1, 2, and 3A pass (`crypto.subtle.verify(\"Ed25519\", …) === true` and an exact `Content-Digest` match) while Gate 3B is skipped."
  - "Click **Tamper 1 Word** or **Inject CDN Ad Wrapper** to see Gate 3A fall back to per-paragraph `X-Block-Digests`: a one-word edit is caught at Gate 3B, while an injected wrapper is tolerated because the signed paragraphs still hash correctly."
  - "Run **Rogue Key** (caught at Gate 1), **Corrupted Sig**, and **Wrong URL Path** (both caught at Gate 2), or edit the HTML by hand; select any node to inspect its live `kid`, bound `@path;req`, expected vs computed SHA-256 prefixes, and intact vs failed paragraph IDs."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
hypothesis:
  claim: "Pairing a persistent publisher key directory (`/.well-known/http-message-signatures-directory`) with RFC 9530 `Content-Digest`, canonical HTML block digests, and RFC 9421 Ed25519 signatures lets browsers verify quoted passages locally without trusting key headers supplied by an intermediary."
  confirm_signal: "Unmodified responses pass both SHA-256 digest checks and browser `crypto.subtle.verify() === true` against the Durable Object-persisted directory key, while 1-word edits fail SHA-256 checks and Rogue-Key, Corrupted-Signature, and Wrong-Path attacks all return `false`."
  falsify_signal: "Dynamic CDN ad wrappers, script injection, and HTML minification break whole-body `Content-Digest` checks across real sites, proving that durable citations require signed per-paragraph DOM block digests."
glossary:
  - term: "RFC 9421 HTTP Message Signatures"
    href: "https://www.rfc-editor.org/rfc/rfc9421"
    summary: "An IETF standard for signing HTTP response headers, status codes, and bound request components (`;req`) so clients can verify origin authenticity."
  - term: "RFC 9530 Content-Digest"
    href: "https://www.rfc-editor.org/rfc/rfc9530"
    summary: "A standard HTTP header carrying a SHA-256 hash of the exact response bytes so even a one-character edit fails verification."
  - term: "Ed25519"
    href: "https://datatracker.ietf.org/doc/html/rfc8032"
    summary: "A fast, compact elliptic-curve digital signature algorithm built natively into modern browsers and Cloudflare Workers."
  - term: "JSON Web Key (JWK) & RFC 7638 Thumbprint"
    href: "https://www.rfc-editor.org/rfc/rfc7517"
    summary: "A JSON format for publishing a publisher's public signing key in `/.well-known/http-message-signatures-directory` with a deterministic `kid`."
  - term: "WebCrypto crypto.subtle.verify()"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/verify"
    summary: "The browser API used to verify Ed25519 signatures locally with zero third-party crypto dependencies."
  - term: "URL Text Fragments (#:~:text=)"
    href: "https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments"
    summary: "A URL fragment syntax that jumps straight to and highlights a quoted passage inside the publisher's page."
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
  - date: "2026-12-02"
    summary: "Replaced the static architecture diagram with one live end-to-end flow chart at the top of the demo: four stages, three sequential verification gates (trust anchor, Ed25519 `;req` signature, `Content-Digest` with `X-Block-Digests` fallback), Yes/No branches, path highlighting for all six tests, fetches, and manual edits, and a click-to-inspect readout of live runtime values. Gate logic lives in `public/lib/flow.js` with node:test coverage of every scenario."
  - date: "2026-12-02"
    summary: "Added VeriQuote at `/app`: an AI research brief whose three inline citations are fetched live from `/api/articles/:id` and verified in the browser against the `/.well-known` Ed25519 key, with rogue-aggregator-edit (Quote Altered + word diff) and CDN-ad-wrapper (Quote Intact) toggles."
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
demo_app_url: "https://signed-web-citations.kinlan-test.workers.dev/app"
demo_app_label: "Open VeriQuote app (/app)"
embed_height: 740
primitives:
  - "RFC 9421 HTTP Message Signatures (;req)"
  - "Ed25519 (Durable Object SigningKeyStore)"
  - "Content-Digest SHA-256"
  - "crypto.subtle"
  - "#:~:text="
graduated_post: ""
---

## Under the hood

[Signed Web Citations](https://signed-web-citations.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/signed-web-citations)) persists a single Ed25519 keypair inside a SQLite Durable Object (`SigningKeyStore`) so every Worker isolate signs with the same key and publishes only the public JWK at [`/.well-known/http-message-signatures-directory`](https://signed-web-citations.kinlan-test.workers.dev/.well-known/http-message-signatures-directory). The insecure `X-Signature-Key-Jwk` in-band header is completely removed so a tampering proxy cannot supply its own key.

Both `src/rfc9421.ts` (Worker) and `public/lib/verifier.js` (browser) share one pure ESM module (`public/lib/rfc9421.js`) that builds canonical [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421) signature bases (`"@status"`, `"@method";req`, `"@path";req`, `"content-digest"`, `"x-block-digests"`), hashes full bodies with [RFC 9530 `Content-Digest`](https://www.rfc-editor.org/rfc/rfc9530), parses `data-citation-block` paragraphs via `DOMParser`, and runs live **Rogue-Key**, **Corrupted-Signature**, and **Wrong-Path** falsification probes alongside LCS word-level tamper diffs.
