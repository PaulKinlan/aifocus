# Unlisted Drafts & Cloudflare Artifacts Hosting

This document covers two parts of the Fabric workflow on `aifoc.us`:
1. **Unlisted, editable drafts** at `/drafts/<slug>/` (Phase 1, implemented here).
2. **Cloudflare Artifacts Git mirror & self-hosting** at `https://aifoc.us/_fabric/git` (Phase 1 companion Worker here; Phase 2 Workers migration outlined below).

## Unlisted Drafts (`/drafts/<slug>/`)

Place a Markdown file in `content/drafts/<slug>.md` (or run `hugo new drafts/<slug>.md`).

- **URL:** `https://aifoc.us/drafts/<slug>/` (and Markdown sibling `/drafts/<slug>/index.md` or `Accept: text/markdown`).
- **Private admin listing:** Browse all unlisted drafts (with copyable share links, Markdown links, **Graduate to `/posts/` (PR)**), create new unlisted drafts, and stage existing `content/posts/*.md` (`draft: true`) posts into `content/drafts/` at **`https://aifoc.us/admin/drafts/`** (behind Cloudflare Access).
- **No public listing:** `content/drafts/_index.md` sets `build.render: never`, `build.list: never`, `sitemap.disable: true`, and `outputs: []` so `/drafts/` returns `404`. Each draft cascades `sitemap.disable: true`, `build.list: never`, `outputs: [html, markdown]`, and `params.unlisted: true`, keeping drafts out of `sitemap.xml`, RSS feeds, `/index.json`, `/latest-post.txt`, `/posts/`, `/authors/`, `/search/`, `/ask/`, OG cards, Bluesky autopost, ActivityPub delivery, and the public Fabric inbox grounding catalog (`DISALLOWED_SITE_PREFIXES` includes `/drafts/`).
- **No indexing or shared caching:**
  - HTML emits `<meta name="robots" content="noindex, nofollow">`.
  - `static/_headers` sends `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store` on `/drafts/*`.
  - `functions/_middleware.js` sets the same headers on decorated Markdown responses for `/drafts/*`.
  - `static/robots.txt` includes `Disallow: /drafts/`.
- **Editing & feedback:**
  - Author in-page editing works via `GET`/`POST /api/editor?page=/drafts/<slug>/` and opens a Fabric/GitHub PR touching `content/drafts/<slug>.md`.
  - External agents and collaborators with the URL can propose word edits via `GET`/`POST /drafts/<slug>/api/suggest` (advertised by `<link rel="suggest">`).
  - Reader highlights, inline notes, comments, and `@aifocus` mentions work on drafts through `reader.html`.
- **Publishing a draft:** Move `content/drafts/<slug>.md` to `content/posts/<slug>.md`, remove `unlisted: true` (if present), and merge to `main`.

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
