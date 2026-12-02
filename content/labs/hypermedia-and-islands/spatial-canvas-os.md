---
title: "spatial canvas os"
seotitle: "Spatial Canvas OS"
description: "Pan and zoom connected research cards on an OffscreenCanvas Worker workspace whose camera position and graph state live inside a shareable #cam= URL hash—with 300-node stress tests, 40ms jank simulation, and #trail= import."
date: 2026-12-01T09:06:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "A linear chat feed forces branching research—open articles, comparisons, and follow-up threads—into one chronological scroll bar where context gets buried, while cloud whiteboards lock workspace state inside a private backend database."
enables: "Zooming trail canvases that stay bookmarkable like plain web pages: lay cards out side by side, render smoothly on a background [`OffscreenCanvas`](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas) Worker, import `#trail=` paths from [Hypermedia Islands Lab](/labs/hypermedia-and-islands/hypermedia-islands-lab/), and share the exact camera view and graph inside a `#cam=` URL hash."
how_it_works:
  - "Drag empty canvas space to pan, drag cards to rearrange them, scroll to zoom under the pointer, or use arrow keys when focused—watching the `#cam=x,y,z&g=...` URL hash update automatically."
  - "Click **Spawn 300-Node Stress Graph** and toggle **Simulate 40ms Main-Thread Jank** to compare background `OffscreenCanvas` rendering against main-thread 2D Canvas painting."
  - "Click **Verify Hash Round-Trip** or **Copy Snapshot URL** to confirm the serialized state restores identically and inspect raw vs. `deflate-raw` URL byte budgets."
  - "Click **Load Sample Trail** (or paste a `#trail=` link from Hypermedia Islands Lab) and check the mirrored **Accessible DOM Node Tree** for keyboard navigation."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "llms are becoming the new super-apps"
    href: "/super-apps/"
hypothesis:
  claim: "Laying branching research notes onto a 2D `OffscreenCanvas` workspace with viewport culling and compressed `#cam=` URL hashes preserves parallel context better than a linear feed while staying shareable with zero server storage."
  confirm_signal: "Panning, zooming, branching 300-node graphs, and importing `#trail=` paths serialize deterministically into `#cam=x,y,z&g=...` hashes that recreate the exact camera view and node layout on reload."
  falsify_signal: "Raw `<canvas>` pixels break keyboard focus, text selection, and screen readers unless mirrored into a synchronized HTML tree, and very large graphs hit URL length ceilings without compression or local storage."
glossary:
  - term: "OffscreenCanvas"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas"
    summary: "A browser API that moves 2D canvas drawing onto a background Web Worker so main-thread work does not stall frame painting."
  - term: "Pointer Events"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events"
    summary: "Unified mouse, touch, and pen input events (`setPointerCapture`) used for smooth panning and card dragging."
  - term: "CompressionStream (deflate-raw)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/CompressionStream"
    summary: "Built-in browser compression used to measure how much smaller JSON graph snapshots become inside a URL hash."
  - term: "History.replaceState() & URL Hash State"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/History/replaceState"
    summary: "Updates the `#cam=` URL fragment as you move without triggering page reloads or server writes."
  - term: "Viewport (Frustum) Culling"
    href: "https://en.wikipedia.org/wiki/Viewing_frustum"
    summary: "Skipping draw calls for cards outside the visible rectangle so panning stays responsive at 300+ nodes."
open_questions:
  - "How should keyboard focus and accessible screen-reader DOM proxies sync smoothly during frustum culling at 60fps?"
  - "Where is the readability crossover between infinite pan-and-zoom canvas nodes and spatial multi-pane hypermedia cards?"
iterations:
  - date: "2026-12-01"
    summary: "Built `OffscreenCanvas` / 2D fallback spatial canvas workspace with Pointer Events and deterministic `#cam=` URL state hashing."
  - date: "2026-12-01"
    summary: "Moved the OffscreenCanvas workbench above the setup blueprint for 700px embeds, added deterministic `#cam=` round-trip verification and CSP-safe DOM syntax highlighting, and routed static assets through the Worker with `no-cache` headers."
  - date: "2026-12-02"
    summary: "Added 300-node stress benchmark, 40ms main-thread jank toggle, `CompressionStream('deflate-raw')` URL byte-budget meter, `#trail=` import from `hypermedia-islands-lab`, removed inaccurate `WebGPU`/`SharedArrayBuffer` claims, and shipped dark mode, `?embed=1` height bridging, and `@container` diagrams."
related_labs:
  - title: "hypermedia islands lab"
    href: "/labs/hypermedia-and-islands/hypermedia-islands-lab/"
    note: "Exports `#trail=` hypermedia paths that import directly into this spatial canvas."
live_url: "https://spatial-canvas-os.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/spatial-canvas-os"
embed_height: 740
primitives:
  - "OffscreenCanvas"
  - "2D Canvas"
  - "CompressionStream (deflate-raw)"
  - "Pointer Events"
  - "URL Viewport Hash (#cam= / #trail=)"
graduated_post: ""
---

## Under the hood

[Spatial Canvas OS](https://spatial-canvas-os.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/spatial-canvas-os)) splits input capture from pixel drawing. On the main thread, `public/app.js` captures Pointer Events, computes world/screen transforms (`screenToWorld()`, `hitTestNode()`), mirrors every card into an accessible `#node-directory-list` DOM tree, and debounces `history.replaceState()` updates to the `#cam=x,y,z&g=...` hash.

When the browser supports `transferControlToOffscreen()`, `public/canvas-renderer.js` runs in a Dedicated Module Worker and paints only cards visible inside the current viewport bounds (with automatic main-thread Canvas 2D fallback). The Cloudflare Worker serves only static assets and read-only starter graphs at `/api/seed-graphs`, keeping all workspace edits inside the URL hash.
