# Operations runbook

How to operate the production deployment of aifoc.us: the telemetry commands that
answer "what is the live site doing", the deploy and smoke-check commands, and the
performance budgets this repo enforces. Documented 2026-12-28 against the
Cloudflare APIs and the tools in this repository. The REST commands are the
documented API surface; the GraphQL queries are written against the documented
schema and could not be executed against the live account while the telemetry
token was expired — verify them on first use.

Primary sources: the [Cloudflare GraphQL Analytics API](https://developers.cloudflare.com/api/resources/graphql/),
[Web Analytics](https://developers.cloudflare.com/web-analytics/), and
[Pages](https://developers.cloudflare.com/pages/) documentation. The GraphQL
datasets below are account-scoped (`viewer.accounts`); if a dataset ever errors
after a schema change, check the schema reference before editing a query.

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

- **Pages:** push to `main`. The Pages build uses Node from `.nvmrc` (22.12) and
  runs `npm run build` (`hugo --minify && node tools/fabric-build.mjs`). There is
  no manual Pages deploy step to remember; a deploy IS a merge to `main`.
- **Workers:** `cd workers/mailer && npx wrangler deploy`,
  `cd workers/cron && npx wrangler deploy`, `cd workers/pds && npx wrangler deploy`.
  Deploy `mailer` and `pds` before the next Pages deploy if their bindings changed.
- **D1 migrations:** not applied by a Pages deploy. Run
  `npx wrangler d1 migrations apply aifocus-reader --remote` after merging a
  migration from `migrations/`.

## Authentication

Every command below reads `CLOUDFLARE_API_TOKEN` from the environment. Two
separate credentials matter and must not be conflated:

- **Deploy credentials** (write access) are whatever the deployer uses for
  `wrangler deploy` / the Pages git integration. Out of scope here.
- **Telemetry credentials** are read-only. Create a custom API token
  (dashboard: My Profile → API Tokens → Create Token) scoped to the account, with
  read access for: **Account Analytics**, **Web Analytics** (RUM), and **Cloudflare
  Pages** (project and deployment listing). No write scopes: the token answers
  "what is happening", never changes anything. This is the token whose expiry
  blocked production telemetry queries in daily ops — when it is replaced, give
  it exactly these scopes and nothing more.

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

```sh
curl -s https://api.cloudflare.com/client/v4/graphql \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$(jq -n \
    --arg accountTag "$CF_ACCOUNT_ID" \
    --arg since "$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)" \
    --arg until "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{query: "query($accountTag: String!, $since: Time!, $until: Time!) { viewer { accounts(filter: {accountTag: $accountTag}) { pagesProjects(filter: {projectSlug: \"aifocus\"}) { pagesFunctionsInvocationsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $since, datetime_lt: $until}) { sum { requests errors } } } } } }", variables: {accountTag: $accountTag, since: $since, until: $until}}')" \
  | jq '.data.viewer.accounts[0].pagesProjects[0].pagesFunctionsInvocationsAdaptiveGroups[0].sum'
```

A nonzero `errors` sum after a deploy points at a Pages Function; tail it live:

```sh
npx wrangler pages deployment tail --project-name aifocus
```

**Web Analytics (RUM) — page views and visits, last 24 hours (GraphQL):**

```sh
curl -s https://api.cloudflare.com/client/v4/graphql \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$(jq -n \
    --arg accountTag "$CF_ACCOUNT_ID" \
    --arg since "$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)" \
    --arg until "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{query: "query($accountTag: String!, $since: Time!, $until: Time!) { viewer { accounts(filter: {accountTag: $accountTag}) { rumAdaptiveGroups(limit: 10000, filter: {datetime_geq: $since, datetime_lt: $until}) { dimensions { datetimeFiveMinutes deviceType } sum { pageViews visits } } } } }", variables: {accountTag: $accountTag, since: $since, until: $until}}')" \
  | jq '.data.viewer.accounts[0].rumAdaptiveGroups'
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
`AGENTS.md`):

| Check | Expect |
| --- | --- |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/` | `200` |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/latest-post.txt` | `200` |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/index.json` | `200` |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/_fabric-manifest.json` | `200` |
| `curl -s -o /dev/null -w '%{http_code}' https://aifoc.us/api/admin/queue` | `403` (Access-gated; a `200` is an incident) |
| `curl -s -o /dev/null -w '%{http_code}' 'https://aifoc.us/api/reader/state?post=/'` | `400` (`503` means the `READER_DB` binding is broken) |
| `curl -s -o /dev/null -w '%{http_code} %{content_type}' -H 'Accept: text/markdown' "https://aifoc.us$(curl -s https://aifoc.us/latest-post.txt)"` | `200 text/markdown` |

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

There is no LCP/INP/CLS budget measured or enforced anywhere in this repo. Do
not report RUM numbers as "within budget" — Web Analytics publishes page views,
visits and device/referrer breakdowns, not Core Web Vitals. Evaluating real
rendering performance is a manual task (Chrome DevTools MCP per `AGENTS.md`),
and the `/stats/` pipeline tracks longitudinal external metrics, not per-deploy
budgets.

**Observable only (no automated threshold):** after a deploy, compare the RUM
query above against the same-length window before the deploy. Page views should
be present and comparable; a collapse is a deploy regression, not noise. Function
`errors` over the post-deploy window should be flat against the prior window.

**How to evaluate a specific deploy against the enforced budgets:** the deploy is
built from its commit, so check out that commit and re-run the gate:

```sh
git fetch origin && git checkout <commit hash from the deployment status query>
bash tools/gate.sh
```

A green gate on that tree is the budget evaluation; a red one names the signal
and the fix.
