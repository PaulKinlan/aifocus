---
title: "messageport intent & acp bridge"
seotitle: "MessagePort Intent & ACP Bridge"
description: "Browser patch bay testing origin-attenuated 1-tool MessagePort handoffs, top-level popup picker storage, Hub-mediated ACP permission gating with SSE Last-Event-ID replay, portwire binary framing over 16 KiB byte pipes, and SHA-256 origin-bound live-tab auth."
date: 2026-12-02T09:09:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "9. Agent Discovery, Auth & Protocol Bridges"
why: "Web Intents stalled because cross-origin handoffs lacked clean capability scoping, while modern browser-to-agent bridges routinely pass raw bearer secrets in URLs or expose full host catalogs to every tab. Testing attenuated 1-tool `MessagePort` handoffs, Hub-owner ACP permission gating, binary `portwire` framing, and origin-bound live-tab auth in one patch bay shows how far standard browser messaging primitives carry cross-origin agent tooling today."
inspiration_posts:
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
  - title: "I think i've got it - Web Intents"
    href: "/i-think-ive-got-it-web-intents/"
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Pairing a top-level hub picker (unpartitioned storage) with origin-attenuated single-tool `MessagePort` handoffs, Hub-mediated ACP permission checks (`X-Hub-Owner-Proof`), SQLite SSE `Last-Event-ID` resume, and binary `portwire` framing enables safe cross-origin tool and agent bridging without URL-embedded secrets or JSON binary bloat."
  confirm_signal: "An opaque-origin `<iframe sandbox=\"allow-scripts\">` invokes only its single granted tool over the transferred `MessagePort`; the ACP broker strips hostile `cwd`/`mcpServers` fields and replays missed SSE events via `Last-Event-ID` with zero drops or duplicates; `portwire` transfers 32 KiB `Uint8Array` slices and nested `MessagePort` handles faster and smaller than `JSON.stringify`; and URL-embedded secrets fail closed with `400 URL_SECRET_FORBIDDEN`."
  falsify_signal: "Client-side storage partitioning prevents embedded hub iframes from sharing top-level registrations without a top-level popup (`/hub-popup.html`), and `portwire` byte streams still require explicit 16 KiB chunk framing to stay compatible with WebRTC `RTCDataChannel` limits."
open_questions:
  - "How cleanly can a single `MessagePort` intent picker cover both human-clicked widgets and headless WebMCP tool dispatches?"
  - "What binary framing header minimizes overhead when tunneling `ReadableStream` chunks and transferred `MessagePort` handles over WebRTC DataChannels?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed Cloudflare Worker + SQLite Durable Object (`BridgeRegistry`) and Browser Patch Bay featuring a 1-tool attenuated `MessagePort` intent picker + top-level `/hub-popup.html`, permission-gated Dedicated Worker ACP broker (`/acp-worker.js`) with SSE `Last-Event-ID` replay, `portwire` binary framing benchmark vs. `JSON.stringify`, and SHA-256 origin-bound live-tab auth rejecting URL secrets (`400 URL_SECRET_FORBIDDEN`)."
related_labs:
  - title: "acp context firewall lab"
    href: "/labs/agent-bridges-and-discovery/acp-context-firewall-lab/"
    note: "Tests reverse-exfiltration defenses once a user's personal ACP agent is bridged into an untrusted site over `MessagePort`."
  - title: "csp & iframe sandbox studio"
    href: "/labs/browser-containment/csp-iframe-sandbox-studio/"
    note: "Benchmarks `hawser.js`-style narrowed/revocable `MessagePort` bridges across two live origins."
  - title: "webmcp intent registry lab"
    href: "/labs/agent-bridges-and-discovery/webmcp-intent-registry-lab/"
    note: "Tests BM25 cross-site WebMCP tool discovery and schema-drift rug-pull gates."
live_url: "https://messageport-intent-acp-bridge.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/messageport-intent-acp-bridge"
embed_height: 780
primitives:
  - "MessagePort & MessageChannel"
  - "Agent Client Protocol (ACP)"
  - "portwire Binary Framing"
  - "SSE Last-Event-ID Cursor Resume"
  - "Top-Level Popup Storage Partitioning"
  - "Durable Object SQLite (BridgeRegistry)"
graduated_post: ""
---

## What this lab tests

[MessagePort Intent & ACP Bridge](https://messageport-intent-acp-bridge.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/messageport-intent-acp-bridge)) pairs a Cloudflare Worker + SQLite Durable Object (`BridgeRegistry`) with a browser patch bay covering four protocol layers:

1. **Single-Tool `MessagePort` Intent Picker** — Discovers registered intents, opens a real top-level popup picker (`/hub-popup.html`) to navigate client-side storage partitioning, and transfers an attenuated 1-tool `MessagePort` into an opaque-origin `<iframe sandbox="allow-scripts" src="/tool-provider.html">`.
2. **Hub-Mediated ACP Broker & SSE Resume** — Runs a Dedicated Worker ACP agent (`/acp-worker.js`) behind `attachAcpHubBroker()`, strips hostile `cwd` and `mcpServers` fields on `POST /api/acp/rpc`, gates permissions strictly on `X-Hub-Owner-Proof`, and replays ordered SQLite events over `GET /api/acp/stream` via `Last-Event-ID`.
3. **`portwire` Binary Framing Benchmark** — Benchmarks 16 KiB-capped binary framing over byte pipes against naive `JSON.stringify` DataChannel payloads for 32 KiB `ArrayBuffer`/`Uint8Array` slices, nested `MessagePort` transfers, and `ReadableStream` chunks.
4. **Origin-Bound Live-Tab Auth** — Persists only `SHA-256(origin:secret)` digests, verifies `Authorization: Bearer` + `X-Target-Origin` in constant time, and rejects URL-embedded secrets (`?token=`, `?secret=`, `/mcp/live/<channel>/<token>`) with `400 URL_SECRET_FORBIDDEN`.
