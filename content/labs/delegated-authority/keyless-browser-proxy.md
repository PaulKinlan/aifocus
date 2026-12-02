---
title: "keyless browser proxy"
seotitle: "Keyless Browser Proxy"
description: "Origin-verified Worker proxy issuing HMAC-first ephemeral session tokens backed by a global MintRateLimiter DO, optional PoW gate, upstream secret injection probe, DO alarm() cleanup, and SQLite QuotaLedger (401/403/429)."
date: 2026-12-01T09:09:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "Shipping a browser demo or client-side web app against paid APIs normally forces an ugly choice: either expose a static secret in public JavaScript (where anyone can steal it) or make every visitor paste their own API key. Binding short-lived HMAC-verified session tokens to the caller's `Origin` and enforcing quotas across edge Durable Objects lets pure frontend apps call downstream capabilities safely without shipping static keys."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
hypothesis:
  claim: "Origin-verified short-TTL HMAC-SHA256 tokens validated before touching storage and metered across global `MintRateLimiter` and `QuotaLedger` SQLite Durable Objects allow public frontend apps to invoke metered capabilities without shipping static secrets in JS."
  confirm_signal: "Same-origin requests succeed cleanly within quota (`200`), upstream secrets stay injected solely at the Worker edge (confirmed by the upstream secret injection probe), and missing origins, tampered HMAC signatures, or exhausted mint/call quotas fail deterministically (`401` / `403` / `429`)."
  falsify_signal: "Spoofed non-browser `Origin` scripts abuse public anonymous mint endpoints quickly unless guarded by the optional Proof-of-Work challenge, global `MintRateLimiter` caps, or hardware passkey identity binding."
open_questions:
  - "How well do per-IP + global `MintRateLimiter` + optional PoW challenges hold up compared to attaching WebAuthn or Turnstile challenges before minting ephemeral tokens?"
  - "Can Cloudflare Workers `no-store` ephemeral token minting generalize into a drop-in proxy template for every `/labs/` demo?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed origin-verified HMAC-SHA256 broker + SQLite Durable Object `QuotaLedger` (`401`/`403`/`429` tests)."
  - date: "2026-12-01"
    summary: "Updated `/` `Cache-Control` to `must-revalidate` and added complete code blueprint at top of page."
  - date: "2026-12-01"
    summary: "Enforced fail-closed 403 rejection on missing Origin/Referer headers, reordered the proxy workbench above setup code, added pure-DOM syntax highlighting across JS/SQL/JSON/wire views, hardened 700px embed layout, and routed static assets through the Worker with no-cache headers."
  - date: "2026-12-02"
    summary: "Added global `MintRateLimiter` Durable Object, optional Proof-of-Work challenge toggle, live upstream secret injection probe, Durable Object `alarm()` expiry cleanup, HMAC-first token verification before DO lookup, dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "passkey attenuated capabilities"
    href: "/labs/delegated-authority/passkey-agent-caps/"
    note: "Adds explicit hardware-backed user presence and per-tool dollar limits."
  - title: "custodian narrow mcp gateway"
    href: "/labs/delegated-authority/custodian-narrow-mcp-gateway/"
    note: "Pairs edge secret custody with a narrow 4-tool MCP surface and dual ECDSA P-256 proofs."
live_url: "https://keyless-browser-proxy.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/keyless-browser-proxy"
embed_height: 740
primitives:
  - "Cloudflare Workers"
  - "Durable Objects SQLite"
  - "Durable Object Alarms"
  - "Origin Verification"
  - "HMAC-SHA256 Ephemeral Tokens"
  - "Proof-of-Work Gate"
graduated_post: ""
---

## What this lab tests

[Keyless Browser Proxy](https://keyless-browser-proxy.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/keyless-browser-proxy)) replaces static client API secrets with origin-verified, HMAC-first ephemeral tokens backed by a global `MintRateLimiter` Durable Object, an optional Proof-of-Work toggle, an upstream secret injection probe showing zero secret leakage to browser clients, automated Durable Object `alarm()` expiration cleanup, and a SQLite `QuotaLedger` enforcing `401`, `403`, and `429` boundaries.
