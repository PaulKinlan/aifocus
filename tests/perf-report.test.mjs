import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { assess, render } from "../tools/perf/report.mjs";

const stat = (p75, n = 100) => ({ n, p50: p75, p75 });
const week = (lcp, { n = 100, inp = 40, cls = 0, pages = {} } = {}) => ({
  end: "2026-12-27",
  sampleInterval: 1,
  sites: { "aifoc.us": { allLoads: stat(lcp, n), lcp: stat(lcp, n), inp: stat(inp), cls: stat(cls), ttfb: stat(300), pages } },
});

test("a fast, steady site has nothing to fix", () => {
  assert.deepEqual(assess(Array.from({ length: 8 }, () => week(720))), []);
});

test("one bad week is not enough, two are", () => {
  assert.deepEqual(assess([week(3000)]), []);
  assert.equal(assess([week(3000), week(3000)])[0].kind, "over-limit");
});

test("weeks with too few loads are ignored", () => {
  assert.deepEqual(assess([week(3000, { n: 29 }), week(3000, { n: 29 })]), []);
});

test("INP and CLS are held to their limits, on pages too", () => {
  const page = { lcp: stat(500), inp: stat(40), cls: stat(0.3), ttfb: stat(1) };
  const weeks = Array.from({ length: 2 }, () => week(720, { inp: 250, pages: { "/a/": page } }));
  assert.deepEqual(assess(weeks).map((f) => [f.name, f.metric]), [["aifoc.us", "inp"], ["aifoc.us/a/", "cls"]]);
});

test("slower means at least 200 ms and 20% over the best earlier four weeks", () => {
  const run = (before, after) =>
    assess([...Array(4).fill(week(before)), ...Array(4).fill(week(after))]).map((f) => f.kind);
  assert.deepEqual(run(700, 890), [], "27% but only 190 ms");
  assert.deepEqual(run(1500, 1750), [], "250 ms but only 17%");
  assert.deepEqual(run(700, 900), ["slower"]);
});

test("a slow drift is measured from the best weeks, not from last month", () => {
  const drift = [700, 850, 1000].flatMap((ms) => Array(4).fill(week(ms)));
  assert.equal(assess(drift)[0].against, 700);
});

test("the report says when a week was sampled", () => {
  assert.match(render([{ ...week(720), sampleInterval: 10 }]), /1 row in 10/);
});

const source = readFileSync(new URL("../tools/perf/field-week.js", import.meta.url), "utf8");

async function runWeek(rowsFor) {
  const days = [];
  const cloudflare = {
    async request({ body }) {
      const day = body.query.match(/date: "([^"]+)"/)[1];
      days.push(day);
      return { data: { viewer: { accounts: [{ rows: rowsFor(day) }] } } };
    },
  };
  const run = vm.runInNewContext(source.replace("YYYY-MM-DD", "2026-12-27"), { cloudflare, accountId: "acc" });
  return { days, result: await run() };
}

const row = (over = {}) => ({
  bot: 0, userAgentBrowser: "Chrome", requestHost: "aifoc.us", requestPath: "/a/", sampleInterval: 1,
  largestContentfulPaint: 500000, interactionToNextPaint: 40000, cumulativeLayoutShift: 0, timeToFirstByte: 100000,
  ...over,
});

test("a week is seven single-day queries, judged on loads with an interaction", async () => {
  const { days, result } = await runWeek(() => [
    ...Array(5).fill(row()),
    row({ bot: 1, largestContentfulPaint: 9e6 }),
    row({ userAgentBrowser: "Unknown", largestContentfulPaint: 9e6 }),
    ...Array(2).fill(row({ interactionToNextPaint: -1, largestContentfulPaint: 4e6 })),
  ]);
  assert.deepEqual([days.length, days[0], days[6]], [7, "2026-12-21", "2026-12-27"]);
  const site = result.sites["aifoc.us"];
  assert.equal(result.automated, 14);
  assert.deepEqual({ ...site.lcp }, { n: 35, p50: 500, p75: 500 });
  assert.deepEqual({ ...site.allLoads }, { n: 49, p50: 500, p75: 4000 }, "loads without an interaction are context only");
  assert.equal(site.pages["/a/"].lcp.n, 35);
});

test("a truncated day is an error, not a quiet undercount", async () => {
  await assert.rejects(runWeek(() => Array(10000).fill(row())), /row limit/);
});
