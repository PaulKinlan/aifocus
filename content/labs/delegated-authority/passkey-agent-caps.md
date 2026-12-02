---
title: "passkey attenuated capabilities"
seotitle: "Passkey Attenuated Capabilities"
description: "WebCrypto ECDSA P-256 and WebAuthn Level 3 PRF capability minter using server-verified challenges, HKDF + AES-KW key wrapping, (htm, htu, bodySha256, nonce) request signing, Delegator root vs. sandboxed iframe isolation, and a Cloudflare Durable Object spend ledger."
date: 2026-12-01T09:08:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "Static API tokens and ambient OAuth cookies grant broad account authority rather than narrow task limits. This lab mints short-lived, scope-bound, spend-capped ECDSA P-256 and WebAuthn PRF capability proofs enforced server-side inside a Cloudflare Durable Object SQLite ledger."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
  - title: "building a claw in the browser"
    href: "/building-a-claw-in-the-browser/"
hypothesis:
  claim: "Non-extractable WebCrypto ECDSA P-256 keys wrapped via WebAuthn Level 3 `prf` + HKDF/`AES-KW`, bound to server-verified challenges and per-request `(htm, htu, bodySha256, nonce)` signatures, enforce verifiable scope, TTL, replay, and dollar caps inside a Durable Object ledger even when the calling agent runs inside a sandboxed iframe."
  confirm_signal: "Attempting to exceed dollar caps, reuse nonces, replay across HTTP methods/paths, tamper body digests, or call outside granted tool scopes rejects server-side in `DelegationLedger`, while the Delegator root keeps passkey custody separated from the sandboxed agent iframe."
  falsify_signal: "Key derivation latency or frequent passkey user-presence prompts create UX friction that pushes developers back to ambient OAuth sessions."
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

## What this lab tests

Static bearer keys and ambient session cookies grant unbounded authority when delegated to an automated tool loop. What does cryptographically attenuated delegation look like between a browser user and an edge Worker?

[Passkey Attenuated Capabilities](https://passkey-agent-caps.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/passkey-agent-caps)) verifies server-issued WebAuthn challenges, derives `HKDF` + `AES-KW` wrapping keys from [WebAuthn Level 3 `prf`](https://www.w3.org/TR/webauthn-3/#prf-extension) output to protect non-extractable [`crypto.subtle`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto) ECDSA P-256 keys, signs every call over `(htm, htu, bodySha256, nonce)`, separates the trusted Delegator root from a sandboxed agent iframe, and verifies every signature, expiry, nonce replay check, and cumulative dollar cap in a Cloudflare Durable Object SQLite ledger (`DelegationLedger`).
