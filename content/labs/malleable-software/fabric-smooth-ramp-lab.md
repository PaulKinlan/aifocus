---
title: "smooth-ramp bridge lab"
seotitle: "Smooth-Ramp Bridge Lab — From In-Place Plugin to Hosted Fabric Fork"
description: "Extend a live SQLite-backed reading tracker with an isolated client plugin (zero re-host), then graduate that exact plugin and canonical SHA-256-verified data snapshot into a standalone hosted Fabric fork."
date: 2027-01-01T20:00:00Z
weight: 16
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Steve Krouse's [Fabric](https://stevekrouse.com/fabric) protocol asks for a smooth ramp from viewer to admin, yet jumping from tweaking a UI to spinning up a cloud account, re-hosting an app, and moving data creates a steep cliff. This lab tests bridging both models directly: start with a zero-rehost client plugin inside an opaque sandbox, then graduate that exact plugin and live data snapshot into an isolated hosted Fabric fork in one click."
enables: "A continuous customization path where users inspect and test UI plugins with capability toggles against live items, verify canonical `dataHash` parity before and after forking, mutate fork data without touching upstream, and promote the graduated plugin back as a dry-run upstream pull request."
how_it_works:
  - "In **Stage 1 (In-place client plugin)**, choose one of the three preset plugins (`reading-time`, `priority-tag`, `digest-export`) or edit the plugin JavaScript directly, then toggle capability checkboxes (`items:read`, `ui:summary-slot`, `ui:badge-slot`) before running it."
  - "Test the **XSS** and **timeout** controls to confirm the opaque `/sandbox/runner.html` iframe (`sandbox=\"allow-scripts\"`, `connect-src 'none'`, `MessageChannel` bridge) rejects raw HTML/script patches and terminates hung plugins at 1500 ms without mutating live items."
  - "In **Stage 2 (Graduate to Hosted Fork)**, click **Graduate to Hosted Fork** to submit the active plugin source, manifest, and canonical SHA-256 `dataHash` to `POST /api/forks` (mismatched hashes fail closed with HTTP `409`)."
  - "Inspect the **Ramp Verification Scorecard** comparing Stage 1 and Stage 2 across `dataHash` parity, baked-in `plugins/<id>.js` source SHA-256 match, isolation boundary checks, and upstream immutability."
  - "Click **Test fork isolation** to mutate `/forks/<forkId>/api/items` without altering upstream `/api/items`, click **Promote back as upstream PR** (`POST /_fabric/pull-requests`), or download the self-host `/forks/<forkId>/bundle.json` snapshot."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
  - title: "what if source control was built into the app?"
    href: "/fabric/"
hypothesis:
  claim: "Pairing an opaque-origin client plugin sandbox (`MessageChannel` + validated JSON slot patches) with a canonical SHA-256-verified fork endpoint (`POST /api/forks`) removes the cliff between local tweaking and hosted Fabric ownership without risking silent data drift or upstream mutation."
  confirm_signal: "Valid plugins render through declarative JSON slots under attenuated capability checkboxes; bad `expectedDataHash` values reject with HTTP `409`; graduated forks expose the baked-in plugin at `/forks/<forkId>/_fabric/source/live` with matching SHA-256 digests and identical `dataHash` at creation; and fork mutations leave upstream `/api/items` unchanged."
  falsify_signal: "Running user-edited JavaScript inside an opaque sandbox still requires `'unsafe-eval'` inside that isolated frame, and a synchronous infinite loop can tie up a shared renderer process until the browser terminates or isolates the frame."
glossary:
  - term: "Fabric (stevekrouse.com/fabric)"
    href: "https://stevekrouse.com/fabric"
    summary: "Steve Krouse's HTTP protocol and principles for collaborative, forkable web apps with source inspection, pull requests, and smooth ramps from viewer to owner."
  - term: "Opaque iframe sandbox"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
    summary: "An `<iframe sandbox=\"allow-scripts\">` omitting `allow-same-origin` so plugin code executes under a unique `null` origin with no access to host DOM or storage."
  - term: "Channel Messaging API (MessageChannel)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
    summary: "Dedicated two-port channel used to bridge host and opaque sandbox frames without relying on matching `event.origin` against `\"null\"`."
  - term: "WebCrypto SHA-256 (SubtleCrypto.digest)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest"
    summary: "Cryptographic digest API verifying both canonical item snapshots (`dataHash`) and baked-in fork source files."
  - term: "Cloudflare SQLite Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/"
    summary: "Strongly consistent SQLite storage partitioning upstream tracker items, isolated per-fork tables, and dry-run pull requests."
