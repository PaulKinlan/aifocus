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
  - "Click **Fabric Inspector → Pull Requests & Trials** to read the diff of any pull request. Signed in as the owner, you can also open the **Sandboxed Preview ↗** shell (`/demos/<app>/_preview/pr/<id>/shell`) with isolated OPFS shadow storage, and run Dynamic Worker server trials and previews."
  - "Inspect `POST /_fabric/source`, `POST /_fabric/undo`, `POST /_fabric/mcp`, and `GET/POST /demos/survey/_preview/pr/<id>/answer`: owner routes work with Passkey owner auth (or `ADMIN_TOKEN` Bearer) and fail closed (`403`) publicly with a `forkUrl` to deploy your own copy."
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
  - date: "2026-12-26"
    summary: "Added hard Dynamic Worker limits (`cpuMs`/`subRequests`), parent wall-clock aborts, preview rate limiting, and a 3-strike fault circuit breaker; sandboxed client PR previews behind an opaque-origin shell with host-brokered OPFS shadow storage (`MessageChannel`); gated server PR previews/trials to owner auth on fresh seeded facets; and added 1-click Deploy to Cloudflare plus `/_fabric/fork.mjs` CLI forking."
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

## Architecture

[fabric-ewa](https://fabric-ewa.kinlan-test.workers.dev) ([source on GitHub](https://github.com/PaulKinlan/fabric-ewa)) separates **control plane**, **versioned app logic**, and **isolated app data** so unmerged pull requests cannot mutate live state or read private data:

```text
Browser
  Trusted Host Shell (/demos/<app>/_preview/pr/<id>/shell, preview-shell.js)
    |-- MessageChannel (fs.*, kv.*) --> Opaque-Origin PR Iframe
    |                                   (sandbox="allow-scripts allow-forms",
    |                                    preview-bridge.js, origin: null)
    |-- Shadow OPFS: fabric-pr-drafts/<app>-pr-<id>/ (512 KB/file, 4 MB/draft)
    '-- Explicit human clicks only --> Copy live work / Export / Promote / Discard

Cloudflare Worker (src/worker.ts)
  |-- Read-only static runtime (/platform, /assets, /std, /elements, CORS: *)
  |-- Passkey & ADMIN_TOKEN auth (/_fabric/auth/*)
  '-- Boot SQLite Durable Object (src/boot.ts)
        |-- Control Plane SQLite (versions, pull_requests, users, passkeys,
        |   sessions, inbox_threads, rate_limits, faults:<codeKey> KV)
        |-- Live Dynamic Worker Facet (env.LOADER, globalOutbound: null,
        |   cpuMs: 50, subRequests: 10, 4s wall timeout)
        '-- Ephemeral PR / Trial Facet (owner-only, fresh seeded SQLite,
            cpuMs: 25, subRequests: 5, 2.5s wall timeout, 3-strike breaker)
```

## How isolation and data separation work

- **Control plane vs. sub-workers:** `Boot` holds versions, PR queues, accounts, passkeys, sessions, rate limits, and fault counters in its own SQLite database. Every Dynamic Worker loaded via `env.LOADER` runs with `compatibilityFlags: ["no_nodejs_compat", "no_nodejs_compat_v2"]`, `env: {}`, and `globalOutbound: null`.
- **Client PR previews with Pattern 1 shadow storage:** Unmerged client PRs render inside `/demos/<app>/_preview/pr/<id>/shell`, which only the signed-in owner can open. The outer shell runs on the trusted origin under `WORKBENCH_CSP` while the PR itself runs inside `<iframe sandbox="allow-scripts allow-forms">` (`origin: null`, `form-action 'none'`, `Referrer-Policy: no-referrer`, `/preview-bridge.js` injected before app scripts, `/fabric-embed.js` omitted).
  - Because an opaque origin blocks direct `localStorage`, IndexedDB, and OPFS, `preview-shell.js` brokers scoped `fs.*` and `kv.*` RPCs over a transferred `MessageChannel` into `fabric-pr-drafts/<app>-pr-<id>/`, and `preview-bridge.js` shims `navigator.locks.request` and `localStorage` `SecurityError`s so EWA boots cleanly.
  - Users keep their work across reloads without giving untrusted PR code ambient access to live storage. Only explicit human toolbar clicks (**Copy live work into draft**, **Export draft JSON**, **Promote draft to live**, **Discard draft**) cross the boundary.
- **No live data cloning into unmerged PRs:** `forwardToPrPreviewServerPlugin()` and `trialPullRequest()` run against a **fresh seeded SQLite facet** and delete the ephemeral facet in `finally`. Copy-on-write `facets.clone()` is reserved for owner-authenticated pre-merge/publish checks inside `publishVersion()` and `mergePullRequest()`.

## Runtime limits and server PR boundaries

- **CPU and subrequest caps:** `workerd` enforces `cpuMs: 50 / subRequests: 10` on live facets and `cpuMs: 25 / subRequests: 5` on untrusted trials/previews, halting synchronous loops (such as `do {} while (true)`) immediately.
- **Wall-clock aborts:** `fetchFacetWithTimeout()` enforces a `4s` live deadline and `2.5s` trial/preview deadline, calling `facets.abort()` so async loops cannot hang requests.
- **Rate limit and circuit breaker:** Server PR previews are capped at `30/hour` per sender prefix (`429`). After `3` consecutive CPU/timeout/boot faults for the same `codeKey`, further requests fail fast (`422`) without spawning an isolate.
- **Owner-only server previews:** `GET/POST /demos/survey/_preview/pr/<id>/answer` and Dynamic Worker server trials require owner sign-in (returning `403` with `forkUrl` otherwise).

## Forking into your own Cloudflare account

- **Option A — 1-click Deploy to Cloudflare:** Visit [`/_fabric/fork`](https://fabric-ewa.kinlan-test.workers.dev/_fabric/fork) or use [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/PaulKinlan/fabric-ewa) to fork `PaulKinlan/fabric-ewa` into your own GitHub and Cloudflare account with its own Durable Object and Worker Loader.
- **Option B — One-command CLI / agent fork:** Download and run [`fork.mjs`](https://fabric-ewa.kinlan-test.workers.dev/_fabric/fork.mjs) to pull a content-addressed source snapshot and deploy into your own account without GitHub:
  ```sh
  curl -sSL https://fabric-ewa.kinlan-test.workers.dev/_fabric/fork.mjs -o fork.mjs
  node fork.mjs --app=beats --dir=./fabric-fork-beats
  cd fabric-fork-beats && npx wrangler deploy
  ```
- **13 Fabric-hosted EWA apps + Option C `survey` server plugin:** Serves the built EWA runtime (`/platform/`, `/assets/`, `/elements/`, `/std/`, `/sw/`, `/vendor/`, with `Access-Control-Allow-Origin: *` for sandboxed module loads) alongside 13 unbuilt demo source trees stored in `Boot` SQLite. `demos/survey/collect.js` (`runs: "server"`) executes directly from `Boot`'s live version at [`GET/POST /demos/survey/answer?survey=demo`](https://fabric-ewa.kinlan-test.workers.dev/demos/survey/answer?survey=demo).
