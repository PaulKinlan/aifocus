---
title: "webrtc p2p agent swarm"
seotitle: "WebRTC P2P Agent Swarm"
description: "Two-peer WebRTC RTCDataChannel workbench testing offline-partition same-taskId LWW conflict convergence, delta vector-clock sync, pc.getStats() ICE telemetry, IndexedDB + Web Locks storage, and SQLite Durable Object signaling introspection."
date: 2026-12-01T09:17:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Coordinating state across two open tabs or two collaborators usually means routing every update and note through a central backend database even when both browsers are online simultaneously. Using a server strictly for the brief WebRTC SDP handshake and pushing task state directly peer-to-peer over `RTCDataChannel` keeps application data off the signaling server and resilient offline in IndexedDB."
inspiration_posts:
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Using Cloudflare Durable Objects solely for ephemeral SDP/ICE handshakes while pushing delta vector-clock CRDT updates directly peer-to-peer over `RTCDataChannel` + IndexedDB keeps multi-tab and collaborator state private, bandwidth-efficient, and convergent after offline partitions."
  confirm_signal: "Two peers converge deterministically on concurrent same-`taskId` LWW edits after an offline partition using delta vector-clock sync, report active ICE candidate pairs via `pc.getStats()`, and record zero application task bytes on `SwarmSignaling` (`422` rejects payload writes, verifiable via live SQLite DO introspection)."
  falsify_signal: "Restrictive NATs/firewalls block direct UDP peer connections frequently enough to require TURN relay fallback for consumer networks."
open_questions:
  - "How well does `BroadcastChannel` + `navigator.locks` handle same-origin multi-tab election without dropping WebRTC data channels on tab close?"
  - "What compact CRDT tombstoning keeps IndexedDB storage bounded across long agent swarms?"
iterations:
  - date: "2026-12-01"
    summary: "Built Peer A/B WebRTC `RTCDataChannel` CRDT workbench with SQLite Durable Object signaling (`422` data guard) and IndexedDB persistence."
  - date: "2026-12-01"
    summary: "Reordered workbench above setup docs, added live HTTP 422 signaling-guard probe and CSP-safe DOM syntax highlighting, hardened 700px embed responsiveness, and added no-cache static headers."
  - date: "2026-12-02"
    summary: "Added offline-partition same-`taskId` LWW conflict scenario over `RTCDataChannel`, real `pc.getStats()` ICE candidate pair telemetry, delta vector-clock synchronization, SQLite `SwarmSignaling` DO row introspection, dark mode, `?embed=1` height bridging, and `@container` diagrams."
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
  - "WebRTC getStats() ICE Telemetry"
  - "Delta Vector-Clock LWW CRDT"
  - "IndexedDB"
  - "Web Locks API"
  - "Durable Object SDP Signaling"
graduated_post: ""
---

## What this lab tests

[WebRTC Agent Swarm](https://webrtc-agent-swarm.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/webrtc-agent-swarm)) connects two browser peers over [`RTCDataChannel`](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel) using a Durable Object (`SwarmSignaling`) solely for ephemeral SDP/ICE handshakes (verifiable via live SQLite row introspection and `422` payload-guard probes). It persists CRDT logs locally in IndexedDB with `navigator.locks` leader coordination, reconciles concurrent same-`taskId` LWW conflicts across simulated offline partitions via delta vector-clock sync, and reports active transport paths through `pc.getStats()`.
