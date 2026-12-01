---
title: "webrtc p2p agent swarm"
seotitle: "WebRTC P2P Agent Swarm"
description: "Two-peer WebRTC RTCDataChannel workbench using a Durable Object strictly for ephemeral SDP/ICE handshakes while syncing CRDT task logs into IndexedDB with Web Locks coordination."
date: 2026-12-01T09:17:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "6. Peer-to-Peer, Persistent Chrome & Agent Meshes"
why: "Coordinating state across two open tabs or two collaborators usually means routing every update and note through a central backend database even when both browsers are online simultaneously. Using a server strictly for the brief WebRTC SDP handshake and pushing task state directly peer-to-peer over `RTCDataChannel` keeps application data off the signaling server and resilient offline in IndexedDB."
inspiration_posts:
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Using Cloudflare Durable Objects solely for ephemeral SDP/ICE handshakes while pushing CRDT task logs directly peer-to-peer over `RTCDataChannel` + IndexedDB keeps multi-tab and collaborator state private and functional off-server."
  confirm_signal: "Two peers exchange CRDT deltas end-to-end with zero task bytes sent to the signaling server (`422` rejects payload writes on `SwarmSignaling`), maintaining consistent order across reconnects via `navigator.locks`."
  falsify_signal: "Restrictive NATs/firewalls block direct UDP peer connections frequently enough to require TURN relay fallback for consumer networks."
open_questions:
  - "How well does `BroadcastChannel` + `navigator.locks` handle same-origin multi-tab election without dropping WebRTC data channels on tab close?"
  - "What compact CRDT tombstoning keeps IndexedDB storage bounded across long agent swarms?"
iterations:
  - date: "2026-12-01"
    summary: "Built Peer A/B WebRTC `RTCDataChannel` CRDT workbench with SQLite Durable Object signaling (`422` data guard) and IndexedDB persistence."
  - date: "2026-12-01"
    summary: "Reordered workbench above setup docs, added live HTTP 422 signaling-guard probe and CSP-safe DOM syntax highlighting, hardened 700px embed responsiveness, and added no-cache static headers."
related_labs:
  - title: "reactive agent statecharts, blackboards & worker actors"
    href: "/labs/reactive-prompts/reactive-agent-machines/"
    note: "Explores deterministic local statecharts vs. distributed actor state."
  - title: "document pip web coprocessor"
    href: "/labs/agent-meshes/pip-web-coprocessor/"
    note: "Shares cross-window synchronization primitives over `BroadcastChannel`."
live_url: "https://webrtc-agent-swarm.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/webrtc-agent-swarm"
embed_height: 760
primitives:
  - "RTCDataChannel"
  - "IndexedDB"
  - "Web Locks API"
  - "Durable Object SDP Signaling"
related_posts:
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
graduated_post: ""
---

## What this lab tests

[WebRTC Agent Swarm](https://webrtc-agent-swarm.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/webrtc-agent-swarm)) connects two browser peers over [`RTCDataChannel`](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel) using a Durable Object (`SwarmSignaling`) solely for ephemeral SDP/ICE handshakes while persisting CRDT logs locally in IndexedDB with `navigator.locks` leader coordination.
