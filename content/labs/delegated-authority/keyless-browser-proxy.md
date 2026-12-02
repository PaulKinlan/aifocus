---
title: "keyless browser proxy"
seotitle: "Keyless Browser Proxy"
description: "Keep upstream API keys out of browser JavaScript with origin-locked, short-lived HMAC-SHA256 session tokens, then test why an Origin check alone fails against `curl -H \"Origin: ...\"` and which layers close the gap: server caps, a global spend breaker, adaptive Proof-of-Work, browser attestation, and RFC 9449 DPoP non-extractable keys."
date: 2026-12-01T09:09:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "Shipping a browser demo or static web app that calls a paid API usually forces a bad choice: put a static API key in public JavaScript where anyone can copy it out of DevTools, or ask every visitor to paste their own key. Keeping the real secret on a [Cloudflare Worker](https://developers.cloudflare.com/workers/) and giving the browser a short-lived, origin-locked token removes static keys from the client, but the [`Origin` header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin) is only unforgeable inside a browser. `curl -H \"Origin: https://aifoc.us\"` sets it to any value, so an Origin-only mint endpoint hands anonymous scripts a full session of free upstream calls."
enables: "Static sites, interactive documentation, and client-side tools can call metered APIs without exposing credentials or requiring accounts, with each anti-abuse layer measured against a live `curl` attack: server-enforced caps and a global spend circuit breaker bound the damage, adaptive Proof-of-Work and single-use browser attestation raise the cost of scripted minting, and [RFC 9449 DPoP](https://www.rfc-editor.org/rfc/rfc9449) with a non-extractable `CryptoKey` makes copied tokens useless outside the page that minted them."
how_it_works:
  - "Click **Mint 3-Call Token & Call API** to issue a 120-second token tied to this page's HTTP `Origin`, call `/api/proxy/infer`, and inspect the backend trace showing `X-Upstream-Secret` attached only on the server hop."
  - "Click **Use Remaining Calls & Hit Quota Cap** to consume the rest of the session budget and trigger an atomic SQLite `429 quota_exceeded` block."
  - "Click **Test Wrong Origin & Tampered Signature** to verify that untrusted origins fail with `403 origin_denied` and altering 1 signature byte fails with `401 invalid_signature` before the server parses token JSON."
  - "Click **Test Direct Backend Block & Mint Limit** to confirm direct backend requests fail with `403` and rapid minting hits `429 mint_rate_limited`."
  - "In the **Anti-`curl` Spoofing Lab**, leave every switch off and click **Run `curl -H \"Origin: ...\"` Spoof**: the Worker replays a raw `curl` request against the live policy and returns `200` with a 25-call / 600-second session plus a leaked upstream call. Copy the generated `curl` command and run it from a terminal to reproduce it."
  - "Turn on **Tight Server Caps** and rerun: the same request is clamped to 2 calls / 30 seconds (`serverCapped: true`). Turn on **Browser Attestation + Fetch Metadata** or **Adaptive PoW** and the mint fails with `403 fetch_metadata_denied`, `attestation_required`, or `pow_required`."
  - "Click **Steal Token & Replay in curl Without DPoP Key**: a plain bearer token replays with `200`. With the **DPoP** switch on, the same replay fails with `401 dpop_required`, and an attacker-signed proof fails with `401 dpop_jkt_mismatch`. **Replay Same DPoP Proof Twice** shows `401 dpop_replay_detected` from the SQLite `dpop_jtis` table."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
  - title: "on-device"
    href: "/on-device/"
hypothesis:
  claim: "Origin-verified, short-lived HMAC-SHA256 tokens metered in SQLite Durable Objects keep static keys out of browser code, and adding server caps, a global spend breaker, attestation, and DPoP sender-constrained tokens turns an Origin-only gate that `curl` bypasses into a bounded, measurable anonymous budget."
  confirm_signal: "With only Origin checked, the live `curl` spoof returns `200`; each enabled layer changes the result to a bounded `200` (`serverCapped: true`), `403` (`fetch_metadata_denied`, `attestation_required`, `pow_required`), `401` (`dpop_required`, `dpop_jkt_mismatch`, `dpop_replay_detected`), or `429` (`mint_rate_limited`, `global_budget_exhausted`), while browser calls from the page keep working."
  falsify_signal: "A scripted client that runs a real browser engine, solves the Proof-of-Work, forges Fetch Metadata, and generates its own DPoP key can still mint capped anonymous sessions. Only per-user identity (passkeys), a real Turnstile challenge plus edge bot scoring, or removing the shared key altogether closes that path."
