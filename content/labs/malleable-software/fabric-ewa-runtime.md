---
title: "fabric × extensible web apps hybrid runtime"
seotitle: "fabric-ewa — Dynamic Worker Facets Meets Web Worker Plugins"
description: "A clean-room hybrid runtime storing server code (Dynamic Worker Durable Object), capability-gated browser Web Worker plugins, and agent manifests inside one content-addressed Fabric version tree—with cloned-facet PR trials."
date: 2026-12-25T20:30:00Z
weight: 15
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Steve Krouse's [Fabric](https://stevekrouse.com/fabric) handles server-side version history, cross-host forks, and unauthenticated PRs, while [Extensible Web Apps](https://extensibleweb.app/) handles live in-browser plugin composition without forking. Running both models inside one content-addressed repository tests whether a user can customize an app locally in isolated Web Workers, promote that plugin upstream as a Fabric PR, and verify patched server code on a cloned Dynamic Worker SQLite facet before publishing."
enables: "One unified malleable stack: a `Boot` SQLite Durable Object loading `server/app.js` via `worker_loaders` (`globalOutbound: null`) into an isolated SQLite facet, paired with browser plugins rendering safe declarative node trees behind manifest permission checks, review cards, and copy-on-write PR trials."
how_it_works:
  - "Add, toggle, or delete an item in the live **Shared Items** board—every operation runs inside the `server/app.js` Dynamic Worker Durable Object facet backed by SQLite."
  - "Click **Customize**, inspect the linked plugins (`notes-board`, `tag-stats`, `priority-filter`), and click **Review & Add** on **High-Priority Banner** or **Midnight Paper Theme** to inspect its permission card before launching its isolated Web Worker."
  - "Edit or write a plugin inside **Customize**, then click **Promote to Fabric PR** to submit `client/plugins/<id>.js` directly to `POST /_fabric/pull-requests` against the live version tree."
  - "Click **Fabric Inspector → Pull Requests & Trials** and press **Trial on Cloned Facet** to run the PR's patched `server/app.js` and static plugin manifest checks inside an ephemeral cloned Dynamic Worker facet (`POST /_fabric/pull-requests/:id/trial`) without touching live production."
  - "Inspect `POST /_fabric/source`, `POST /_fabric/undo`, and `POST /_fabric/mcp`: owner routes work immediately under `wrangler dev` on localhost and fail closed (`403`) on the public deployment without `ADMIN_TOKEN`."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
  - title: "a link is all you need"
    href: "/a-link-is-all-you-need/"
hypothesis:
  claim: "Unifying a Fabric `Boot` Dynamic Worker supervisor (versioned SQLite source tree + cloned-facet PR trials) with an Extensible Web Apps client kernel (capability-gated Web Workers + CSS-selector `places` + manifest review cards) creates a continuous ramp from local customization to verified upstream contribution."
  confirm_signal: "Dynamic Worker `server/app.js` serves `/api/items` and `/_share` from an isolated SQLite facet; local user plugins run inside blob Web Workers with zero raw HTML sinks; promoting a plugin queues a structured Fabric PR; and trialing that PR validates patched code on an ephemeral facet while owner mutations stay locked (`403`) publicly."
  falsify_signal: "Maintaining dual static manifest parsing across browser and server, handling facet cloning limitations across environments, and guarding against unsafe user plugins add complexity compared with pure static-client or pure server-rendered models."
glossary:
  - term: "Cloudflare Dynamic Workers & Worker Loaders"
    href: "https://developers.cloudflare.com/dynamic-workers/"
    summary: "Runtime `env.LOADER` binding that instantiates isolated Worker modules dynamically with zero outbound network (`globalOutbound: null`)."
  - term: "Durable Object Facets"
    href: "https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/"
    summary: "Isolated sub-objects with their own SQLite storage inside a parent Durable Object, supporting copy-on-write cloning for safe code trial runs."
  - term: "Fabric (stevekrouse.com/fabric)"
    href: "https://stevekrouse.com/fabric"
    summary: "Steve Krouse's HTTP federation protocol exposing `/_fabric`, SHA-256 source maps, `/_fabric/pull-requests`, and `/_fabric/mcp`."
  - term: "Extensible Web Apps"
    href: "https://extensibleweb.app/"
    summary: "Client-first plugin platform executing UI extensions and `.agent.md` agents inside manifest-gated Web Workers."
