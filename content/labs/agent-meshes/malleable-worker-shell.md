---
title: "malleable worker plugin shell"
seotitle: "Malleable Worker Plugin Shell"
description: "Host shell exposing typed JSON UI slots with a 3-topology Worker Isolation Reality Matrix (HTTP vs. Blob vs. Opaque-Iframe), Host Manifest Review attenuation toggles, generic-type guards, and watchdog preemption."
date: 2026-12-01T09:19:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "7. P2P Sync, Persistent Surfaces & Plugin Shells"
why: "Users increasingly generate custom widgets and extensions for the software they use every day, yet letting untrusted plugin code share the main `window` exposes every cookie, token, and DOM API to arbitrary JavaScript. Running user plugins inside isolated Web Workers that can only emit typed JSON patches into explicitly declared host UI slots—while testing the real isolation difference between HTTP, Blob, and Opaque-Iframe Workers—lets apps stay malleable without hiding platform caveats."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Executing user-edited or model-generated plugins inside capability-gated Web Workers emitting typed JSON slot patches lets users extend web software safely without exposing host DOM—provided the host selects an isolation topology that actually enforces network and storage boundaries."
  confirm_signal: "Valid Worker plugins populate declared host UI slots cleanly, Host Manifest Review attenuation toggles revoke individual capabilities live, generic-type validation rejects malformed payloads, and the watchdog preempts runaway loops while undeclared `host:*` calls and raw HTML strings fail closed."
  falsify_signal: "The 3-topology Isolation Reality Matrix proves same-origin `blob:` Workers inherit parent network/storage policy unless moved into an HTTP-CSP Worker or opaque-iframe Worker, and the interactive expressiveness falsifier shows where fixed JSON slot schemas constrain custom interactive UI."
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

## What this lab tests

[Malleable Worker Shell](https://malleable-worker-shell.kinlan-test.workers.dev) ([GitHub](https://github.com/PaulKinlan/malleable-worker-shell)) mounts built-in and live user-edited Worker plugins against versioned JSON UI slots while rejecting undeclared `host:*` calls, malformed generic types, raw HTML patches, and runaway loops (via watchdog termination). A live **3-Topology Isolation Reality Matrix** compares same-origin HTTP Workers, `blob:` Workers, and opaque-iframe Workers empirically alongside **Host Manifest Review** attenuation toggles and an interactive `falsify_signal` expressiveness probe.
