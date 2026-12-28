# aifocus

Source repository for [aifoc.us](https://aifoc.us) — a collection of essays, tutorials, and interactive demos examining how AI is changing the web and web development. Built with Hugo and deployed on Cloudflare Pages with Cloudflare Pages Functions, D1, R2, Workers AI, Browser Run, and a companion Email Worker.

- **Live site:** [https://aifoc.us](https://aifoc.us)

## Architecture

```mermaid
flowchart LR
  Hugo["Hugo 0.147.2 Static Build"] --> Pages["Cloudflare Pages (public/)"]
  Pages --> MW["functions/_middleware.js"]
  MW -->|"Accept: text/markdown"| MD["Per-essay index.md + x-markdown-tokens"]
  Pages --> API["functions/api/* & functions/og/*"]
  API --> D1["D1: READER_DB"]
  API --> AISearch["Workers AI / AI Search (aifocus-search)"]
  API --> Browser["Browser Run (BROWSER) -> R2 (OG_CARDS)"]
  API --> Mailer["Service Binding MAILER (workers/mailer)"]
  Stats["tools/stats/*.py"] --> Data["data/stats.json + static/data/"]
  Data --> Hugo
```

## Features & Subsystems

- **Hugo publishing & Markdown negotiation (`hugo.toml`, `functions/_middleware.js`):** Emits HTML, RSS, `/index.json`, `latest-post.txt`, per-essay `index.md` siblings, and 1200×630 `og-card.html` pages. The Pages middleware negotiates `Accept: text/markdown` responses with `x-markdown-tokens` and applies baseline security headers (`functions/_lib/headers.js`).
- **AI Search & Archive Q&A (`functions/api/search.js`, `functions/api/ask.js`):** Queries Cloudflare AI Search (`aifocus-search`) via `env.AI.autorag()` (with `AI_SEARCH_PUBLIC_URL` fallback), ranks essays against `/index.json`, enforces D1-backed IP rate limits, and caches responses in Cloudflare Cache API. Client scripts also register WebMCP tools (`assets/js/webmcp.js`) on `navigator.modelContext`.
- **Reader interactions & moderation (`functions/api/reader/*`, `functions/api/auth/*`, `functions/api/admin/*`, `migrations/`):** Supports anonymous reactions and passage-verified highlights, plus authenticated notes, comments, and nested replies using GitHub, Bluesky, or X sign-in (`functions/_lib/providers/`). Moderation endpoints under `/api/admin/*` verify Cloudflare Access JWTs (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`), and pending submissions trigger moderator notifications through `workers/mailer`.
- **Dynamic OG share cards (`functions/og/[[path]].js`, `functions/_lib/og.js`):** Renders `/og/<path>.png` by caching PNGs in R2 (`OG_CARDS`), retrieving or generating hooks via D1/Workers AI, and screenshotting `og-card.html` with Browser Run (`BROWSER`).
- **Empirical `/stats/` pipeline (`tools/stats/`):** Python collectors gather longitudinal metrics from GitHub Search, Chrome Platform Status, HTTP Archive, OpenRouter, W3Techs, Chromium Dash, Netcraft, npm, Arena, Stack Exchange, agent directories, and Cloudflare Radar into `static/data/*.csv` and compile `data/stats.json` and `data/stats_web.json` via `tools/stats/build.py` (documented in [tools/stats/README.md](tools/stats/README.md)).
- **Fabric protocol (`tools/fabric-build.mjs`, `functions/_lib/fabric/`, `migrations/0018_fabric.sql`, `migrations/0019_fabric_webhook_secret.sql`):** Exposes `/_fabric`, `/stats/_fabric`, and `/browser-changes/_fabric` with content-addressed source snapshots (`public/_fabric-manifest.json` and `public/_fabric-src/*.txt`), datasets (`/_fabric/data/:version`), grounded `/_fabric/inbox`, pull requests with capability `statusUrl` HTML/JSON/Markdown views, `/_fabric/code` (human viewer over the agent API, with opaque-origin sandboxed previews for the standalone HTML tools), `/_fabric/fork`, site-wide `Accept: text/markdown`, the bottom-right **Talk to my agent** dock, `/admin/#fabric` review/`.patch` export/optional GitHub PR creation (`GITHUB_PR_TOKEN`), bearer-token agent triage API (`/_fabric/admin/*`, `FABRIC_AGENT_TOKEN`), outbound relay forwarding (`FABRIC_AGENT_WEBHOOK_URL`), and WebMCP Fabric tools.

## Fabric Protocol & Security Boundaries

`aifoc.us` implements the HTTP protocol layer of [Fabric](https://stevekrouse.com/fabric) on Cloudflare Pages without executing untrusted PR code on the server:

- **Plugins (`functions/_lib/plugins.js`, `functions/_lib/fabric/plugin.js`):** `functions/_middleware.js` runs a list of handlers shaped `(request, context, next)`, the same shape as Steve's. The Fabric endpoints, suggested edits, the redirect to the newest essay, and Markdown versions are each one entry. To add a feature, write a handler and add it to the list. `context` has `env`, `url`, `path`, and `waitUntil`; it has no `user`, `server`, or `app`, so plugins that depend on those need changes first.
- **Suggested edits (`functions/_lib/fabric/suggest.js`):** `GET /<essay>/api/suggest` returns an essay's Markdown, and `POST` proposes new words for one passage. Essays link to it as `rel="suggest"`. A suggestion is stored as a Fabric pull request, so it has the same limits, screening, and review. Only published essays have the endpoint, and front matter can't be edited through it.
- **In-page editor (`assets/js/essay-editor.js`, `functions/api/editor.js`, `functions/_lib/fabric/editor.js`):** When the site's author is signed in, essays have an **Edit** button. Pressing a paragraph shows its Markdown, and **Edit as Markdown** shows the whole essay. Unsaved changes stay in the browser's `localStorage`. Saving stores a Fabric pull request and opens it on GitHub (`GITHUB_PR_TOKEN`), limited to that essay's file. The essay changes only when that pull request is merged. Without the token, the edit waits in `/admin/#fabric`.
- **Pull request follow-up (`functions/_lib/fabric/pulls.js`, `migrations/0020_fabric_pr_followup.sql`):** `from` is shown as unverified. A `Reply-To` webhook is stored only after it answers the challenge, and gets one signed message when the owner marks the pull request merged, accepted, or closed. Pull requests stay private to their `statusUrl` until the owner presses **Make public** in `/admin/#fabric`; the public view removes email addresses and secret links.
- **No server-side PR execution:** Submitting a Fabric PR only writes a pending row in D1 (`fabric_pull_requests`). Nothing modifies essays, datasets, reader tables, or `main` until the owner explicitly reviews and merges.
- **Content-addressed read isolation:** `tools/fabric-build.mjs` stores every exposed text file as a SHA-256 `.txt` blob (`public/_fabric-src/<sha256>.txt`, served with `X-Content-Type-Options: nosniff`), rejects binary/NUL files, keeps zero `.html` files inside `_fabric-src/`, and excludes `.env*`, `.dev.vars`, `.wrangler/`, `.npmrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, and `*.secret*` even in the non-git fallback walk.
- **Write-path and preview-build guards:** `isWritableRepoFile()` blocks writes to `package.json`, `package-lock.json`, `wrangler.toml`, `static/_headers`, `tools/fabric-build.mjs`, `tools/csp-hashes.mjs`, `.github/`, `.wrangler/`, `workers/`, `migrations/`, and auth/admin Functions. `openGithubPr()` further restricts automated GitHub PR branches to `content/`, `layouts/`, `themes/`, `assets/` (excluding `assets/js/admin-*`), `static/`, `data/`, `archetypes/`, and `README.md`, and Cloudflare Pages excludes `fabric/*` branches from preview deployments. Scoped PRs (`/stats/_fabric/pull-requests`, `/browser-changes/_fabric/pull-requests`) reject out-of-scope file paths with `403`.
- **Least-privilege agent token:** `FABRIC_AGENT_TOKEN` (`/_fabric/admin/*`) is limited to reading the queue/patches, closing/reopening PRs, and posting inbox replies as `agent`, never as the owner (`32 KB` bounded bodies, no CORS, `no-store`, `no-referrer`). Pushing GitHub PRs (`github_pr`) and marking PRs `merged` return `403` and require human Cloudflare Access approval under `/admin/#fabric`. Outbound relay payloads and the review queue show invisible and right-to-left control characters as escapes via `plain()`; the `.patch` download stays byte-exact.
- **Agent tools behind Cloudflare Access (`functions/_lib/fabric/admin-mcp.js`):** `/_fabric/admin/mcp` is an MCP server for Paul's agents, with `read_inbox`, `list_prs`, `read_pr`, `reply` and `set_pr_status`. It has its own Access application (`FABRIC_ACCESS_AUD`), which accepts only service tokens tagged `fabric` = `owner-agent`, sent as `CF-Access-Client-Id` and `CF-Access-Client-Secret`. The same token works on Paul's other Fabric sites. It has the same limits as `FABRIC_AGENT_TOKEN`, which still works at the other `/_fabric/admin/*` addresses, and it does not open `/admin/` or `/api/admin/*`.
- **Signed relay events:** events sent to `FABRIC_AGENT_WEBHOOK_URL` include `untrustedUserContent: true`, `eventId` and `sentAt`, and carry `fabric-signature: sha256=<hmac>` over the raw body, keyed by `FABRIC_AGENT_TOKEN`. A receiver should check the signature and refuse old `sentAt` values. Events and moderator emails are sent after the visitor's response, through `waitUntil`.
- **Outbound `Reply-To` webhooks (v307-aligned):** `isPublicWebhookUrl()` enforces HTTPS on port 443, rejects private/loopback/IP literals and self-origins (`aifoc.us`, `aifocus.pages.dev`), caps challenge responses at `4 KB`, blocks hosts after `5` failed challenges in 24h without saving failed URLs, and signs replies with `fabric-signature: sha256=<hmac>` keyed by the challenge secret (`reply_to_secret`, never returned by queue APIs).
- **Cost & memory caps:** Inbox enforces `20/hour` per IP, `40` messages per thread, a global `100/day` LLM call cap (falling back cleanly to saving for review), and prompt truncation (`4,000` chars message, `1,000` chars per history entry). PR diffs cap LCS memory (`x/y <= 1500`, `<= 250,000` cells) and stored patch size (`512 KB`); queue queries omit full `changes_json` and return a `16 KB` patch preview.

## Requirements

- Node.js `>=22.24.0` (pinned in `.nvmrc` to `22.24.0`)
- Hugo Extended `0.147.2` (installed via `hugo-bin` in `devDependencies`)
- Python 3 (for `tools/stats/build.py --check` and stats collectors)

## Local Development

```sh
npm install
npm run dev
```

### Scripts

- `npm run dev` — Start Hugo dev server with drafts enabled (`hugo server --disableFastRender -D --bind 0.0.0.0 --port 1313`)
- `npm run build` — Build minified static output into `public/` and generate the Fabric source manifest (`hugo --minify && node tools/fabric-build.mjs`)
- `npm test` — Run the full verification gate (`bash tools/gate.sh`): Hugo build, `tools/asset-size-check.sh`, `node --test` over `tests/*.test.mjs`, `node tools/link-check.mjs`, `python3 tools/stats/build.py --check`, and `node tools/csp-hashes.mjs --check`
- `npm run check` — Print or install the gate configuration (`bash tools/check-cmd.sh`)
- `npm run hugo` — Run `hugo` directly

GitHub Actions runs the full gate on every pull request and push to `main` (`.github/workflows/ci.yml`). The `CI / gate` check installs the Node version from `.nvmrc`, Python 3, and the locked npm dependencies before running `npm test`. To run the same gate locally, use `npm test`; to run only the link check, use `npm run build && node tools/link-check.mjs`.

## Cloudflare Configuration

`wrangler.toml` defines the Cloudflare Pages project bindings (`AI`, `BROWSER`, `OG_CARDS` R2 bucket, `READER_DB` D1 database, and `MAILER` service binding) and public environment vars (`AI_SEARCH_PUBLIC_URL`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `GITHUB_CLIENT_ID`, `SITE_AUTHOR_IDENTITIES`). Secrets such as `GITHUB_CLIENT_SECRET` are configured as Pages secrets; see [workers/mailer/wrangler.toml](workers/mailer/wrangler.toml) for the companion email worker and [THREAT_MODEL.md](THREAT_MODEL.md) for security boundaries.

Production telemetry queries (Cloudflare GraphQL analytics/RUM), post-deploy smoke checks, and the performance budgets the gate enforces are documented in [docs/operations.md](docs/operations.md).

## License

`ISC` (see `package.json`), except data reused from other sources: `static/data/radar-*.csv` is [Cloudflare Radar](https://radar.cloudflare.com/) data under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/), and `static/data/arena-*.csv` is [Arena](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). `data/stats_web.json` contains both.
