// Paul has ruled out general GitHub Actions on cost (AGENTS.md, "Checks and
// Scheduled Work"). Only .github/workflows/sync.yml (two-way GitHub <->
// Cloudflare Artifacts git sync, mirroring fabric-harness) is allowlisted.
import test from "node:test";
import assert from "node:assert/strict";
import { globSync } from "node:fs";

const ALLOWED = new Set([".github/workflows/sync.yml"]);

test("the repository has no unapproved GitHub Actions workflows", () => {
  const workflows = globSync(".github/workflows/*", { cwd: new URL("..", import.meta.url) });
  const unexpected = workflows.filter((w) => !ALLOWED.has(w));
  assert.deepEqual(
    unexpected,
    [],
    "Only .github/workflows/sync.yml is allowed for Artifacts git sync; see AGENTS.md",
  );
});
