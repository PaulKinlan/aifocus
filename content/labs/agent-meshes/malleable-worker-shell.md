---
title: "malleable worker plugin shell"
seotitle: "Malleable Worker Plugin Shell"
description: "Run untrusted UI plugins inside isolated Web Workers and opaque sandboxed iframes that update fixed host slots through validated JSON patches, host permission toggles, and runaway watchdogs."
date: 2026-12-01T09:19:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Running user-edited or model-generated extensions directly in the main `window` exposes cookies, auth tokens, `localStorage`, and every DOM element to arbitrary JavaScript. Moving plugin code into isolated [Web Workers](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) that can only send validated JSON patches into fixed host UI slots removes direct DOM access—while testing the real browser isolation gap between same-origin HTTP Workers, `blob:` Workers, and opaque sandboxed iframes."
enables: "End-user UI plugins, custom linters, and prompt-generated workspace widgets that extend a web app without exposing host cookies or DOM, backed by host-side permission toggles before spawn and automatic termination when a plugin floods messages or hangs."
how_it_works:
  - "Click **Mount Built-in Plugins** and **Load Sample Draft** to populate the three declared UI slots (`header-badge`, `sidebar-metrics`, and `inspector-cards`), then trigger a card fix button to inspect the round-trip edit proposal flow."
  - "Click **Run Isolation Matrix** to execute live browser probes (`fetch`, `indexedDB`, OPFS, and `BroadcastChannel`) side by side across an HTTP Worker, a same-origin `blob:` Worker, and an opaque `<iframe sandbox=\"allow-scripts\">` Blob Worker."
  - "Trigger **Test Blocked Storage** and **Test `<script>` Block** to verify undeclared `host:*` requests and raw HTML patches fail closed in the Wire & Capability Gate Inspector while plain generics like `Array<string>` pass."
  - "Uncheck permissions in the Host Manifest Review Card before clicking **Spawn Custom Worker**, then run **Test Flood Watchdog** or **Probe CPU Timeout** to confirm automatic `worker.terminate()` enforcement."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Running user-edited or model-generated plugins inside capability-gated Web Workers that emit typed JSON slot patches lets users extend web software without exposing the host DOM—provided untrusted `blob:` code runs inside an opaque sandboxed iframe that enforces network and storage boundaries."
  confirm_signal: "Valid plugins populate declared UI slots under host-revoked capability grants, plain technical strings like `Array<string>` pass validation, undeclared `host:*` calls and HTML/script patches fail closed, the watchdog kills floods (>40 frames/s) and CPU hangs (>1500ms), and the opaque-iframe Worker blocks `fetch`, `indexedDB`, OPFS, and `BroadcastChannel`."
  falsify_signal: "Same-origin `blob:` Workers inherit parent `connect-src` CSP and ambient origin storage unless moved into an opaque sandboxed iframe, and every interactive plugin click pays structured-clone serialization and host confirmation overhead instead of direct DOM mutation."
glossary:
  - term: "Web Workers (Dedicated Workers)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API"
    summary: "Background browser threads with no access to `window`, `document`, or `localStorage`, communicating only through structured-clone messages."
  - term: "blob: URLs"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/URL/createObjectURL_static"
    summary: "In-memory object URLs used to execute dynamically edited Worker code; on a same-origin page they inherit the host document's CSP instead of a dedicated Worker HTTP policy."
  - term: "CSP worker-src and connect-src"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy/worker-src"
    summary: "HTTP Content Security Policy directives that control which script sources may spawn Workers and whether Workers can make outbound network requests."
  - term: "Opaque <iframe sandbox=\"allow-scripts\">"
    href: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox"
    summary: "A sandboxed frame omitting `allow-same-origin` so code executes under a unique `null` origin without parent `indexedDB`, OPFS, or `BroadcastChannel` access."
  - term: "Origin Private File System (OPFS)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system"
    summary: "Origin-scoped file storage reachable from same-origin Workers via `navigator.storage.getDirectory()` unless isolated behind an opaque origin."
  - term: "Worker.terminate()"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Worker/terminate"
    summary: "Immediate host-side termination of a Worker thread, used here by the sliding-window rate limiter and 1500ms execution watchdog."
open_questions:
  - "How rich can declarative slot schemas become (lists, streaming diffs, form controls) before recreating a fragile mini-DOM protocol?"
  - "Can OPFS + Worker ES modules persist signed user plugins cleanly across sessions?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed 3 typed JSON UI slots with built-in and live Blob URL Worker editor enforcing capability manifests."
  - date: "2026-12-01"
    summary: "Reordered 3-slot Worker shell above setup docs, fixed manifest snippet, added CSP-safe DOM syntax highlighting for code/wire/JSON views, hardened 700px embed responsiveness, and routed static assets through the Worker with no-cache headers."
  - date: "2026-12-02"
    summary: "Added 3-topology Isolation Reality Matrix (HTTP Worker vs. Blob Worker vs. Opaque-Iframe Worker), Host Manifest Review with per-capability attenuation toggles, interactive `falsify_signal` expressiveness test, generic-type schema guard, runaway-plugin watchdog, dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "csp & iframe sandbox studio"
    href: "/labs/browser-containment/csp-iframe-sandbox-studio/"
    note: "Extends Worker isolation testing to 4 topologies including a separate cross-origin buffer Worker."
  - title: "slice capability mesh"
    href: "/labs/browser-containment/slice-capability-mesh/"
    note: "Shows how a Worker shell can pass narrow `/cap/<token>/` storage rights."
  - title: "reactive agent statecharts, blackboards & worker actors"
    href: "/labs/reactive-prompts/reactive-agent-machines/"
    note: "Supervises long-running Worker actors over typed `MessageChannel` messages."
live_url: "https://malleable-worker-shell.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/malleable-worker-shell"
embed_height: 740
primitives:
  - "Dedicated Workers (HTTP / Blob / Opaque-Iframe)"
  - "Typed UI Slot Registry"
  - "Capability Attenuation Manifests"
  - "Worker Watchdog"
  - "CSP worker-src"
graduated_post: ""
---

## Under the hood

[Malleable Worker Shell](https://malleable-worker-shell.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/malleable-worker-shell)) splits plugin execution from host rendering across a strict contract in `public/lib/slot-contract.js` and `public/lib/worker-watchdog.js`. Built-in plugins are served from `/plugins/*.js` with `default-src 'none'; script-src 'self'; connect-src 'none';`, while custom user-edited scripts can be booted inside an opaque `/sandbox-worker-host` iframe (`sandbox="allow-scripts"`, `origin: null`, `connect-src 'none'`) bridged over `MessageChannel`.

The host page renders all slot patches using `document.createElement` and `textContent` with zero `innerHTML` sinks. Before spawning a custom Worker, static manifest inspection previews requested permissions so the host can attenuate grants via checkboxes, and every incoming message passes schema validation, HTML/script rejection (while permitting TypeScript generics such as `Array<string>`), a 40 frames/second rate cap, and a 1500ms execution watchdog.
