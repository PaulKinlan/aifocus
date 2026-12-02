---
title: "passkey attenuated capabilities"
seotitle: "Passkey Attenuated Capabilities"
description: "Issue short-lived, scope- and dollar-capped browser permissions signed with non-extractable ECDSA P-256 keys, optional WebAuthn Level 3 PRF wrapping, per-request body proofs, and an edge SQLite spend ledger."
date: 2026-12-01T09:08:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "Static API keys and ambient browser cookies carry your full account authority on every HTTP request. If an automated tool or third-party script goes off-track, nothing stops it from calling another endpoint or changing a payment amount in flight."
enables: "Browser apps can hand automated tools narrow, hardware-capped delegations—such as reading a calendar for 60 seconds or spending at most $5 total—where every request signs its HTTP method, URL, body hash, and one-time nonce so neither a sandboxed iframe nor a replayed request can exceed the original grant."
how_it_works:
  - "Click **Mint Read-Only Token & Read Calendar** to generate a non-extractable ECDSA P-256 key, sign a 60-second `calendar:read` token (`$1.00` cap) plus a per-request `X-Cap-Proof`, and run an authorized `200` call."
  - "Click **Test Blocked Email & $25 Overspend** to verify that calling `/send-email` without `email:send` (`403 insufficient_scope`) or exceeding a `$5.00` cap with a `$25.00` transfer (`403 spend_cap_exceeded`) fails closed."
  - "Click **Test Tampered Token, Body & Expiry** to confirm that altering 1 token byte, changing the JSON body after signing, or sending an expired token all reject with `401`."
  - "Use **Delegate Read-Only Token to Sandbox** (or switch to Hardware Passkey mode) to test an opaque `sandbox=\"allow-scripts\"` iframe executing an allowed call while its `$999` forgery attempt fails with `401 invalid_signature`."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
  - title: "building a claw in the browser"
    href: "/building-a-claw-in-the-browser/"
hypothesis:
  claim: "Non-extractable WebCrypto ECDSA P-256 keys—optionally wrapped via WebAuthn Level 3 `prf` + HKDF/`AES-KW` after server challenge verification—paired with per-request `(htm, htu, bodySha256, nonce)` signatures enforce exact tool scope, expiry, replay protection, and dollar spend caps in a Durable Object ledger even when the calling agent runs inside a sandboxed iframe."
  confirm_signal: "Overspending the dollar cap, reusing a nonce, tampering with request body bytes after signing, calling an unapproved scope, or retrying a revoked token all fail deterministically in `DelegationLedger`, while the host Delegator keeps root signing custody isolated from the opaque agent iframe."
  falsify_signal: "Repeated passkey prompts or HKDF/`AES-KW` key-unwrap latency create enough user friction that developers fall back to long-lived ambient OAuth sessions."
glossary:
  - term: "WebAuthn Level 3 PRF"
    href: "https://www.w3.org/TR/webauthn-3/#prf-extension"
    summary: "A passkey extension that returns deterministic secret bytes from a hardware authenticator upon user presence, without exporting the passkey credential."
  - term: "HKDF & AES-KW key wrapping"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey#hkdf"
    summary: "`HKDF` derives a wrapping key from passkey PRF bytes and `AES-KW` wraps/unwraps the ECDSA signing key so it stays non-extractable inside `crypto.subtle`."
  - term: "SubtleCrypto ECDSA P-256"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto"
    summary: "The browser's native asymmetric cryptography API; private keys remain unreadable to JavaScript while the public JWK verifies signatures at the edge."
  - term: "Request-bound proof (RFC 9449 pattern)"
    href: "https://datatracker.ietf.org/doc/html/rfc9449"
    summary: "A signed per-request header binding HTTP method (`htm`), target URL (`htu`), raw body hash (`bodySha256`), and single-use nonce so captured tokens cannot be replayed or altered."
  - term: "Opaque sandboxed iframe"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
    summary: "An iframe with `sandbox=\"allow-scripts\"` (without `allow-same-origin`) that executes at a `\"null\"` origin with zero access to host keys or storage."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Single-threaded SQLite edge instances that check token revocation, record consumed nonces, and enforce cumulative dollar spend caps atomically."
open_questions:
  - "What delegation lifetime and spend threshold minimizes WebAuthn ceremony interruptions while preserving bounded blast radius?"
  - "Can delegated sub-tokens chain offline attenuation cleanly without hitting the Durable Object ledger on every read?"
iterations:
  - date: "2026-12-01"
    summary: "Built ECDSA P-256 + WebAuthn PRF capability minter backed by SQLite Durable Object `DelegationLedger` and top-of-page verification code."
  - date: "2026-12-01"
    summary: "Reordered workbench above setup snippets, added live signing/passkey/edge latency telemetry, unified CSP-safe DOM syntax highlighting, hardened 700px embed layout, and enforced no-cache static headers via Worker routing."
  - date: "2026-12-02"
    summary: "Added server-issued WebAuthn challenge verification, HKDF + `AES-KW` PRF key wrapping, request-bound `(htm, htu, bodySha256, nonce)` ECDSA signing, live Delegator root vs. sandboxed agent iframe boundary demo, dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "keyless browser proxy"
    href: "/labs/delegated-authority/keyless-browser-proxy/"
    note: "Applies ephemeral origin-bound quota tokens for zero-key frontend demos."
  - title: "custodian narrow mcp gateway"
    href: "/labs/delegated-authority/custodian-narrow-mcp-gateway/"
    note: "Enforces dual human + agent ECDSA P-256 proofs over a narrow 4-tool MCP gateway."
  - title: "signed web citations"
    href: "/labs/web-protocols/signed-web-citations/"
    note: "Uses WebCrypto signature verification on origin HTTP payloads."
live_url: "https://passkey-agent-caps.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/passkey-agent-caps"
embed_height: 760
embed_allow: "publickey-credentials-create; publickey-credentials-get; clipboard-write"
primitives:
  - "WebAuthn Level 3 PRF"
  - "HKDF + AES-KW Wrapping"
  - "crypto.subtle ECDSA P-256"
  - "Request-Bound Signatures (htm/htu/bodySha256)"
  - "Durable Object SQLite"
graduated_post: ""
---

## Under the hood

[Passkey Attenuated Capabilities](https://passkey-agent-caps.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/passkey-agent-caps)) enforces capability limits across three cooperating layers:

- **Browser key custody & optional passkey wrapping:** generates an ECDSA P-256 keypair inside [`crypto.subtle`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto) with `extractable: false`, registers only the public JWK `(x, y)` on the edge Worker, and in Hardware Passkey mode verifies a single-use server challenge (`clientDataJSON` + `authenticatorData` RP ID hash, UP, and UV flags) before using [WebAuthn Level 3 `prf`](https://www.w3.org/TR/webauthn-3/#prf-extension) output with `HKDF-SHA-256` and `AES-KW` to wrap and unwrap the signing key.
- **Per-request binding (`X-Cap-Proof`) & sandbox separation:** every protected call attaches both the signed `Authorization: Cap` grant and a fresh `X-Cap-Proof` signature over `(htm, htu, bodySha256, nonce, capSha256)`. In the two-party demo, the host Delegator signs a read-only grant bound to an opaque `<iframe sandbox="allow-scripts">` agent's public key so the sandboxed script can run allowed calls without ever seeing the host's root key.
- **Ordered SQLite verification (`DelegationLedger`):** verifies the ECDSA P-256 signature first, checks token revocation before scope or spend (`401 token_revoked`), validates the request-bound proof and single-use nonce table, checks expiry and origin, validates strict numeric USD amounts, and commits cumulative spend atomically in SQLite.
