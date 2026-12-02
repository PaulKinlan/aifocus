---
title: "agent discovery, auth & protocol bridges"
seotitle: "9. Agent Discovery, Auth & Protocol Bridges — Labs"
description: "External agent discovery (/agents.md and /.well-known/ suites), MCP OAuth 2.1 handshakes, MessagePort intent & ACP bridges, ACP reverse-context exfiltration firewalls, cross-site WebMCP tool discovery, and HTTP 402 x402 settlement."
date: 2026-12-02T09:00:00Z
track_order: 9
layer: "9. Agent Discovery, Auth & Protocol Bridges"
---

Connecting external agents and user-owned models to arbitrary websites introduces five unsolved protocol boundaries: zero-install discovery (`/agents.md` and `/.well-known/` manifests), browser-safe OAuth 2.1 delegation, attenuated `MessagePort` and ACP session bridging, reverse-exfiltration containment for personal user context, cross-site WebMCP tool search with schema-drift defense, and HTTP `402` micropayment settlement. These seven labs test each boundary live on Cloudflare Workers and Durable Objects.
