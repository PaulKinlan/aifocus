// The monthly stats report: what counts as a finding, and that every published
// report has charts for the page and images for the feed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const python = (args) => execFileSync("python3", ["-B", ...args], { cwd: root, encoding: "utf8" });

test("a change inside the usual wobble is flat, one well outside it is not", () => {
  const out = python(["-c", `
import sys, json
sys.path.insert(0, "tools/stats")
import report
noisy = [100, 118, 96, 121, 99, 117, 95, 120, 101, 119, 97, 118, 100, 121, 98, 117, 96, 119, 102, 118, 99, 120, 97, 121, 100, 119]
rows = lambda vs: [(str(i), v) for i, v in enumerate(vs)]
up = [v * (1 if i < 18 else 3) for i, v in enumerate(noisy)]
down = [v * (1 if i < 18 else 0.3) for i, v in enumerate(noisy)]
print(json.dumps([report.compare(rows(v), "weekly")["verdict"] for v in (noisy, up, down)]))
`]);
  assert.deepEqual(JSON.parse(out), ["flat", "up", "down"]);
});

test("as_of ignores runs collected later, which restate earlier weeks", () => {
  const out = python(["-c", `
import sys, json
sys.path.insert(0, "tools/stats")
import build, report
config = report.read_json(build.CONFIG)
ref = "openrouter-tokens/All tokens per week"
week = "2026-10-19"
print(json.dumps([dict(report.complete_points(config, ref, d)[0])[week] for d in ("2026-11-01", None)]))
print(report.complete_points(config, ref, "2026-11-01")[0][-1][0])
`]).trim().split("\n");
  const [then, now] = JSON.parse(out[0]);
  assert.equal(then, 188039304051712);
  assert.ok(now < then);
  assert.equal(out[1], "2026-10-19");
});

test("a skipped period does not decide the comparison", () => {
  const out = python(["-c", `
import sys
sys.path.insert(0, "tools/stats")
import report
rows = [(str(i), 100.0 + i % 3) for i in range(40)]
rows[25] = ("25", 400.0)
print(report.compare(rows, "weekly")["verdict"], report.compare(rows, "weekly", skip=["25"])["verdict"])
`]).trim();
  assert.equal(out, "down flat");
});

test("every chart matches its frozen numbers and has its image", () => {
  python(["tools/stats/report.py", "check"]);
});

test("the feed has an image for each chart, no inline SVG, and the page has both sizes", () => {
  const dir = mkdtempSync(join(tmpdir(), "stats-report-"));
  try {
    execFileSync("npx", ["hugo", "--quiet", "--destination", dir], { cwd: root, stdio: "pipe" });
    const feed = readFileSync(join(dir, "stats/index.xml"), "utf8");
    assert.ok(!feed.includes("<svg"));
    assert.ok(!feed.includes('href="/'), "links work outside the site");
    assert.ok(!feed.includes("sr-figure") && !feed.includes("sr-table"));
    for (const file of readdirSync(join(root, "data/statsreports"))) {
      const report = JSON.parse(readFileSync(join(root, "data/statsreports", file), "utf8"));
      const page = readFileSync(join(dir, `stats/${report.date}/index.html`), "utf8");
      for (const [id, chart] of Object.entries(report.charts)) {
        const src = `/images/stats/${report.date}/${id}-${chart.png}.png`;
        assert.ok(feed.includes(src), `${src} is in the feed`);
        assert.ok(existsSync(join(dir, src)), `${src} is published`);
        assert.ok(page.includes(`id="chart-${id}"`), `${id} is on the page`);
      }
      assert.equal(page.match(/class="sr-plot/g).length, 2 * Object.keys(report.charts).length);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
