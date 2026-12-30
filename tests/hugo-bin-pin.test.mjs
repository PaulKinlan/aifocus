// The site's output is produced by one specific Hugo release (0.147.2
// extended), and the only thing holding it there while dependabot bumps the
// devDependency is `hugo-bin.version` in package.json. hugo-bin's
// lib/index.js getOptions() resolves:
//   HUGO_BIN_HUGO_VERSION > npm_config_hugo_bin_hugo_version >
//   package.json["hugo-bin"].version > the hugoVersion the published package
//   ships (hugo-bin 0.171.2 ships 0.173.2)
// so a dropped or renamed config key, or a change to how hugo-bin merges
// package config, would silently move the build to a different Hugo release
// while every other gate signal stayed green: the build still succeeds, the
// asset check still passes, the tests still pass. Nothing in the gate read that
// override. This pins both halves of the contract:
//   1. package.json declares the override and the lockfile stays inside the
//      devDependency range (a ^0.x range admits only patches of one minor);
//   2. hugo-bin's own resolver, driven exactly as its postinstall and
//      bin/cli.js drive it, still resolves the extended archive for the pinned
//      version. Constructing the BinWrapper only resolves URLs; it downloads
//      nothing.
// It also checks that the Hugo version the docs quote is the pinned one, so
// bumping the pin cannot leave AGENTS.md/README describing the old release.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (relativePath) => readFileSync(path.join(root, relativePath), "utf8");
const readJson = (relativePath) => JSON.parse(read(relativePath));

const pkg = readJson("package.json");
const lock = readJson("package-lock.json");
const agents = read("AGENTS.md");
const readme = read("README.md");

const tuple = (version) => {
  const parts = String(version).split(".");
  assert.ok(
    parts.length === 3 && parts.every((part) => /^\d+$/.test(part)),
    `expected a plain x.y.z version, got "${version}"`,
  );
  return parts.map(Number);
};
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

test("package.json pins the Hugo release and the lockfile stays inside the caret range", () => {
  const config = pkg["hugo-bin"];
  assert.ok(config, 'package.json must carry a "hugo-bin" config block');
  const pin = String(config.version ?? "");
  tuple(pin); // must be a plain x.y.z Hugo release
  assert.ok(
    String(config.buildTags ?? "")
      .split(",")
      .map((tag) => tag.trim().toLowerCase())
      .includes("extended"),
    'hugo-bin.buildTags must include "extended"; the site builds with the extended binary',
  );

  const range = pkg.devDependencies?.["hugo-bin"];
  assert.ok(range, "package.json must declare hugo-bin as a devDependency");
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  assert.ok(caret, `hugo-bin must stay a caret range so a bump stays in one minor line, got "${range}"`);

  const resolved = lock.packages?.["node_modules/hugo-bin"]?.version;
  assert.ok(resolved, "lockfile must resolve node_modules/hugo-bin");
  const pinned = tuple(caret.slice(1).join("."));
  const have = tuple(resolved);
  // semver caret: a 0.x range knows only the installed minor; >=1.0.0 knows the major.
  assert.equal(
    have[0],
    pinned[0],
    `lockfile resolves hugo-bin@${resolved}, outside the major of ${range}`,
  );
  if (pinned[0] === 0) {
    assert.equal(
      have[1],
      pinned[1],
      `lockfile resolves hugo-bin@${resolved}, outside the minor of ${range}`,
    );
  }
  const floor = pinned[0] === 0 ? [0, pinned[1], pinned[2]] : [pinned[0], 0, 0];
  assert.ok(
    compare(have, floor) >= 0,
    `lockfile resolves hugo-bin@${resolved}, below ${range} — run npm install --package-lock-only`,
  );
});

test("hugo-bin resolves the pinned extended archive, not the version the package ships", async () => {
  const pin = pkg["hugo-bin"]?.version;
  assert.ok(pin, 'package.json must pin the Hugo release in its "hugo-bin" config block');
  // hugo-bin's exports map exposes only the root ("." -> ./index.js), which
  // runs the resolver at import time and returns the binary path; the URL- and
  // version-level assertion needs lib/index.js, so it is imported by path.
  const libUrl = pathToFileURL(path.join(root, "node_modules/hugo-bin/lib/index.js")).href;
  let hugoBin;
  try {
    ({ default: hugoBin } = await import(libUrl));
  } catch (error) {
    assert.fail(
      `hugo-bin must be installed (npm ci) before this test can read its resolver: ${error.message}`,
    );
  }
  const bin = await hugoBin(root);

  assert.equal(
    bin.version(),
    pin,
    `hugo-bin's resolver must be pinned to package.json hugo-bin.version (${pin}); ` +
      `check HUGO_BIN_HUGO_VERSION / npm_config_hugo_bin_hugo_version env overrides if this fails`,
  );

  const urls = bin.resolvedUrls();
  assert.ok(urls.length > 0, "hugo-bin must resolve at least one download URL for this platform");
  for (const url of urls) {
    assert.ok(
      url.includes(`_${pin}`),
      `resolved URL must carry the pinned Hugo version ${pin}: ${url}`,
    );
  }
  assert.ok(
    urls.some((url) => url.includes(`hugo_extended_${pin}_`)),
    `resolved URLs must point at the extended build for ${pin}: ${urls.join(", ")}`,
  );
});

test("AGENTS.md and README record the pinned Hugo release, and AGENTS.md carries no stale hugo-bin literal", () => {
  const pin = pkg["hugo-bin"].version;

  const agentsPin = agents.match(/`hugo-bin\.version`\s+in\s+`package\.json`\s+\((\d+\.\d+\.\d+)/);
  assert.ok(
    agentsPin,
    'AGENTS.md must record the pin as "`hugo-bin.version` in `package.json` (x.y.z ...)"',
  );
  assert.equal(
    agentsPin[1],
    pin,
    `AGENTS.md must quote the pinned Hugo release exactly (package.json: ${pin}, AGENTS.md: ${agentsPin[1]})`,
  );

  const readmePin = readme.match(/Hugo Extended `(\d+\.\d+\.\d+)`/);
  assert.ok(readmePin, "README.md must state the Hugo Extended version the site builds with");
  assert.equal(
    readmePin[1],
    pin,
    `README.md must quote the pinned Hugo release exactly (package.json: ${pin}, README.md: ${readmePin[1]})`,
  );

  // AGENTS.md deliberately describes hugo-bin without version literals so a
  // dependabot bump cannot invalidate it. If a literal is reintroduced it must
  // at least match package.json instead of drifting silently.
  const literal = agents.match(/`hugo-bin`\s+is\s+pinned\s+at\s+`(\^[\d.]+)`/);
  if (literal) {
    assert.equal(
      literal[1],
      pkg.devDependencies["hugo-bin"],
      `AGENTS.md quotes hugo-bin ${literal[1]}, package.json declares ${pkg.devDependencies["hugo-bin"]}`,
    );
  }
});
