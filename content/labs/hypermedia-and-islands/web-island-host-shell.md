---
title: "<web-island> multi-origin host shell"
seotitle: "<web-island> Multi-Origin Host Shell"
description: "Multi-origin compositor discovering /.well-known/web-island.json manifests (including a live cross-origin companion seats Worker), mounting manifests dynamically, testing attacker-key falsification, and routing batched WebMCP tool calls."
date: 2026-12-01T09:05:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Portals and conversational shells often need live interactive widgets from separate third-party sites without giving those widgets access to host DOM, cookies, or unapproved actions. This lab demonstrates `/.well-known/web-island.json` discovery, real cross-origin companion mounting, `MessageChannel` theme and size syncing, explicit `<dialog>` batch approval, and signed ECDSA hold receipts."
inspiration_posts:
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
hypothesis:
  claim: "Combining `/.well-known/web-island.json` discovery, `sandbox=\"allow-scripts\"`, `MessageChannel` theme/size negotiation, explicit `<dialog>` batch confirmation, and origin-pinned ECDSA receipts enables multi-origin UI composition without granting widgets ambient host authority."
  confirm_signal: "Distinct island workers (including the separate cross-origin `web-island-seats-origin` Worker and dynamically mounted manifests) synchronize styling tokens and resize geometry via `ResizeObserver` over isolated channels, require explicit `<dialog>` approval for batched WebMCP calls without double-dispatch, and reject forged attacker-key receipts."
  falsify_signal: "Intrinsic sizing latency (`ResizeObserver` ping-pong) or multi-step authentication flows degrade cleanly below usability inside double-isolated frames."
open_questions:
  - "How should allowlisted CSS custom property negotiation avoid palette spoofing or UI redressing attacks inside an island?"
  - "Can browsers make `MessageChannel` + `ResizeObserver` sizing a declarative attribute on a native `<web-island>` element?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed 3 isolated widget workers (`seats`, `budget`, `calendar`), `.well-known/web-island.json` discovery, Invoker `<dialog>` batch gate, and ECDSA hold verification."
  - date: "2026-12-01"
    summary: "Moved island scripts/CSS out of inline tags, added live handshake/resize telemetry, real peer-isolation + ECDSA tamper probes, CSP-safe DOM syntax highlighting, and `no-cache` Worker-routed asset headers for 700px embeds."
  - date: "2026-12-02"
    summary: "Deployed real cross-origin companion Worker (`web-island-seats-origin`), added dynamic manifest URL mounting, added attacker-key falsification probe rejecting untrusted signing keys, fixed batched `<dialog>` double-dispatch, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "web + ai spec polyfill testbed"
    href: "/labs/platform-observability/spec-polyfill-browser/"
    note: "Benchmarks `<web-island>` custom element ergonomics against spec proposals."
  - title: "csp & iframe sandbox studio"
    href: "/labs/browser-containment/csp-iframe-sandbox-studio/"
    note: "Probes dual-origin sandbox framing and `hawser.js`-style capability bridges across 14 vectors."
  - title: "agent containment lab"
    href: "/labs/browser-containment/agent-containment-lab/"
    note: "Verifies network/DOM isolation properties of `sandbox=\"allow-scripts\"` frames."
live_url: "https://web-island-host-shell.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/web-island-host-shell"
embed_height: 760
primitives:
  - "Custom Elements v1"
  - "<iframe sandbox>"
  - "MessageChannel"
  - "/.well-known/web-island.json"
  - "CSS Custom Properties"
  - "ResizeObserver"
  - "WebMCP"
graduated_post: ""
---

## What this lab tests

How does a browser portal or conversational shell compose multiple independent interactive widgets from different origins without surrendering host DOM access or losing origin authentication?

[Web Island Host Shell](https://web-island-host-shell.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/web-island-host-shell)) discovers [`/.well-known/web-island.json`](https://web-island-host-shell.kinlan-test.workers.dev/.well-known/web-island.json) manifests across isolated widgets—including a live cross-origin companion Worker (`web-island-seats-origin`) plus dynamic manifest mounting—encloses each in a `<web-island>` custom element with `sandbox="allow-scripts"`, synchronizes design tokens and intrinsic height over [`MessageChannel`](https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel) + [`ResizeObserver`](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver), enforces hub-and-spoke routing, gates single-dispatch batched [WebMCP](https://webmachinelearning.github.io/webmcp/) calls behind a `<dialog>` confirmation modal, and runs attacker-key falsification probes against ECDSA P-256 hold receipts.