glossary:
  - term: "HTTP Origin header"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin"
    summary: "A request header naming the scheme, host, and port of the calling page. Browsers set it and page JavaScript cannot override it; `curl` can send any value."
  - term: "Forbidden request header"
    href: "https://developer.mozilla.org/en-US/docs/Glossary/Forbidden_request_header"
    summary: "The Fetch rule that stops page JavaScript from setting `Origin` and `Sec-*` headers. It binds browsers only."
  - term: "RFC 9449 DPoP"
    href: "https://www.rfc-editor.org/rfc/rfc9449"
    summary: "Demonstrating Proof of Possession: every request carries an ES256-signed JWT covering method, URL, time, a single-use `jti`, and the access token hash, so a copied token without the private key is rejected."
  - term: "Non-extractable CryptoKey"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable"
    summary: "A WebCrypto key generated with `extractable: false`; the page can call `sign()` but `exportKey()` fails, so the key bytes cannot be moved into a script."
  - term: "RFC 7638 JWK thumbprint"
    href: "https://www.rfc-editor.org/rfc/rfc7638"
    summary: "A SHA-256 hash of a public key's canonical JSON, stored in the token's `cnf.jkt` claim to bind the session to one key."
  - term: "Cloudflare Turnstile"
    href: "https://developers.cloudflare.com/turnstile/"
    summary: "A browser challenge whose one-time token the server redeems at Siteverify. The lab implements the same issue-then-redeem contract and runs a labelled demo mode when no Turnstile secret is configured."
  - term: "RFC 9576 Privacy Pass"
    href: "https://www.rfc-editor.org/rfc/rfc9576"
    summary: "An architecture of attesters, issuers, and origins exchanging unlinkable single-use tokens, so a site can require proof of a real client without tracking it."
  - term: "Fetch Metadata request headers"
    href: "https://developer.mozilla.org/en-US/docs/Glossary/Fetch_metadata_request_header"
    summary: "`Sec-Fetch-Site`, `Sec-Fetch-Mode`, and `Sec-Fetch-Dest` describe how a browser request started. Useful for filtering naive scripts, forgeable outside a browser."
  - term: "HMAC-SHA256 (SubtleCrypto)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign"
    summary: "A keyed message authentication code used to verify that a token's raw bytes are intact before parsing any claims inside it."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Single-threaded stateful edge instances with embedded SQLite storage that prevent concurrent requests from racing past a quota, a budget, or a replay table."
  - term: "SHA-256 Proof-of-Work (SubtleCrypto.digest)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest"
    summary: "A hash puzzle solved in browser JavaScript; adaptive mode raises it from 14 to 18 leading zero bits as mint volume rises."
open_questions:
  - "How much abuse does a real Turnstile challenge plus `request.cf.botManagement` JA4 scoring remove compared with the demo-mode Fetch Metadata attestation shown here?"
  - "Should the DPoP key persist in IndexedDB across reloads (still non-extractable) so a returning visitor keeps one binding, or does per-load rotation limit tracking better?"
  - "Where should the global spend breaker trip for a real paid API, and how should the page explain the outage to visitors when an attacker drains it?"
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
  - date: "2026-12-02"
    summary: "Added the Anti-`curl` Spoofing Lab: server-enforced anonymous caps (`serverCapped`), a global `global:anonymous-budget` spend breaker (`429 global_budget_exhausted`), adaptive 14 to 18-bit PoW, a Fetch Metadata gate, single-use `/api/session/attest` attestation with Turnstile Siteverify and JA4 hooks, RFC 9449 DPoP with a non-extractable P-256 key (`cnf.jkt`, `ath`, SQLite `dpop_jtis` replay table), a live `/api/simulate/curl-spoof` endpoint with copyable `curl` commands, and a 6-tier comparison matrix."
  - date: "2026-12-02"
    summary: "Added DocPulse at `/app`, a release-note and PR risk auditor built on the proxy. Each audit session redeems a single-use attestation, binds to a non-extractable P-256 DPoP key, and sends DPoP-signed `/api/proxy/infer` calls; a Zero-Key Proof drawer shows the key properties, granted budget, proof claims, and the Worker-side upstream credential trace."
related_labs:
  - title: "passkey attenuated capabilities"
    href: "/labs/delegated-authority/passkey-agent-caps/"
    note: "Adds explicit hardware-backed user presence and per-tool dollar limits, the tier-5 answer in the comparison matrix."
  - title: "custodian narrow mcp gateway"
    href: "/labs/delegated-authority/custodian-narrow-mcp-gateway/"
    note: "Pairs edge secret custody with a narrow 4-tool MCP surface and dual ECDSA P-256 proofs."
  - title: "x402 micropayment rail"
    href: "/labs/agent-bridges-and-discovery/x402-micropayment-rail/"
    note: "A zero-shared-key alternative: the caller pays per request over HTTP 402 instead of spending the operator's budget."
live_url: "https://keyless-browser-proxy.kinlan-test.workers.dev"
demo_app_url: "https://keyless-browser-proxy.kinlan-test.workers.dev/app"
demo_app_label: "Open DocPulse app (/app)"
repo_url: "https://github.com/PaulKinlan/keyless-browser-proxy"
embed_height: 740
embed_allow: "clipboard-write"
primitives:
  - "Cloudflare Workers"
  - "Durable Objects SQLite"
  - "Durable Object Alarms"
  - "Origin Verification"
  - "HMAC-SHA256 Ephemeral Tokens"
  - "Proof-of-Work Gate"
  - "RFC 9449 DPoP"
  - "Non-Extractable CryptoKey"
  - "Fetch Metadata"
  - "Turnstile / Privacy Pass Attestation"
  - "Global Spend Circuit Breaker"
