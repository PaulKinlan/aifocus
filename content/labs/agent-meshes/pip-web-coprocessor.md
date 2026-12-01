---
title: "document pip web coprocessor"
seotitle: "Document PiP Web Coprocessor"
description: "Multi-route workspace syncing across Document Picture-in-Picture (plus docked BroadcastChannel fallback) using CSS Container Queries and the Navigation API without an extension."
date: 2026-12-01T09:18:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "6. Peer-to-Peer, Persistent Chrome & Agent Meshes"
why: "Most in-page assistants and inspector sidebars die the moment a user clicks a link to another page, which pushes builders into packaging Chrome extensions just to keep a companion panel open. Combining the Document Picture-in-Picture API with `BroadcastChannel` and the Navigation API lets a standard website host an always-on floating companion window across route changes with no browser extension required."
inspiration_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
hypothesis:
  claim: "Combining the Document Picture-in-Picture API, `BroadcastChannel`, Navigation API, and CSS Container Queries sustains a persistent cross-page companion workbench on a normal web origin without packaging a browser extension."
  confirm_signal: "Navigating across `/`, `/workspace/specs`, `/workspace/audit`, and `/workspace/notes` updates the floating Document PiP companion instantaneously without tearing down window state or duplicating listeners."
  falsify_signal: "User-activation requirements on PiP open, browser popup restrictions, or unsupported mobile viewports force heavy reliance on the docked fallback panel."
open_questions:
  - "What navigation patterns (full document loads vs. Navigation API intercepts) keep the Document PiP window bound smoothly across multi-page websites?"
  - "How well do CSS Container Queries adapt tool UIs cleanly between a wide main pane and a narrow 340px PiP window?"
iterations:
  - date: "2026-12-01"
    summary: "Built multi-route workspace (`/workspace/specs`, `/workspace/audit`, `/workspace/notes`), Document PiP host + docked `BroadcastChannel` fallback, and top code blueprint."
  - date: "2026-12-01"
    summary: "Moved multi-route workspace above setup docs, fixed narrow-viewport container-query width toggling, added CSP-safe DOM syntax highlighting, hardened 700px embed layout, and enforced no-cache headers on static assets."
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
related_posts:
  - title: "my chrome extensions are just prompts"
    href: "/my-chrome-extensions-are-just-prompts/"
graduated_post: ""
---

## What this lab tests

[Document PiP Web Coprocessor](https://pip-web-coprocessor.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/pip-web-coprocessor)) keeps a persistent companion workbench synchronized across multiple origin routes (`/`, `/workspace/specs`, `/workspace/audit`, `/workspace/notes`) via [`Document Picture-in-Picture`](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API), [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel), the Navigation API, and CSS Container Queries.
