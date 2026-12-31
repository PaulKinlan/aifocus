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

When ready to run `aifoc.us` directly from Cloudflare Artifacts like `fabric.codes` (`PaulKinlan/fabric-harness`):

1. **Switch root config to a Worker with Static Assets** (`assets = { directory = "public", binding = "ASSETS" }`, `main` adapter replacing Pages Functions routing/middleware).
2. **Move `[[artifacts]]` directly onto the root Worker** (retiring the `FABRIC_GIT` service binding hop if desired, or keeping `workers/git` isolated).
3. **Fold `workers/cron` triggers** directly into the Worker's `[triggers] crons = ["*/15 * * * *"]` if you want one deployment unit.
4. **Reconnect Cloudflare Workers Builds** to the `aifocus` Artifacts repository (namespace `aifocus`) with `npm run build` as the build command and `npx wrangler deploy` as the deploy command, keeping **Builds for Preview branches** off for untrusted branches (or limiting previews to trusted branches).
5. **Keep `.github/workflows/sync.yml`** mirroring Artifacts `main` ↔ GitHub `main` so GitHub stays up to date and continues to accept PRs.