open_questions:
  - "How should schema migrations transfer when an upstream app evolves after a user has graduated a plugin into an isolated fork?"
  - "Can a graduated client plugin declare whether it stays browser-only in the fork or promotes into a server-side Dynamic Worker route?"
  - "What signing format makes `/forks/<forkId>/bundle.json` verifiable when imported onto a separate self-hosted runtime?"
iterations:
  - date: "2027-01-01"
    summary: "Deployed `fabric-smooth-ramp-lab` on Cloudflare Workers + SQLite Durable Object (`FabricSmoothRampStore`) with 17-file self-source SHA-256 map, 3 preset plugins, opaque `/sandbox/runner.html` `MessageChannel` bridge, canonical `dataHash`-checked `POST /api/forks` (`409` on mismatch), isolated `/forks/<forkId>/` apps, dry-run PR promotion, and `13/13` passing tests."
related_labs:
  - title: "fabric × extensible web apps hybrid runtime"
    href: "/labs/malleable-software/fabric-ewa-runtime/"
    note: "Runs Dynamic Worker server facets and EWA Web Worker plugins inside one version tree."
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Probes live Fabric endpoints and verifies SHA-256 manifests over plain HTTP."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Benchmarks isolation differences across HTTP Workers, `blob:` Workers, and opaque iframes."
live_url: "https://fabric-smooth-ramp-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/fabric-smooth-ramp-lab"
embed_height: 820
primitives:
  - "Opaque /sandbox/runner.html Iframe"
  - "MessageChannel Capability Bridge"
  - "Canonical SHA-256 dataHash Parity"
  - "Isolated SQLite DO Fork Partitioning"
  - "Dry-Run Upstream PR Promotion"
  - "Self-Host bundle.json Export"
graduated_post: ""
---

## Architecture & verified live checks

[Smooth-Ramp Bridge Lab](https://fabric-smooth-ramp-lab.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/fabric-smooth-ramp-lab)) separates Stage 1 local experimentation from Stage 2 forked ownership inside one Cloudflare Worker + SQLite Durable Object (`FabricSmoothRampStore`):

- **Stage 1 isolation:** Host pages (`/` and `/forks/:forkId/`) stay under `script-src 'self'` with zero raw HTML sinks. User-edited plugin JS runs only inside `/sandbox/runner.html` (`sandbox allow-scripts; default-src 'none'; script-src 'sha256-...' 'unsafe-eval'; connect-src 'none'`) bridged via a transferred `MessageChannel` port and a 1500 ms watchdog.
- **Stage 2 fork parity:** `POST /api/forks` computes the canonical order-independent SHA-256 `dataHash` across upstream items, rejects stale or altered hashes with HTTP `409`, stores `plugins/<id>.js` directly in the fork's `/_fabric/source/live` manifest, and isolates `/forks/<forkId>/api/items` from upstream.
- **Verified live results (`2027-01-01`):** `GET /`, `/sandbox/runner.html`, `/_fabric` (text + JSON), `/_fabric/source/live` (17 files, `X-Content-Type-Options: nosniff`), and `/_fabric/data/live` (5 seeded items) all return HTTP `200`; `POST /api/forks` rejected a bad hash with `409`, provisioned `smoke-check-4114b058` (`201`) with matching `dataHash` and baked-in plugin SHA-256, and verified mutating the fork changed `forkCount` (`6`) while leaving `upstreamCount` (`5`) untouched.
- **Limits:** Public sandbox forks are capped at 120 with oldest-first eviction, and pull requests remain unauthenticated dry-run diffs in this lab.
