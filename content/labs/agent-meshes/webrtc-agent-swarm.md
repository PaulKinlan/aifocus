---
title: "webrtc p2p agent swarm"
seotitle: "WebRTC P2P Agent Swarm"
description: "Sync an offline-capable CRDT task list directly between browser peers over WebRTC RTCDataChannel while restricting the signaling Durable Object to 120-second handshake rows and verifying ICE paths via pc.getStats()."
date: 2026-12-01T09:17:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Coordinating shared state across open browser tabs or two collaborators usually sends every edit through a central backend database even when both browsers are online together. Using a server strictly for the brief [WebRTC signaling handshake](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling) and syncing an [LWW-Element-Set CRDT](https://en.wikipedia.org/wiki/Conflict-free_replicated_data_type#LWW-Element-Set) directly over [`RTCDataChannel`](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel) keeps application state off the signaling server and usable offline in `IndexedDB`."
enables: "Tab-to-tab and browser-to-browser peer sync for local agent task queues, collaborative notes, and offline checklists without operating central state servers, while measuring directly whether peer networks allow direct UDP links or fall back to a TURN relay."
how_it_works:
  - "Click **1. Spawn Peer B & Connect P2P** to mount Peer B in the paired iframe, exchange SDP/ICE through `SwarmSignaling`, stop HTTP polling once `RTCDataChannel` opens, and inspect active ICE candidate types from `pc.getStats()`."
  - "Click **2. Run Offline LWW Conflict** to seed a shared task, disconnect P2P, apply colliding offline edits at the same Lamport clock (Peer A deletes while Peer B claims), then reconnect and confirm both peers converge on identical SHA-256 digests via vector-clock delta sync."
  - "Click **3. Probe Locks, 422 & DB** to acquire the `navigator.locks` leader lease, test contention from Peer B, fire a blocked task payload at the signaling endpoint (HTTP `422`), and inspect local `IndexedDB` records."
  - "Click **Introspect DO SQLite** to query `sqlite_master` on `SwarmSignaling` live and confirm zero application task tables or rows exist on the server."
inspiration_posts:
  - title: "agent-do: my agent loop"
    href: "/agent-do-my-agent-loop/"
hypothesis:
  claim: "Using a Cloudflare Durable Object solely for short-lived SDP/ICE handshakes while pushing delta vector-clock CRDT updates directly peer-to-peer over `RTCDataChannel` and `IndexedDB` keeps multi-tab and collaborator state off-server, bandwidth-efficient, and convergent after offline partitions."
  confirm_signal: "Two peers converge deterministically on concurrent same-`taskId` LWW edits after an offline partition using delta vector-clock sync, report active ICE candidate pairs via `pc.getStats()`, coordinate a single leader with `navigator.locks`, and store zero application task rows on `SwarmSignaling` (HTTP `422` rejects payload writes, verified via live SQLite introspection)."
  falsify_signal: "Restrictive NATs or corporate firewalls block direct UDP peer connections frequently enough to require a TURN `relay` candidate pair on consumer networks, pulling peer traffic back through relay infrastructure."
glossary:
  - term: "WebRTC RTCDataChannel"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel"
    summary: "An encrypted peer-to-peer browser data channel that carries arbitrary application messages directly between peers once setup completes."
  - term: "LWW-Element-Set CRDT"
    href: "https://en.wikipedia.org/wiki/Conflict-free_replicated_data_type#LWW-Element-Set"
    summary: "A conflict-free replicated data structure where concurrent edits and deletions merge deterministically by highest Lamport clock and peer ID tie-break."
  - term: "WebRTC Signaling (SDP & ICE)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling"
    summary: "The out-of-band setup handshake that exchanges session descriptions and network candidates so two browsers can establish a peer connection."
  - term: "RTCPeerConnection.getStats()"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/getStats"
    summary: "Live WebRTC transport telemetry reporting whether peers are connected via direct `host`/`srflx` candidates or a `relay` (TURN) server."
  - term: "Web Locks API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API"
    summary: "An origin-scoped browser mutex (`navigator.locks`) used to elect one active coordinator tab at a time and release the lock automatically if that tab closes."
  - term: "IndexedDB"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API"
    summary: "Persistent client-side storage used to keep each peer's CRDT operation log and cached SHA-256 digest intact across reloads and offline periods."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Single-instance edge actors with embedded SQLite storage, constrained here strictly to 120-second signaling rows via an HTTP `422` key allowlist."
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

## Under the hood

[WebRTC Agent Swarm](https://webrtc-agent-swarm.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/webrtc-agent-swarm)) separates connection setup from data sync. A Cloudflare SQLite Durable Object (`SwarmSignaling` in `src/signaling-core.ts`) stores only SDP offers, answers, ICE candidates, and `bye` signals with a 120-second alarm TTL; `public/lib/signaling-guard.js` rejects any request carrying task or CRDT keys with HTTP `422`, and `GET /api/room/:id/status` queries `sqlite_master` directly to prove zero task tables exist on the server.

Once `RTCDataChannel("agent-crdt")` opens, HTTP polling stops. Each peer maintains an append-only LWW-Element-Set CRDT (`public/lib/crdt-log.js`) in `IndexedDB` (`swarm_crdt_db`), computes FIPS 180-4 SHA-256 digests over the canonical log, exchanges vector-clock `crdt:hello` / `crdt:delta` frames so only missing operations cross the wire after an offline partition, coordinates single-leader leases with `navigator.locks`, and classifies active ICE candidate pairs through `pc.getStats()` (`public/lib/ice-stats.js`).
