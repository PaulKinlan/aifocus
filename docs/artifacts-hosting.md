# Unlisted Drafts & Cloudflare Artifacts Hosting

This document covers two parts of the Fabric workflow on `aifoc.us`:
1. **Unlisted, editable `draft: true` posts** built in place at `/<slug>/`.
2. **Cloudflare Artifacts Git mirror & self-hosting** at `https://aifoc.us/_fabric/git` (Phase 1 companion Worker here; Phase 2 Workers migration outlined below).

## Unlisted Drafts (`draft: true` in `content/posts/`)

Keep drafts right where they belong in `content/posts/<slug>.md` with `draft: true`. `npm run build` runs `hugo -D --minify --cleanDestinationDir && node tools/fabric-build.mjs`.

- **URL:** `https://aifoc.us/<slug>/` (and Markdown sibling `/<slug>/index.md` or `Accept: text/markdown`) — the final permalink, no file move needed when publishing.
- **Private admin listing:** Browse all `draft: true` posts (with copyable share links, Markdown links, and one-click **Publish (`draft: false` PR)**), or create new drafts at **`https://aifoc.us/admin/drafts/`** (behind Cloudflare Access).
- **No public listing:** Every public enumeration filters out `.Draft` (and `sitemap.xml` also skips `.Params.unlisted` and `.Sitemap.Disable`), keeping drafts out of:
  - `sitemap.xml` (`layouts/sitemap.xml`)
  - Homepage, `/posts/`, `/index.json`, `/latest-post.txt`, RSS feeds
  - `/authors/`, `/authors/<name>/`, taxonomies/terms
  - Essay `#NNN` numbering (`header.html` shows `DRAFT` instead of shifting published numbers)
  - OG cards (`og-card-info.html`) and `rel="site.standard.document"` links
  - Bluesky autopost, ActivityPub delivery, `/search/`, `/ask/`
  - Public Fabric inbox grounding (`_fabric-grounding.json`, `loadReferencedMarkdown`, and `executeInboxTool("read_page")`)
- **No indexing or shared caching:**
  - HTML emits `<meta name="robots" content="noindex, nofollow">` and omits the subscribe strip/callout and share strip.
  - `tools/fabric-build.mjs` emits `public/_fabric-drafts.json` listing every built draft route.
  - `functions/_middleware.js` reads `/_fabric-drafts.json` (via `functions/_lib/drafts.js`) and sets `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store` on both HTML and Markdown responses for draft routes.
- **Editing & feedback:**
  - Author in-page editing works via `GET`/`POST /api/editor?page=/<slug>/` and opens a Fabric/GitHub PR touching `content/posts/<file>.md`.
  - External agents and collaborators with the URL can propose word edits via `GET`/`POST /<slug>/api/suggest` (advertised by `<link rel="suggest">`).
  - Reader highlights, inline notes, comments, and `@aifocus` mentions work on built drafts (`functions/_lib/reader.js` checks `/_fabric-drafts.json` + `${post}index.md`).
- **Publishing a draft:** Flip `draft: true` to `draft: false` in `content/posts/<file>.md` (or click **Publish (`draft: false` PR)** in `/admin/drafts/`) and merge to `main`.

> **Visibility note:** Drafts are unlisted, not access-controlled. Once the site is mirrored to a public `/_fabric/git` repository, any draft committed to `main` is readable to anyone who clones the repository.

## Phase 1: Companion Artifacts Git Worker (`workers/git`)

Cloudflare Pages Functions cannot bind `[[artifacts]]` directly. Following the same pattern as `workers/mailer` and `workers/pds`, `workers/git` (`aifocus-git`) owns the `aifocus` Artifacts namespace/repository and has no public URL (`workers_dev = false`). Pages forwards `/_fabric/git/*` to it via the `FABRIC_GIT` service binding.

- **Public reads:** `GET /_fabric/git/info/refs?service=git-upload-pack` and `POST /_fabric/git/git-upload-pack` allow `git clone https://aifoc.us/_fabric/git`.
- **Authenticated pushes:** `git-receive-pack` requires HTTP Basic auth whose password matches `env.GIT_PUSH_PASSWORD` (constant-time SHA-256 check). The Worker mints a short-lived repo-scoped Artifacts token and revokes it in `finally`.
- **Two-way sync:** `scripts/sync.mjs` and `.github/workflows/sync.yml` keep GitHub `main` and Artifacts `main` in sync (bootstrapping Artifacts on first run when empty, fast-forwarding either side, or merging cleanly).

