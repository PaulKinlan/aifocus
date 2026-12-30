# Operations runbook

How to operate the production deployment of aifoc.us: the telemetry commands that
answer "what is the live site doing", the deploy and smoke-check commands, and the
performance budgets this repo enforces. Documented 2026-12-28 against the
Cloudflare APIs and the tools in this repository; dataset names are taken from
Cloudflare's published schema documentation and the smoke-check statuses were
verified against the live site. The GraphQL queries have not been executed
against the live account while the telemetry token was expired — verify them
on first use.

Primary sources: the [Cloudflare GraphQL Analytics API](https://developers.cloudflare.com/analytics/graphql-api/) (dataset
names, filtering operators, token authentication),
[Web Analytics](https://developers.cloudflare.com/web-analytics/) (metrics and
Core Web Vitals), and [Pages](https://developers.cloudflare.com/pages/)
documentation. GraphQL equality filters are bare fields (`siteTag: $siteTag`);
only `gt`, `lt`, `geq`, `leq`, `neq` and `in` have suffix forms, so the queries
below mix `datetime_geq`/`datetime_lt` with bare equality fields exactly as the
filtering reference shows. If a dataset ever errors after a schema change,
check that reference before editing a query.

## What runs where

- **Pages project `aifocus`** (`wrangler.toml`, `pages_build_output_dir = "public"`):
  the static Hugo build plus all Pages Functions under `functions/`. Deploys are
  driven by the Pages git integration on every push to `main`.
- **Companion Workers**, deployed manually (each has its own `wrangler.toml`):
  `workers/mailer` (email sends, deploys before Pages can resolve the `MAILER`
  binding), `workers/cron` (runs every 15 minutes; calls the Bluesky and
  ActivityPub endpoints), `workers/pds` (the ATProto micro-PDS owning the
  `ATPROTO_PDS` Durable Object; deploy before or alongside Pages).
- **D1 database `aifocus-reader`** (id `75475f47-2f40-4a73-b7bf-34d08ac65158` in
  `wrangler.toml`): reader reactions, highlights, notes, comments, Fabric pull
  requests. Migrations apply manually (see below).
- **R2 buckets** `aifocus-og` (OG share cards) and `aifocus-corpus` (grounding
  corpus); **AI Search** instances `aifocus-search` and `aifocus-corpus`.

## Deploys

- **Pages:** push to `main`. The Pages build uses Node from `.nvmrc` (22.24.0) and
  runs `npm run build` (`hugo --minify && node tools/fabric-build.mjs`). There is
  no manual Pages deploy step to remember; a deploy IS a merge to `main`.
- **Workers:** `cd workers/mailer && npx wrangler deploy`,
  `cd workers/cron && npx wrangler deploy`, `cd workers/pds && npx wrangler deploy`.
  Deploy `mailer` and `pds` before the next Pages deploy if their bindings changed.
- **D1 migrations:** not applied by a Pages deploy — and a push to `main`
  deploys Pages immediately, so apply
  `npx wrangler d1 migrations apply aifocus-reader --remote` BEFORE merging the
  change whose code needs the new schema (README's rule: apply a migration
  before the code that uses it is deployed). Applying after the merge is safe
  only when that deploy contains no code depending on the migration.

## Authentication

Every command below reads `CLOUDFLARE_API_TOKEN` from the environment. Two
separate credentials matter and must not be conflated:

- **Deploy credentials** (write access) are whatever the deployer uses for
  `wrangler deploy` / the Pages git integration. Out of scope here.
- **Telemetry credentials** are read-only. Create a custom API token
  (dashboard: My Profile → API Tokens → Create Token) scoped to the account,
  with exactly these permission groups (names as the token UI and the API
  permissions reference use them):
  - **Account Analytics → Read** — the permission the [GraphQL Analytics API
    token instructions](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/)
    name for every query in the next section, RUM datasets included. There is
    no separate "Web Analytics" token permission.
  - **Cloudflare Pages → Read** — view Pages projects and deployments.
  - **D1 → Read** — the reader-data sanity query.

  No write scopes: the token answers "what is happening", never changes
  anything. This is the token whose expiry blocked production telemetry
  queries in daily ops — when it is replaced, give it exactly these scopes
  and nothing more. (The D1 query can also be run with separate deploy
  credentials if D1 access must stay off the shared telemetry token.)

Verify a token before blaming the queries:

```sh
curl -s https://api.cloudflare.com/client/v4/user/tokens/verify \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"
```

`"status":"active"` means it works; an invalid or expired token returns
`code: 10000` — that is the expired-`CLOUDFLARE_API_TOKEN` failure mode, not a
query bug.

The account id is not committed to this repo. Resolve it once per shell:

```sh
npx wrangler whoami          # prints the account id and token scopes
export CF_ACCOUNT_ID=<account id>
```

## Production telemetry commands

**Pages deployments — latest production deploy status:**

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/pages/projects/aifocus/deployments?env=production&per_page=1" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  | jq '.result[0] | {id, latest_stage: .latest_stage.name, status: .latest_stage.status, source: .deployment_trigger.metadata.commit_hash}'
```

`latest_stage.status` is `"success"` on a good deploy; the commit hash is what
the budget evaluation below checks out.

**Pages Functions invocations and errors, last 24 hours (GraphQL):**

The dataset is account-level: `pagesFunctionsInvocationsAdaptiveGroups` sits
under `viewer.accounts` and aggregates every Pages project in the account, so
scope it with the `scriptName` dimension. Run it once without a `scriptName`
filter, read the value that corresponds to the `aifocus` project from the
output, then pin it:

```sh
curl -s https://api.cloudflare.com/client/v4/graphql \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$(jq -n \
    --arg accountTag "$CF_ACCOUNT_ID" \
    --arg since "$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)" \
    --arg until "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{query: "query($accountTag: String!, $since: Time!, $until: Time!) { viewer { accounts(filter: {accountTag: $accountTag}) { pagesFunctionsInvocationsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $since, datetime_lt: $until}) { dimensions { scriptName } sum { requests errors } } } } }", variables: {accountTag: $accountTag, since: $since, until: $until}}')" \
  | jq '.data.viewer.accounts[0].pagesFunctionsInvocationsAdaptiveGroups'
