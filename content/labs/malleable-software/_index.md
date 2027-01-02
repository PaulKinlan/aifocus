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
- **Smooth-ramp graduation, portability & browser extensions** — Three follow-up experiments test the open questions from [What if source control was built into the app?](/fabric/): the [Smooth-Ramp Bridge Lab](/labs/malleable-software/fabric-smooth-ramp-lab/) runs a client plugin inside an opaque sandbox and graduates that exact plugin plus canonical SHA-256-verified data into an isolated hosted Fabric fork; the [Portable Harness Lab](/labs/malleable-software/fabric-portable-harness-lab/) measures how cleanly `@cf/deepseek-ai/deepseek-v4.1-flash-1214` translates a Cloudflare Worker app into standalone Node.js or Deno from `/_fabric/source/live` alone; and the [Malleable Extension Studio](/labs/malleable-software/malleable-extension-studio/) adds `_fabric/manifest.json` discovery, permission diffing, prompt editing, and `.zip` export for Chrome MV3 extensions.
- **Client-first plugin composition (Extensible Web Apps)** — [extensibleweb.app](https://extensibleweb.app/) runs each app feature inside an isolated Web Worker governed by a declarative manifest, HTML templates, `<slot>` elements, CSS-selector `places`, human-in-the-loop review cards, and `.agent.md` Markdown agents. Eight curated live demos from the platform run embedded in this track from `fabric-ewa`, so visitors and agents can inspect, edit, preview PRs, and remix them directly.

## How the architecture fits together

All three experiments in this track separate **control plane**, **versioned app logic**, and **app data** so unmerged pull requests cannot mutate live state or leak private data:

```text
Control Plane (Boot DO SQLite / aifocus D1)
  - versions, pull_requests, auth/passkeys, rate limits, fault counters
  - never exposed as a binding to app logic or untrusted PR code

Versioned Logic (SHA-256 content-addressed trees)
  - aifoc.us: Hugo essays, templates, datasets, standalone HTML tools
  - fabric-ewa: server/app.js + 13 Extensible Web Apps demos

Isolated Data & Execution
  - Owner-only client PR previews: opaque-origin iframe (sandbox="allow-scripts allow-forms")
    + host-brokered OPFS shadow draft over MessageChannel
    + explicit human buttons to Copy live work / Export / Promote / Discard
  - Server Dynamic Workers: env.LOADER with globalOutbound: null,
    cpuMs + subRequests limits, wall-clock abort, 3-strike fault breaker,
    and owner-only server previews against fresh seeded facets
```

- **No server execution on `aifoc.us`:** Fabric PRs sent to [`aifoc.us/_fabric`](https://aifoc.us/_fabric) are stored in D1 for human review only. Automated GitHub PR branches exclude build/auth/workflow files and `fabric/*` branches are excluded from Cloudflare Pages preview builds. Standalone HTML tool previews on [`/_fabric/code?tab=tools`](https://aifoc.us/_fabric/code?tab=tools) run in an opaque-origin `<iframe sandbox="allow-scripts">`.
- **Contained runtime on `fabric-ewa`:** Only the site owner can open previews of pull requests. Untrusted client code runs inside `/demos/<app>/_preview/pr/<id>/shell` (trusted host toolbar + opaque-origin iframe + shadow OPFS draft). Server-side Dynamic Worker previews and trials also require owner sign-in and never clone live facet data into unmerged PRs.
- **Fork to your own Cloudflare account:** Visitors and agents who want to modify server code or run their own unrestricted instance can click **Deploy to Cloudflare** on [`/_fabric/fork`](https://fabric-ewa.kinlan-test.workers.dev/_fabric/fork) or run the zero-dependency [`fork.mjs`](https://fabric-ewa.kinlan-test.workers.dev/_fabric/fork.mjs) CLI helper to deploy into their own account.

## Try editing any app via Fabric (human or agent)

- **In the browser:** Click **Edit via Fabric** in the bottom-right corner of any embedded demo below to open the source editor and queue a pull request without creating an account. Only the site owner can open the sandboxed preview. To run your change yourself, fork the site.
- **With an AI agent:** Point any coding agent at `https://fabric-ewa.kinlan-test.workers.dev/demos/<app>/` (for example `beats`, `board`, `trails`, `contacts`, `calendar`, `invoice`, `librarian`, `markdown-editor`, `debugger`, or `survey`). Every app emits `Link: </demos/<app>/_fabric>; rel="fabric"`, a hidden discovery hint inside `<body>`, SHA-256 source manifests, and sandboxed PR preview URLs.
