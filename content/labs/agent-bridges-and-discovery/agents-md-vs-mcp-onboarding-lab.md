---
title: "/agents.md vs. mcp onboarding lab"
seotitle: "/agents.md vs. MCP Onboarding Lab"
description: "Live transport race comparing zero-install GET /agents.md + HTTP endpoints against Streamable HTTP JSON-RPC 2.0 MCP from one shared tool registry, plus a Naive vs. Hardened human-verification vulnerability toggle and prompt-injection canary check."
date: 2026-12-02T09:07:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Publishing tools for automated agents currently splits between lightweight markdown instructions over plain HTTP (`/agents.md` + REST endpoints) and stateful Streamable HTTP JSON-RPC 2.0 MCP servers. Running both protocols against the exact same `SUMMIT_TOOLS` registry—while reproducing real human-verification bypass bugs and prompt-injection payloads—measures exact round-trip, byte, token, and security tradeoffs."
inspiration_posts:
  - title: "hyper content negotiation"
    href: "/hyper-content-negotiation/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "For 1-shot and short multi-step web onboarding workflows, plain HTTP discovery (`GET /agents.md` + `POST /api/tools/:name`) consumes fewer round trips and bootstrap tokens than full Streamable HTTP MCP handshakes, while both transports require identical server-side human-verification cookies/PINs and closed schema allowlists to resist bypasses and prompt injection."
  confirm_signal: "The live side-by-side transport race measures lower bootstrap round-trips and wire bytes for `/agents.md` on 1-shot and 3-step flows (amortizing over 10-call polling), Hardened Mode blocks the unauthenticated `CDS-for-Agents` self-verify bypass with `HttpOnly; SameSite=Lax` cookies, Owner PIN verification, `Origin` checks, and `429` lockouts, and poisoned `/agents.md?canary=1` inputs fail closed against strict server-side tool allowlists."
  falsify_signal: "Multi-step stateful workflows needing structured resource subscriptions (`resources/list`, `resources/read`) or standardized machine-validated JSON Schemas favor MCP's formal wire contract over prose-parsed `/agents.md` files, and Naive Mode proves how trusting unauthenticated verification links leaks PII and permits agent self-verification."
open_questions:
  - "At what workflow step count or tool-catalog size does MCP's typed `tools/list` contract overtake `/agents.md` on total token efficiency and error rate?"
  - "Can `/agents.md` embed machine-verifiable digests or JSON Schema blocks without drifting from the underlying HTTP route handlers?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + SQLite Durable Object (`OnboardingLedger`) single-sourced from `SUMMIT_TOOLS`, comparing `GET /agents.md` + `POST /api/tools/:name` against Streamable HTTP `POST /mcp` across 1-shot, 3-step, and 10-call workflows alongside Naive vs. Hardened human-verification checks and `/agents.md?canary=1` prompt-injection gating."
related_labs:
  - title: "agent well-known audit lab"
    href: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/"
    note: "Audits `/agents.md`, `/llms.txt`, `/.well-known/mcp.json`, and 9 other agent discovery documents."
  - title: "mcp oauth 2.1 handshake lab"
    href: "/labs/agent-bridges-and-discovery/mcp-oauth-handshake-lab/"
    note: "Tests full OAuth 2.1 RFC 9728/8414/8707 PKCE authentication in front of Streamable HTTP MCP."
  - title: "webmcp intent registry lab"
    href: "/labs/agent-bridges-and-discovery/webmcp-intent-registry-lab/"
    note: "Measures dynamic retrieval vs. full `tools/list` token budgets across 2 to 60 connected sites."
live_url: "https://agents-md-vs-mcp-onboarding-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/agents-md-vs-mcp-onboarding-lab"
embed_height: 780
primitives:
  - "/agents.md Discovery"
  - "Streamable HTTP MCP (JSON-RPC 2.0)"
  - "HttpOnly SameSite=Lax Owner Proof"
  - "Strict Tool Allowlist & Schema Gate"
  - "Durable Object SQLite (OnboardingLedger)"
graduated_post: ""
---

## What this lab tests

[/agents.md vs. MCP Onboarding Lab](https://agents-md-vs-mcp-onboarding-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/agents-md-vs-mcp-onboarding-lab)) serves both zero-install HTTP onboarding (`GET /agents.md` + `POST /api/tools/:name`) and Streamable HTTP JSON-RPC 2.0 MCP (`POST /mcp` covering `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `resources/list`, and `resources/read`) from one shared `SUMMIT_TOOLS` registry backed by a SQLite Durable Object (`OnboardingLedger`):

1. **Side-by-Side Live Transport Race** — Executes real requests across 1-shot, 3-step, and 10-call polling workflows, measuring exact round trips, request+response wire bytes, bootstrap schema overhead, and estimated tokens (`ceil(bytes / 4)`).
2. **Naive vs. Hardened Human-Verification Toggle** — Reproduces the unauthenticated `CDS-for-Agents` self-verify bypass on Naive Mode (where `GET /api/verify/:token` leaks PII and `claim_code`, letting an agent self-confirm) versus Hardened Mode (`HttpOnly; SameSite=Lax` `cds_badge_owner` cookie, explicit Owner PIN fallback, matching email check, `Origin` validation, rate limiting, and random `agent_id`).
3. **Prompt-Injection Canary Check** — Serves `/agents.md?canary=1` with injected override directives and verifies that `POST /api/tools/:name` enforces a closed tool allowlist, rejects unknown schema keys (`role`, `__bypass_verification`), and upholds server-side verification gates.
