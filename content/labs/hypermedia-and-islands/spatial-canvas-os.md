---
title: "spatial canvas os"
seotitle: "Spatial Canvas OS"
description: "2D Canvas / OffscreenCanvas research workspace encoding camera coordinates and branching hypermedia graphs into deflate-raw #cam= URL hashes, with 300-node stress tests, 40ms jank simulation, and #trail= import."
date: 2026-12-01T09:06:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "2. Post-<a> Hypermedia & Composable UI"
why: "A linear chat feed forces branching research—open documents, comparisons, follow-up threads, and live tools—into one chronological scroll bar where context gets buried. Moving work onto a 2D spatial canvas lets related nodes sit side by side while encoding the camera position and graph directly into the URL so any workspace state stays bookmarkable and shareable like a normal web page."
inspiration_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "llms are becoming the new super-apps"
    href: "/super-apps/"
hypothesis:
  claim: "Mapping branching research graphs onto a URL-addressed `#cam=` 2D canvas (`OffscreenCanvas` + viewport culling + `deflate-raw` state encoding) preserves parallel exploration context better than linear chat scrollback while staying bookmarkable."
  confirm_signal: "Panning, zooming, expanding 300-node graphs, and importing `#trail=` paths serialize deterministically within the `deflate-raw` URL budget into `#cam=x,y,z&g=...` hashes that reload the identical spatial viewport state."
  falsify_signal: "DOM accessibility (screen readers, keyboard navigation, text selection) suffers on `<canvas>` surfaces unless mirrored alongside a synchronized semantic tree, and simulated 40ms main-thread jank exposes frame-drop degradation compared to off-thread rendering."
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

## What this lab tests

[Spatial Canvas OS](https://spatial-canvas-os.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/spatial-canvas-os)) renders branching research graphs on [`OffscreenCanvas`](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas) (with 2D Canvas fallback) driven by Pointer Events. It stress-tests 300-node layouts alongside a 40ms main-thread jank toggle, imports `#trail=` sequences from [Hypermedia Islands Lab](/labs/hypermedia-and-islands/hypermedia-islands-lab/), and tracks `deflate-raw` URL budget ceilings for bookmarkable `#cam=x,y,z&g=...` viewport hashes.
