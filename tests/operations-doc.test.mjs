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
