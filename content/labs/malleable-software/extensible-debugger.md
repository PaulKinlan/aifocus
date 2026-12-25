---
title: "extensible web apps: kernel debugger"
seotitle: "Kernel & Plugin Debugger — Extensible Web Apps Demo"
description: "An Extensible Web App built to inspect other Extensible Web Apps via the read-only reflect service—listing plugin manifests, granted and denied permissions, hooks, live events, and active workers."
date: 2026-12-25T20:17:00Z
weight: 90
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Capability-gated worker architectures become opaque if developers cannot inspect why a call was denied, which plugin owns a hook, or how many workers are alive. Building the debugger itself out of ordinary plugins reading the `reflect` service keeps inspection composable and strictly read-only."
enables: "Auditing any open same-origin Extensible Web App tab (manifests, granted/refused permissions, hook listeners, event streams, and server-side space kernels) plus opening the full platform **Workbench**."
how_it_works:
  - "Open the **Debugger** alongside another `extensibleweb.app` demo tab (or click **Open platform Workbench** for the integrated trace and benchmark view)."
  - "Select a target tab with the `target` plugin and step through the `plugins`, `hooks`, `events`, and `workers` panels."
  - "Inspect which capabilities each plugin requested, which the kernel granted, and which calls were refused."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "A read-only `reflect` service exposed to ordinary UI plugins gives developers full observability into permissions, hooks, and worker lifecycles without granting the debugger write authority over other apps."
  confirm_signal: "Each panel (`plugins`, `hooks`, `events`, `workers`) updates live over a shared bus topic from the selected tab while remaining unable to mutate target collections or bypass permission gates."
  falsify_signal: "High-volume event logging over cross-worker messages drops frames or adds measurable overhead when profiling rapid canvas/audio apps."
glossary:
  - term: "Extensible Web Apps — Debugging Guide"
    href: "https://extensibleweb.app/docs/guide/debugging"
    summary: "How the `reflect` service and debugger panels trace manifests, hooks, denials, and space kernels."
  - term: "Extensible Web Apps — Workbench"
    href: "https://extensibleweb.app/workbench/"
    summary: "Interactive platform workbench combining live plugin demos, trace logs, and benchmark timings."
  - term: "Extensible Web Apps — Security Model"
    href: "https://extensibleweb.app/docs/security"
    summary: "Capability-gate rules enforced between plugin workers, the kernel, and space servers."
open_questions:
  - "Should the `reflect` service expose a Fabric-compatible `/_fabric` summary so external coding agents can diagnose denied capabilities automatically?"
  - "What sampling strategy keeps event traces readable on 60 fps apps like Beat Pad and Glowfall?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Kernel Debugger demo paired with Workbench link from `extensibleweb.app` to `/labs/malleable-software/`."
related_labs:
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Provides HTTP-level inspection and SHA-256 verification for server-side Fabric deployments."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Compares wire-level capability inspection across HTTP, Blob, and opaque-iframe workers."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/debugger/"
demo_app_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/beats/"
demo_app_label: "Open Beat Pad target app"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 680
primitives:
  - "Read-Only reflect Service"
  - "Permission Grant/Deny Tracing"
  - "Hook & Worker Inspector"
  - "Cross-Tab Diagnostics"
graduated_post: ""
---

## What this app demonstrates

Debugger (`demos/debugger/`) proves the platform's observability story uses the same primitives as every user app: `target`, `plugins`, `hooks`, `events`, `workers`, and `space` are all independent plugins communicating over a bus topic while reading from the read-only `reflect` service. Hosted via `fabric-ewa` with Fabric source and PRs at [`/demos/debugger/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/debugger/_fabric) and an in-browser editor at [Edit via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=debugger). Beat Pad is embedded below on the same origin so Debugger reflects a live running app immediately inside this page.

{{< demo src="https://fabric-ewa.kinlan-test.workers.dev/demos/beats/?embed=1" title="Beat Pad (live target app on the same origin)" height="520" caption="Select Beat Pad in the Debugger target picker above to inspect its live plugins, permissions, hooks, and events." >}}
