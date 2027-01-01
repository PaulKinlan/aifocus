# Agent Instructions

## Language Tone

- Use plain, direct, technically precise language. Avoid hype, marketing phrasing, cute metaphors, and unnecessary flourish.
- Do not anthropomorphize AI systems. Avoid terms such as "brain", "thinks", "believes", "knows", "understands", "wants", "learns", or "remembers" unless the text is describing a literal implemented capability such as persistent memory, retrieval, or online training.
- Prefer accurate technical terms: model, system, training data, knowledge cutoff, model weights, context window, inference, output, retrieved context, tool call, fine-tuning, evaluation, uncertainty, and failure mode.
- When writing about model limitations, name the mechanism: stale training data, missing retrieved context, unavailable tool access, nondeterministic output, hallucinated output, incorrect source data, or runtime failure.
- Keep posts and UI copy grounded in observable behavior. Avoid implying intent, agency, desire, awareness, or subjective experience.

## Article Drafting and Research

- Treat article drafting as research-backed web publishing, not just plain prose. When planning, drafting, or revising a post, suggest interactive elements that could help readers understand, compare, inspect, or experiment with the idea.
- For every post, actively consider web-native additions such as small demos, calculators, timelines, charts, comparison tables, filters, searchable lists, embedded examples, iframe embeds of related site tools, runnable snippets, or annotated data views.
- Prefer interactive elements that clarify the argument rather than decorate it. Tie each suggestion to the reader question it answers or the concept it makes easier to inspect.
- Link generously to primary sources: specifications, standards discussions, official documentation, release notes, source repositories, research papers, company announcements, data sources, and issue threads.
- Prefer primary sources over commentary. Use secondary sources only when they add analysis, context, or discovery value that the primary source does not provide.
- When a relevant existing post, demo, or page on this blog clearly relates to the topic, include an internal link to it. Search the local content when needed instead of relying on memory.
- When making article suggestions or edits, include concrete link opportunities and interactive-element ideas alongside prose recommendations.

## Post Titles

- When drafting, reviewing, or editing a post, always review the visible `title` against the post's actual argument, not just the opening anecdote.
- If the title is vague, overly short, too clever, or not descriptive enough for someone browsing the site, suggest stronger alternatives.
- Prefer titles that are lowercase, specific, and intriguing: clear enough to explain the post, but sharp enough to make someone want to click.
- When a post has a `seotitle`, compare it with the visible `title`. Consider whether the SEO title should become the visible title, or whether the visible title needs a better human-facing version.
- Preserve existing slugs unless Paul explicitly asks to change URLs.

## Website Debugging

- Use Chrome DevTools MCP (`chrome-devtools-mcp`) only for website debugging.
- Inspect rendered pages, DOM state, console output, network requests, storage, screenshots, and performance behavior through Chrome DevTools MCP.
- Do not use Playwright, Puppeteer, Selenium, Browserless, curl-only inspection, or ad hoc browser automation as the debugging path for websites.
- If Chrome DevTools MCP is unavailable, say that website debugging is blocked and ask before using any alternative.

## Checks and Scheduled Work

- Do not add GitHub Actions workflows except the single allowlisted `.github/workflows/sync.yml` (two-way GitHub ↔ Cloudflare Artifacts git sync, mirroring `PaulKinlan/fabric-harness`). Paul has ruled out general CI/scheduled workflows on cost, and `tests/no-github-actions.test.mjs` fails if any other workflow is added. If a task or an issue asks for one, say so instead of adding it.
- Run the full gate locally with `npm test` before opening or updating a pull request, and put the result in the pull request description.
- Scheduled jobs run in-process on the root `aifocus` Worker (`scheduled()` in `src/worker-core.js`, `[triggers] crons` in `wrangler.toml`); `workers/cron` is retired.

## Dependencies

