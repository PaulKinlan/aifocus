# External Corpus Setup (`aifocus-corpus`)

`aifoc.us` uses a two-tier grounding system for the Fabric inbox Worker (`@cf/deepseek-ai/deepseek-v4.1-flash-1214`):

1. **Tier 1 — Always-on, KV-cache-friendly static prefix (`docs/fabric-grounding/` → `public/_fabric-grounding.json`):**
   Compiled into a deterministic, byte-stable `system` prompt prefix alongside the compact catalog of all `aifoc.us` essays, labs, datasets, and standalone tools. Best for high-signal core facts (site overview, Fabric protocol, public infra, current focus areas).
2. **Tier 2 — Large external corpus (`aifocus-corpus` R2 bucket + AI Search):**
   Kept separate from `aifocus-search` so `/search/` and `/ask/` stay scoped to `aifoc.us`, while the Fabric inbox Worker can call its read-only `search_corpus` tool on demand across `paul.kinlan.me`, Bluesky, X, and arbitrary general docs.

Only deliberately published, strictly public files belong in `aifocus-corpus` — never D1 chats, private comments, DMs, or credentials.

## 3-Step Cloudflare Setup

This repository's `wrangler.toml` already has the binding and variables from step 3. Follow these steps for a new environment.

1. **Create the R2 bucket:**
   ```bash
   npx wrangler r2 bucket create aifocus-corpus
   ```
2. **Create the AI Search instance in Cloudflare Dashboard:**
   - Go to **AI → AI Search → Create instance**.
   - Name it `aifocus-corpus`.
   - Select the `aifocus-corpus` R2 bucket as the data source.
3. **Wire both into `wrangler.toml`.** Without the `CORPUS_BUCKET` binding, uploads and syncs from `/admin/corpus/` return `503`:
   ```toml
   [[r2_buckets]]
   binding = "CORPUS_BUCKET"
   bucket_name = "aifocus-corpus"

   [vars]
   CORPUS_AI_SEARCH_INSTANCE = "aifocus-corpus"
   ```
   *(If you use a separate public endpoint instead of an `ai_search_namespaces` binding or `env.AI.autorag()`, set `CORPUS_AI_SEARCH_PUBLIC_URL = "https://<id>.search.ai.cloudflare.com"`.)*

## Syncing Sources into R2

`tools/corpus-sync.mjs` stages files locally under `.corpus-stage/` (gitignored) and tracks SHA-256 hashes in `.corpus-stage/.corpus-manifest.json` so `--upload` only pushes new or changed files. Uploads run the Wrangler version pinned in `package.json`, so run `npm ci` first and sign in with `npx wrangler login` or set `CLOUDFLARE_API_TOKEN`. Add `--dry-run` to print the upload commands without running them.

```bash
# aifoc.us /labs, /stats, and /browser-changes (built index.md + live JSON summaries).
# Reads public/, so build first.
npm run build
node tools/corpus-sync.mjs --source aifocus-sections --upload --bucket aifocus-corpus

# paul.kinlan.me posts (fetches sitemap.xml since 2009-01-01, falls back to index.xml)
node tools/corpus-sync.mjs --source paul-kinlan-me --upload --bucket aifocus-corpus

# Public Bluesky posts & self-threads (no auth needed)
node tools/corpus-sync.mjs --source bluesky --handle paul.kinlan.me --max-pages 10 --upload --bucket aifocus-corpus

# X archive export (tweets.js)
node tools/corpus-sync.mjs --source x --archive ./tweets.js --handle PaulKinlan --upload --bucket aifocus-corpus

# General reference docs (.md, .txt, .pdf — dotfiles and secret-like names are skipped)
node tools/corpus-sync.mjs --source docs --dir ./my-reference-docs --upload --bucket aifocus-corpus
```

Bucket prefixes map directly to the `search_corpus` tool's optional `source` filter:
- `aifocus-labs/` → `source: "aifocus-labs"`
- `aifocus-stats/` → `source: "aifocus-stats"`
- `aifocus-browser-changes/` → `source: "aifocus-browser-changes"`
- `paul-kinlan-me/` → `source: "paul-kinlan-me"`
- `bluesky/` → `source: "bluesky"`
- `x/` → `source: "x"`
- `docs/` → `source: "docs"`
