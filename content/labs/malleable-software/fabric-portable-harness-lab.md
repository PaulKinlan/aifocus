---
title: "portable harness lab"
seotitle: "Portable Harness Lab — Translating Fabric Workers to Node.js & Deno"
description: "Measure what it takes for an LLM to translate a Cloudflare Worker Fabric app into standalone Node.js or Deno using only its /_fabric/source/live snapshot, with static coupling analysis and route-parity scoring."
date: 2027-01-01T20:05:00Z
weight: 17
draft: false
authors:
  - paulkinlan
lab_status: "experiment"
layer: "11. Malleable Software & Extensible Web Apps"
why: "Cloud platforms expose different runtime primitives, which raises a practical portability question for Fabric apps: if a site publishes its source at `/_fabric/source/live`, how much work does an LLM need to translate that Cloudflare Worker app into a self-hosted Node.js (`node:http` + `node:sqlite`) or Deno (`Deno.serve` + SQLite) server using nothing else?"
enables: "Empirical coupling analysis and side-by-side runtime translation benchmarks: count platform-specific APIs versus standard Web APIs, run live Workers AI translations with exact latency and token measurements, inspect Cloudflare-import leaks, and verify real HTTP + `/_fabric` route parity against Node.js and Deno."
how_it_works:
  - "Inspect the embedded `trip-packing-notes` reference Worker app (`src/worker.js`, `src/store.js`, `public/index.html`, `wrangler.jsonc`) served directly via `/_fabric/source/live`, or load another public HTTPS Fabric snapshot through the SSRF-guarded `POST /api/load-source` loader."
  - "Review the **Static Runtime Coupling Analyzer** (`GET /api/analyze`), which lists Cloudflare-specific citations (`cloudflare:workers`, `DurableObject`, `ctx.storage.sql`, `env.ASSETS`, `env.AI`, `wrangler.jsonc`) alongside standard Web API hits, byte counts, and a 0 to 100 portability score."
  - "Run `POST /api/translate` in **Baseline** mode (`verified-baseline`, 0 ms) to inspect hand-tested Node.js and Deno translations, or **LLM** mode to run `@cf/deepseek-ai/deepseek-v4.1-flash-1214` against the `/_fabric/source/live` snapshot alone."
  - "Compare latency, prompt/output tokens, syntax balance checks, Cloudflare-import leak counts, and the 6-route parity checklist (`/`, `/_fabric`, `/_fabric/source/live`, `/api/items` CRUD, and `/api/tip`)."
  - "Run `npm run bench` locally from the repo to boot the translated Node.js server on an ephemeral port and execute real HTTP parity checks."
inspiration_posts:
  - title: "what if source control was built into the app?"
    href: "/fabric/"
  - title: "extensible web apps"
    href: "/extensible-web-apps/"
hypothesis:
  claim: "When a small Fabric app exposes its complete source tree over `/_fabric/source/live`, a fast reasoning model can translate its Cloudflare-specific bindings (`DurableObject`, `ctx.storage.sql`, `env.ASSETS`) into idiomatic Node.js or Deno code with zero CF-import leaks and full route parity in a single shot."
  confirm_signal: "Both Node.js and Deno translations generated purely from the `/_fabric/source/live` snapshot pass syntax checks with 0 Cloudflare-specific leaks and 6/6 route parity, and the verified baselines boot on real Node.js and Deno runtimes passing HTTP 200 CRUD and SHA-256 checks."
  falsify_signal: "Small token budgets (`max_tokens: 4096`) can exhaust inside `reasoning_content` before emitting code blocks, and same-account `workers.dev` edge restrictions or bot filters can block remote Worker-to-Worker source fetches."
glossary:
  - term: "Fabric (stevekrouse.com/fabric)"
    href: "https://stevekrouse.com/fabric"
    summary: "Steve Krouse's vendor-agnostic HTTP protocol for publishing verifiable app source trees, public data snapshots, and pull request endpoints."
  - term: "Node.js SQLite (node:sqlite)"
    href: "https://nodejs.org/api/sqlite.html"
    summary: "Built-in Node.js SQLite module used as the direct target replacement for Cloudflare Durable Object `ctx.storage.sql`."
  - term: "Deno.serve"
    href: "https://docs.deno.com/api/deno/~/Deno.serve"
    summary: "Standard Web `Request`/`Response` HTTP server entrypoint used for the Deno translation target."
  - term: "Cloudflare Workers AI"
    href: "https://developers.cloudflare.com/workers-ai/"
    summary: "Serverless inference binding (`env.AI`) running `@cf/deepseek-ai/deepseek-v4.1-flash-1214` for live single-shot translation runs."
  - term: "Cloudflare Durable Objects"
    href: "https://developers.cloudflare.com/durable-objects/"
    summary: "Stateful actor runtime whose `ctx.storage.sql` and class bindings account for the bulk of runtime coupling in the reference Worker."
