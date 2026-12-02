---
title: "delegated authority & keyless execution"
seotitle: "Delegated Authority & Keyless Execution — Labs"
description: "How browser apps and automated tools can call paid APIs, enforce spend and scope caps, audit device permissions, and use MCP gateways without exposing static API keys or broad cookies."
date: 2026-12-01T10:04:00Z
track_order: 4
layer: "3. Identity, Permissions & Delegated Authority"
---

Static API keys in frontend JavaScript and ambient browser cookies both fail when you want a web page or an automated tool to perform a narrow task on a user's behalf: a leaked key or hijacked session carries the full privileges of the account.

This track tests four complementary patterns built on standard Web APIs ([`SubtleCrypto`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto), [WebAuthn Level 3 PRF](https://www.w3.org/TR/webauthn-3/#prf-extension), [`Permissions-Policy`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Permissions-Policy), and [`ReportingObserver`](https://developer.mozilla.org/en-US/docs/Web/API/ReportingObserver)) paired with stateful [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/):

- **Keyless public demos:** keeping upstream API keys exclusively on an edge Worker behind origin-locked short-lived tokens and SQLite call caps.
- **Hardware-capped delegations:** minting short-lived, scope- and dollar-capped ECDSA P-256 permissions wrapped with a passkey and bound to each HTTP request's exact method, URL, and body digest.
- **Replayable permission audits:** capturing live browser permission states, HTTP `Permissions-Policy` frame blocks, and silent reporting gaps into portable `.jsonl` traces you can replay offline against stricter rules.
- **Zero-key narrow MCP gateways:** replacing wide REST catalogs with 4 fixed [Model Context Protocol](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports) tools gated by separate human and agent signing keys, instant epoch revocation, and a browser Worker CSP self-check.
