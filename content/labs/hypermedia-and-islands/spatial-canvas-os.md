---
title: "spatial canvas os"
seotitle: "Spatial Canvas OS"
description: "2D Canvas / OffscreenCanvas research workspace encoding camera coordinates and branching hypermedia graphs deterministically inside #cam= URL hashes."
date: 2026-12-01T09:06:00Z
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
  claim: "Mapping branching research graphs onto a URL-addressed `#cam=` 2D canvas (`OffscreenCanvas` + viewport culling) preserves parallel exploration context better than linear chat scrollback while staying bookmarkable."
  confirm_signal: "Panning, zooming, and expanding branching nodes serialize deterministically into shareable `#cam=x,y,z&g=...` URL hashes that reload the identical spatial viewport state."
  falsify_signal: "DOM accessibility (screen readers, keyboard navigation, text selection) suffers on `<canvas>` surfaces unless mirrored alongside a synchronized semantic tree."
open_questions:
  - "How should keyboard focus and accessible screen-reader DOM proxies sync smoothly during frustum culling at 60fps?"
  - "Where is the readability crossover between infinite pan-and-zoom canvas nodes and spatial multi-pane hypermedia cards?"
iterations:
  - date: "2026-12-01"
    summary: "Built `OffscreenCanvas` / 2D fallback spatial canvas workspace with Pointer Events and deterministic `#cam=` URL state hashing."
  - date: "2026-12-01"
    summary: "Moved the OffscreenCanvas workbench above the setup blueprint for 700px embeds, added deterministic `#cam=` round-trip verification and CSP-safe DOM syntax highlighting, and routed static assets through the Worker with `no-cache` headers."
related_labs:
  - title: "hypermedia islands lab"
    href: "/labs/hypermedia-and-islands/hypermedia-islands-lab/"
    note: "Tests trail-based and StretchText hypermedia models that pair with spatial layouts."
live_url: "https://spatial-canvas-os.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/spatial-canvas-os"
embed_height: 740
primitives:
  - "OffscreenCanvas"
  - "WebGPU"
  - "SharedArrayBuffer"
  - "Pointer Events"
  - "URL Viewport Hash"
related_posts:
  - title: "hypermedia was always the point"
    href: "/hypermedia/"
  - title: "llms are becoming the new super-apps"
    href: "/super-apps/"
graduated_post: ""
---

## What this lab tests

[Spatial Canvas OS](https://spatial-canvas-os.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/spatial-canvas-os)) renders branching research graphs on [`OffscreenCanvas`](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas) (with 2D Canvas fallback) driven by Pointer Events and serializes full camera coordinates and node state into shareable `#cam=x,y,z&g=...` URL hashes.
