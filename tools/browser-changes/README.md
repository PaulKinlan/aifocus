# /browser-changes/: weekly browser engine changes where AI meets the web

`/browser-changes/` publishes one page per ISO week listing browser engine
changes, with the ones that match a topic aifoc.us writes about (built-in AI,
WebMCP and agents, sandboxing, embedding, generated UI, compute, storage,
identity, protocols) listed first, and every other change listed in full below
them. Every entry links to its primary source and carries a first-seen and a
last-verified date.

## Files

| Path | Role |
|------|------|
| `tools/browser-changes/collect.mjs` | Collects one week and writes the files below. `--week 2026-w51` for a specific week, `--dry-run` to print only. |
| `tools/browser-changes/lib.mjs` | Pure parsers, diff, scoring and week maths (tested by `tests/browser-changes.test.mjs`). |
| `tools/browser-changes/snapshots/*.json` | Parsed flag files from the last run. The next run diffs against these. Generated. |
| `data/browserchanges/topics.json` | Topics, keywords and background links. Edit this to change what counts as relevant. |
| `data/browserchanges/weeks/<week>.json` | One week's entries. Generated; do not hand-edit. |
| `data/browserchanges/ledger.json` | `first_seen` / `last_verified` / `last_week` per entry key. Generated. |
| `content/browser-changes/<week>.md` | The week's page. Created once by the collector; the body (summary) and `highlights` front matter are written at review and never overwritten. |
| `layouts/browser-changes/` | Section and week layouts. |
| `.github/workflows/browser-changes.yml` | Monday 05:17 UTC run that opens the review PR. |

## Sources

| Source | What is read | Needs |
|--------|--------------|-------|
| Chromium | `third_party/blink/renderer/platform/runtime_enabled_features.json5` via the `chromium/chromium` GitHub mirror | nothing (token pins the week to exact commits) |
| WebKit | `Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml` (`embedder` and `internal` preferences are ignored) | nothing |
| Gecko | boolean `*.enabled` prefs in `modules/libpref/init/StaticPrefList.yaml` (`mozilla-firefox/firefox`) | nothing |
| ChromeStatus | `chromestatus.com/api/v0/features`, entries created or edited in the week | nothing |
| Ladybird, Servo | commits in the week whose title reads as feature work or hits a weight-3 topic, refactors excluded | `GITHUB_TOKEN` |
| Standards positions | issues updated in the week in `mozilla/standards-positions` and `WebKit/standards-positions` | `GITHUB_TOKEN` |

The feature-flag files are the broad net: every web feature in those engines is
gated by an entry there, so a new flag, a status change (`experimental` to
`stable`, `testable` to `preview`, `false` to `@IS_NIGHTLY_BUILD@`) or a removal
shows up whether or not its name says "AI". With `GITHUB_TOKEN` the collector
pins both ends of the diff to the commits at the week's edges and finds the
commit that changed each flag (for Chromium, also its code review and crbug
links). Without a token it diffs the branch head against the last snapshot.

A source that fails is recorded under "Collection notes" on the page rather
than failing the whole run. A parser that reads implausibly few entries throws,
so a truncated download cannot publish "every flag was removed".

## Dates

- **Changed**: the commit date (flags, commits) or ChromeStatus `updated` date.
- **First seen**: the first run that recorded the entry (`ledger.json`).
- **Last verified**: the latest run that found the entry still defined in its
  source. Flags are re-checked on every run against the current flag files.

## Weekly routine

1. Monday 05:17 UTC the GitHub Action collects the previous week, builds the
   site, runs the link check and the browser-changes tests, and opens a PR
   `browser changes: <week>` from `browser-changes/<week>`.
2. A scheduled Claude routine then reads the week's data, writes a short summary
   into the page body and picks highlights (including changes whose relevance is
   not obvious from the name), adds keywords to `topics.json` if something was
   misfiled, and pushes to the same branch.
3. Paul reviews and merges. Merging publishes the week.

To run a week by hand: `GITHUB_TOKEN=... node tools/browser-changes/collect.mjs --week 2026-w51`,
or trigger the workflow from the Actions tab with the `week` input.
