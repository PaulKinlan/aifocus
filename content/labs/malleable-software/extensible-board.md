---
title: "extensible web apps: studio board"
seotitle: "Studio Board — Extensible Web Apps Demo"
description: "A kanban project board where covers, labels, due dates, checklists, WIP limits, and pulse charts are independent Web Worker plugins composing into shared card and column slots."
date: 2026-12-25T20:11:00Z
weight: 30
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Project management apps quickly accumulate feature flags because every team requests slightly different fields, WIP caps, and board summaries. Studio Board tests whether a core card schema plus plugin-provided view slots and transforms can keep the base app minimal while supporting dense productivity UI."
enables: "Dropping in independent `due`, `checklist`, `wip`, and `pulse` plugins—and toggling user themes like **Focus** and **Midnight** through **Customize**—without modifying the board plugin."
how_it_works:
  - "Inspect the board cards and open a card screen to see checklists and due dates rendered inside slots exposed by the `studio` plugin."
  - "Notice column headers reflect WIP limit transforms computed by the separate `wip` plugin rather than hardcoded inside `board.js`."
  - "Open **Customize** to try the **Focus** or **Midnight theme** sample plugins and watch the review card explain each permission before applying."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "Plain HTML `<template>` views with declarative `<slot>` extension points and host-enforced CSS tokens can render multi-column kanban software whose sub-features are completely replaceable plugins."
  confirm_signal: "Due dates, checklists, WIP indicators, and pulse metrics render coherently across desktop and narrow viewports while remaining removable and themeable from Customize."
  falsify_signal: "Slot nesting depth or repeated cross-worker re-renders make card interactions feel sluggish or create fragile CSS coupling between independent plugins."
glossary:
  - term: "Extensible Web Apps"
    href: "https://extensibleweb.app/"
    summary: "Plugin-based web app platform executing every feature in an isolated Web Worker with manifest-gated capabilities."
  - term: "HTML <template> and <slot> Elements"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_templates_and_slots"
    summary: "Native web primitives used to declare safe declarative views and named extension regions."
  - term: "CSS Cascade Layers (@layer)"
    href: "https://developer.mozilla.org/en-US/docs/Web/CSS/@layer"
    summary: "Layering primitive that orders platform tokens, scoped plugin stylesheets, and page overrides deterministically."
open_questions:
  - "How should two competing plugins declare ordering when both inject metadata into the same card slot?"
  - "When does a plugin-owned transform (`wip`) need schema validation on its output?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Studio Board demo from `extensibleweb.app/demos/board/` to `/labs/malleable-software/`."
related_labs:
  - title: "extensible web apps: trails"
    href: "/labs/malleable-software/extensible-trails/"
    note: "Demonstrates data-driven canvas charts and unit transforms."
  - title: "extensible web apps: kernel debugger"
    href: "/labs/malleable-software/extensible-debugger/"
    note: "Inspects every plugin's manifest, slots, and events live."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/board/"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 680
primitives:
  - "Nested Plugin Slots"
  - "Header Transforms"
  - "HTML Templates & morphdom"
  - "Manifest Review Cards"
graduated_post: ""
---

## What this app demonstrates

Studio Board (`demos/board/`) keeps card ownership inside one plugin (`board.js`) while delegating `due`, `checklist`, `wip`, and `pulse` to separate plugins. Every plugin renders plain HTML templates styled through shared CSS tokens rather than inline styles, so themes added through **Customize** affect every plugin consistently. Hosted via `fabric-ewa` with Fabric source inspection and PRs at [`/demos/board/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/board/_fabric) and an in-browser editor at [Edit via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=board).
