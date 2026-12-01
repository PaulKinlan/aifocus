---
title: "malleable worker plugin shell"
seotitle: "Malleable Worker Plugin Shell"
description: "Host shell exposing three typed JSON UI slots to isolated Built-in and Blob URL Worker plugins while blocking undeclared host:storage calls and raw HTML patches."
date: 2026-12-01T09:19:00Z
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "6. Peer-to-Peer, Persistent Chrome & Agent Meshes"
why: "Users increasingly generate custom widgets and extensions for the software they use every day, yet letting untrusted plugin code share the main `window` exposes every cookie, token, and DOM API to arbitrary JavaScript. Running user plugins inside networkless Web Workers that can only emit typed JSON patches into explicitly declared host UI slots lets apps stay malleable without sacrificing origin security."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Executing user-edited or model-generated plugins inside networkless Blob URL Web Workers emitting typed JSON slot patches lets users extend web software safely without exposing host DOM, cookies, or storage."
  confirm_signal: "Valid Worker plugins populate declared host UI slots cleanly while undeclared `host:*` calls, network egress under strict worker CSP, and injected raw HTML strings fail closed."
  falsify_signal: "Plugin authoring hits expressiveness limits when every visual interaction has to serialize through declarative JSON slot messages rather than direct DOM APIs."
open_questions:
  - "How rich can declarative slot schemas become (lists, streaming diffs, form controls) before recreating a fragile mini-DOM protocol?"
  - "Can OPFS + Worker ES modules persist signed user plugins cleanly across sessions?"
iterations:
  - date: "2026-12-01"
    summary: "Deployed 3 typed JSON UI slots with built-in and live Blob URL Worker editor enforcing capability manifests."
  - date: "2026-12-01"
    summary: "Reordered 3-slot Worker shell above setup docs, fixed manifest snippet, added CSP-safe DOM syntax highlighting for code/wire/JSON views, hardened 700px embed responsiveness, and routed static assets through the Worker with no-cache headers."
related_labs:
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
  - "Dedicated Workers"
  - "Blob URL Workers"
  - "Typed UI Slot Registry"
  - "CSP worker-src"
related_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
graduated_post: ""
---

## What this lab tests

[Malleable Worker Shell](https://malleable-worker-shell.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/malleable-worker-shell)) mounts built-in and live user-edited Blob URL Dedicated Workers (`worker-src 'self' blob:`) against three versioned JSON UI slots while rejecting undeclared `host:*` calls and raw HTML patches.