- `package.json` declares two runtime `dependencies`, and both reach the deployed site: `@simplewebauthn/server` is imported by `functions/_lib/passkeys.js`, which backs the passkey API (`functions/api/auth/passkey/[step].js`, `functions/api/account.js`), so it is bundled into the deployed Pages Functions; `webauthn-polyfills` is imported by `assets/js/passkey-client.js` (which `assets/js/account-page.js` and `assets/js/signin.js` import), and Hugo bundles it through `js.Build | fingerprint` (`layouts/account/page.html`, `themes/aifocustheme/layouts/_partials/reader.html`) into published client JS.
- `hugo-bin` is a devDependency that exists so the gate can run `hugo`; it does not reach the deployed site.
- Lockfile advisory state, current as of gh#159 (update this list when the lockfile changes): the lockfile resolves `parse5@8.1.1` (direct devDependency, gate-only, used by `tools/link-check.mjs` and `tools/csp-hashes.mjs`), the fix line for CVE-2026-133245 / CVE-2026-133244, which landed in #164 and superseded the closed PR #50; the lockfile also resolves `cross-spawn@7.1.2` (transitive devDependency of the `hugo-bin` install chain via `@xhmikosr/bin-wrapper` → `binary-version-check` → `binary-version` → `execa`), above the affected ranges of GHSA-ghv9-86vm-4v8m and GHSA-m6qr-m48x-3xhh (both fixed in 7.1.0) and GHSA-w3gc-668g-rf8f (fixed in 7.1.1), which PR #52 closed. Both packages are dev-only, so neither reaches the deployed site; no `overrides` are needed for either.
- `hugo-bin` is a caret-ranged devDependency: in the 0.x line a caret range admits only patches of the installed minor, so a dependabot bump cannot widen it. The Hugo release the build actually runs is not set by this range — it is pinned by `hugo-bin.version` in `package.json` (see below). Its install-time downloader chain carried the repo's earlier advisories: the 0.144 line pulled a critical (`@xhmikosr/decompress`) and a high (`http-cache-semantics`) advisory from `bin-wrapper`, plus 9 moderate ones in the same chain. The current lockfile resolves `file-type` 21.3.4, `@xhmikosr/decompress` 11.1.4 and `http-cache-semantics` 4.3.0. The lockfile also resolves transitive `fast-xml-parser` to 5.12.1, above the affected ranges of GHSA-474x-hrwr-fgx4 (<= 5.11.2) and GHSA-7cfw-w2rf-f3jc (<= 5.12.0) (gh#159). These are dev-only install-time dependencies; no `overrides` are needed (aifocus-3ik, aifocus-ubh, aifocus-24g1).
- `wrangler` is a devDependency that runs local Functions, D1 migrations and Worker deploys; it does not reach the deployed site. It is pinned to an exact version so that a deploy or a migration does not depend on what was published to npm that day. From 4.173 it needs Node 22.19 or later, so check its `engines` against `.nvmrc` when you raise it.
- A `hugo-bin` bump does not change the Hugo binary the site builds with: `hugo-bin.version` in `package.json` (0.147.2, with `buildTags: extended`) outranks the `hugoVersion` the published package defaults to; only the `HUGO_BIN_HUGO_VERSION` and `npm_config_hugo_bin_hugo_version` env vars outrank the pin. Builds stay on Hugo 0.147.2 and the output is byte-identical across a `hugo-bin` bump; moving Hugo itself is a separate change that needs its own visual check. `tests/hugo-bin-pin.test.mjs` pins the override against hugo-bin's own resolver, so a dropped or renamed config key cannot silently move the build.
- `hugo-bin` requires Node >= 22.12.0; check its `engines` against `.nvmrc` when you raise it. `.nvmrc` pins the Cloudflare Pages build to 22.24.0 (Pages reads `.nvmrc`/`.node-version`; its current default is 22.16.0).
- Do not add `npm audit` to the gate: it needs the npm registry over the network and the gate is budgeted at ~1.4 s (tools/check.conf).

## UI & Layout

- Read `DESIGN.md` before building or modifying any page layout, form, or interactive component.
- Reuse the shared `.ui-*` primitives from `themes/aifocustheme/assets/css/ui.css` (`.ui-page`, `.ui-section`, `.ui-stack`, `.ui-cluster`, `.ui-form-row`, `.ui-card`, `.ui-note`, `.ui-status`, `.ui-meta`, `.ui-label`, `.ui-textarea-mono`, `.ui-list`, `.ui-badge`, `.ui-chip`) and the `--space-*` tokens from `design-tokens.css` before writing page-local `<style>`.
- Never put flex classes (`.ui-meta`, `.ui-cluster`, `.ui-form-row`) on prose `<p>` elements containing inline `<code>`, `<a>`, or `<strong>` — use block-flow `.ui-note`.
- Every `<textarea>` must have a programmatic label (`for=`, wrapping `<label>`, `aria-label`, or `aria-labelledby`).
- `tests/ui-layout-guard.test.mjs`, `tests/control-contrast.test.mjs`, and `tests/theme-token-drift.test.mjs` run as part of `tests/*.test.mjs` and must stay green.

## Operations

- Production telemetry (Cloudflare GraphQL analytics/RUM), post-deploy smoke checks, and performance budgets are documented in `docs/operations.md`. The values quoted there (gate command, asset-size limit, D1 database name) are pinned by `tests/operations-doc.test.mjs`; update the runbook in the same change as the script it quotes.

## Speed

- Before proposing or making a performance change, check it against the rule in `docs/performance.md`. If it does not meet the rule, leave the code alone.