open_questions:
  - "How does translation accuracy and token spend scale when a Fabric app grows from 4 files (~3.2k tokens) to a multi-module app with auth and queues?"
  - "Can a portable adapter interface (`store.sql`, `assets.fetch`, `ai.run`) let Fabric apps ship zero-translation across Workers, Node.js, and Deno?"
  - "Should `/api/translate` spin up an external sandbox container to execute live LLM outputs rather than relying on deterministic lexer and parity checks inside the Worker?"
iterations:
  - date: "2027-01-01"
    summary: "Deployed `fabric-portable-harness-lab` on Cloudflare Workers + SQLite DO with the 4-file `trip-packing-notes` reference app, SSRF-guarded loader, static coupling analyzer (`38/100` coupled vs `100/100` pure Web API), live `@cf/deepseek-ai/deepseek-v4.1-flash-1214` translator (`reasoning_effort: \"low\"`, `max_tokens: 12288`), verified Node.js and Deno baselines, `scripts/bench-translate.mjs`, and `11/11` passing tests."
related_labs:
  - title: "smooth-ramp bridge lab"
    href: "/labs/malleable-software/fabric-smooth-ramp-lab/"
    note: "Exports a self-hosted `bundle.json` snapshot once a local plugin graduates into a hosted fork."
  - title: "fabric protocol lab"
    href: "/labs/malleable-software/fabric-protocol-lab/"
    note: "Implements the SSRF-guarded Fabric discovery probe and SHA-256 verifier."
  - title: "fabric × extensible web apps hybrid runtime"
    href: "/labs/malleable-software/fabric-ewa-runtime/"
    note: "Tests Dynamic Workers and Durable Object facets inside a unified Fabric version tree."
live_url: "https://fabric-portable-harness-lab.kinlan-test.workers.dev"
repo_url: "https://github.com/PaulKinlan/fabric-portable-harness-lab"
embed_height: 820
primitives:
  - "Static Runtime Coupling Analyzer"
  - "SSRF-Guarded /_fabric/source Loader"
  - "Workers AI DeepSeek Translation"
  - "node:http + node:sqlite Target"
  - "Deno.serve + SQLite Target"
  - "Automated Route-Parity Scorecard"
graduated_post: ""
---

## Live LLM translation measurements (`2027-01-01`)

The embedded reference app (`trip-packing-notes`: `src/worker.js`, `src/store.js`, `public/index.html`, `wrangler.jsonc`) totals **12,630 bytes** (383 lines, ~3,158 est. tokens) and scores **38/100 (`coupled`)** on the static analyzer with **17 Cloudflare-specific API citations** versus **16 standard Web API hits**.

Initial runs with `max_tokens: 4096` spent the entire budget inside `reasoning_content` without emitting final code blocks (`0/6` parity). Bumping `max_tokens: 12288`, setting `reasoning_effort: "low"`, and rejecting reasoning-only responses produced clean single-shot translations:

| Target | Mode | Model | Latency | Tokens (in / out) | Files | Syntax | CF Leaks | Route Parity | Score |
| --- | --- | --- | ---: | ---: | --- | --- | ---: | ---: | ---: |
| `node` | `llm` | `@cf/deepseek-ai/deepseek-v4.1-flash-1214` | 43,560 ms | 4,245 / 9,127 | `package.json`, `store.mjs`, `server.mjs` | PASS | 0 | 6/6 | **100/100** |
| `deno` | `llm` | `@cf/deepseek-ai/deepseek-v4.1-flash-1214` | 41,939 ms | 4,241 / 9,164 | `store.ts`, `server.ts` | PASS | 0 | 6/6 | **100/100** |
| `node` | `baseline` | `verified-baseline` | 0 ms | 3,613 / 3,228 (est.) | `server.mjs`, `store.mjs`, `public/index.html`, `package.json` | PASS | 0 | 6/6 | **100/100** |

## Local runtime verification & limits

- **Real runtime execution:** `npm test` (`11/11` passing) and `npm run bench` (`9/9` checks) boot the translated `server.mjs` on Node `v26.15.1` (`node:http` + `node:sqlite`) and `server.ts` on Deno `2.9.0` (`Deno.serve` + `node:sqlite`), confirming HTTP `200` on `/`, `/_fabric`, `/_fabric/source/live` SHA-256 verification, and `/api/items` CRUD.
- **SSRF & rate limits:** `POST /api/load-source` blocks `http://`, `ftp://`, `file://`, `localhost`, loopback, RFC1918, link-local, IPv6 private literals, and non-443 ports with HTTP `400`. Live LLM calls are capped at `20/day` per sender prefix and `200/day` global.
- **Observed limits:** `@cf/deepseek-ai/deepseek-v4.1-flash-1214` still emits ~9.1k output tokens (~42 to 44 s) per run with `reasoning_effort: "low"`; Cloudflare's edge blocks same-account `workers.dev`-to-`workers.dev` subrequests; and remote hosts with WAF/bot filtering (such as `stevekrouse.com`) can reject Worker fetches with HTTP `403`.
