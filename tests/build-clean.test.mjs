// Regression guard for gh#167: `npm run build` did not clean public/, so a
// worktree that had built before gh#86 (#152 relocated fingerprinted bundles
// from public/js/ to public/assets/) kept byte-identical stale bundles under
// public/js/. tests/security-headers.test.mjs scans the built output and
// false-failed on those stale copies, even though the tracked tree was
// correct. The same staleness could feed the link check and CSP hash pass.
//
// The build and the gate must therefore be self-cleaning, so built-output
// signals can only read output of the current tree:
//   1. `npm run build` passes --cleanDestinationDir to Hugo, which removes
//      destination files the current build did not produce (verified on
//      Hugo 0.147.2: a planted stale public/js/<name>.<hash>.js and a stale
//      public/<page>.html are both deleted by the build).
//   2. tools/gate.sh removes public/ before building, so the gate's
//      built-output signals (asset scan, link check, CSP hashes) stay honest
//      even if the build script's cleaning regresses.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("build cleans public/: npm run build passes --cleanDestinationDir to Hugo (gh#167)", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const build = pkg.scripts?.build ?? "";
  assert.match(
    build,
    /hugo\b[^&]*--cleanDestinationDir\b/,
    `package.json scripts.build must run hugo with --cleanDestinationDir so stale files in public/ are removed (got: ${build})`,
  );
});

test("build cleans public/: tools/gate.sh removes public/ before npm run build (gh#167)", () => {
  const gate = fs.readFileSync(path.join(root, "tools/gate.sh"), "utf8");
  const lines = gate.split("\n").filter((l) => !/^\s*#/.test(l));
  const rmIdx = lines.findIndex((l) => /\brm\s+-rf\b[^\n]*\bpublic\b/.test(l));
  assert.notEqual(rmIdx, -1, "tools/gate.sh must remove public/ (rm -rf public) before building");
  const buildIdx = lines.findIndex((l) => /\bnpm\s+run\s+build\b/.test(l));
  assert.notEqual(buildIdx, -1, "tools/gate.sh must still build via npm run build");
  assert.ok(rmIdx < buildIdx, "tools/gate.sh must remove public/ before npm run build, not after");
});
