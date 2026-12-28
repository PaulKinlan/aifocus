// Paul has ruled out GitHub Actions on cost (AGENTS.md, "Checks and Scheduled
// Work"). A workflow was removed in December 2026 and an agent working from an
// issue added another one days later, so the rule is checked here.
import test from "node:test";
import assert from "node:assert/strict";
import { globSync } from "node:fs";

test("the repository has no GitHub Actions workflows", () => {
  const workflows = globSync(".github/workflows/*", { cwd: new URL("..", import.meta.url) });
  assert.deepEqual(workflows, [], "GitHub Actions are not used in this repository; see AGENTS.md");
});
