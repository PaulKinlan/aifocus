// gh#87: AGENTS.md claimed there were no runtime dependencies and that the
// hugo-bin downloader chain was the only place this repo ever carried
// advisories, while package.json had grown two runtime dependencies
// (@simplewebauthn/server, webauthn-polyfills) and the lockfile carried open
// advisories (parse5, cross-spawn). README.md also described `npm run build`
// as only `hugo --minify` after fabric-build.mjs joined the build. Nothing in
// the gate can see prose drift against package.json, so this pins the two
// contracts that failed: AGENTS.md must name every runtime dependency, and
// the README build bullet must carry the full build command.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

const pkg = JSON.parse(read("package.json"));
const agents = read("AGENTS.md");
const readme = read("README.md");
const grounding = read("docs/fabric-grounding/02-infra-and-architecture.md");

test("AGENTS.md names every runtime dependency in package.json", () => {
  const deps = Object.keys(pkg.dependencies ?? {});
  assert.ok(deps.length > 0, "package.json is expected to declare runtime dependencies");
  for (const dep of deps) {
    assert.ok(agents.includes(dep), `AGENTS.md must name runtime dependency ${dep}`);
  }
});

test("AGENTS.md does not re-assert that no runtime dependencies exist", () => {
  const stale = "there are no runtime `dependencies`";
  assert.ok(!agents.includes(stale), `AGENTS.md must not contain the stale claim "${stale}"`);
});

test("README npm run build bullet carries the full build command", () => {
  const line = readme.split("\n").find((l) => l.includes("`npm run build`"));
  assert.ok(line, "README must document npm run build");
  assert.ok(
    line.includes(pkg.scripts.build),
    `README build bullet must include the full command: ${pkg.scripts.build}`,
  );
});

// gh#191: workers/cron was retired at the 2026-12-31 cutover and its jobs now
// run in-process on the root aifocus Worker (src/worker-core.js scheduled(),
// [triggers] crons in wrangler.toml). README and the fabric grounding pack
// still told new environments to deploy aifocus-cron, which would double-run
// every scheduled job. Pin the docs against the retired Worker.
test("README does not tell new environments to deploy the retired aifocus-cron Worker", () => {
  assert.ok(!readme.includes("then deploy `aifocus-cron`"),
    "README new-environment steps must not deploy aifocus-cron");
  assert.ok(!/\|\s*\[`aifocus-cron`\]/.test(readme),
    "README companion Worker table must not list aifocus-cron as active");
  assert.ok(!readme.includes('Cron["workers/cron'),
    "README architecture diagram must not show workers/cron as an active caller");
  assert.ok(!readme.includes("three companion Workers (email, scheduled jobs"),
    "README intro must not count scheduled jobs as a companion Worker");
});

test("README puts scheduled jobs and AUTOPOST_TOKEN on the root aifocus Worker", () => {
  assert.match(readme, /in-process[^.\n]*scheduled jobs|scheduled jobs[^.\n]*in-process/i,
    "README must say scheduled jobs run in-process on the root Worker");
  assert.ok(readme.includes("Workers Builds"),
    "README must say the root Worker deploys via Workers Builds");
  const row = readme.split("\n").find((line) => line.includes("`AUTOPOST_TOKEN`"));
  assert.ok(row, "README must document AUTOPOST_TOKEN");
  assert.ok(!row.includes("aifocus-cron"),
    "AUTOPOST_TOKEN must not be set on the retired aifocus-cron Worker");
  assert.match(row, /root `aifocus` Worker/,
    "AUTOPOST_TOKEN must belong to the root aifocus Worker's secrets");
});

test("grounding doc lists active Companion Workers and in-process scheduled jobs", () => {
  const prose = grounding.replace(/\s+/g, " ");
  assert.ok(!grounding.includes("**`aifocus-cron` (Companion Worker)**"),
    "grounding doc must not list aifocus-cron as an active Companion Worker");
  for (const worker of ["aifocus-mailer", "aifocus-git", "aifocus-pds"]) {
    assert.ok(grounding.includes(worker),
      `grounding doc must list active Companion Worker ${worker}`);
  }
  assert.match(prose, /scheduled\(\)/,
    "grounding doc must place scheduled jobs on the root Worker handler");
  assert.match(prose, /workers\/cron[^.]*retired|retired[^.]*workers\/cron/i,
    "grounding doc must state that workers/cron is retired");
});

test("AGENTS.md does not point scheduled jobs at the retired workers/cron", () => {
  assert.ok(!agents.includes("Scheduled jobs run on Cloudflare (`workers/cron`)"),
    "AGENTS.md must not say scheduled jobs run on workers/cron");
});
