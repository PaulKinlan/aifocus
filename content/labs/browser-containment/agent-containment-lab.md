---
title: "agent containment lab"
seotitle: "Agent Containment Lab"
description: "Seven browser isolation layers tested live against 16 data-leak probes and a Cloudflare Durable Object collector, paired with JavaScript taint tracking and a zero-network enclave."
date: 2026-12-01T09:01:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "The web's [Same-Origin Policy](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy) keeps different websites apart, not untrusted text pulled into your own web app or AI loop. Once injected content runs script or loads an external image URL inside a first-party page, standard origin isolation stops nothing: data can leave over `fetch()`, `sendBeacon()`, images, CSS URLs, or WebSockets. This lab measures which built-in browser boundaries actually block leaks against a real server collector."
enables: "Safe in-tab execution for summarizing untrusted pages, rendering user-generated views, and running local AI workflows without spinning up remote containers—combining opaque sandbox frames, deny-by-default network firewalls, and tracked data provenance before any privileged tool call runs."
how_it_works:
  - "Click **Run All 7 Tiers** in **1. 7-Tier Leak Test** (or run individual tiers) to fire 16 DOM and network leak probes across an unrestricted iframe, a collapsed `allow-scripts allow-same-origin` sandbox, an opaque frame, strict CSP, a DOM-less Web Worker, and Chrome's `Connection-Allowlist` firewall. Zero hits on the right-hand **Durable Object Collector** column confirms outbound HTTP and WebSocket channels stayed sealed."
  - "Switch to **2. Data Taint Tracker** to edit untrusted text live and click **Execute Flow**, watching `Proxy` and `WeakSet` provenance tags block privileged tool calls until `STRICT_SUMMARY_DECLASSIFIER` validates and clears benign text."
  - "Open **3. Zero-Network Enclave** to compare a leak on the open host page against a sealed `/enclave/sealed` iframe that runs local WebAssembly over `MessageChannel` while blocking every outbound request."
  - "Use **4. Connection-Allowlist Firewall** and **5. Nested Frame Lockdowns** to test custom URL allowlists, `Report-Only` mode, double-iframe CSP inheritance, and `frame-src` nesting policies against live violation reports."
inspiration_posts:
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
  - title: "shipping a prompt"
    href: "/shipping-a-prompt/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Opaque sandbox iframes paired with HTTP network locks (`Connection-Allowlist` or strict CSP) or explicit taint tracking block data exfiltration from untrusted text, whereas standard Same-Origin Policy and `allow-scripts allow-same-origin` iframes fail completely."
  confirm_signal: "All Durable Object-collected HTTP and WebSocket channels (`fetch`, `sendBeacon`, `<img>`, CSS `url()`, `WebSocket`, and 302 redirects) record zero server hits under strict containment tiers."
  falsify_signal: "Any HTTP/WebSocket probe, 302 redirect target, nested inline document, or misconfigured sandbox combination delivers a canary token to the Durable Object collector while a containment tier is active."
glossary:
  - term: "Same-Origin Policy (SOP)"
    summary: "The browser rule separating scripts across different sites while still letting anything running inside the same origin share DOM, storage, and outbound requests."
    href: "https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy"
  - term: "<iframe sandbox> & opaque origin"
    summary: "An HTML attribute that locks an embedded frame into a unique throwaway origin (`null`) with no access to the parent page unless `allow-same-origin` is added back."
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
  - term: "Content Security Policy (CSP)"
    summary: "An HTTP response header restricting which scripts, frames, images, styles, and network destinations a document or Web Worker can access."
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP"
  - term: "Connection-Allowlist (WICG)"
    summary: "A single deny-by-default HTTP header that checks every outbound browser connection—including images, redirects, DNS prefetch, and WebRTC—against allowed URL patterns."
    href: "https://wicg.github.io/connection-allowlists"
  - term: "Taint tracking (Proxy + WeakSet)"
    summary: "A runtime labeling technique that tags untrusted inputs and derived outputs so privileged tool calls reject tainted values until an explicit validator clears them."
    href: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Proxy"
  - term: "Cloudflare Durable Object"
    summary: "A stateful serverless instance with embedded SQLite used here as an independent edge collector to confirm whether any canary token left the browser."
    href: "https://developers.cloudflare.com/durable-objects/"