```

Then re-run with `filter: {datetime_geq: $since, datetime_lt: $until, scriptName: "<value for aifocus>"}`
and `| jq '.data.viewer.accounts[0].pagesFunctionsInvocationsAdaptiveGroups[0].sum'`.
A nonzero `errors` sum after a deploy points at a Pages Function; tail it live:

```sh
npx wrangler pages deployment tail --project-name aifocus
```

**Web Analytics (RUM) — page loads and visits, last 24 hours (GraphQL):**

The documented RUM datasets are `rumPageloadEventsAdaptiveGroups`,
`rumPerformanceEventsAdaptiveGroups` and `rumWebVitalsEventsAdaptiveGroups`
(under `viewer.accounts`). Select by host, not by site tag: aifoc.us reports
under TWO site tags (the weekly CWV collector states this and groups by host
in `tools/perf/field-week.js`), so a tag filter would silently drop the
traffic reported under the other tag and could fake a post-deploy collapse —
and a tag lookup would need the ambiguous paginated site list. The host must
match `SITE_ORIGIN` in `wrangler.toml`:

```sh
curl -s https://api.cloudflare.com/client/v4/graphql \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$(jq -n \
    --arg accountTag "$CF_ACCOUNT_ID" \
    --arg requestHost "aifoc.us" \
    --arg since "$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)" \
    --arg until "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{query: "query($accountTag: String!, $requestHost: String!, $since: Time!, $until: Time!) { viewer { accounts(filter: {accountTag: $accountTag}) { rumPageloadEventsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $since, datetime_lt: $until, requestHost: $requestHost}) { dimensions { datetimeFiveMinutes deviceType } count sum { visits } } } } }", variables: {accountTag: $accountTag, requestHost: $requestHost, since: $since, until: $until}}')" \
  | jq '.data.viewer.accounts[0].rumPageloadEventsAdaptiveGroups'
```

The beacon itself is injected by the Pages edge; the CSP in `static/_headers`
allows `static.cloudflareinsights.com` (`script-src`) and `cloudflareinsights.com`
(`connect-src`). If RUM page views collapse to zero right after a deploy, suspect
a CSP/headers regression first. The dashboard view lives at
`https://dash.cloudflare.com/<account id>/web-analytics`.

**Reader data sanity (D1 directly):**

```sh
npx wrangler d1 execute aifocus-reader --remote \
  --command "SELECT COUNT(*) AS fabric_prs_pending FROM fabric_pull_requests WHERE status = 'pending'"
```

## Post-deploy smoke checks

Run after any production deploy (plain `curl`; this is availability checking,
not website debugging — for rendered-page debugging use Chrome DevTools MCP per
`AGENTS.md`). Statuses below were verified live on 2026-12-28:

