---
title: "webrtc p2p agent swarm"
seotitle: "WebRTC P2P Agent Swarm"
description: "Two browsers share a 3-lane incident dispatch board (RelayDesk) with no application server: a 5-step diagram shows the brief Durable Object handshake, the direct RTCDataChannel link, enqueue, claim/complete, and the offline split that merges by LWW CRDT on reconnect."
date: 2026-12-01T09:17:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Shared task boards usually send every edit through a central database, even when both people are online at the same time. Limiting the server to the brief [WebRTC signaling handshake](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling) and syncing an [LWW-Element-Set CRDT](https://en.wikipedia.org/wiki/Conflict-free_replicated_data_type#LWW-Element-Set) directly over [`RTCDataChannel`](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel) keeps board data off the server and keeps each peer usable offline in `IndexedDB`. The 5-step workflow diagram makes that lifecycle visible in one row, and the RelayDesk dispatch board shows it as a working app."
enables: "Incident war rooms, field dispatch boards, agent task queues, and offline checklists that sync tab-to-tab or device-to-device without a state server: a Dispatch Desk and a Field Agent claim, annotate, and complete the same cards over WebRTC, keep working through a Wi-Fi drop, and merge automatically on reconnect, while `pc.getStats()` shows whether the path is direct or relayed through TURN."
how_it_works:
  - "Read the **5-step workflow diagram** at the top of the workbench (Brief Handshake → Direct P2P Link → Enqueue Task → Claim & Complete → Offline Split & Merge). Every action lights its step, and selecting a step shows live values from both peers: DO calls, the ICE pair, Lamport clock, lane counts, digests, and vector clocks."
  - "Click **1. Connect Peer A & Peer B (WebRTC)** to mount the Field Agent (Peer B) iframe, swap SDP/ICE once through `SwarmSignaling`, open `RTCDataChannel`, and stop signaling polling (steps 1–2)."
  - "Click **2. Run Enqueue → Claim → Complete** to watch a dispatch card cross the RelayDesk board's `Queued`, `Claimed (In Progress)`, and `Done` lanes: the Dispatch Desk enqueues it, the Field Agent claims it, adds a finding note, and completes it, and both peers end on the same SHA-256 digest (steps 3–4)."
  - "Click **3. Simulate Offline Split & LWW Merge** to disconnect P2P, have Peer A delete while Peer B claims the same card at the same Lamport clock, reconnect, and confirm the peer-ID tie-break keeps the claim on both peers (step 5)."
  - "Click **4. Prove Zero Server Storage (422 + SQLite + Locks)** to take the `navigator.locks` leader lease, get HTTP `422` for a task payload sent to the signaling endpoint, and read `sqlite_master` on the Durable Object."
  - "Open the **RelayDesk app** (`/app`) for the same board without protocol panels: load the outage war-room tasks, work them from the Field Agent preview or a second tab, and flip **Wi-Fi Offline** to see changes merge on reconnect with a note about which edit was kept."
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
  - date: "2026-12-02"
    summary: "Added an interactive 5-step workflow diagram (`#swarm-flow`) with a live inspector, turned the dual-peer workbench into the RelayDesk 3-lane dispatch board (Dispatch Desk ↔ Field Agent) with 4 guided demos, moved protocol diagnostics into collapsed sections, and shipped the standalone RelayDesk app on `/app` with a Wi-Fi Offline switch and merge report."
related_labs:
  - title: "reactive agent statecharts, blackboards & worker actors"
    href: "/labs/reactive-prompts/reactive-agent-machines/"
    note: "Explores deterministic local statecharts vs. distributed actor state."
  - title: "document pip web coprocessor"
    href: "/labs/agent-meshes/pip-web-coprocessor/"
    note: "Shares cross-window synchronization primitives over `BroadcastChannel`."
live_url: "https://webrtc-agent-swarm.kinlan-test.workers.dev"
demo_app_url: "https://webrtc-agent-swarm.kinlan-test.workers.dev/app"
demo_app_label: "Open RelayDesk app (/app)"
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

The workbench and the [RelayDesk app](https://webrtc-agent-swarm.kinlan-test.workers.dev/app) project the same CRDT log into three lanes (`public/lib/relay-desk.js`, rendered by `public/lib/relay-board-view.js`): `enqueue` puts a card in `Queued`, `claim` moves it to `Claimed (In Progress)` with an owner, `note` attaches a field finding, `complete` moves it to `Done`, and `remove` writes a tombstone. The 5-step diagram (`public/lib/swarm-flow.js`) maps each of those actions to the step it exercises.

Once `RTCDataChannel("agent-crdt")` opens, HTTP polling stops. Each peer maintains an append-only LWW-Element-Set CRDT (`public/lib/crdt-log.js`) in `IndexedDB` (`swarm_crdt_db`), computes FIPS 180-4 SHA-256 digests over the canonical log, exchanges vector-clock `crdt:hello` / `crdt:delta` frames so only missing operations cross the wire after an offline partition, coordinates single-leader leases with `navigator.locks`, and classifies active ICE candidate pairs through `pc.getStats()` (`public/lib/ice-stats.js`).
