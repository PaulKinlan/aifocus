---
title: "document pip web coprocessor"
seotitle: "Document PiP Web Coprocessor"
description: "Keep a floating companion tool panel open across multi-page route transitions using Document Picture-in-Picture, the Navigation API, BroadcastChannel, live browser checks, and reversible host text highlights."
date: 2026-12-01T09:18:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "In-page assistant sidebars reset or vanish the moment a user clicks a link to another route, pushing teams into building and maintaining browser extensions just to keep a companion panel alive. Combining the [Document Picture-in-Picture API](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API) with [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel) and the [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API) lets a normal website host a floating cross-page assistant with zero extension installation."
enables: "Floating, persistent cross-page browser assistants for documentation review, live checklist verification, text selection clipping, and reversible host page highlighting—automatically falling back to a docked `BroadcastChannel` pane inside iframes or non-Chromium browsers."
how_it_works:
  - "In the embedded frame below, use the docked companion pane or click **Open Top-Level Tab for Document PiP** to launch the real 420×520 always-on-top floating window in Chromium."
  - "Click **Go To Next Page** (or any `/workspace/*` tab) to swap server-rendered HTML in place via the Navigation API while verifying pinned notes, check statuses, and host highlights survive intact."
  - "Pin a document span or highlight text on the page, run live runtime checks (`RUN_CHECK`) that inspect real browser APIs and CSP headers, and test **Undo** on host highlights."
  - "Click **Test 2s Expiry** to wait past the browser's transient user-activation window and observe `documentPictureInPicture.requestWindow()` fail deterministically with `NotAllowedError`."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
hypothesis:
  claim: "Combining the Document Picture-in-Picture API, `BroadcastChannel`, the Navigation API, and CSS Container Queries sustains a persistent cross-page companion panel on a standard web origin without packaging a browser extension."
  confirm_signal: "Navigating across `/`, `/workspace/specs`, `/workspace/audit`, and `/workspace/notes` updates the floating Document PiP (or docked fallback) companion without resetting state, executing real runtime checks and reversible host DOM text highlights."
  falsify_signal: "Embedded iframe contexts cannot open Document PiP directly (requiring the standalone top-level launch banner), non-Chromium browsers must fall back to the docked pane, and waiting past the 2-second user-activation window rejects `requestWindow()` with `NotAllowedError`."
glossary:
  - term: "Document Picture-in-Picture API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API"
    summary: "A Chromium API that opens an always-on-top HTML window owned by the opener tab, gated by transient user activation and top-level browsing context rules."
  - term: "BroadcastChannel API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel"
    summary: "An origin-scoped message bus that delivers structured-clone events between tabs, docked panes, and Document PiP windows without server round-trips."
  - term: "Navigation API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API"
    summary: "A browser navigation interface whose `navigate` event intercepts same-origin link clicks and swaps page content in place without closing an opener-owned PiP window."
  - term: "CSS Container Queries"
    href: "https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_containment/Container_queries"
    summary: "Layout rules (`@container`) keyed to the companion panel's own inline width so the UI adapts cleanly between a wide sidebar and a narrow PiP window."
  - term: "Transient User Activation"
    href: "https://developer.mozilla.org/en-US/docs/Web/Security/User_activation"
    summary: "The brief browser state following a user gesture required for `requestWindow()` to open a Document PiP window instead of throwing `NotAllowedError`."
open_questions:
  - "What navigation patterns (full document loads vs. Navigation API intercepts) keep the Document PiP window bound smoothly across multi-page websites?"
  - "How well do CSS Container Queries adapt tool UIs cleanly between a wide main pane and a narrow 340px PiP window?"
iterations:
  - date: "2026-12-01"
    summary: "Built multi-route workspace (`/workspace/specs`, `/workspace/audit`, `/workspace/notes`), Document PiP host + docked `BroadcastChannel` fallback, and top code blueprint."
  - date: "2026-12-01"
    summary: "Moved multi-route workspace above setup docs, fixed narrow-viewport container-query width toggling, added CSP-safe DOM syntax highlighting, hardened 700px embed layout, and enforced no-cache headers on static assets."
  - date: "2026-12-02"
    summary: "Wired real `RUN_CHECK` live document probes, added live host DOM selection capture with undo, added an iframe standalone launch banner explaining cross-frame PiP restrictions, added a 2-second user-activation timeout falsification probe, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Runs sandboxed plugin UI slots inside a host companion container."
  - title: "slice capability mesh"
    href: "/labs/browser-containment/slice-capability-mesh/"
    note: "Provides scoped file URLs that a persistent coprocessor can inspect safely."
live_url: "https://pip-web-coprocessor.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/pip-web-coprocessor"
embed_height: 740
primitives:
  - "Document Picture-in-Picture API"
  - "BroadcastChannel"
  - "Navigation API"
  - "CSS Container Queries"
  - "Selection API"
graduated_post: ""
---

## Under the hood

[Document PiP Web Coprocessor](https://pip-web-coprocessor.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/pip-web-coprocessor)) server-renders four routes (`/`, `/workspace/specs`, `/workspace/audit`, `/workspace/notes`) from a Cloudflare Worker (`src/worker.ts` and `src/templates.ts`) with strict CSP headers (`script-src 'self'`, `object-src 'none'`, explicit `frame-ancestors`) and `Cache-Control: no-cache`.

On the client (`public/app.js`), `window.navigation` intercepts same-origin route transitions, fetches the server HTML, swaps `#workspace-main` via `DOMParser` + `document.importNode`, and re-applies any active host text highlights (`public/lib/host-dom-actions.js`) so the opener document never unloads. Every `ROUTE_SYNC`, `PIN_NOTE`, `RUN_CHECK`, `CLEAR_NOTES`, and `PING_COPROCESSOR` message is validated in `public/lib/coprocessor-protocol.js`, routed over `BroadcastChannel("pip_coprocessor_bus")`, and rendered identically inside either the floating Document PiP window or the docked fallback pane using `@container (max-width: 380px)` rules in `public/pip-pane.css`.