| Check | Expect |
| --- | --- |
| `curl -s -o /dev/null -w '%{http_code} %{redirect_url}' https://aifoc.us/` | `302` with a Location on this host (the middleware redirects `/` to the newest essay); a `200` here means the redirect plugin is gone |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/latest-post.txt` | `200` |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/index.json` | `200` |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/_fabric-manifest.json` | `200` |
| `curl -s -o /dev/null -w '%{http_code} %{redirect_url}' https://aifoc.us/api/admin/queue` | `302` to `aifocus-team.cloudflareaccess.com/cdn-cgi/access/login/...` (Cloudflare Access). Do **not** follow the redirect — the login page answers `200`. Any unauthenticated response from `aifoc.us` itself (`200`, `403`, `5xx`) is an incident: it means the Access application no longer fronts the endpoint |
| `curl -s -o /dev/null -w '%{http_code}' 'https://aifoc.us/api/reader/state?post=/'` | `400` (`503` means the `READER_DB` binding is broken) |
| `curl -s -o /dev/null -w '%{http_code} %{content_type}' -H 'Accept: text/markdown' "https://aifoc.us$(curl -s https://aifoc.us/latest-post.txt)"` | `200` with a content type starting `text/markdown` |

The deployment-status query in the previous section doubles as the first smoke
check: do not poke endpoints until the deploy reports `success`.

## Performance budgets

Two kinds exist in this repo, and conflating them is how a budget stops being one.

**Enforced mechanically at the gate** (`bash tools/gate.sh`, the command
`npm test` and the deployed fleet-check both run; configured in `tools/check.conf`):

| Budget | Threshold | Enforced by |
| --- | --- | --- |
| New published-verbatim asset (`static/`, `themes/*/static/`) | ≤ 512 KiB (`524288` bytes, `ASSET_SIZE_LIMIT` in `tools/asset-size-check.sh`) | gate signal 2 |
| Grandfathered assets (`tools/asset-size-baseline.tsv`, currently 29 entries) | may not grow past the recorded byte size — a ratchet that tightens freely and loosens only via `--update` with a stated reason | gate signal 2 |
| Full gate | six signals (build, asset sizes, unit tests, internal links, stats sync, CSP hashes); fast-tier timeout 180 s, full 600 s; measured ~2.1 s warm / ~7 s cold on the reference VM | `tools/check.conf` |

No CWV threshold fails the gate — the six gate signals do not measure Core Web
Vitals. Cloudflare Web Analytics publishes them ([see its CWV
documentation](https://developers.cloudflare.com/web-analytics/data-metrics/core-web-vitals/)):
the `rumWebVitalsEventsAdaptiveGroups` GraphQL dataset exposes LCP, INP and CLS
samples for the deployed site. The repo's rule for reading that data and
deciding when a speed fix is worth doing lives in [docs/performance.md](docs/performance.md)
(LCP 2.5 s / INP 200 ms / CLS 0.1 against the four-week median, plus a
drift rule), applied weekly by `node tools/perf/report.mjs`; that document is
the source of truth for real-visitor speed. The `/stats/` pipeline tracks
longitudinal external metrics, not per-deploy budgets.

**Observable only (no automated threshold):** after a deploy, compare the RUM
query above against the same-length window before the deploy. Page views should
be present and comparable; a collapse is a deploy regression, not noise. Function
`errors` over the post-deploy window should be flat against the prior window.

**Time budget inside a scheduled job (not gate-enforced):** the fifteen-minute
`POST /api/bluesky/check` run gives its outbound fetches one budget,
`CHECK_TIME_BUDGET_MS` = 20 s in `functions/_lib/bluesky-watch.js`. The count
batches run concurrently under one clamped `AbortSignal` timeout, each page
scan (up to three) gets a fair slice of what is left, and 4 s is held back for
the moderator email and the D1 writes that record the run. When the budget is
exhausted the handler answers a JSON body with `errors: ["time budget exceeded"]`
and status 502 rather than running into the platform's request limit and an
edge 502; the next tick picks the work up again. If the email stage no longer
fits, the body carries `deferred: "time-budget"` and those pending responses
are emailed on the next run instead. The D1 reads and writes that bookend the
fetches are not clamped, so the wall clock is the budget plus those calls. The
budget is an estimate: nothing measures production request duration yet, so
change it only with a measurement behind the change.

**How to evaluate a specific deploy against the enforced budgets:** the deploy is
built from its commit, so check out that commit and re-run the gate:

```sh
git fetch origin && git checkout <commit hash from the deployment status query>
bash tools/gate.sh
```

A green gate on that tree is the budget evaluation; a red one names the signal
and the fix.
