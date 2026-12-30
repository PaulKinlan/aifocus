// gh#159: npm audit reports advisories inside the dev-only install chains of
// hugo-bin and the gate tools, and each fix is a plain lockfile refresh to a
// patched release: no package.json change and no overrides. Nothing in the gate
// can see lockfile-versus-advisory drift, and AGENTS.md carries a lockfile
// advisory list that the repo rule says must be updated when the lockfile
// changes, so this pins both contracts for every package the list covers:
//   1. the lockfile must resolve each package above the affected ranges of
//      every advisory recorded for it;
//   2. AGENTS.md must name the resolved version and every advisory a refresh
//      closes.
// Committed failing first for fast-xml-parser: the lockfile sat at 5.12.0 and
// AGENTS.md named neither the 5.12.1 resolution nor GHSA-7cfw-w2rf-f3jc.
// gh#159 also left the list unguarded for parse5 and cross-spawn, which is how
// parse5@8.0.1 (PR #50, closed) stayed in AGENTS.md after the lockfile moved to
// 8.1.1, and how the AGENTS.md record for cross-spawn would have kept naming
// 7.0.6 after this PR moved it to 7.1.2: hence a per-package table plus a
// generic check that every `name@x.y.z` AGENTS.md states matches the lockfile.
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

// Affected ranges from the published advisories, stated as patchedFloor: the
// first published release outside the affected range of that advisory.
const RECORDS = [
  {
    package: "fast-xml-parser",
    // hugo-bin > @xhmikosr/decompress-pkg > fast-xml-parser. @xhmikosr/decompress-pkg
    // declares ^5.10.1.
    advisories: [
      { id: "GHSA-474x-hrwr-fgx4", patchedFloor: [5, 11, 3] },
      { id: "GHSA-7cfw-w2rf-f3jc", patchedFloor: [5, 12, 1] },
    ],
  },
  {
    package: "parse5",
    // direct devDependency of the gate (tools/link-check.mjs, tools/csp-hashes.mjs).
    advisories: [
      { id: "CVE-2026-133245", patchedFloor: [8, 1, 1] },
      { id: "CVE-2026-133244", patchedFloor: [8, 1, 1] },
    ],
  },
  {
    package: "cross-spawn",
    // hugo-bin > @xhmikosr/bin-wrapper > binary-version-check > binary-version
    // > execa. execa@8.0.1 declares ^7.0.3.
    advisories: [
      { id: "GHSA-ghv9-86vm-4v8m", patchedFloor: [7, 1, 0] },
      { id: "GHSA-m6qr-m48x-3xhh", patchedFloor: [7, 1, 0] },
      { id: "GHSA-w3gc-668g-rf8f", patchedFloor: [7, 1, 1] },
    ],
  },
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

const lockEntry = (name) => {
  const entry = lock.packages?.[`node_modules/${name}`];
  assert.ok(entry, `lockfile must resolve node_modules/${name}`);
  return entry;
};

for (const record of RECORDS) {
  test(`lockfile resolves ${record.package} above every recorded affected range`, () => {
    const entry = lockEntry(record.package);
    const have = versionTuple(entry.version);
    for (const advisory of record.advisories) {
      assert.ok(
        atLeast(have, advisory.patchedFloor),
        `${record.package}@${entry.version} is inside the affected range of ${advisory.id}; ` +
          `need >= ${advisory.patchedFloor.join(".")}`,
      );
    }
  });

  test(`AGENTS.md names the resolved ${record.package} version and its closed advisories`, () => {
    const entry = lockEntry(record.package);
    // The list states a resolved version either as "`name` to x.y.z" (the
    // fast-xml-parser sentence) or as "`name@x.y.z`".
    const documented = new Set();
    const toForm = new RegExp(`\`${record.package}\`\\s+to\\s+(\\d+\\.\\d+\\.\\d+)`, "g");
    for (const match of agents.matchAll(toForm)) documented.add(match[1]);
    const atForm = new RegExp(`\`${record.package}@(\\d+\\.\\d+\\.\\d+)\``, "g");
    for (const match of agents.matchAll(atForm)) documented.add(match[1]);
    assert.ok(
      documented.size > 0,
      `AGENTS.md advisory list must state the resolved ${record.package} version ` +
        `(as \`${record.package}@x.y.z\` or "\`${record.package}\` to x.y.z")`,
    );
    for (const version of documented) {
      assert.equal(
        version,
        entry.version,
        `AGENTS.md must record the lockfile's resolved ${record.package} version ` +
          `(lockfile: ${entry.version}, AGENTS.md: ${version})`,
      );
    }
    for (const advisory of record.advisories) {
      assert.ok(
        agents.includes(advisory.id),
        `AGENTS.md advisory list must name ${advisory.id} (the lockfile list is the record of closed advisories)`,
      );
    }
  });
}

test("every package@version AGENTS.md states matches the lockfile", () => {
  const stated = [...agents.matchAll(/`([a-z0-9][a-z0-9._-]*)@(\d+\.\d+\.\d+)`/g)];
  assert.ok(stated.length > 0, "AGENTS.md advisory list must state resolved versions as `name@x.y.z`");
  for (const [, name, version] of stated) {
    const entry = lockEntry(name);
    assert.equal(
      version,
      entry.version,
      `AGENTS.md states ${name}@${version} but the lockfile resolves ${entry.version}; ` +
        "update the advisory list in the same change that moves the lockfile",
    );
  }
});
