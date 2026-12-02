---
title: "agent discovery, auth & protocol bridges"
seotitle: "9. Agent Discovery, Auth & Protocol Bridges — Labs"
description: "Seven live labs testing how websites and external AI agents discover each other, authenticate with OAuth 2.1, bridge browser MessagePorts and ACP sessions, block personal-context leaks, search WebMCP tools safely, and settle HTTP 402 micropayments."
date: 2026-12-02T09:00:00Z
track_order: 9
layer: "9. Agent Discovery, Auth & Protocol Bridges"
---

Connecting external AI agents and user-owned models to arbitrary websites opens up a web where visitors bring their own personal agent instead of creating isolated chatbot accounts on every site, websites expose structured tools without bespoke N×M integrations, and paid endpoints settle per request instead of behind subscription walls.

Making that work safely requires solving **six distinct protocol boundaries**, tested here across **seven live labs** running on Cloudflare Workers and SQLite Durable Objects:

1. **Zero-install discovery** — comparing plain HTTP [`/agents.md`](/labs/agent-bridges-and-discovery/agents-md-vs-mcp-onboarding-lab/) against [Streamable HTTP MCP](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports) (both wire-only floors and live LLM head-to-head runs) and auditing 12 live [RFC 8615 `/.well-known/`](https://www.rfc-editor.org/rfc/rfc8615) discovery documents.
2. **Browser-safe OAuth 2.1 delegation** — executing [OAuth 2.1 + PKCE (RFC 7636)](https://www.rfc-editor.org/rfc/rfc7636), [RFC 9728 Protected Resource Metadata](https://www.rfc-editor.org/rfc/rfc9728), [RFC 8707 Resource Indicators](https://www.rfc-editor.org/rfc/rfc8707), and refresh-token reuse revocation without copied API keys.
3. **Scoped browser bridges** — handing off single-tool [`MessagePort`](https://developer.mozilla.org/en-US/docs/Web/API/MessagePort) channels, navigating [Storage Partitioning](https://developer.mozilla.org/en-US/docs/Web/Privacy/State_Partitioning), framing binary streams, and mediating [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) sessions with SSE `Last-Event-ID` resume.
4. **Reverse-exfiltration firewalls** — stopping an untrusted website from extracting private off-site user data when a visitor bridges a personal ACP agent into a page.
5. **Cross-site tool search & schema-drift defense** — indexing [WebMCP](https://webmachinelearning.github.io/webmcp/) tools dynamically across dozens of sites while pinning canonical SHA-256 schema hashes against post-discovery rug-pulls.
6. **Per-request micropayments** — settling single-shot and streaming metered responses over HTTP `402 Payment Required` with [x402 v2](https://www.x402.org/) and WebCrypto ECDSA P-256 signatures.
