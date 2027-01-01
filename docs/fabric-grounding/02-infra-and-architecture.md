<!--
  Public architecture and infrastructure facts for the Fabric inbox agent.
  Keep strictly public: no account IDs, zone IDs, Access AUDs, emails, keys,
  or private operational details.
-->

# aifoc.us — Public Architecture & Infrastructure

## Build & Deployment

- **Static Site Generator**: Hugo (`hugo --minify`) generates HTML pages, `/index.json`, `/labs/index.json`, RSS, and per-page Markdown views (`index.md`).
- **Fabric Build Step**: `tools/fabric-build.mjs` runs right after Hugo during `npm run build`, emitting:
  - `public/_fabric-src/<sha256>.txt` — content-addressed allowlisted public source blobs (`.txt` extension to avoid HTML scanner collisions).
  - `public/_fabric-manifest.json` — SHA-256 manifest, scopes, datasets, and standalone tools index.
  - `public/_fabric-grounding.json` — public grounding pack combining `docs/fabric-grounding/*.md|*.txt`, essay/lab catalogs, datasets, and tools metadata.
- **Hosting**: One Cloudflare Worker (`aifocus`, `src/worker.js`) serves static assets (`env.ASSETS`) and runs the server-side routes in `functions/`. It moved from Cloudflare Pages on 2026-12-31.

## Storage, AI & Companion Workers

- **Cloudflare D1 (`READER_DB`)**: Stores reader accounts, reactions, highlights, comments, contributor agent pairings, Fabric pull requests, and Fabric inbox threads/messages.
- **Cloudflare R2 (`OG_CARDS`)**: Caches rendered Open Graph share cards produced with Cloudflare Browser Rendering (`BROWSER`).
- **Cloudflare R2 (`CORPUS_BUCKET` / `aifocus-corpus`) & AI Search (`aifocus-corpus`)**: Separate public semantic corpus indexed for the Fabric inbox `search_corpus` tool (covering `paul.kinlan.me`, Bluesky, X, reference docs, and `aifoc.us` `/labs`, `/stats`, and `/browser-changes`), managed via `/admin/corpus/` and `tools/corpus-sync.mjs`.
- **Cloudflare AI Search (`aifocus-search`)**: Semantic vector search over published `aifoc.us` pages, powering `/search/`, `/ask/`, and Fabric inbox retrieval.
- **Cloudflare Workers AI**: Powers automated Fabric inbox replies using `@cf/deepseek-ai/deepseek-v4.1-flash-1214` (falling back to `@cf/meta/llama-3.3-70b-instruct-fp8-fast` if unavailable).
- **`aifocus-mailer` (Companion Worker)**: Holds the Cloudflare Email Service `send_email` binding (reached via service binding) to deliver moderator notifications; recipients are never caller-controlled.
- **`aifocus-git` (Companion Worker)**: Cloudflare Artifacts Smart HTTP Git proxy behind `/_fabric/git/*` (reached via the `FABRIC_GIT` service binding).
- **`aifocus-pds` (Companion Worker)**: Self-hosted `did:web` ATProto micro-PDS backed by a Durable Object.
- **`aifocus` (root Worker, in-process scheduled jobs)**: Every 15 minutes, `scheduled()` in `src/worker-core.js` (`[triggers] crons` in `wrangler.toml`) posts new essays to Bluesky, checks Bluesky replies and like counts, and delivers new essays to fediverse followers. The standalone `aifocus-cron` Worker (`workers/cron`) is retired and is not deployed.

## Security & Isolation Boundaries

- **Content Security Policy**: Strict `script-src` pinned with SHA-256 hashes (no `'unsafe-inline'`).
- **Webhook Safety**: Outbound Fabric webhooks require public `https://` URLs on port 443, reject loopback/private/self-origin hosts, use `redirect: "manual"` (so 3xx redirects fail closed without leaking headers or enabling SSRF hops), verify a challenge handshake, and sign subsequent deliveries with HMAC-SHA256 (`fabric-signature: sha256=...`).
- **Conversation Privacy & Isolation**:
  - `Reply-To:` lines are parsed and removed before storing message bodies, forwarding webhook events, or prompting retrieval/LLMs so webhook URL tokens stay private.
  - Conversations are never indexed into AI Search or shared across threads, users, or agents.
  - Inbox responses are returned with `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and `X-Robots-Tag: noindex, nofollow`.
  - Automated replies only see `<public_site_context>` and the single current `threadId`.
- **Adding More Grounding**: Drop additional strictly public `*.md` or `*.txt` files into `docs/fabric-grounding/` and rebuild (`npm run build`) to extend what the Fabric inbox agent knows.
