// gh#154: nothing in the repo documented a production telemetry command or a
// performance budget. The runbook (docs/operations.md) is prose, so the gate
// cannot see most of it — but the numbers and commands it quotes are mechanical:
// the asset-size limit lives in tools/asset-size-check.sh, the gate command in
// tools/check.conf, and the D1 database name in wrangler.toml. Like
// tests/docs-consistency.test.mjs, this pins those contracts so the runbook
// cannot drift from the scripts it documents.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

const readme = read("README.md");
const agents = read("AGENTS.md");
const runbookPath = "docs/operations.md";
const checkConf = read("tools/check.conf");
const assetSizeCheck = read("tools/asset-size-check.sh");
const wranglerToml = read("wrangler.toml");

test("the operations runbook exists and README links it", () => {
  assert.ok(existsSync(fileURLToPath(new URL(`../${runbookPath}`, import.meta.url))),
    "docs/operations.md must exist");
  assert.ok(readme.includes(runbookPath),
    "README.md must link the operations runbook");
});

test("AGENTS.md points agents at the operations runbook", () => {
  assert.ok(agents.includes(runbookPath),
    "AGENTS.md must reference docs/operations.md");
});

test("runbook carries the deployed gate command verbatim", () => {
  const cmd = checkConf.match(/^CHECK_CMD='(.*)'$/m)?.[1];
  assert.ok(cmd, "tools/check.conf must define CHECK_CMD");
  const runbook = read(runbookPath);
  assert.ok(runbook.includes(cmd),
    `docs/operations.md must carry the exact gate command: ${cmd}`);
});

test("runbook states the asset-size limit from tools/asset-size-check.sh", () => {
  const limit = assetSizeCheck.match(/ASSET_SIZE_LIMIT:-([0-9]+)/)?.[1];
  assert.ok(limit, "tools/asset-size-check.sh must define the ASSET_SIZE_LIMIT default");
  const runbook = read(runbookPath);
  assert.ok(runbook.includes(limit),
    `docs/operations.md must state the asset-size limit (${limit} bytes) so it cannot drift from the ratchet`);
});

test("runbook's D1 command references the configured database name", () => {
  const db = wranglerToml.match(/^database_name = "(.*)"$/m)?.[1];
  assert.ok(db, "wrangler.toml must declare database_name");
  const runbook = read(runbookPath);
  assert.ok(runbook.includes(db),
    `docs/operations.md must name the D1 database from wrangler.toml: ${db}`);
});

test("runbook names the telemetry endpoint and the token it needs", () => {
  const runbook = read(runbookPath);
  assert.ok(runbook.includes("CLOUDFLARE_API_TOKEN"),
    "docs/operations.md must name CLOUDFLARE_API_TOKEN");
  assert.ok(runbook.includes("api.cloudflare.com/client/v4/graphql"),
    "docs/operations.md must carry the GraphQL analytics endpoint");
});

// rev-158: the first runbook draft invented schema paths (pagesProjects wrapper,
// rumAdaptiveGroups) that do not exist in Cloudflare's published dataset
// documentation. Pin the documented names and refuse the invented ones.
// gh#187: production is the `aifocus` Worker since the 2026-12-31 cutover, so
// workersInvocationsAdaptive replaces the retired Pages Functions dataset.
test("runbook uses the documented account-level analytics datasets", () => {
  const runbook = read(runbookPath);
  assert.ok(runbook.includes("workersInvocationsAdaptive"),
    "docs/operations.md must query workersInvocationsAdaptive for Worker invocations");
  assert.ok(!runbook.includes("pagesFunctionsInvocationsAdaptiveGroups"),
    "docs/operations.md must not query pagesFunctionsInvocationsAdaptiveGroups (Pages is retired)");
  assert.ok(!runbook.includes("pages-worker--"),
    "docs/operations.md must not name the retired Pages script");
  assert.ok(!runbook.includes("pagesProjects"),
    "docs/operations.md must not nest Pages analytics under pagesProjects (not a documented node)");
  assert.ok(runbook.includes("rumPageloadEventsAdaptiveGroups"),
    "docs/operations.md must query rumPageloadEventsAdaptiveGroups for page loads");
  assert.ok(runbook.includes("rumWebVitalsEventsAdaptiveGroups"),
    "docs/operations.md must point at rumWebVitalsEventsAdaptiveGroups for Core Web Vitals");
  assert.ok(!runbook.includes("rumAdaptiveGroups"),
    "docs/operations.md must not use rumAdaptiveGroups (not a documented dataset)");
});

