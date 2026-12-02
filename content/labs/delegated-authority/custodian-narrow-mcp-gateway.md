---
title: "custodian narrow mcp gateway"
seotitle: "Custodian Narrow MCP Gateway"
description: "Narrow 4-tool Streamable HTTP MCP gateway enforcing dual non-extractable ECDSA P-256 proofs (HumanApprovalKey + AgentSessionKey), SQLite Durable Object nonce/epoch revocation ledger, 6 live red-team attacks, and browser Worker CSP self-verification."
date: 2026-12-02T09:03:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "3. Identity, Permissions & Delegated Authority"
why: "Connecting an agent directly to wide upstream REST or MCP catalogs floods its context window with dozens of schemas while exposing long-lived upstream credentials inside the calling runtime. Replacing wide tool lists with a narrow 4-tool MCP front door (`search_capabilities`, `describe_operation`, `connection_status`, `invoke_operation`), dual human+agent P-256 proofs, atomic epoch/nonce checks, and a CSP-self-verifying browser custodian Worker keeps upstream secrets strictly inside edge custody."
inspiration_posts:
  - title: "calling apis from the browser shouldn't mean exposing keys"
    href: "/dangerous/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
  - title: "building a claw in the browser"
    href: "/building-a-claw-in-the-browser/"
hypothesis:
  claim: "Putting a narrow 4-tool Streamable HTTP MCP gateway in front of fixed allowlisted operations—gated by distinct `HumanApprovalKey` and `AgentSessionKey` ECDSA P-256 proofs, a SQLite Durable Object nonce/epoch ledger, and a browser Worker CSP self-check—blocks credential exfiltration, key collapse, nonce replay, and revoked-epoch calls across all 6 live attack vectors."
  confirm_signal: "Authorized invocations succeed while `UPSTREAM_CANARY_TOKEN` never appears in any response or audit receipt; all 6 live attacks (key collapse `403 KEY_COLLAPSE_FORBIDDEN`, nonce replay, expired/revoked epoch, unallowlisted operation, out-of-bounds arguments, and forged approval signature) fail closed in `CustodianLedger`; and `/workers/secret-custodian.js` verifies `securitypolicyviolation.originalPolicy` before accepting keys."
  falsify_signal: "If a browser engine fails to enforce Worker script CSP headers (allowing the self-check fetch to succeed), the custodian Worker refuses key admission rather than running with silent egress exposure, and narrowing every operation through 4 generic MCP tools adds discovery round-trips compared to static tool schemas."
open_questions:
  - "How many allowlisted operations can live behind `search_capabilities` + `describe_operation` before retrieval precision drops for smaller local models?"
  - "How should epoch revocation propagate offline across cached Worker delegates without requiring a synchronous ledger round-trip on read-only operations?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Streamable HTTP 4-tool MCP gateway (`/mcp`, `2025-03-26`), dual non-extractable WebCrypto ECDSA P-256 proofs (`HumanApprovalKey` + `AgentSessionKey` with RFC 7638 thumbprint separation), SQLite Durable Object `CustodianLedger`, 6 live red-team attacks, and `/workers/secret-custodian.js` runtime `securitypolicyviolation.originalPolicy` self-check."
related_labs:
  - title: "passkey attenuated capabilities"
    href: "/labs/delegated-authority/passkey-agent-caps/"
    note: "Tests hardware WebAuthn Level 3 PRF key wrapping and cumulative dollar spend caps."
  - title: "keyless browser proxy"
    href: "/labs/delegated-authority/keyless-browser-proxy/"
    note: "Holds upstream secrets at the Worker edge behind origin-bound ephemeral HMAC quotas."
  - title: "csp & iframe sandbox studio"
    href: "/labs/browser-containment/csp-iframe-sandbox-studio/"
    note: "Benchmarks Dedicated Worker CSP enforcement across 4 real browser topologies."
  - title: "mcp oauth 2.1 handshake lab"
    href: "/labs/agent-bridges-and-discovery/mcp-oauth-handshake-lab/"
    note: "Exercises RFC 9728/8414/8707 OAuth 2.1 discovery and PKCE S256 token issuance for MCP servers."
live_url: "https://custodian-narrow-mcp-gateway.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/custodian-narrow-mcp-gateway"
embed_height: 780
primitives:
  - "Streamable HTTP MCP (4-Tool Surface)"
  - "crypto.subtle ECDSA P-256 (Dual Proofs)"
  - "RFC 7638 JWK Thumbprints"
  - "Dedicated Worker CSP Self-Check"
  - "Durable Object SQLite (CustodianLedger)"
graduated_post: ""
---

## What this lab tests

[Custodian Narrow MCP Gateway](https://custodian-narrow-mcp-gateway.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/custodian-narrow-mcp-gateway)) combines a narrow 4-tool Streamable HTTP MCP gateway (`search_capabilities`, `describe_operation`, `connection_status`, `invoke_operation` at `/mcp`) with edge credential custody and browser-side Worker CSP verification:

- **Dual ECDSA P-256 WebCrypto proofs** — `HumanApprovalKey` signs `{ agentJwkThumbprint, allowedOps, maxCalls, epoch, exp }` while `AgentSessionKey` signs the SHA-256 digest of `{ opId, argsJson, nonce, epoch, ts }`. Reusing the same key for both roles fails closed with `403 KEY_COLLAPSE_FORBIDDEN`.
- **SQLite Durable Object `CustodianLedger`** — Enforces monotonic `revocationEpoch`, atomic single-use `consumed_nonces`, metadata-allowlisted audit rows, and edge-only injection of `UPSTREAM_CANARY_TOKEN` (exposed only as a non-reversible SHA-256 fingerprint).
- **6 live red-team attacks & Worker CSP self-check** — Exercises replay, epoch revocation, key collapse, scope escalation, argument tampering, and forged approvals against the real ledger, while `/workers/secret-custodian.js` probes a blocked URL and verifies `securitypolicyviolation.originalPolicy` (`default-src 'none'; script-src 'self'; connect-src 'self'`) before accepting `AgentSessionKey`.
