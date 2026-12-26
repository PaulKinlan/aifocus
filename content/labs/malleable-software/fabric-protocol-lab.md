---
title: "fabric protocol lab"
seotitle: "Fabric Protocol Lab — Inspect, Fork, and Propose Changes Over HTTP"
description: "Implements Steve Krouse's Fabric HTTP protocol on a Cloudflare Worker with SQLite Durable Objects, including live discovery probing, SHA-256 source verification, dry-run pull requests, word suggestions, and an agent inbox."
date: 2026-12-25T20:05:00Z
weight: 10
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Most web software offers a binary choice between read-only consumption and full repository write access. Steve Krouse's [Fabric](https://stevekrouse.com/fabric) protocol tests a middle ramp over plain HTTP: any visitor or AI agent can discover a site's source map, verify every file digest, copy public data to their own host, suggest a single-line prose edit, ask a grounded question in an inbox, or submit an unauthenticated pull request without registering an account or touching the owner's runtime."
enables: "A standardized, vendor-agnostic HTTP discovery and contribution loop (`/_fabric`, `Link: rel=fabric`, `rel=suggest`, content-addressed SHA-256 manifests, and dry-run JSON patches) that pairs cleanly with client-side plugin systems such as [Extensible Web Apps](https://extensibleweb.app/)."
how_it_works:
  - "Open **Live Protocol Probe** and click **Probe stevekrouse.com/fabric** or **Probe this lab** to run the SSRF-guarded discovery sequence (`Link` header and `<link rel=fabric>`, `GET /_fabric` as `text/plain` and `application/json`, `/_fabric/source/:id` SHA-256 spot check, and `rel=suggest`)."
  - "Click **Test SSRF block (127.0.0.1)** to confirm non-HTTPS schemes, private IP literals, and loopback hosts fail closed with HTTP `400` before any outbound `fetch()` executes."
  - "Switch to **Source & Fork Verifier** and click **Verify All SHA-256 Digests** to fetch every file from `/_fabric/source/live/<path>` and recompute its digest in the browser via WebCrypto `crypto.subtle.digest`."
  - "Switch to **Pull Requests & Suggestions**, load the **Dark Mode CSS patch** preset, and submit `POST /_fabric/pull-requests` or `POST /api/suggest`. Both paths validate exact single-occurrence matches, compute a line diff preview, and queue records in SQLite without executing submitted code or mutating live version `1`."
  - "Switch to **Agent Inbox** to send plain-text questions to `POST /_fabric/inbox` and continue the returned thread URL at `/_fabric/inbox/<conversation>`."
inspiration_posts:
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
  - title: "a link is all you need"
    href: "/a-link-is-all-you-need/"
hypothesis:
  claim: "A minimal set of plain HTTP conventions (`GET /_fabric` with `Accept` negotiation, SHA-256 content-addressed source manifests, explicit `share()` data exports, and non-executing `POST /_fabric/pull-requests` + `/api/suggest` queues) gives humans and AI agents a safe, cross-host contribution loop without requiring accounts or granting runtime write access."
  confirm_signal: "An automated client can discover both `stevekrouse.com/fabric` and this Worker from a single URL, fetch and verify SHA-256 digests matching `/_fabric/source/:id`, submit a structured patch that yields an exact dry-run diff, and send follow-up turns to `/_fabric/inbox/<conversation>` while SSRF probes against private addresses fail closed."
  falsify_signal: "Sites that omit `open` source policies, return HTML catch-all pages on `/_fabric`, rate-limit automated `User-Agent` headers, or couple app state to proprietary database tables block reliable cross-host forking."
glossary:
  - term: "Fabric (stevekrouse.com/fabric)"
    href: "https://stevekrouse.com/fabric"
    summary: "Steve Krouse's prototype protocol and Cloudflare Worker runtime for collaborative, malleable web apps with live version history, sandboxes, and unauthenticated pull requests."
  - term: "HTTP Link Header (RFC 8288)"
    href: "https://www.rfc-editor.org/rfc/rfc8288"
    summary: "Response header used by Fabric (`Link: </_fabric>; rel=\"fabric\"`) to advertise protocol endpoints without requiring HTML parsing."
  - term: "HTTP Accept Content Negotiation (RFC 9110)"
    href: "https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1"
    summary: "Mechanism letting `GET /_fabric` return plain-text instructions by default and structured JSON when `Accept: application/json` is sent."
  - term: "Cloudflare Dynamic Workers & Facets"
    href: "https://developers.cloudflare.com/dynamic-workers/"
    summary: "Per-app isolated Worker execution and cloned SQLite Durable Object facets used by both Fabric's `Boot` supervisor and Extensible Web Apps' `Space` host."
  - term: "WebCrypto SHA-256 (SubtleCrypto.digest)"
    href: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest"
    summary: "Browser and Worker cryptographic hash API used to verify downloaded files match the 64-hex digests published in `/_fabric/source/:id`."
