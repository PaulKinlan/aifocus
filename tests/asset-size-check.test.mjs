import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptSource = fileURLToPath(new URL("../tools/asset-size-check.sh", import.meta.url));

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aifocus-asset-size-"));
  fs.mkdirSync(path.join(root, "tools"));
  fs.copyFileSync(scriptSource, path.join(root, "tools/asset-size-check.sh"));
  fs.chmodSync(path.join(root, "tools/asset-size-check.sh"), 0o755);
  const init = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  return root;
}

function runCheck(root, args = [], extraEnv = {}) {
  return spawnSync("bash", ["tools/asset-size-check.sh", ...args], {
    cwd: root,
    env: { ...process.env, ASSET_SIZE_LIMIT: "16384", ...extraEnv },
    encoding: "utf8",
    timeout: 15_000,
  });
}

test("asset-size-check ratchets new, grown, shrunk, stale, symlink, and special-char paths portably", () => {
  const root = makeRepo();
  try {
    fs.mkdirSync(path.join(root, "static"));
    fs.writeFileSync(path.join(root, "static/small.bin"), Buffer.alloc(40));
    fs.writeFileSync(path.join(root, "static/pipe | space.bin"), Buffer.alloc(20_000));

    // New oversized file fails before baseline exists.
    let res = runCheck(root);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /FAIL static\/pipe \| space\.bin/);

    // --update records it cleanly, and subsequent check passes.
    res = runCheck(root, ["--update"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /recorded new entry static\/pipe \| space\.bin/);

    res = runCheck(root);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /asset-size: OK/);

    // --list prints recorded entries.
    res = runCheck(root, ["--list"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /static\/pipe \| space\.bin/);

    // Growing a baseline file fails.
    fs.writeFileSync(path.join(root, "static/pipe | space.bin"), Buffer.alloc(24_000));
    res = runCheck(root);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /over its recorded/);

    // Shrinking a baseline file passes with an info notice.
    fs.writeFileSync(path.join(root, "static/pipe | space.bin"), Buffer.alloc(18_000));
    res = runCheck(root);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /1 baseline file\(s\) shrank/);

    // Symlink to an oversized external target is dereferenced and caught.
    const external = path.join(root, ".git", "big-target.bin");
    fs.writeFileSync(external, Buffer.alloc(25_000));
    fs.symlinkSync(external, path.join(root, "static/link.bin"));
    res = runCheck(root);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /FAIL static\/link\.bin/);
    fs.unlinkSync(path.join(root, "static/link.bin"));

    // Deleting a baseline file reports stale info without failing.
    fs.unlinkSync(path.join(root, "static/pipe | space.bin"));
    res = runCheck(root);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /in the baseline but not in this tree/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("asset-size-check rejects bad flags and malformed or duplicate baselines, and --update repairs them", () => {
  const root = makeRepo();
  try {
    const baseline = path.join(root, "tools/asset-size-baseline.tsv");
    fs.writeFileSync(baseline, "bad-line-without-tab\n");

    // Bad flag is refused even when baseline is corrupt.
    let res = runCheck(root, ["--bogus"]);
    assert.equal(res.status, 2);

    // Check refuses malformed baseline.
    res = runCheck(root);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /malformed baseline line 1/);

    // Duplicate entry is refused in check mode.
    fs.writeFileSync(baseline, "a.bin\t20000\na.bin\t21000\n");
    res = runCheck(root);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /duplicate baseline entry for a\.bin at line 2/);

    // --update repairs corrupt/duplicate baselines and handles zero entries over limit cleanly.
    res = runCheck(root, ["--update"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /duplicate baseline entry/);
    assert.match(res.stdout, /0 entries over/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("asset-size-check governs only the published-verbatim static trees", () => {
  const root = makeRepo();
  try {
    fs.mkdirSync(path.join(root, "data/browserchanges/weeks"), { recursive: true });
    fs.mkdirSync(path.join(root, "static"), { recursive: true });
    fs.mkdirSync(path.join(root, "themes/t/static"), { recursive: true });

    // Generated data outside static/ is not published byte-for-byte by Hugo, so it is
    // out of scope even when it is tracked and over the limit (gh-82: ledger.json and
    // weeks/<week>.json are regenerated weekly and grow by design).
    fs.writeFileSync(path.join(root, "data/browserchanges/ledger.json"), Buffer.alloc(20_000));
    fs.writeFileSync(path.join(root, "static/in-scope.bin"), Buffer.alloc(20_000));
    fs.writeFileSync(path.join(root, "themes/t/static/theme-asset.png"), Buffer.alloc(20_000));

    let res = runCheck(root);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /FAIL static\/in-scope\.bin/);
    assert.match(res.stdout, /FAIL themes\/t\/static\/theme-asset\.png/);
    assert.doesNotMatch(res.stdout, /data\/browserchanges/);

    // --update records only the in-scope files; the generated data file stays unrecorded.
    res = runCheck(root, ["--update"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const baseline = fs.readFileSync(path.join(root, "tools/asset-size-baseline.tsv"), "utf8");
    assert.match(baseline, /^static\/in-scope\.bin\t20000$/m);
    assert.match(baseline, /^themes\/t\/static\/theme-asset\.png\t20000$/m);
    assert.doesNotMatch(baseline, /^data\//m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("asset-size-check refuses to grandfather paths containing tabs or newlines", () => {
  const root = makeRepo();
  try {
    fs.mkdirSync(path.join(root, "static"));
    fs.writeFileSync(path.join(root, "static/has\ttab.bin"), Buffer.alloc(20_000));

    let res = runCheck(root);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /cannot be recorded at all - rename it/);

    res = runCheck(root, ["--update"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /refusing to record/);
    assert.match(res.stdout, /0 entries over/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
