// gh#159: npm audit reports fast-xml-parser@5.12.0 inside the affected range of
// GHSA-7cfw-w2rf-f3jc (quadratic XMLValidator attribute scanning, affected
// <= 5.12.0), reached only through the dev-only hugo-bin install chain
// (hugo-bin > @xhmikosr/decompress-pkg > fast-xml-parser). @xhmikosr/decompress-pkg
// declares ^5.10.1, so the fix is a plain lockfile refresh to a patched release:
// no package.json change and no overrides. Nothing in the gate can see
// lockfile-versus-advisory drift, and AGENTS.md carries a lockfile advisory list
// that the repo rule says must be updated when the lockfile changes, so this pins
// both contracts: the lockfile must resolve fast-xml-parser above the affected
// ranges of every advisory recorded in AGENTS.md, and AGENTS.md must name the
// resolved version and every advisory a refresh closes. Committed failing first:
// the lockfile sat at 5.12.0 and AGENTS.md named neither the 5.12.1 resolution
// nor GHSA-7cfw-w2rf-f3jc.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const readJson = (path) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8"));
const read = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

const lock = readJson("package-lock.json");
const agents = read("AGENTS.md");

// Affected ranges from the published GitHub advisories, stated as inclusive
// version ceilings within the same major line. patchedFloor is the first
// published release outside the affected range.
const ADVISORIES = [
  { id: "GHSA-474x-hrwr-fgx4", patchedFloor: [5, 11, 3] },
  { id: "GHSA-7cfw-w2rf-f3jc", patchedFloor: [5, 12, 1] },
];

const versionTuple = (version) => {
  const parts = version.split(".");
  assert.ok(
    parts.length === 3 && parts.every((p) => /^\d+$/.test(p)),
    `expected a plain x.y.z version, got "${version}"`,
  );
  return parts.map(Number);
};

const atLeast = (have, floor) => {
  if (have[0] !== floor[0]) return have[0] > floor[0];
  if (have[1] !== floor[1]) return have[1] > floor[1];
  return have[2] >= floor[2];
};

test("lockfile resolves fast-xml-parser above every recorded affected range", () => {
  const entry = lock.packages?.["node_modules/fast-xml-parser"];
  assert.ok(entry, "lockfile must resolve node_modules/fast-xml-parser");
  const have = versionTuple(entry.version);
  for (const advisory of ADVISORIES) {
    assert.ok(
      atLeast(have, advisory.patchedFloor),
      `fast-xml-parser@${entry.version} is inside the affected range of ${advisory.id}; ` +
        `need >= ${advisory.patchedFloor.join(".")}`,
    );
  }
});

test("AGENTS.md advisory list names the resolved version and the closed advisories", () => {
  const entry = lock.packages?.["node_modules/fast-xml-parser"];
  assert.ok(entry, "lockfile must resolve node_modules/fast-xml-parser");
  const match = agents.match(/fast-xml-parser`\s+to\s+(\d+)\.(\d+)\.(\d+)/);
  assert.ok(
    match,
    'AGENTS.md must state the resolved fast-xml-parser version ("resolves transitive `fast-xml-parser` to x.y.z")',
  );
  const documented = `${match[1]}.${match[2]}.${match[3]}`;
  assert.equal(
    documented,
    entry.version,
    `AGENTS.md must record the lockfile's resolved fast-xml-parser version exactly (lockfile: ${entry.version}, AGENTS.md: ${documented})`,
  );
  for (const advisory of ADVISORIES) {
    assert.ok(
      agents.includes(advisory.id),
      `AGENTS.md advisory list must name ${advisory.id} (the lockfile list is the record of closed advisories)`,
    );
  }
});
