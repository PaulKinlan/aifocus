---
title: "extensible web apps: trails"
seotitle: "Trails — Extensible Web Apps Demo"
description: "An activity and training log composed from separate heatmap, weekly canvas chart, personal-bests, and feed plugins—with a Customize sample plugin that switches distances to miles without an upstream units setting."
date: 2026-12-25T20:12:00Z
weight: 40
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Missing settings (like switching kilometers to miles) are the classic reason users resort to browser extensions or feature requests. Trails tests whether transform plugins can reshape displayed values across another plugin's data feed without the original author planning for that preference."
enables: "Installing the **Miles** sample plugin via **Customize** to rewrite displayed distances across the activity log, heatmap, and summaries cleanly through the platform's transform boundary."
how_it_works:
  - "Browse the activity feed, year heatmap, weekly canvas chart, and personal bests—each rendered by its own Web Worker plugin (`activities`, `year`, `weekly`, `bests`)."
  - "Open **Customize** in the bottom corner and install the **Miles** sample plugin after inspecting its permission review card."
  - "Observe distances convert across the app even though the `activities` plugin ships no unit-toggle setting."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Separating raw collection ownership (`activities`) from visualization plugins (`year`, `weekly`, `bests`) and value transforms lets end users inject unit preferences or new charts without forking the host app."
  confirm_signal: "The heatmap, canvas chart, and feed all update cleanly inside the iframe, and adding the Miles sample plugin changes displayed units consistently across views."
  falsify_signal: "Plugins that bypass shared formatting hooks or bake hardcoded units into pre-rendered canvas bitmaps miss user transform plugins."
glossary:
  - term: "Extensible Web Apps"
    href: "https://extensibleweb.app/"
    summary: "Plugin-based web app platform enforcing capability manifests across isolated browser workers."
  - term: "HTML Sanitizer & Allowlist Model"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/HTML_Sanitizer_API"
    summary: "Approach preventing arbitrary inline script or unsafe style injection when rendering plugin-supplied templates."
  - term: "Trusted Types"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Trusted_Types_API"
    summary: "CSP-enforced browser API that `extensibleweb.app` enables so plugin output passes through named sanitization policies."
open_questions:
  - "How should numeric transform plugins advertise units (`km` vs `mi`) so downstream chart axes stay labeled accurately?"
  - "Which summary aggregates belong inside the owning plugin versus derived view plugins?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Trails demo from `extensibleweb.app/demos/trails/` to `/labs/malleable-software/`."
related_labs:
  - title: "extensible web apps: beat pad"
    href: "/labs/malleable-software/extensible-beats/"
    note: "Tests worker-driven canvas rendering for real-time audio."
  - title: "extensible web apps: slotless places & trust marks"
    href: "/labs/malleable-software/extensible-invoice/"
    note: "Shows user plugins transforming pages with no declared slots."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/trails/"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 720
primitives:
  - "Data-Driven Transforms"
  - "Canvas Charts"
  - "Year Heatmap"
  - "Trusted Types CSP"
graduated_post: ""
---

## What this app demonstrates

Trails (`demos/trails/`) splits raw log storage (`activities`) from three read-only analytics plugins (`year`, `weekly`, `bests`). It also validates that visually rich dashboards and route maps render without raw inline `style` attributes under strict `Trusted Types` CSP headers. Hosted via `fabric-ewa` with Fabric source inspection and PRs at [`/demos/trails/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/trails/_fabric) and an in-browser editor at [Edit via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=trails).