test("runbook smoke checks expect the live redirect behaviour", () => {
  const runbook = read(runbookPath);
  // The homepage intentionally 302s to the newest essay, and /api/admin/* 302s
  // to the Cloudflare Access login; neither answers 200 or 403 unauthenticated.
  const smoke = runbook.split("## Post-deploy smoke checks")[1] ?? "";
  assert.ok(/`302` with a Location on this host/.test(smoke),
    "docs/operations.md must expect the homepage 302 to the newest essay");
  assert.ok(/`302` to `aifocus-team\.cloudflareaccess\.com/.test(smoke),
    "docs/operations.md must expect the Access login 302 on /api/admin/*");
});

// rev-158 round 2: Cloudflare's filtering reference documents equality as a
// bare field (filter: {datetime: "..."}) and lists only gt/lt/geq/leq/neq/in
// as suffix operators — there is no `_eq`. Pin the bare-equality filter and
// the working primary-source URL.
test("runbook equality filters use bare fields, not the undocumented _eq operator", () => {
  const runbook = read(runbookPath);
  assert.ok(runbook.includes("siteTag: $siteTag"),
    "docs/operations.md must filter RUM by bare siteTag equality");
  assert.ok(!runbook.includes("scriptName_eq") && !runbook.includes("siteTag_eq"),
    "docs/operations.md must not use the undocumented _eq operator");
});

// gh#187: deploys are Workers deployments and logs are Workers Logs; the Pages
// commands and endpoints are retired and must not come back.
test("runbook deploy and log commands target the Worker, not Pages", () => {
  const runbook = read(runbookPath);
  assert.ok(runbook.includes("workers/scripts/aifocus/deployments"),
    "docs/operations.md must read deployments from the Workers scripts endpoint");
  assert.ok(runbook.includes("wrangler deployments status"),
    "docs/operations.md must use wrangler deployments status");
  assert.ok(runbook.includes("wrangler tail"),
    "docs/operations.md must use wrangler tail for live logs");
  assert.ok(runbook.includes("workers/observability/telemetry/query"),
    "docs/operations.md must point at the Workers Logs query endpoint");
  assert.ok(runbook.includes("Workers Scripts → Read"),
    "docs/operations.md must name the Workers Scripts token scope");
  assert.ok(!runbook.includes("wrangler pages deployment tail"),
    "docs/operations.md must not keep the retired Pages tail command");
  assert.ok(!runbook.includes("pages/projects"),
    "docs/operations.md must not query the retired Pages deployments endpoint");
  assert.ok(!runbook.includes("Cloudflare Pages → Read"),
    "docs/operations.md must not request the retired Pages token scope");
});

test("runbook primary-source links resolve", () => {
  const runbook = read(runbookPath);
  assert.ok(runbook.includes("https://developers.cloudflare.com/analytics/graphql-api/"),
    "docs/operations.md must link the working GraphQL Analytics docs");
  assert.ok(!runbook.includes("developers.cloudflare.com/api/resources/graphql/"),
    "docs/operations.md must not link the 404 /api/resources/graphql/ page");
});

// rev-158 round 4: aifoc.us reports under two RUM site tags (per the merged
// live-data tool tools/perf/field-week.js, which groups by host), so the RUM
// query must select by requestHost — a single tag would silently drop the
// traffic reported under the other one. The tag lookup is gone entirely.
test("runbook selects RUM traffic by host, not by one site tag", () => {
  const runbook = read(runbookPath);
  assert.ok(runbook.includes('--arg requestHost "aifoc.us"'),
    "docs/operations.md must filter RUM by requestHost");
  assert.ok(runbook.includes("requestHost: $requestHost"),
    "docs/operations.md must pass requestHost into the GraphQL filter");
  assert.ok(/two site tags/i.test(runbook),
    "docs/operations.md must state the two-tag production condition");
  assert.ok(!runbook.includes("build_config.web_analytics_tag"),
    "docs/operations.md must not rely on the single Pages project tag");
  assert.ok(!runbook.includes("--arg siteTag"),
    "docs/operations.md must not pass a single site tag");
  assert.ok(!runbook.includes("rum/site_info/list"),
    "docs/operations.md must not use the ambiguous paginated RUM site list");
  assert.ok(!runbook.includes("Account Settings"),
    "docs/operations.md must not request the now-unused Account Settings scope");
});

// rev-158 round 4: the runbook quoted the old Node version from .nvmrc.
test("runbook states the Node version from .nvmrc", () => {
  const node = read(".nvmrc").trim();
  const runbook = read(runbookPath);
  assert.ok(node, ".nvmrc must pin a Node version");
  assert.ok(runbook.includes(`.nvmrc\` (${node})`),
    `docs/operations.md must quote the .nvmrc Node version: ${node}`);
  assert.ok(!runbook.includes("22.12"),
    "docs/operations.md must not carry the stale 22.12 pin");
});

// rev-158 round 4: migrations must be applied BEFORE the merge whose code
// needs them, since a push to main deploys Pages immediately (README rule).
test("runbook orders D1 migrations before dependent code deploys", () => {
  const runbook = read(runbookPath).replace(/\s+/g, " ");
  assert.ok(runbook.includes("BEFORE merging the change whose code needs the new schema"),
    "docs/operations.md must order migrations before the merge that deploys dependent code");
  assert.ok(runbook.includes("README's rule"),
    "docs/operations.md must cite the README ordering rule");
});
