---
title: "mcp oauth 2.1 handshake lab"
seotitle: "MCP OAuth 2.1 Handshake Lab"
description: "End-to-end MCP OAuth 2.1 (2025-11-25) workbench implementing RFC 9728 protected-resource metadata, RFC 8414 discovery, stateless unsigned vs. HMAC-signed DCR, CIMD verification, WebCrypto PKCE S256, RFC 8707 resource binding, refresh-token reuse family revocation, and DNS-rebinding Origin checks."
date: 2026-12-02T09:08:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "The MCP OAuth 2.1 specification layers RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, Dynamic Client Registration (DCR) vs. Client ID Metadata Documents (CIMD), PKCE `S256`, RFC 8707 `resource` audience binding, and DNS-rebinding defenses into one sequence where subtle implementation mistakes quietly turn into confused-deputy or cross-server token-replay bugs. Running every step live against a SQLite Durable Object exposes each failure mode directly."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Enforcing RFC 9728 path-scoped discovery, WebCrypto PKCE `S256` with burn-before-check codes, RFC 8707 `resource` audience binding (`/mcp/docs` vs. `/mcp/billing`), `frame-ancestors 'none'` consent pages, and SQLite refresh-token reuse family revocation prevents cross-resource token replay, code interception, and clickjacked consent."
  confirm_signal: "Authorized flows complete discovery through `POST /mcp{/docs,/billing}` cleanly, while replaying a `/mcp/docs` token against `/mcp/billing` rejects on RFC 8707 audience mismatch, replaying a rotated refresh token revokes the entire token family in `OAuthLedger`, spoofed CIMD metadata fails validation, and cross-origin DNS-rebinding requests fail with `403`."
  falsify_signal: "Unsigned stateless DCR (`c_<b64url>`) allows arbitrary client registration without origin attestation compared with HMAC-signed DCR or verified CIMD documents, and multi-hop OAuth redirects add substantial latency and UX friction for short-lived agent tool sessions."
open_questions:
  - "How quickly can MCP clients migrate from open Dynamic Client Registration to origin-verified Client ID Metadata Documents (CIMD)?"
  - "Where should consent boundaries sit when one host orchestrates calls across five separate OAuth-protected MCP servers?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed full MCP OAuth 2.1 (`2025-11-25`) Worker + SQLite Durable Object (`OAuthLedger`) implementing RFC 9728 path-insertion metadata, RFC 8414 discovery, unsigned/HMAC-signed DCR + valid/spoofed CIMD fixtures, `frame-ancestors 'none'` consent CSP, WebCrypto `S256` PKCE burn-before-check codes, RFC 8707 audience checks across `/mcp/docs` and `/mcp/billing`, refresh-token family revocation, and `Origin`/`Host` DNS-rebinding guards."
related_labs:
  - title: "custodian narrow mcp gateway"
    href: "/labs/delegated-authority/custodian-narrow-mcp-gateway/"
    note: "Tests narrow 4-tool MCP custody with dual ECDSA P-256 proofs instead of bearer OAuth tokens."
  - title: "/agents.md vs. mcp onboarding lab"
    href: "/labs/agent-bridges-and-discovery/agents-md-vs-mcp-onboarding-lab/"
    note: "Compares MCP transport handshake overhead against zero-install `/agents.md` discovery."
  - title: "agent well-known audit lab"
    href: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/"
    note: "Audits `/.well-known/oauth-protected-resource` alongside 11 other well-known agent endpoints."
live_url: "https://mcp-oauth-handshake-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/mcp-oauth-handshake-lab"
embed_height: 780
primitives:
  - "OAuth 2.1 (PKCE S256)"
  - "RFC 9728 Protected Resource Metadata"
  - "RFC 8414 Authorization Server Metadata"
  - "RFC 8707 Resource Indicators"
  - "DCR & Client ID Metadata Documents (CIMD)"
  - "Durable Object SQLite (OAuthLedger)"
graduated_post: ""
---

## What this lab tests

[MCP OAuth 2.1 Handshake Lab](https://mcp-oauth-handshake-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/mcp-oauth-handshake-lab)) executes the MCP OAuth 2.1 (`2025-11-25`) flow end to end against a Cloudflare Worker and SQLite Durable Object (`OAuthLedger`) without mocks:

- **Discovery & Registration** — Serves [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) `/.well-known/oauth-protected-resource` (including path-insertion routes for `/mcp/docs` and `/mcp/billing`), [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) `/.well-known/oauth-authorization-server`, valid vs. spoofed Client ID Metadata Documents (`/cimd/valid-client.json`, `/cimd/spoofed-client.json`), and `POST /oauth/register` comparing unsigned DCR (`c_<b64url>`), HMAC-signed DCR (`cs_<b64url>.<sig>`), and CIMD verification.
- **Consent, PKCE & Token Lifecycle** — Enforces `frame-ancestors 'none'` and same-origin CSRF validation on `/oauth/authorize`, WebCrypto `S256` PKCE with burn-before-check single-use authorization codes, [RFC 8707](https://www.rfc-editor.org/rfc/rfc8707) `resource` audience binding, and SQLite refresh-token reuse family revocation.
- **Protected MCP Execution** — Enforces `Origin`/`Host` DNS-rebinding checks (`403`), `WWW-Authenticate: Bearer resource_metadata="..."` (`401`), and scoped JSON-RPC 2.0 execution across `/mcp`, `/mcp/docs`, and `/mcp/billing`.
