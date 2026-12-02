---
title: "agent well-known audit lab"
seotitle: "Agent Well-Known Audit Lab"
description: "12 live non-stub agent discovery endpoints backed by a SQLite WellKnownKeyStore Durable Object, 5 intentionally broken test fixtures, an HTTP QUERY skill filter, and an SSRF-hardened WebCrypto auditor."
date: 2026-12-02T09:11:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Agent discovery specs have proliferated across a dozen paths—`/agents.md`, `/llms.txt`, `/.well-known/agent-card.json`, `/.well-known/mcp.json`, `/.well-known/oauth-protected-resource`, `/.well-known/http-message-signatures-directory`, `/.well-known/web-island.json`, `/.well-known/agent-skills/index.json`, and `/.well-known/aipref`—yet real deployments break silently on SPA HTML soft-404s, mismatched SHA-256 skill digests, invalid Ed25519 signatures, wrong MIME types, and SSRF redirect traps. Hosting all 12 live endpoints alongside 5 broken fixtures and an SSRF-hardened auditor lets builders verify discovery conformance empirically."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
  - title: "A link is all you need"
    href: "/a-link-is-all-you-need/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
hypothesis:
  claim: "An SSRF-hardened discovery auditor verifying HTTP status, strict MIME/JSON schemas, RFC 9421 Ed25519 signatures, RFC 9530 `Content-Digest`, and `SKILL.md` SHA-256 digests catches silent SPA soft-404s, digest drift, and signature tampering across all 12 well-known agent discovery conventions."
  confirm_signal: "Auditing the lab's own origin passes all 12 live endpoints (including persistent Ed25519 directory verification from `WellKnownKeyStore` and HTTP `QUERY /api/skills/query`), while auditing the 5 broken fixtures flags `/fixtures/soft-404/*`, `/fixtures/bad-digest/*`, `/fixtures/bad-sig/*`, `/fixtures/bad-mime/*`, and `/fixtures/redirect-loop/*` (including a `302` to `http://127.0.0.1`) deterministically."
  falsify_signal: "Many hosting frameworks return HTTP `200 text/html` catch-all pages for missing `/.well-known/*` files or strip experimental HTTP `QUERY` methods at intermediary proxies, breaking naive parsers that only check `res.ok`."
open_questions:
  - "Which subset of these 12 discovery files will consolidate into a single canonical manifest versus remaining separate `/.well-known/` entries?"
  - "How widely do CDNs and reverse proxies currently pass or reject the draft HTTP `QUERY` method?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + SQLite Durable Object (`WellKnownKeyStore`) serving 12 live non-stub agent discovery endpoints, HTTP `QUERY /api/skills/query`, 5 intentionally broken conformance fixtures, and an SSRF-hardened WebCrypto auditor (`POST /api/audit`)."
related_labs:
  - title: "web bot auth & aipref gate"
    href: "/labs/web-protocols/web-bot-auth-aipref-gate/"
    note: "Enforces `/.well-known/http-message-signatures-directory` and `Content-Usage` on live protected routes."
  - title: "/agents.md vs. mcp onboarding lab"
    href: "/labs/agent-bridges-and-discovery/agents-md-vs-mcp-onboarding-lab/"
    note: "Races `/agents.md` discovery against Streamable HTTP MCP from one shared tool registry."
  - title: "mcp oauth 2.1 handshake lab"
    href: "/labs/agent-bridges-and-discovery/mcp-oauth-handshake-lab/"
    note: "Executes full OAuth 2.1 flows bootstrapped from `/.well-known/oauth-protected-resource`."
live_url: "https://agent-well-known-audit-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/agent-well-known-audit-lab"
embed_height: 780
primitives:
  - "/.well-known/* Agent Discovery (12 Endpoints)"
  - "WebCrypto Ed25519 (WellKnownKeyStore DO)"
  - "RFC 9421 & RFC 9530 Verification"
  - "SHA-256 SKILL.md Digest Check"
  - "HTTP QUERY Method"
  - "SSRF-Hardened Auditor"
graduated_post: ""
---

## What this lab tests

[Agent Well-Known Audit Lab](https://agent-well-known-audit-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/agent-well-known-audit-lab)) hosts **12 live, non-stub agent discovery endpoints** backed by a persistent Ed25519 SQLite Durable Object (`WellKnownKeyStore`):

1. `/agents.md`
2. `/llms.txt`
3. `/.well-known/agent-card.json` (A2A v1.0)
4. `/.well-known/mcp.json` (linked to live `POST /api/mcp`)
5. `/.well-known/oauth-protected-resource` (RFC 9728)
6. `/.well-known/http-message-signatures-directory` (Ed25519 JWKS + RFC 9421 self-signature)
7. `/.well-known/web-island.json`
8. `/.well-known/ai-plugin.json` (linked to `/api/openapi.json`)
9. `/robots.txt`
10. `/.well-known/security.txt` (RFC 9116)
11. `/.well-known/agent-skills/index.json` + `/SKILL.md` (exact WebCrypto SHA-256 match)
12. `/.well-known/aipref` (IETF `Content-Usage`) plus HTTP `QUERY /api/skills/query`

An SSRF-hardened WebCrypto auditor (`POST /api/audit`) blocks private/loopback/metadata IPs, IPv6 literals, non-HTTPS schemes, and unsafe redirect hops, and validates both external HTTPS origins and **5 intentionally broken fixtures** (`/fixtures/soft-404/*`, `/fixtures/bad-digest/*`, `/fixtures/bad-sig/*`, `/fixtures/bad-mime/*`, `/fixtures/redirect-loop/*`).
