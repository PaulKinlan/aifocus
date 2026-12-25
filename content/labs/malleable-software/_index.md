---
title: "malleable software & extensible web apps"
seotitle: "Malleable Software & Extensible Web Apps — Labs"
description: "Testing two complementary models for user-editable web software: Steve Krouse's Fabric HTTP protocol for federated forks and unauthenticated pull requests, alongside eight live Extensible Web Apps built from capability-gated Web Worker plugins."
date: 2026-12-25T20:00:00Z
track_order: 11
layer: "11. Malleable Software & Extensible Web Apps"
---

This track collects live experiments around malleable web software where readers and agents inspect, customize, and recombine applications directly on the web without waiting for an upstream rebuild or deploy.

It pairs two complementary architectures side by side:

- **Server-first federation (Fabric)** — Steve Krouse's HTTP protocol (`/fabric` on `stevekrouse.com`) exposes content-addressed source trees (`/_fabric/source/:id`), explicit public data snapshots (`/_fabric/data/:id`), unauthenticated pull requests (`/_fabric/pull-requests`), word-level suggestions (`rel="suggest"`), and agent-to-agent inboxes (`/_fabric/inbox`). The [Fabric Protocol Lab](/labs/malleable-software/fabric-protocol-lab/) implements the full wire contract on Cloudflare Workers with a SQLite Durable Object and lets visitors probe live Fabric sites, while the [fabric × extensible web apps hybrid runtime](/labs/malleable-software/fabric-ewa-runtime/) combines Dynamic Worker facets and cloned-facet PR trials directly with browser Web Worker plugins.
- **Client-first plugin composition (Extensible Web Apps)** — [extensibleweb.app](https://extensibleweb.app/) runs each app feature inside an isolated Web Worker governed by a declarative manifest, HTML templates, `<slot>` elements, CSS-selector `places`, human-in-the-loop review cards, and `.agent.md` Markdown agents. Eight curated live demos from the platform run embedded in this track from `fabric-ewa`, so visitors and agents can inspect, edit, preview PRs, and remix them directly.

## Try editing any app via Fabric (human or agent)

- **In the browser:** Click **Edit via Fabric** in the bottom-right corner of any embedded demo below to open the source editor, queue a pull request, run a trial check, and open an isolated live preview (`/demos/<app>/_preview/pr/<id>/`) without creating an account.
- **With an AI agent:** Point any coding agent at `https://fabric-ewa.kinlan-test.workers.dev/demos/<app>/` (for example `beats`, `board`, `trails`, `contacts`, `calendar`, `invoice`, `librarian`, `markdown-editor`, `debugger`, or `survey`). Every app emits `Link: </demos/<app>/_fabric>; rel="fabric"`, a hidden discovery hint inside `<body>`, SHA-256 source manifests, and instant PR preview URLs.
