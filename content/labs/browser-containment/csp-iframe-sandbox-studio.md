---
title: "csp & iframe sandbox studio"
seotitle: "CSP & Iframe Sandbox Studio"
description: "Dual-origin sandbox workbench comparing all 9 iframe sandbox flags, single vs. double iframes, CSPEE, Connection-Allowlist, revocable MessagePort bridges, and four Web Worker setups against a live server canary."
date: 2026-12-02T09:01:00Z
weight: 15
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "Arguments about browser sandboxing often rely on assumptions about double-nested iframes, `<meta>` CSP tags, `<iframe csp>` (CSPEE), and `blob:` Workers without testing them across two separate web origins. Client APIs such as `navigator.sendBeacon()` can even return `true` when CSP silently cancelled the request. This studio mounts a separate companion origin (`csp-sandbox-buffer-origin`) and a SQLite Durable Object canary so every header, framing pattern, `MessagePort` bridge, and Worker setup is measured against real browser enforcement."
enables: "Clear architectural decisions for plugin hosts, untrusted HTML previews, and generated UI panels in standard browser tabs: use a faster single cross-origin iframe with strict HTTP headers when you control the origin, a double-iframe buffer when wrapping uncontrolled third-party pages, and a narrowed revocable `MessagePort` for safe host calls."
how_it_works:
  - "In **1. Policy & Sandbox Builder**, choose one of the six presets (or customize all 9 `<iframe sandbox>` flags, CSP directives, `Connection-Allowlist`, and `<iframe csp>`) and click **Run Active Preset in 14-Vector Test**."
  - "In **2. 14-Vector Leak Test**, run all 14 network, subframe, navigation, storage, and DOM breakout probes and click **Compare Single vs Double Latency**; zero hits in **DO Canary** confirms the boundary held outside the tab."
  - "Switch to **3. Capability Bridge (Hawser)** to fire allowed reads, disallowed `write()` calls, `constructor` prototype walks, `AbortSignal` cancellations, and instant port revocation across a narrowed Hawser `MessagePort`, an unfiltered proxy, and raw `window.postMessage`."
  - "Open **4. Web Worker Matrix (4 Setups)** and click **Run All 4 Worker Topologies** to compare `fetch()`, `WebSocket`, `indexedDB`, OPFS, `BroadcastChannel`, and `importScripts()` across same-origin HTTP, same-origin `blob:`, opaque-iframe `blob:`, and cross-origin buffer Workers."
inspiration_posts:
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
  - title: "shipping a prompt"
    href: "/shipping-a-prompt/"
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Pairing a distinct buffer origin (`csp-sandbox-buffer-origin`), strict HTTP CSP (`sandbox` + `frame-src 'none'` + `connect-src 'none'`), and a prototype-locked, method-allowlisted, revocable `MessagePort` (`hawser.js` pattern) provides verifiable network and capability containment across both single-frame and double-iframe topologies, whereas `blob:` Workers inherit parent network policy unless isolated behind an opaque origin or separate Worker HTTP CSP."
  confirm_signal: "Locked configurations record zero hits in the `ContainmentTelemetry` Durable Object across all 14 breakout and leak probes; the Hawser `MessagePort` bridge blocks `__proto__`/`constructor`/`prototype` traversal and stops immediately on `port.close()`; and the 4-topology Worker matrix clearly separates HTTP-CSP and cross-origin isolation from same-origin `blob:` inheritance."
  falsify_signal: "Double-iframe `<meta>` CSP injection fails to tighten restrictions already stripped by an outer sandbox, `<iframe csp>` CSPEE is ignored in non-Chromium engines, or an unfiltered `MessagePort` proxy permits prototype/method escape across the buffer boundary."
glossary:
  - term: "<iframe sandbox> flags"
    summary: "Nine opt-in tokens that lock an embedded iframe into a throwaway origin unless relaxed (avoid pairing `allow-scripts` with `allow-same-origin` on your own origin)."
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
  - term: "Content Security Policy (CSP Level 3)"
    summary: "An immutable HTTP response header controlling which scripts, nested frames (`frame-src`), images, and network connections a document or Worker may perform."
    href: "https://w3c.github.io/webappsec-csp/"
  - term: "CSP Embedded Enforcement (CSPEE)"
    summary: "The Chromium-only `<iframe csp=\"...\">` attribute that asks an embedded third-party page to agree to a minimum CSP before rendering."
    href: "https://w3c.github.io/webappsec-cspee/"
  - term: "Connection-Allowlist (WICG)"
    summary: "A single deny-by-default HTTP header that blocks outbound connections—including redirects, prefetches, and WebRTC—unless their URL matches an explicit allowlist."
    href: "https://wicg.github.io/connection-allowlists/"
  - term: "MessagePort capability bridge (Hawser)"
    summary: "A private two-way channel transferred into a sandboxed frame that exposes only allowlisted methods, blocks prototype-chain escapes, and revokes access immediately via `port.close()`."
    href: "https://developer.mozilla.org/en-US/docs/Web/API/MessagePort"
  - term: "Cloudflare Durable Object canary"
    summary: "A server-side SQLite state store recording real arriving HTTP/WebSocket requests and CSP violation reports so containment is verified outside the browser."
    href: "https://developers.cloudflare.com/durable-objects/"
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

## Under the hood

[CSP & Iframe Sandbox Studio](https://csp-iframe-sandbox-studio.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/csp-iframe-sandbox-studio)) runs across two separate Cloudflare Worker origins—the primary host Worker (`csp-iframe-sandbox-studio`) and a companion cross-origin buffer Worker (`csp-sandbox-buffer-origin`, defined in `src/buffer-worker.ts` and `wrangler.buffer.jsonc`)—paired with a SQLite Durable Object (`ContainmentTelemetry`) that records real canary hits and `Reporting-Endpoints` violation posts.

The four workbench benches exercise distinct parts of the browser security model: (1) a live compiler for all 9 HTML `sandbox` flags, HTTP CSP directives (including `CSP: sandbox` and Trusted Types), `<iframe csp>` [CSPEE](https://w3c.github.io/webappsec-cspee/), `Connection-Allowlist`, `COOP`/`COEP`/`CORP`, and 6 pushback presets; (2) a 14-vector breakout harness with single-frame vs. double-iframe mount latency timing; (3) a cross-origin `DemoVault` bridge pitting a prototype-locked, method-allowlisted, revocable `MessagePort` (`allow: ["read", "slowRead"]`, `FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])`, `AbortSignal`, instant `port.close()`) against an unfiltered proxy and raw `window.postMessage`; and (4) a 4-topology Worker matrix comparing same-origin HTTP Workers (`/workers/locked-worker.js`), same-origin `blob:` Workers, opaque-iframe `blob:` Workers, and cross-origin buffer Workers (`/buffer-worker.js`).