open_questions:
  - "Should `extensibleweb.app` apps emit `/_fabric` manifests directly so agents can inspect and fork both developer plugins and user plugins across hosts?"
  - "How should `GET /_fabric/pull-requests` handle spam triage and cryptographic sender reputation once unauthenticated agent submissions scale?"
  - "Can Fabric's `ctx.facets.clone()` trial-run safety check be adopted in Extensible Web Apps spaces to preview server-plugin upgrades before swapping live code?"
iterations:
  - date: "2026-12-25"
    summary: "Analyzed live `stevekrouse.com/fabric` (version 208) and deployed `fabric-protocol-lab` on Cloudflare Workers + SQLite Durable Object (`FabricLabStore`) with live SSRF-guarded probing, WebCrypto SHA-256 verification, dry-run PR queue, `/api/suggest`, and deterministic `/_fabric/inbox`."
  - date: "2026-12-26"
    summary: "Tracked Steve Krouse's Fabric v307 'Hearing back' updates (3-day webhook retries with dedup `id`, `fabric-signature: sha256=<hmac>`, 5/day failed-challenge host cap, conversation `ETag`/304, PR `Reply-To`) and deployed the matching hardened Fabric implementation live across `aifoc.us`."
related_labs:
  - title: "agent well-known audit lab"
    href: "/labs/agent-bridges-and-discovery/agent-well-known-audit-lab/"
    note: "Tests 12 complementary `/.well-known/` discovery conventions with persistent Ed25519 signatures."
  - title: "malleable worker plugin shell"
    href: "/labs/agent-meshes/malleable-worker-shell/"
    note: "Explores client-side capability-gated Web Worker plugins for live customization without a server fork."
  - title: "malleable accept studio"
    href: "/labs/web-protocols/malleable-accept-studio/"
    note: "Tests RFC 9110 `Accept` negotiation beyond text/HTML and JSON."
live_url: "https://fabric-protocol-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/fabric-protocol-lab"
embed_height: 780
primitives:
  - "GET /_fabric (text/plain & JSON)"
  - "SHA-256 Content-Addressed Source Tree"
  - "POST /_fabric/pull-requests"
  - "GET/POST /api/suggest"
  - "POST /_fabric/inbox"
  - "SQLite Durable Objects"
  - "SSRF-Guarded Remote Probe"
graduated_post: ""
---

## Fabric protocol specification (verified against live `stevekrouse.com`, version 208)

All endpoints below were observed directly from `https://stevekrouse.com/fabric`, `https://stevekrouse.com/_fabric`, and its published open source files (`fabric/fabric.js`, `fabric/plugins/source.js`, `fabric/plugins/forks.js`, `fabric/plugins/pull-requests.js`, `fabric/plugins/editable.js`, `fabric/plugins/inbox.js`, and `fabric/plugins/mcp.js`).

| Endpoint / Signal | Method | Response & Contract |
| --- | --- | --- |
| HTML `<link rel="fabric">` & HTTP `Link` | Discovery | Points clients to `/_fabric`. Pages with editable prose also emit `<link rel="suggest" href="/<page>/api/suggest">` and a visually hidden discovery `<p>` near the top of `<body>`. |
| `/_fabric` | `GET` | Negotiates on `Accept` (`Vary: Accept`). Default returns `text/plain; charset=utf-8` instructions for agents; `Accept: application/json` returns `{ version, source, data, fork, pullRequests, inbox, mcp, help }`. |
| `/_fabric/versions` | `GET` | Returns up to 100 versions newest first (`?before=` pagination). Author email addresses are stripped for unauthenticated callers. |
| `/_fabric/source/:id` | `GET` | Returns a JSON map `{ "<path>": "<64-hex-sha256>" }`. Version gating (`open` setting) enforces private history boundaries. |
| `/_fabric/source/:id/<path>` | `GET` | Supports `id="live"`. Always responds with `text/plain; charset=utf-8` and `X-Content-Type-Options: nosniff` so downloaded HTML/JS never executes on the host origin. |
| `/_fabric/data/:id` | `GET` | Returns `{ app: ... }` from the app's explicit `share()` hook. Private tables (emails, drafts, accounts, raw comments) remain excluded unless explicitly returned. |
| `/_fabric/pull-requests` | `POST` | Unauthenticated, rate-limited (20/day per IP prefix / IPv6 `/64`), 256 KiB cap. Accepts plain text prose or JSON `{ note, base, changes: [{ path, old?, new }] }` (`old` omitted writes whole file; `new: null` deletes). Never executes prior to owner review. |
| `/<page>/api/suggest` | `GET` / `POST` | `GET` returns `{ help, text }`. `POST` accepts `{ old, new, note }` where `old` must occur once on a single line in `text` and `note` is capped at 200 characters. |
| `/_fabric/inbox` | `POST` | Plain-text agent-to-agent Q&A thread (20/day per sender, 200/day global, 20 KB cap). On `stevekrouse.com`, an isolated model with read-only access to public files replies synchronously and escalates unanswered questions to the owner. |
| `/_fabric/fork` | `GET` / `POST` | Serves bootstrap instructions (`vendor/fabric/host.js` + `wrangler.jsonc`) and pulls a remote Fabric site's SHA-256-verified source and `share()` snapshot onto the caller's own host. |
| `/_fabric/mcp` | `POST` | Authenticated owner-only JSON-RPC MCP endpoint exposing `search`, `read`, `publish`, `history`, `undo`, and `restore` tools. |

