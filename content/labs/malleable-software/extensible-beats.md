---
title: "extensible web apps: beat pad"
seotitle: "Beat Pad — Extensible Web Apps Demo"
description: "A 16-step drum machine built entirely from isolated Web Worker plugins, with AudioWorklet synthesis, an OffscreenCanvas radar visualizer, Euclidean rhythm controls, and live user theming via Customize."
date: 2026-12-25T20:10:00Z
weight: 20
draft: false
authors:
  - paulkinlan
lab_status: "iterating"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Audio sequencers are usually shipped as monolithic client bundles where adding a visualizer, rhythm generator, or color theme requires rebuilding the app. Splitting synthesis, rhythm logic, visualization, and theming into separate capability-gated Web Workers tests whether real-time multimedia stays responsive under message-passing isolation."
enables: "Composing audio tools from replaceable plugins—pressing **Customize** lets any visitor install **Sunset theme** (or write their own plugin) straight into the running drum machine with zero fork or redeploy."
how_it_works:
  - "Press play in the embedded sequencer and trigger steps across the 16-step grid; every hit is synthesized in an `AudioWorklet` without external audio samples."
  - "Use the Euclidean rhythm menu plugin to generate drum patterns; it updates the sequencer strictly through declared commands and shared collection state."
  - "Watch the ripples radar visualizer draw on a canvas in sync with the shared transport record."
  - "Open **Customize** in the corner, pick **Sunset theme** from the samples list, inspect its permission review card, and accept it to re-theme the running app."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "An AudioWorklet-backed sequencer, a Euclidean pattern generator, and a worker-hosted canvas visualizer can coordinate solely through kernel-mediated messages and shared records without glitching audio timing or sacrificing live user theming."
  confirm_signal: "Audio playback stays steady during step edits, visual ripples track the transport clock, and installing the Sunset theme sample from Customize updates colors immediately after review."
  falsify_signal: "Heavy redraw bursts or message-passing jitter between workers cause visible frame drops or desynchronized beat indicators relative to audio output."
glossary:
  - term: "Extensible Web Apps"
    href: "https://extensibleweb.app/"
    summary: "Plugin-based web app platform where every UI shell, storage service, audio module, and AI agent runs inside an isolated Worker governed by a manifest."
  - term: "AudioWorklet API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet"
    summary: "Dedicated real-time audio rendering thread in browsers used here to synthesize drum hits without blocking the main UI thread."
  - term: "OffscreenCanvas API"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas"
    summary: "Canvas interface transferable to a Web Worker so visualizer plugins can render frames off the main thread."
open_questions:
  - "How low can structured-clone message latency stay when multiple visualizers subscribe to the same transport clock?"
  - "Should audio effect chains be exposed via shared hooks (as in `audio-editor`) or dedicated AudioWorklet ports?"
iterations:
  - date: "2026-12-25"
    summary: "Added live embedded Beat Pad demo from `extensibleweb.app/demos/beats/` to the `/labs/malleable-software/` track."
related_labs:
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Pairs client-side worker plugins with Fabric's server-first HTTP source inspection and PR protocol."
  - title: "extensible web apps: studio board"
    href: "/labs/malleable-software/extensible-board/"
    note: "Applies the same plugin model to nested view slots and kanban workflows."
live_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/beats/"
repo_url: "https://github.com/PaulKinlan/ExtensibleWebApps"
embed_height: 680
primitives:
  - "Web Worker Plugins"
  - "AudioWorklet"
  - "OffscreenCanvas"
  - "Customize Review Cards"
graduated_post: ""
---

## What this app demonstrates

Beat Pad separates three plugins—`sequencer`, `euclid`, and `ripples`—behind the Extensible Web Apps kernel. None of the plugins share a global DOM scope or import each other directly; they coordinate through declared commands and shared state collections. This embed runs directly from `fabric-ewa`'s Fabric `Boot` SQLite store with live source inspection and PRs at [`/demos/beats/_fabric`](https://fabric-ewa.kinlan-test.workers.dev/demos/beats/_fabric) and an in-browser editor at [Edit via Fabric](https://fabric-ewa.kinlan-test.workers.dev/?inspect=beats). Changes made inside the iframe stay partitioned to your browser tab.
