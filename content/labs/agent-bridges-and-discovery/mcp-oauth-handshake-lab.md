---
title: "mcp oauth 2.1 handshake lab"
seotitle: "MCP OAuth 2.1 Handshake Lab"
description: "Live 6-step MCP OAuth 2.1 (2025-11-25) workbench and 5 red-team attacks testing RFC 9728 protected-resource metadata, RFC 8414 discovery, Unsigned/Signed DCR vs. HTTPS CIMD, WebCrypto PKCE S256 burn-before-check codes, RFC 8707 audience binding, and SQLite refresh-token family revocation."
date: 2026-12-02T09:08:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Connecting AI agents to remote [Model Context Protocol (MCP)](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) servers without pasting long-lived API keys chains six specifications together: [RFC 9728 Protected Resource Metadata](https://www.rfc-editor.org/rfc/rfc9728), [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) server metadata, Dynamic Client Registration (DCR) vs. HTTPS Client ID Metadata Documents (CIMD), [OAuth 2.1 + PKCE (RFC 7636)](https://www.rfc-editor.org/rfc/rfc7636), [RFC 8707 Resource Indicators](https://www.rfc-editor.org/rfc/rfc8707), and refresh-token reuse revocation. Skipping a single check quietly opens cross-server token replay, clickjacked consent, or forged client names."
enables: "Standard browser OAuth 2.1 + PKCE delegation for remote MCP tools—letting users grant scoped access to `/mcp/docs` or `/mcp/billing` with one approval click, zero copied API secrets, zero server-side client-registration bloat, and automatic token-family revocation if a refresh token is replayed."
how_it_works:
  - "**Pick a client identity mode and target resource** (`/mcp/docs`, `/mcp/billing`, or `/mcp`) comparing Unsigned stateless DCR (`c_<b64url>`), HMAC-Signed DCR (`cs_<b64url>.<sig>`), and origin-verified HTTPS CIMD (`/cimd/valid-client.json`)."
  - "**Run the 6-step handshake** (either all at once or hop by hop) from unauthenticated `401 WWW-Authenticate` discovery through WebCrypto `S256` PKCE authorization, single-use code exchange, and an authorized MCP `tools/call`."
  - "**Fire all 5 live red-team attacks** to test spent refresh-token family revocation, bad-PKCE burn-before-check code destruction, RFC 8707 cross-resource token replay (`/mcp/docs` -> `/mcp/billing`), opaque-iframe cross-origin DNS rebinding (`403`), and unsigned DCR name spoofing vs. CIMD validation."
  - "**Inspect the Live HTTP Wire Trace and `OAuthLedger` SQLite Durable Object** to verify every header, CSP `frame-ancestors 'none'` consent lock, and hashed token-family state transition."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Combining RFC 9728 path-scoped discovery, WebCrypto PKCE `S256` with burn-before-check codes, RFC 8707 `resource` audience binding (`/mcp/docs` vs. `/mcp/billing`), `frame-ancestors 'none'` consent CSP, and SQLite refresh-token family revocation prevents cross-resource replay, code interception, and clickjacked consent—while origin-verified CIMD closes unsigned DCR consent-name spoofing."
  confirm_signal: "Authorized handshakes complete all 6 steps cleanly against `OAuthLedger`, while replaying a `/mcp/docs` Bearer token on `/mcp/billing` fails with `401 RFC8707_RESOURCE_MISMATCH`, replaying a rotated refresh token revokes the entire token family in SQLite, a bad PKCE verifier burns the code before retry, spoofed CIMD fails validation, and opaque-origin DNS-rebinding POSTs fail with `403`."
  falsify_signal: "Stateless unsigned DCR (`c_<b64url>`) eliminates client-registration database rows at the cost of allowing any caller to forge an arbitrary `client_name` offline, and full OAuth redirect flows add latency and consent friction for short-lived agent tool sessions."
glossary:
  - term: "MCP Authorization (2025-11-25)"
    href: "https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization"
    summary: "Model Context Protocol specification defining OAuth 2.1 discovery, client identity, and resource-scoped access for remote HTTP MCP servers."
  - term: "RFC 9728 Protected Resource Metadata"
    href: "https://www.rfc-editor.org/rfc/rfc9728"
    summary: "Standard `/.well-known/oauth-protected-resource` document pointed to by `WWW-Authenticate` so clients discover the right authorization server per MCP path."
  - term: "RFC 8414 Authorization Server Metadata"
    href: "https://www.rfc-editor.org/rfc/rfc8414"
    summary: "Discovery document advertising authorize, token, and registration routes plus supported PKCE challenge methods (`S256`)."
  - term: "OAuth 2.1 + PKCE (RFC 7636)"
    href: "https://www.rfc-editor.org/rfc/rfc7636"
    summary: "Proof Key for Code Exchange using a WebCrypto SHA-256 challenge so an intercepted authorization code cannot be redeemed without the original verifier."
  - term: "RFC 8707 Resource Indicators"
    href: "https://www.rfc-editor.org/rfc/rfc8707"
    summary: "OAuth extension binding access tokens to a single target audience URL so a `/mcp/docs` token cannot be replayed against `/mcp/billing`."
  - term: "Dynamic Client Registration (RFC 7591) & CIMD"
    href: "https://www.rfc-editor.org/rfc/rfc7591"
    summary: "Dynamic registration lets agents mint client IDs on the fly, whereas Client ID Metadata Documents tie `client_id` directly to a verifiable HTTPS JSON document."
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
    note: "Compares MCP transport handshake overhead and live LLM accuracy against zero-install `/agents.md` discovery."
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

## Under the hood

[MCP OAuth 2.1 Handshake Lab](https://mcp-oauth-handshake-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/mcp-oauth-handshake-lab)) executes the MCP OAuth 2.1 (`2025-11-25`) handshake end to end inside a Cloudflare Worker (`src/router.ts`, `src/oauth-core.ts`) backed by a SQLite Durable Object (`OAuthLedger`) that stores only SHA-256 digests of codes, access tokens, and refresh tokens:

- **Discovery & Client Identity** — Serves [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) `/.well-known/oauth-protected-resource` (including path-insertion routes for `/mcp/docs` and `/mcp/billing`), [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) `/.well-known/oauth-authorization-server`, valid vs. spoofed Client ID Metadata Documents (`/cimd/valid-client.json`, `/cimd/spoofed-client.json`), and `POST /oauth/register` comparing unsigned DCR (`c_<b64url>`), HMAC-signed DCR (`cs_<b64url>.<sig>`), and HTTPS CIMD URL matching.
- **Consent, PKCE & Token Family Lifecycle** — Serves `/oauth/authorize` with `frame-ancestors 'none'` and same-origin CSRF checks, verifies WebCrypto `S256` PKCE after atomically burning the authorization code in SQLite (preventing brute-force retries), binds tokens to their [RFC 8707](https://www.rfc-editor.org/rfc/rfc8707) `resource` audience, and revokes the entire `token_families` lineage whenever a spent refresh token is replayed.
- **Protected MCP Execution & DNS-Rebinding Defense** — Checks `Origin`/`Host` (`403` tested live from `<iframe sandbox="allow-scripts" src="/probe/rebind-frame">`), emits `401` with `WWW-Authenticate: Bearer resource_metadata="..."`, and enforces audience-scoped JSON-RPC 2.0 `tools/call` across `/mcp`, `/mcp/docs`, and `/mcp/billing`.