### Phase 1 Rollout Checklist

1. Deploy `workers/git` **before** merging the root `wrangler.toml` `FABRIC_GIT` binding to `main`:
   ```bash
   cd workers/git && npx wrangler deploy
   npx wrangler secret put GIT_PUSH_PASSWORD
   ```
2. Add the same secret value to GitHub repository Actions secrets as `AIFOCUS_GIT_PASSWORD`.
3. Merge this branch into `main` so Pages binds `FABRIC_GIT` and starts advertising `git: "/_fabric/git"` in `GET /_fabric`.
4. Trigger `.github/workflows/sync.yml` (or push to `main`) to bootstrap the `aifocus` Artifacts repository.
5. Verify:
   ```bash
   curl -sH 'Accept: application/json' https://aifoc.us/_fabric | jq .git
   git clone https://aifoc.us/_fabric/git /tmp/aifocus-clone
   ```

## Phase 2: Migrate Pages → Workers with Static Assets + Workers Builds from Artifacts

Phase 2 is split into two steps so the existing `aifoc.us` Pages site stays live with zero downtime:

### Phase 2A: Side-by-side Worker (`src/worker.js` + `wrangler.worker.toml`)

Implemented in this repository without changing root `wrangler.toml`:

- **`src/static-headers.js`**: parses `static/_headers` and applies matching rules idempotently (skipping if `Strict-Transport-Security` is already present, appending `Content-Security-Policy` and `Permissions-Policy` to match Pages semantics, and overriding `Cache-Control` / other headers).
- **`tools/fabric-build.mjs`**: compiles `static/_headers` into the gitignored `src/headers-rules.generated.js` during `npm run build`.
- **`src/routes.js`**: statically imports and maps all 59 Pages Function modules under `functions/` (52 exact, 3 `[param]`, 4 `[[path]]` catch-all). Verified by `tests/worker-router.test.mjs`.
- **`src/worker-core.js` & `src/worker.js`**: runs `functions/_middleware.js`, dispatches routes or falls back to `env.ASSETS.fetch()` with static headers applied, and exposes an in-process `scheduled()` handler for `bluesky-autopost`, `bluesky-check`, and `activitypub-deliver`.
- **`wrangler.worker.toml`**: mirrors every binding and `[vars]` key from `wrangler.toml` with `run_worker_first = true`, `html_handling = "auto-trailing-slash"`, `not_found_handling = "404-page"`, `workers_dev = true`, and crons disabled during staging.
- **`functions/_lib/fabric/source.js`**: blocks untrusted Fabric PR writes to `src/` and `wrangler.worker.toml`.

Build and deploy the staging Worker:

```bash
npm run build
npx wrangler deploy -c wrangler.worker.toml
```

### Phase 2B: Production Cutover (Live)

`aifoc.us` runs on the `aifocus` Cloudflare Worker with Static Assets ([`wrangler.toml`](../wrangler.toml), `src/worker.js`):

- **Custom domain:** `routes = [{ pattern = "aifoc.us", custom_domain = true }]`, `workers_dev = false`.
- **In-process crons:** `[triggers] crons = ["*/15 * * * *"]` replaces the retired standalone `aifocus-cron` Worker.
- **Builds from Artifacts:** Cloudflare Workers Builds watches the `aifocus` Artifacts repository (`main` branch, `npm run build` / `npx wrangler deploy`, preview branch builds disabled). `.github/workflows/sync.yml` continues mirroring Artifacts `main` ↔ GitHub `main`.
- **Direct Git commits (no `GITHUB_PR_TOKEN` needed):** `wrangler.toml` binds `[[artifacts]]` (`ARTIFACTS`, namespace `aifocus`). `functions/_lib/fabric/artifacts-git.js` writes blob, tree, and commit objects in pure JS (Web Crypto SHA-1 + `CompressionStream("deflate")`) and pushes straight to `main` via Smart HTTP `git-receive-pack` using a short-lived write token revoked in `finally`, so `/api/editor`, `/admin/drafts/`, and `/admin/#fabric` commit directly to Artifacts and trigger Workers Builds automatically (syncing back to GitHub via `.github/workflows/sync.yml`).
- **Secrets note:** `GITHUB_CLIENT_SECRET` is configured as a Worker secret for "Sign in with GitHub". `GITHUB_PR_TOKEN` is no longer needed.
- **Optional follow-up:** Move `[[artifacts]]` directly onto the root Worker if you want to retire the `FABRIC_GIT` service binding hop.