graduated_post: ""
---

## Under the hood

[Keyless Browser Proxy](https://keyless-browser-proxy.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/keyless-browser-proxy)) splits public browser requests from secret upstream credentials using two SQLite-backed Durable Objects:

- **`MintRateLimiter` (session-creation gate):** validates the request `Origin` (failing closed with `403` if both `Origin` and `Referer` are absent), enforces a 6-session / 60-second window per Origin+IP (`429` with `Retry-After`), and stores the visitor's defense switches, Proof-of-Work challenges, and single-use attestations.
- **`QuotaLedger` (per-session verifier and counter):** stores a 256-bit random HMAC secret that never leaves the Durable Object, checks the HMAC-SHA256 signature over raw base64url token bytes before parsing any JSON, atomically increments `used_calls` via SQLite `UPDATE ... WHERE used_calls < max_calls RETURNING`, and schedules `alarm()` to purge expired storage.
- **Worker-only upstream secret hop:** only after `QuotaLedger` commits a quota debit does the Worker attach `X-Upstream-Secret` on the internal backend request and return a SHA-256 prefix trace confirming zero secret bytes reach browser JavaScript.

## Why `Origin` alone fails

The Fetch Standard lists `Origin` as a [forbidden request header](https://developer.mozilla.org/en-US/docs/Glossary/Forbidden_request_header). That rule stops a malicious website, running in a normal browser, from pretending to be `aifoc.us`. It does nothing for clients that are not browsers. This command mints a session against an Origin-only policy:

```sh
curl -i -X POST 'https://keyless-browser-proxy.kinlan-test.workers.dev/api/session/mint' \
  -H 'Origin: https://keyless-browser-proxy.kinlan-test.workers.dev' \
  -H 'Content-Type: application/json' \
  --data '{"maxCalls":25,"ttlSec":600}'
```

The lab's `POST /api/simulate/curl-spoof` endpoint builds the same request inside the Worker (forged `Origin`, `curl` User-Agent, no `Sec-Fetch-*`, no DPoP, no attestation), routes it through the real mint and proxy handlers under your current switches, and reports the exact status, the blocking layer, and a copyable command.

## The layers, and what each one leaves open

| Layer | What the Worker checks | What still gets through |
| --- | --- | --- |
| Server caps + global breaker | Clamps anonymous sessions to 2 calls / 30 s regardless of the request body (`serverCapped: true`); one `global:anonymous-budget` Durable Object caps mints across all IPs (`429 global_budget_exhausted`). | Attackers still get the capped budget; draining the breaker denies real visitors until the window resets. |
| Adaptive Proof-of-Work | SHA-256 difficulty rises 14 → 16 → 18 bits as mints in the window rise; stale low-difficulty challenges fail with `pow_insufficient_difficulty`. | Scripts can solve it; it multiplies their CPU cost by 4 per step. |
| Fetch Metadata | `Sec-Fetch-Site: same-origin` (or a trusted `aifoc.us` embed) and `Sec-Fetch-Mode: cors`. | `curl -H "Sec-Fetch-Site: same-origin"` passes. Defense in depth only. |
| Browser attestation | `POST /api/session/attest` issues a single-use, origin-bound, HMAC-signed token redeemed once at mint. With `TURNSTILE_SECRET_KEY` set, issuance requires a [Turnstile Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) success; zones with Bot Management also reject low `request.cf.botManagement.score` and can use the JA4 TLS fingerprint. | This deployment has no Turnstile secret, so attestation runs in a labelled Fetch Metadata demo mode that `curl` can satisfy. |
| DPoP | The page generates a P-256 key with `crypto.subtle.generateKey(..., false, ["sign", "verify"])`. Mint binds the session to its RFC 7638 thumbprint (`cnf.jkt`); every proxy call needs a fresh ES256 proof with matching `htm`, `htu`, `iat`, `ath`, and an unused `jti`. | A script can mint its own DPoP-bound session with its own key. DPoP stops stolen-token replay, not minting. XSS on the real origin can still call `sign()`. |

For per-user presence the next step is the [passkey attenuated capabilities lab](/labs/delegated-authority/passkey-agent-caps/). For removing the shared key entirely, see [x402 per-request payment](/labs/agent-bridges-and-discovery/x402-micropayment-rail/) and running models [on-device](/on-device/).

## DocPulse: the same pipeline as a product

[DocPulse](https://keyless-browser-proxy.kinlan-test.workers.dev/app) is a release-note and pull-request risk auditor that runs on this Worker with no API key in the page. Paste a changelog (or pick one of three sample PRs), choose an audit mode, and click **Run Security Audit**. Behind that one button the page generates a non-extractable P-256 key, redeems a single-use attestation from `/api/session/attest`, mints a DPoP-bound session the server sizes, and sends each audit to `/api/proxy/infer` with a fresh DPoP proof. The **Zero-Key Proof** drawer shows `extractable=false`, the key thumbprint the session is bound to, the granted calls and lifetime, the last proof's `htm` / `htu` / `ath` claims, and the SHA-256 prefix of the upstream credential the Worker attached.
