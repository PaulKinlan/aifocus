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
