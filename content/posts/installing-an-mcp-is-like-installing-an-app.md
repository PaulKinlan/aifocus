---
title: installing an MCP server is painful like installing an app
slug: installing-an-mcp-server
description: Why replicating native app-store install steps for MCP servers drops most casual users before the first request, and why plain HTTP instruction files like /agents.md and WebMCP keep web discovery ephemeral.
date: 2026-08-09
draft: true
authors:
  - paulkinlan
---

I understand why client teams added friction in the name of safety, security, and privacy, yet it is hard to watch the agent ecosystem replicate all the worst parts of native App Stores.

Back in 2015 at Coldfront Conf, I quoted Gábor Cselle's mobile-app funnel rule in [the future of the web on mobile](https://paul.kinlan.me/future-of-web-on-mobile-coldfront-conf/): every extra step you put between a user and value costs around 20% of your potential users. The web thrived against mobile App Stores whenever someone only wanted an answer, a booking, or a single utility once. You click a URL, run the experience immediately, and close the tab when you finish.

Installing an MCP server drops the exact same mobile-install tax onto everyday web tasks:

1. Find the right server entry in an external directory such as the [MCP Registry](https://registry.modelcontextprotocol.io) or copy a server URL and JSON snippet into your host client.
2. Either install and run a local runtime process or point your client at a remote endpoint.
3. Step through [MCP OAuth 2.1 authorization](https://modelcontextprotocol.io/specification/draft/basic/authorization) (Dynamic Client Registration or manual token creation) and approve requested tool scopes.
4. Keep that server active in your configuration, injecting all of its tool definitions and parameter schemas into your model's prompt budget from that point onward.

You can walk through the mechanical steps of that setup vs plain URL retrieval in the [AGENTS.md vs MCP onboarding lab](/labs/agent-bridges-and-discovery/agents-md-vs-mcp-onboarding-lab/), and inspect the auth exchange separately in the [MCP OAuth handshake lab](/labs/agent-bridges-and-discovery/mcp-oauth-handshake-lab/).

## Nobody installs an MCP server for a random website

Once you count those steps against the 20%-per-step funnel rule, a clear split emerges.

People will install MCP servers for the four or five high-frequency workspaces they use every day: code hosting, issue trackers, cloud consoles, company email, or design files. Almost nobody is going to install, authorize, and permanently load an MCP server just to ask a question about a local council timetable, inspect a conference schedule once a year, or check shipping policies on a storefront they may never visit again.

Even remote streamable HTTP servers do not remove the context-window problem. Connecting five MCP servers at once typically preloads every tool schema from all five servers before a prompt is processed. Every random site you attach competes for context tokens and tool-selection accuracy with the tools you actually care about. Most websites do not need bespoke stateful session servers at all, because [a link is all you need](/a-link-is-all-you-need/) to fetch structured state over HTTP on demand.

## Putting `/agents.md` on websites

If a site operator wants automated HTTP clients to query a service without an install step, a plain Markdown file at the root works surprisingly well today.

Take [`cds-for-agents` (`/agents.md`)](https://cds-for-agents.paulkinlan-ea.deno.net/agents.md), a small experiment I put together around conference schedule data. Instead of packaging a dedicated MCP server, exposing OAuth registration, or asking a user to paste JSON into a client config, the website publishes `/agents.md` alongside a short prompt the visitor can copy straight into their agent session.

When the user pastes that prompt or URL, three things happen with zero installation:

- The client executes a plain HTTP `GET` for `/agents.md` (and can also check standard endpoints or [`Accept: text/markdown`](https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/) representations where servers support content negotiation).
- The markdown file states the purpose of the service, available HTTP routes, query parameters, and response shapes concisely in plain text.
- Because current language models parse prose examples and URL templates reliably, the client derives valid HTTP requests from those examples directly and fetches only the route needed for that specific question.

Once the conversation finishes, nothing remains installed in the user's global client config, no background daemon sits idle, and no tool schema stays pinned in future prompts. That preserves the ephemeral nature of [SLICE](https://paul.kinlan.me/slice-the-web/): link, fetch, execute, leave.

## How `/agents.md` compares to `llms.txt`, `AGENTS.md`, and WebMCP

Several lightweight conventions overlap here, and distinguishing their roles avoids duplicating work across formats:

[`llms.txt`](https://www.answer.ai/posts/2024-09-03-llmstxt.html) was designed primarily as a site map for automated readers: an index pointing from the domain root to clean markdown documentation pages so models can consume docs without HTML navigation boilerplate. That helps reading and ingestion, whereas a website `/agents.md` leans operational: "here are the parameters, endpoints, and guardrails to query or act on this service cleanly."

[`AGENTS.md`](https://agents.md/) (now hosted under the Linux Foundation's Agentic AI Foundation alongside MCP and [`agentskills.io`](https://agentskills.io/)) began as a convention inside software repositories to tell coding agents how to run tests, format code, and respect project layout. Serving `/agents.md` at a domain root borrows that same familiar instruction shape for live web services instead of Git checkouts.

[WebMCP](https://webmcp.link/), which arrived as an early preview in [Chrome 146](https://developer.chrome.com/blog/webmcp-epp) and Edge 147, solves the remaining gap that plain read-only markdown files cannot cover cleanly: authenticated user actions inside a browser session. A logged-in site exposes forms via declarative `toolname` attributes or `navigator.modelContext.registerTool()`, letting the browser enforce origin isolation and session cookies while keeping setup zero-install. When the tab closes, the tools vanish cleanly. You can experiment with that model in the [WebMCP intent registry lab](/labs/agent-bridges-and-discovery/webmcp-intent-registry-lab/) and read more in [WebMCP is the new Web Intents](/webmcp-is-the-new-web-intents/).

MCP makes real sense for heavy, long-lived workspace integrations you set up once and keep open all month. For the other 99% of the internet that a user or agent visits briefly once, an app-store install funnel loses most of the audience before the first response comes back. Serve plain `/agents.md` instructions over HTTP, support clean text negotiation, or register ephemeral `WebMCP` tools inside the page tab so one click stays enough.
