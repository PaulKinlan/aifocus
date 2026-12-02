---
title: "csp & iframe sandbox studio"
seotitle: "CSP & Iframe Sandbox Studio"
description: "Dual-origin containment workbench testing all 9 iframe sandbox flags, CSPEE, Connection-Allowlist, 6 double-iframe pushback presets, a 14-vector Durable Object canary harness, Hawser-style revocable MessagePorts, and a 4-topology Worker isolation matrix."
date: 2026-12-02T09:01:00Z
weight: 15
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "Debates around browser sandboxing frequently trade theoretical claims about double-nested iframes, `<meta http-equiv=\"Content-Security-Policy\">` overrides, CSP Embedded Enforcement (`<iframe csp>`), and `blob:` Workers without testing them across two real origins. This studio mounts a separate companion buffer Worker (`csp-sandbox-buffer-origin`) so every CSP directive, framing topology, `MessagePort` bridge, and Worker isolation claim is measured against live browser enforcement and a SQLite Durable Object canary."
inspiration_posts:
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
  - title: "shipping a prompt"
    href: "/shipping-a-prompt/"
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Pairing a distinct buffer origin (`csp-sandbox-buffer-origin`), strict HTTP CSP (`sandbox` + `frame-src 'none'` + `connect-src 'none'`), and a prototype-locked, method-allowlisted, revocable `MessagePort` (`hawser.js` pattern) provides verifiable egress and capability containment across both single-frame and double-iframe topologies, while `blob:` Workers inherit parent network policy unless isolated behind an opaque origin or separate Worker HTTP CSP."
  confirm_signal: "Across all 14 live breakout and egress vectors, locked configurations record zero hits in the `ContainmentTelemetry` Durable Object; the `hawser.js`-pattern bridge blocks `__proto__`/`constructor`/`prototype` traversal and halts immediately on `port.close()`; and the 4-topology Worker matrix empirically separates HTTP-CSP Worker isolation from same-origin `blob:` inheritance."
  falsify_signal: "Double-iframe `<meta>` CSP injection fails to tighten restrictions already stripped by an outer sandbox, `<iframe csp>` CSPEE is ignored in non-Chromium engines, or an unfiltered `MessagePort` proxy permits prototype/method escape across the buffer boundary."
open_questions:
  - "When does a single cross-origin frame plus a narrowed `hawser.js` `MessagePort` beat a double-iframe topology on mount latency and operational simplicity?"
  - "Which `Connection-Allowlist` directives supersede `connect-src 'none'` for non-fetch channels like prefetch and WebRTC across Chromium milestones?"
iterations:
  - date: "2026-12-02"
    summary: "Deployed dual-origin Cloudflare Worker studio (`csp-iframe-sandbox-studio` + `csp-sandbox-buffer-origin`) with 9-flag sandbox & CSPEE configurator, 6 pushback presets, 14-vector `ContainmentTelemetry` DO harness, `hawser.js`-pattern vs. unfiltered `MessagePort` comparator, and 4-topology Worker Isolation Matrix."
related_labs:
  - title: "agent containment lab"
    href: "/labs/browser-containment/agent-containment-lab/"
    note: "Tests 7 single-origin containment tiers, `Connection-Allowlist` rules, and CaMeL-style taint tracking."
  - title: "slice capability mesh"
    href: "/labs/browser-containment/slice-capability-mesh/"
    note: "Isolates OPFS storage slices behind opaque-origin iframes and non-extractable AES-GCM keys."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Applies Worker isolation topologies to user-editable typed JSON UI slot plugins."
  - title: "<web-island> multi-origin host shell"
    href: "/labs/hypermedia-and-islands/web-island-host-shell/"
    note: "Composes real cross-origin widgets over `MessageChannel` with `ResizeObserver` sizing."
  - title: "messageport intent & acp bridge"
    href: "/labs/agent-bridges-and-discovery/messageport-intent-acp-bridge/"
    note: "Uses attenuated `MessagePort` handoffs for single-tool web intents and ACP session brokering."
live_url: "https://csp-iframe-sandbox-studio.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/csp-iframe-sandbox-studio"
embed_height: 820
primitives:
  - "<iframe sandbox>"
  - "CSP Level 3"
  - "CSP Embedded Enforcement (<iframe csp>)"
  - "Connection-Allowlist"
  - "MessagePort"
  - "Dedicated Worker CSP"
  - "Reporting-Endpoints"
  - "Durable Object SQLite"
graduated_post: ""
---

## What this lab tests

[CSP & Iframe Sandbox Studio](https://csp-iframe-sandbox-studio.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/csp-iframe-sandbox-studio)) pairs a primary first-party host Worker with a separate cross-origin companion Worker (`csp-sandbox-buffer-origin.kinlan-test.workers.dev`) and a SQLite Durable Object canary (`ContainmentTelemetry`) across four interactive benches:

1. **CSP, `sandbox`, CSPEE & `Connection-Allowlist` Studio** — Configures all 9 HTML `sandbox` flags, HTTP CSP directives (including `CSP: sandbox` and `require-trusted-types-for 'script'`), `<iframe csp>` [CSP Embedded Enforcement](https://w3c.github.io/webappsec-cspee/) with live browser detection, `Connection-Allowlist`, `Permissions-Policy`, `COOP`/`COEP`/`CORP`, and 6 one-click pushback presets comparing single `frame-src 'none'`, double-iframe nesting, `<meta>` CSP injection, and CSPEE.
2. **14-Vector Live Breakout & Egress Harness** — Runs egress, framing, navigation, storage, and breakout probes against `ContainmentTelemetry` and `Reporting-Endpoints`, including single-frame vs. double-iframe mount latency measurements.
3. **1P ↔ 3P Buffer Zone vs. `hawser.js` Capability Bridge** — Pits a prototype-locked, method-allowlisted, revocable `MessagePort` RPC bridge (`allow: ["read", "slowRead"]`, `FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])`, `AbortSignal` forwarding, instant `port.close()`) against an unfiltered `MessagePort` proxy and raw `window.postMessage`, alongside a **Single-Frame + Hawser vs. Double-Iframe** comparison matrix.
4. **4-Topology Worker Isolation Matrix** — Tests `fetch()`, `WebSocket`, `indexedDB`, OPFS, `BroadcastChannel`, and `importScripts()` across a same-origin HTTP Worker (`/workers/locked-worker.js`), a same-origin `blob:` Worker, an opaque-iframe `blob:` Worker, and a cross-origin buffer Worker (`/buffer-worker.js`).
