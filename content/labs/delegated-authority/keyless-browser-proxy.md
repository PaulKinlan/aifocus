---
title: "keyless browser proxy"
seotitle: "Keyless Browser Proxy"
description: "Keep upstream API keys out of browser JavaScript by issuing origin-locked, short-lived HMAC-SHA256 session tokens with SQLite call limits, optional Proof-of-Work, and edge-only secret injection."
date: 2026-12-01T09:09:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "Shipping a browser demo or static web app that calls a paid API usually forces a bad choice: put a static API key in public JavaScript where anyone can copy it out of DevTools, or ask every visitor to paste their own key. Keeping the real secret strictly on a [Cloudflare Worker](https://developers.cloudflare.com/workers/) and giving the browser only a short-lived, origin-locked token backed by SQLite quotas removes static keys from the client."
enables: "Static sites, interactive documentation, and client-side tools can call metered or paid backend APIs safely without exposing credentials or requiring full user accounts. Global mint rate limits, optional client-side SHA-256 Proof-of-Work, and per-session SQLite call caps bound anonymous abuse automatically."
how_it_works:
  - "Click **Mint 3-Call Token & Call API** to issue a 120-second token tied to this page's HTTP `Origin`, call `/api/proxy/infer`, and inspect the backend trace showing `X-Upstream-Secret` attached only on the server hop."
  - "Click **Use Remaining Calls & Hit Quota Cap** to consume the rest of the session budget and trigger an atomic SQLite `429 quota_exceeded` block."
  - "Click **Test Wrong Origin & Tampered Signature** to verify that untrusted origins fail with `403 origin_denied` and altering 1 signature byte fails with `401 invalid_signature` before the server parses token JSON."
  - "Click **Test Direct Backend Block & Mint Limit** (or toggle the 14-bit SHA-256 Proof-of-Work check) to confirm direct backend requests fail with `403` and rapid minting hits `429 mint_rate_limited`."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
hypothesis:
  claim: "Origin-verified, short-lived HMAC-SHA256 tokens checked before JSON parsing and metered across `MintRateLimiter` and `QuotaLedger` SQLite Durable Objects allow public static frontends to call paid APIs without shipping static keys in browser code."
  confirm_signal: "Same-origin requests succeed within quota (`200`), upstream credentials are injected exclusively on the Worker-to-upstream hop (`exposedToBrowser: false`), and missing origins (`403`), tampered signatures (`401`), exhausted quotas (`429`), or direct upstream calls (`403`) fail closed."
  falsify_signal: "Non-browser scripts such as `curl` can spoof the HTTP `Origin` header and hit anonymous mint endpoints unless slowed by the global `MintRateLimiter` cap, the optional SHA-256 Proof-of-Work challenge, or passkey identity binding."
glossary:
  - term: "HTTP Origin header"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin"
    summary: "A browser-controlled request header naming the scheme, host, and port of the calling page; client JavaScript cannot forge or override it inside `fetch()`."
  - term: "HMAC-SHA256 (SubtleCrypto)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign"
    summary: "A keyed message authentication code used to verify that a token's raw bytes are intact before parsing any claims inside it."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Single-threaded stateful edge instances with embedded SQLite storage that prevent concurrent requests from racing past a session's quota."
  - term: "Durable Object Alarms"
    href: "https://developers.cloudflare.com/durable-objects/api/alarms/"
    summary: "Scheduled cleanup callbacks that purge expired session secrets and redeemed Proof-of-Work challenges once their lifetime ends."
  - term: "SHA-256 Proof-of-Work (SubtleCrypto.digest)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest"
    summary: "A lightweight hash puzzle solved in browser JavaScript to raise the compute cost of automated bulk token minting."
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

## Under the hood

[Keyless Browser Proxy](https://keyless-browser-proxy.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/keyless-browser-proxy)) splits public browser requests from secret upstream credentials using two SQLite-backed Durable Objects:

- **`MintRateLimiter` (global session-creation gate):** validates the request `Origin` (failing closed with `403` if both `Origin` and `Referer` are absent), enforces a sliding 6-session / 60-second window per Origin+IP (`429` with `Retry-After`), and optionally verifies a single-use 14-bit SHA-256 Proof-of-Work solution before creating a session.
- **`QuotaLedger` (per-session verifier and counter):** stores a 256-bit random HMAC secret that never leaves the Durable Object, checks the HMAC-SHA256 signature over raw base64url token bytes before parsing any JSON, atomically increments `used_calls` via SQLite `UPDATE ... WHERE used_calls < max_calls RETURNING`, and schedules `alarm()` to purge expired storage automatically.
- **Worker-only upstream secret hop:** only after `QuotaLedger` commits a quota debit does the Worker attach `X-Upstream-Secret` on the internal backend request and return a non-reversible SHA-256 prefix trace confirming zero secret bytes ever reach browser JavaScript.