open_questions:
  - "Which indirect exfiltration paths (navigation links, form GET submits, prefetch hints) still bypass `Connection-Allowlist` in current builds?"
  - "Can declassification rules in CaMeL-style `WeakSet`/`Proxy` taint tracking stay ergonomic without blocking legitimate user-triggered exports?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed 7-tier containment suite with Durable Object `CanarySession`, WICG `Connection-Allowlist` builder, and top-of-page code blueprint."
  - date: "2026-12-01"
    summary: "Hardened host CSP (`frame-ancestors` + `no-cache` static routing), moved interactive containment tabs above the setup blueprint for 700px embeds, and added pure-DOM syntax highlighting with 20 passing checks."
  - date: "2026-12-02"
    summary: "Fixed `CaMeL`-style taint-engine proxy/declassify paths, added `MessageChannel` enclave probes, folded 12-vector double-iframe `srcdoc` guard and `frame-src` nesting probes into Tab 5, scoped `confirm_signal` to DO-collected HTTP/WS channels, and shipped dark mode, `?embed=1` height bridging, and responsive `@container` diagrams."
related_labs:
  - title: "csp & iframe sandbox studio"
    href: "/labs/browser-containment/csp-iframe-sandbox-studio/"
    note: "Extends single-origin tests into dual-origin buffer framing, CSPEE, Hawser capability ports, and a 4-topology Worker matrix."
  - title: "slice capability mesh"
    href: "/labs/browser-containment/slice-capability-mesh/"
    note: "Pairs network egress containment with OPFS folder-level storage isolation."
  - title: "web + ai spec polyfill testbed"
    href: "/labs/platform-observability/spec-polyfill-browser/"
    note: "Benchmarks `Connection-Allowlist` alongside WebMCP and `<web-island>` assertions."
live_url: "https://agent-containment-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/agent-containment-lab"
embed_height: 760
primitives:
  - "<iframe sandbox>"
  - "CSP Level 3"
  - "Connection-Allowlist"
  - "Reporting-Endpoints"
  - "ReportingObserver"
  - "Worker"
  - "MessageChannel"
  - "WeakSet"
  - "Proxy"
  - "Durable Object SQLite"
graduated_post: ""
---

## Under the hood

[Agent Containment Lab](https://agent-containment-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/agent-containment-lab)) runs on a Cloudflare Worker backed by a per-session SQLite Durable Object (`CanarySession`) so every test cross-checks what JavaScript observed in the tab against actual HTTP and WebSocket arrivals on the server.

Each containment tier serves a fresh document or Dedicated Worker with distinct HTTP headers: unrestricted same-origin framing (Tier 1), collapsed `sandbox="allow-scripts allow-same-origin"` (Tier 2), opaque null-origin [`<iframe sandbox="allow-scripts">`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox) (Tier 3), strict CSP `default-src 'none'` with `Reporting-Endpoints` (Tier 4), a DOM-less Dedicated Worker with `connect-src 'none'` (Tier 5), and pure WICG [`Connection-Allowlist`](https://chromestatus.com/feature/5175745573945344) empty `()` and single-URLPattern headers (Tiers 6–7). Alongside the 7-tier suite, the workbench includes a JavaScript `Proxy` + `WeakSet` + `WeakMap` provenance engine (`TaintedSession`), a `MessageChannel`-connected zero-network enclave (`/enclave/sealed`), an interactive `Connection-Allowlist` policy builder with `ReportingObserver` telemetry, and nested double-iframe guard and `frame-src` inheritance probes.
