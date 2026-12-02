---
title: "<web-island> multi-origin host shell"
seotitle: "<web-island> Multi-Origin Host Shell"
description: "Compose isolated interactive widgets from a /.well-known/web-island.json manifest—combining a live cross-origin companion Worker for seats with opaque sandboxed frames—using MessageChannel theme sync, ResizeObserver auto-sizing, a <dialog> approval gate, and pinned ECDSA receipts."
date: 2026-12-01T09:05:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "Embedding interactive widgets from another service today forces an awkward tradeoff: loading a third-party `<script>` exposes your host DOM and cookies, while dropping in a plain `<iframe>` cannot adopt your theme, auto-size cleanly to its content, or take part in a multi-widget workflow."
enables: "Isolated cross-origin UI islands discovered from `/.well-known/web-island.json` that sync allowlisted CSS colors and height via [`ResizeObserver`](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver) over private [`MessageChannel`](https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel) ports, gate multi-widget [WebMCP](https://webmachinelearning.github.io/webmcp/) actions behind one `<dialog>` confirmation, and verify receipts against pinned public keys."
how_it_works:
  - "Switch **Host Design Tokens** between *Archival Light*, *Deep Slate*, and *Warm Amber* to restyle all three sandboxed frames at once and watch the allowlisted token packets appear in the live wire log."
  - "Compare **Island 1** (served from a separate companion Worker at `web-island-seats-origin.kinlan-test.workers.dev` with its own signing key) beside **Islands 2 & 3** (opaque `sandbox=\"allow-scripts\"` frames on the host Worker)."
  - "Pick a seat and calendar slot, then click **Run 3-Island Booking** to review and approve your exact multi-widget batch inside a native `<dialog>` confirmation modal."
  - "Click **Tamper 1 Byte & Re-Verify**, **Forge With Attacker Key**, and **Probe Direct Peer Call** to confirm that modified receipts, untrusted keys, and unbrokered widget-to-widget calls all fail."
inspiration_posts:
  - title: "embedding is the web's composability superpower"
    href: "/embedding/"
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
  - title: "webmcp is the new web intents ... maybe"
    href: "/webmcp-is-the-new-web-intents/"
hypothesis:
  claim: "Pairing `/.well-known/web-island.json` discovery, sandboxed iframes, private `MessageChannel` ports, `<dialog>` batch approval, and pinned ECDSA P-256 keys lets a host compose live third-party widgets cleanly without handing over host DOM or cookies."
  confirm_signal: "All three islands mount dynamically from the manifest (including the separate-origin seats Worker), stay styled and auto-sized via `ResizeObserver`, execute batched WebMCP calls once after `<dialog>` approval, and reject tampered or attacker-forged receipts."
  falsify_signal: "Repeated `ResizeObserver` height oscillation, handshake latency, or opaque `\"null\"` origin limits restrict authenticated publisher flows unless each widget runs on its own origin."
glossary:
  - term: "<iframe sandbox>"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
    summary: "An HTML attribute that removes frame privileges; `allow-scripts` alone isolates a frame in an opaque `\"null\"` origin with no access to host DOM or cookies."
  - term: "MessageChannel"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessageChannel"
    summary: "A browser API creating a private pair of connected message ports so the host and one widget exchange structured messages without broadcasting on `window`."
  - term: "ResizeObserver"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver"
    summary: "An observer inside each island that measures content height changes and reports them to the host so frames grow without inner scrollbars."
  - term: "WebMCP"
    href: "https://webmachinelearning.github.io/webmcp/"
    summary: "A web proposal letting pages and widgets declare structured callable actions so hosts and assistants can invoke them through explicit contracts."
  - term: "HTML <dialog> & Invoker Commands"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog"
    summary: "Native modal dialogs opened via `commandfor` / `command=\"show-modal\"` to confirm coordinated multi-widget actions before execution."
  - term: "Pinned ECDSA P-256 Receipts"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/verify"
    summary: "Web Crypto signatures verified against a public key pinned at startup from the issuer's manifest, preventing self-signed key substitution."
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

## Under the hood

[Web Island Host Shell](https://web-island-host-shell.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/web-island-host-shell)) runs across two deployed Cloudflare Workers. At startup, the host fetches [`/.well-known/web-island.json`](https://web-island-host-shell.kinlan-test.workers.dev/.well-known/web-island.json), pins the broker and companion signing keys, and mounts `<web-island>` custom elements for all three widgets.

Island 1 (`seats`) loads from a separate companion Worker origin (`web-island-seats-origin.kinlan-test.workers.dev`) using `sandbox="allow-scripts allow-same-origin"` so it keeps its own origin key while remaining blocked from touching the host DOM (`SecurityError`). Islands 2 (`budget`) and 3 (`calendar`) load from the host Worker with `sandbox="allow-scripts"`, forcing them into opaque `"null"` origins. Every `invokeTool()` call is validated against declared manifest tools and `/api/check-route`, allowlisted CSS variables strip `url()`, `expression()`, and `javascript:` values, and receipts verify strictly against the pinned ECDSA P-256 JWKs.
