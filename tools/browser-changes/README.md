# /browser-changes/: weekly browser engine changes where AI meets the web

`/browser-changes/` publishes one page per ISO week listing browser engine
changes, with the ones that match a topic aifoc.us writes about (built-in AI,
WebMCP and agents, sandboxing, embedding, generated UI, compute, storage,
identity, protocols) listed first, and every other change listed in full below
them. Every entry links to its primary source and carries a first-seen and a
last-verified date. Each page and the section intro say the report is agent
generated and human reviewed; keep that line if the layout changes.

## Files

| Path | Role |
|------|------|
| `tools/browser-changes/collect.mjs` | Collects one week and writes the files below. `--week 2026-w51` for a specific week, `--dry-run` to print only. |
| `tools/browser-changes/lib.mjs` | Pure parsers, diff, scoring and week maths (tested by `tests/browser-changes.test.mjs`). |
| `tools/browser-changes/snapshots/*.json` | Parsed flag files from the last run. The next run diffs against these. Generated. |
| `data/browserchanges/topics.json` | Topics, keywords and background links. Edit this to change what counts as relevant. |
| `data/browserchanges/w3c.json` | W3C repos and mailing lists to read, with their group and topics. |
| `data/browserchanges/code.json` | Browser source paths and AI libraries whose commits and releases are read. Add a library here. |
| `data/browserchanges/notes/<week>.json` | `title`, `what` and `why`: entry key to a plain headline, the "What it is" text and the "Why this is important" text. Each explained entry needs all three. Written at review. |
| `data/browserchanges/weeks/<week>.json` | One week's entries. Generated; do not hand-edit. |
| `data/browserchanges/ledger.json` | `first_seen` / `last_verified` / `last_week` per entry key. Generated. |
| `content/browser-changes/<week>.md` | The week's page. Created once by the collector; the body (summary) and `highlights` front matter are written at review and never overwritten. |
| `layouts/browser-changes/` | Section and week layouts. |

## Sources

| Source | What is read | Needs |
|--------|--------------|-------|
| Chromium | `third_party/blink/renderer/platform/runtime_enabled_features.json5` via the `chromium/chromium` GitHub mirror | nothing (token pins the week to exact commits) |
| WebKit | `Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml` (`embedder` and `internal` preferences are ignored) | nothing |
| Gecko | boolean `*.enabled` prefs in `modules/libpref/init/StaticPrefList.yaml` (`mozilla-firefox/firefox`) | nothing |
| ChromeStatus | `chromestatus.com/api/v0/features`, entries created or edited in the week | nothing |
| WebKit, Gecko, Chromium commits | the repositories and source paths in `code.json`; kept when the title matches a topic and is not housekeeping (tests, refactoring, rolls, metrics). Parts of one Gecko bug are merged, and reverted work is dropped | `GITHUB_TOKEN` |
| AI libraries | releases and commits of the libraries in `code.json`. Repositories that mostly target native platforms keep only commits that mention the web build | `GITHUB_TOKEN` |
| Ladybird, Servo | commits in the week whose title reads as feature work or hits a weight-3 topic, refactors excluded | `GITHUB_TOKEN` |
| Standards positions | issues updated in the week in `mozilla/standards-positions` and `WebKit/standards-positions` | `GITHUB_TOKEN` |
| W3C discussion | issues and pull requests opened, closed or commented on in the week in the repos in `w3c.json` (bots and `Editorial:` titles excluded; inline review comments are not counted) | `GITHUB_TOKEN` |
| W3C mailing lists | threads on the public lists in `w3c.json`, grouped by subject, without digests, calendar notices and calls for papers | nothing |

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

## Why this is important

Each relevant change gets one or two sentences saying what it means for people
building AI features on the web, stored by entry key in `notes/<week>.json`.

The framing is always the intersection of AI and the web: agents, AI features and
language models. The text has to name that link directly, for example "a model writes
its answer piece by piece, so…". "Useful for rendering" or "safer embedding" is not
enough on its own. If the source gives no honest link, do not explain the entry.

Entries fall into three tiers, which set the order on the page:

1. **Explained** (`title`, `what`, `why`): shown in full.
2. **Short note** (`brief`): one plain sentence with the consequence for AI or agents,
   in the first collapsed list.
3. **Everything else**: the second collapsed list, with the commit's own description
   (`detail`, collected automatically). When a week has a `brief` map, this list is
   labelled "lower priority", so read every entry before writing one.

## Dates

- **Changed**: the commit date (flags, commits) or ChromeStatus `updated` date.
- **First seen**: the first run that recorded the entry (`ledger.json`).
- **Last verified**: the latest run that found the entry still defined in its
  source. Flags are re-checked on every run against the current flag files.

## Weekly routine

There is no GitHub Action for this (Actions minutes are not worth the cost here).
A scheduled Claude task runs every Monday at 07:13 UTC in a fresh cloud session:

1. It creates `browser-changes/<week>` from main and runs the collector for the
   previous ISO week.
2. It reads the week's data, writes a short summary into the page body and picks
   highlights (including changes whose relevance is not obvious from the name),
   gives each change that matters to AI or agents a plain headline, says what it is and why it is important in
   `notes/<week>.json` (assume the reader has not heard of the feature),
   and adds keywords to `topics.json` if something was misfiled.
3. It builds the site, runs the link check and the browser-changes tests, pushes,
   and opens the PR `browser changes: <week>` assigned to Paul.
4. Paul reviews and merges. Merging publishes the week.

To run a week by hand: `GITHUB_TOKEN=... node tools/browser-changes/collect.mjs --week 2026-w51`.
This also works for past weeks. ChromeStatus and issue labels only expose their
latest state, so a week collected late misses ChromeStatus entries that were
edited again afterwards, and the page says so. An older week never overwrites
the snapshots of a newer one.