open_questions:
  - "Should promoted client plugins automatically run headless browser smoke tests alongside the server-side cloned-facet trial?"
  - "How should schema migrations in `server/app.js` declare compatibility across older client plugins in the same version tree?"
  - "Can the same `Boot` supervisor host multiple sibling EWA apps with cross-app read-only `/_share` subscriptions?"
iterations:
  - date: "2026-12-25"
    summary: "Created clean-room `PaulKinlan/fabric-ewa` repository and deployed live Cloudflare Worker combining `Boot` DO, `worker_loaders` Dynamic Workers, cloned SQLite facet trials, `/_fabric` + MCP endpoints, and a capability-gated Web Worker plugin host."
related_labs:
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Standalone inspector for probing live Fabric endpoints including `stevekrouse.com/fabric`."
  - title: "extensible web apps: kernel debugger"
    href: "/labs/malleable-software/extensible-debugger/"
    note: "Inspects live manifests, permissions, and hook events inside `extensibleweb.app`."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Tests isolation gaps across HTTP Workers, same-origin `blob:` Workers, and opaque sandboxed iframes."
live_url: "https://fabric-ewa.kinlan-test.workers.dev"
demo_app_url: "https://fabric-ewa.kinlan-test.workers.dev/demos/survey/answer?survey=demo"
demo_app_label: "Open live Survey server-plugin route"
repo_url: "https://github.com/PaulKinlan/fabric-ewa"
embed_height: 780
primitives:
  - "Boot SQLite Durable Object"
  - "worker_loaders Dynamic Workers"
  - "Cloned SQLite Facet Trials"
  - "Capability-Gated Web Worker Plugins"
  - "Promote-to-Fabric-PR Bridge"
  - "Owner-Gated /_fabric/mcp"
graduated_post: ""
---

## Under the hood

[fabric-ewa](https://fabric-ewa.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/fabric-ewa)) stores every layer of an application inside one content-addressed version tree in `Boot`:

- **`server/app.js`:** Loaded dynamically via `env.LOADER` (`compatibilityFlags: ["no_nodejs_compat", "no_nodejs_compat_v2"]`, `globalOutbound: null`) and mounted inside a Durable Object SQLite facet.
- **`client/plugins/*.js`:** Executed in the browser inside isolated Web Workers (`blob:` URLs governed by `worker-src 'self' blob:`). Every call (`ui`, `items:read`, `items:write`, `theme`) passes through the host kernel's manifest gate and renders declarative JSON node trees with zero raw HTML string sinks.
- **Cloned-facet trial runs (`POST /_fabric/pull-requests/:id/trial`):** Applies a queued PR's patches in memory, boots candidate `server/app.js` on a cloned ephemeral SQLite facet (falling back safely to a fresh facet when `clone()` is unavailable), runs `/_health`, `/api/items`, and `/_share` probes plus static manifest checks on every plugin, and deletes the temporary facet in `finally`.
- **13 Fabric-hosted EWA apps + Option C `survey` server plugin:** Serves the real built EWA platform runtime (`/platform/`, `/assets/`, `/elements/`, `/std/`, `/sw/`, `/vendor/`) alongside 13 unbuilt demo source trees stored in `Boot` SQLite (each with its own `/demos/<app>/_fabric` endpoint and `?embed=1` bridge via `/fabric-embed.js`). `demos/survey/collect.js` (`runs: "server"`) executes directly from `Boot`'s live version inside an isolated Dynamic Worker facet serving [`GET/POST /demos/survey/answer?survey=demo`](https://fabric-ewa.kinlan-test.workers.dev/demos/survey/answer?survey=demo) and supports cloned-facet PR trials.