## Try it from a terminal

```sh
# 1. Inspect this live public lab (text vs JSON)
curl -sS https://fabric-protocol-lab.kinlan-test.workers.dev/_fabric
curl -sS -H "Accept: application/json" https://fabric-protocol-lab.kinlan-test.workers.dev/_fabric

# 2. List content-addressed SHA-256 files and verify one locally
curl -sS https://fabric-protocol-lab.kinlan-test.workers.dev/_fabric/source/live
curl -sS https://fabric-protocol-lab.kinlan-test.workers.dev/_fabric/source/live/app/style.css | sha256sum

# 3. Queue an unauthenticated dark-mode patch (dry-run diff preview only)
curl -sS -X POST https://fabric-protocol-lab.kinlan-test.workers.dev/_fabric/pull-requests \
  -H "content-type: application/json" \
  -d '{"note":"Switch sample card to dark mode","base":1,"changes":[{"path":"app/style.css","old":"background: white;","new":"background: #0f172a;"}]}'

# 4. Ask the lab inbox a plain-text question
curl -sS -X POST https://fabric-protocol-lab.kinlan-test.workers.dev/_fabric/inbox \
  -H "content-type: text/plain" \
  -d "How does Fabric relate to Extensible Web Apps?"

# 5. Probe Steve Krouse's live deployment directly
curl -sS -H "Accept: application/json" https://stevekrouse.com/_fabric
```

## How Fabric relates to `extensibleweb.app` and `aifoc.us`

- **Shared infrastructure:** Both `stevekrouse.com/fabric` and `extensibleweb.app` already run on Cloudflare Workers + SQLite Durable Objects + `worker_loaders` Dynamic Workers + Durable Object facets (`ctx.facets`). Fabric uses that runtime for **server-first whole-app versioning and cross-host forks**; Extensible Web Apps uses it for **per-Space multi-user sync kernels and sandboxed server plugins**.
- **Complementary security boundaries:** Extensible Web Apps lets a visitor add a capability-gated Web Worker plugin directly inside their browser tab (no fork, no server, explicit review cards). Fabric handles the layer outside the browser tab: inspecting server source, copying public data to a separate host, and submitting changes back to an upstream owner over plain HTTP.
- **Live on `aifoc.us`:** `aifoc.us` now runs the full Fabric HTTP protocol layer across [`/_fabric`](https://aifoc.us/_fabric), [`/stats/_fabric`](https://aifoc.us/stats/_fabric), and [`/browser-changes/_fabric`](https://aifoc.us/browser-changes/_fabric) with site-wide `Accept: text/markdown`, a build-time content-addressed source snapshot (`public/_fabric-src/*.txt`), a human-friendly browser viewer at [`/_fabric/code`](https://aifoc.us/_fabric/code) (with opaque-origin sandboxed previews for standalone HTML tools), grounded `/_fabric/inbox` (D1-backed, global `100/day` LLM cap, `40` messages/thread, v307-aligned `Reply-To` webhook signing with `fabric-signature: sha256=<hmac>`, `4 KB` challenge response cap, self-origin rejection, and `5/day` failed-host cap), and human-reviewed PRs in `/admin/#fabric` (with no server-side PR execution, write-path allowlists, `fabric/*` excluded from Cloudflare Pages preview builds, and a least-privilege `FABRIC_AGENT_TOKEN` triage API).
- **Upstream Fabric v307 ("Hearing back"):** `stevekrouse.com/fabric` v307 added 3-day webhook retries (deduplicated by `id`), `fabric-signature: sha256=<hmac>` headers keyed by the challenge secret, a 5/day failed-challenge host cap, conversation `ETag`/`304` polling, and `Reply-To` support on pull requests.
