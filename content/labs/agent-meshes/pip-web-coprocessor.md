---
title: "document pip web coprocessor"
seotitle: "Document PiP Web Coprocessor"
description: "Multi-route workspace syncing across Document Picture-in-Picture (with standalone launch guidance when embedded) via BroadcastChannel, Navigation API, real RUN_CHECK probes, live host DOM selection capture + undo, and a 2-second user-activation falsification test."
date: 2026-12-01T09:18:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Most in-page assistants and inspector sidebars die the moment a user clicks a link to another page, which pushes builders into packaging Chrome extensions just to keep a companion panel open. Combining the Document Picture-in-Picture API with `BroadcastChannel` and the Navigation API lets a standard website host an always-on floating companion window across route changes with no browser extension required."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
hypothesis:
  claim: "Combining the Document Picture-in-Picture API, `BroadcastChannel`, Navigation API, and CSS Container Queries sustains a persistent cross-page companion workbench on a normal web origin without packaging a browser extension."
  confirm_signal: "Navigating across `/`, `/workspace/specs`, `/workspace/audit`, and `/workspace/notes` updates the floating Document PiP companion instantaneously without tearing down window state, executing real `RUN_CHECK` probes and live host DOM selection capture with undo."
  falsify_signal: "Embedded iframe contexts cannot open Document PiP directly (requiring the standalone launch banner), and waiting past the 2-second transient user-activation window fails `requestWindow()` deterministically."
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

## What this lab tests

[Document PiP Web Coprocessor](https://pip-web-coprocessor.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/pip-web-coprocessor)) keeps a persistent companion workbench synchronized across origin routes (`/`, `/workspace/specs`, `/workspace/audit`, `/workspace/notes`) via [`Document Picture-in-Picture`](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API), [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel), the Navigation API, and CSS Container Queries. It runs real `RUN_CHECK` page probes, captures live host DOM text selections with reversible undo, surfaces a standalone launch banner when embedded inside an iframe, and includes a live 2-second user-activation timeout falsification test.
