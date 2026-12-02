---
title: "agent containment lab"
seotitle: "Agent Containment Lab"
description: "Seven-tier containment conformance suite including WICG Connection-Allowlist firewall tiers backed by a Cloudflare SQLite Durable Object collector, CaMeL-style taint runtime, folded double-iframe srcdoc/frame-src probes, and sealed enclave."
date: 2026-12-01T09:01:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "1. Execution Containment & Browser Security"
why: "The browser Same-Origin Policy keeps different websites separate, not untrusted text pulled into your own page or agent loop. When injected text runs script or triggers network fetches in a first-party context, standard origin isolation stops nothing. This lab benchmarks which concrete browser boundaries (sandboxed iframes, strict CSP, nested double-iframe srcdoc and `frame-src` locks, Web Workers, Chrome `Connection-Allowlist` headers, CaMeL-style Proxy/WeakSet taint tracking, and zero-egress enclaves) actually halt data exfiltration against a real Durable Object canary collector."
inspiration_posts:
  - title: "the browser is the sandbox"
    href: "/the-browser-is-the-sandbox/"
  - title: "shipping a prompt"
    href: "/shipping-a-prompt/"
  - title: "on-device ai needs a trust model"
    href: "/on-device/"
hypothesis:
  claim: "Opaque sandbox iframes paired with HTTP egress locks (`Connection-Allowlist` / strict CSP) or CaMeL-style taint tracking block exfiltration from untrusted text, whereas standard Same-Origin Policy and `allow-scripts allow-same-origin` iframes fail completely."
  confirm_signal: "All Durable Object-collected HTTP and WebSocket exfiltration channels (`fetch`, `sendBeacon`, `<img>`, CSS `url()`, `WebSocket`, and 302 redirects) record zero hits on `CanarySession` under strict containment tiers."
  falsify_signal: "A DNS prefetch, WebRTC candidate, CSS fetch, or misconfigured sandbox combination delivers a canary token to the collector despite an active containment tier."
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

## What this lab tests

When untrusted web text enters an agent loop running in the browser, Same-Origin Policy does not block first-party exfiltration channels such as `fetch()`, `navigator.sendBeacon()`, `<img src>`, stylesheets, or WebSockets. Combining `allow-scripts` and `allow-same-origin` on a same-origin [`<iframe sandbox>`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox) lets embedded scripts inspect `parent.document` and `parent.localStorage`.

[Agent Containment Lab](https://agent-containment-lab.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/agent-containment-lab)) executes live HTTP and WebSocket probes (including 302 redirects) across 7 containment tiers backed by a Cloudflare SQLite Durable Object collector (`CanarySession`), adds a dedicated WICG [`Connection-Allowlist`](https://chromestatus.com/feature/5175745573945344) policy builder (`()` empty list, `(response-origin)`, `URLPattern`, `Connection-Allowlist-Report-Only`, `redirects=allow`, [`ReportingObserver`](https://wicg.github.io/connection-allowlists)), folds in 12-vector double-iframe `srcdoc` and `frame-src` nesting probes in Tab 5, and pairs them with a CaMeL-style `WeakSet` + `Proxy` taint engine and a `MessageChannel`-isolated enclave.
