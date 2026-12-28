import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const workflowUrl = new URL("../.github/workflows/ci.yml", import.meta.url);

function readWorkflow() {
  assert.ok(
    fs.existsSync(workflowUrl),
    `${fileURLToPath(workflowUrl)} must define the repository CI workflow`,
  );
  return fs.readFileSync(workflowUrl, "utf8");
}

test("CI runs for pull requests and main pushes with a read-only token", () => {
  const workflow = readWorkflow();

  assert.match(workflow, /^name: CI$/m);
  assert.match(workflow, /^  pull_request:\s*$/m);
  assert.match(workflow, /^  push:\n    branches: \[main\]$/m);
  assert.doesNotMatch(workflow, /^  pull_request_target:/m);
  assert.match(workflow, /^permissions:\n  contents: read$/m);
});

test("CI installs the pinned Node runtime, Python 3, and locked dependencies before the full gate", () => {
  const workflow = readWorkflow();

  assert.match(workflow, /^  gate:\n    runs-on: ubuntu-latest$/m);
  assert.match(workflow, /uses: actions\/checkout@/);
  assert.match(workflow, /uses: actions\/setup-node@/);
  assert.match(workflow, /^          node-version-file: \.nvmrc$/m);
  assert.match(workflow, /^          cache: npm$/m);
  assert.match(workflow, /uses: actions\/setup-python@/);
  assert.match(workflow, /^          python-version: ["']3\.x["']$/m);
  // Node 22.12 gates the node:sqlite module used by the D1 fixtures behind this flag.
  assert.match(
    workflow,
    /- run: npm test\n        env:\n          NODE_OPTIONS: --experimental-sqlite/,
  );

  const install = workflow.indexOf("- run: npm ci");
  const gate = workflow.indexOf("- run: npm test");
  assert.ok(install >= 0, "CI must install exactly the locked dependency tree with npm ci");
  assert.ok(gate > install, "CI must run the full npm test gate after npm ci");
});
