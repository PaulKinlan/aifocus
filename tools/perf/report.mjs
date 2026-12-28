#!/usr/bin/env node
// Reads the weekly files that field-week.js produces and says which pages, if
// any, need speed work. The rule is explained in docs/performance.md.
//
//   node tools/perf/report.mjs <week directory>

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Google's "good" limits at the 75th percentile: https://web.dev/articles/vitals
export const LIMITS = { lcp: 2500, inp: 200, cls: 0.1 };
// A change in LCP smaller than either of these is treated as noise.
export const MIN_CHANGE = { ms: 200, share: 0.2 };
// A week counts for a metric when it has this many loads with an interaction.
export const MIN_LOADS = 30;
const WINDOW = 4;
const MIN_WEEKS = 2;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Every site and page seen in the latest window, as { name, weeks: [metrics] }.
function subjects(weeks) {
  const names = new Map();
  for (const week of weeks.slice(-WINDOW)) {
    for (const [host, site] of Object.entries(week.sites)) {
      names.set(host, (w) => w.sites[host]);
      for (const path of Object.keys(site.pages)) {
        names.set(host + path, (w) => w.sites[host]?.pages[path]);
      }
    }
  }
  return [...names].map(([name, pick]) => ({ name, pick }));
}

const p75s = (weeks, pick, metric) =>
  weeks
    .map((week) => pick(week)?.[metric])
    .filter((m) => m && m.n >= MIN_LOADS)
    .map((m) => m.p75);

export function assess(weeks) {
  const findings = [];
  const recent = weeks.slice(-WINDOW);
  for (const { name, pick } of subjects(weeks)) {
    for (const [metric, limit] of Object.entries(LIMITS)) {
      const values = p75s(recent, pick, metric);
      if (values.length < MIN_WEEKS) continue;
      const now = median(values);
      if (now > limit) findings.push({ name, metric, kind: "over-limit", now, against: limit });
    }

    // The best window that shares no week with the current one.
    const now = p75s(recent, pick, "lcp");
    if (now.length < WINDOW) continue;
    let best = Infinity;
    for (let end = WINDOW; end <= weeks.length - WINDOW; end++) {
      const values = p75s(weeks.slice(end - WINDOW, end), pick, "lcp");
      if (values.length === WINDOW) best = Math.min(best, median(values));
    }
    const change = median(now) - best;
    if (change >= MIN_CHANGE.ms && change >= best * MIN_CHANGE.share) {
      findings.push({ name, metric: "lcp", kind: "slower", now: median(now), against: best });
    }
  }
  return findings;
}

const show = (metric, value) => (metric === "cls" ? value.toFixed(3) : `${Math.round(value)} ms`);

export function render(weeks) {
  const latest = weeks.at(-1);
  const lines = [`Week ending ${latest.end}, ${weeks.length} week(s) on file.`];
  if (latest.sampleInterval > 1) {
    lines.push(`Warning: Cloudflare returned 1 row in ${latest.sampleInterval}, so this week is less certain.`);
  }
  lines.push("", "Site, loads with an interaction, then the 75th percentile of LCP, INP and CLS:");
  for (const [host, site] of Object.entries(latest.sites)) {
    const cells = Object.keys(LIMITS).map((metric) =>
      site[metric].n >= MIN_LOADS ? show(metric, site[metric].p75) : "too few");
    const all = site.allLoads.n ? ` (all ${site.allLoads.n} loads: LCP ${show("lcp", site.allLoads.p75)})` : "";
    lines.push(`  ${host}: ${site.inp.n}, ${cells.join(", ")}${all}`);
  }
  const findings = assess(weeks);
  lines.push("", findings.length ? "Worth fixing:" : "Nothing is worth fixing.");
  for (const f of findings) {
    const against = f.kind === "slower" ? "best earlier four weeks" : "limit";
    lines.push(`  ${f.name}: ${f.metric.toUpperCase()} ${show(f.metric, f.now)}, ${against} ${show(f.metric, f.against)}`);
  }
  if (weeks.length < MIN_WEEKS) lines.push(`(A finding needs at least ${MIN_WEEKS} weeks.)`);
  return lines.join("\n");
}

export function load(directory) {
  return readdirSync(directory)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const weeks = process.argv[2] ? load(process.argv[2]) : [];
  if (!weeks.length) {
    console.error("Usage: node tools/perf/report.mjs <directory of YYYY-MM-DD.json week files>");
    process.exit(2);
  }
  console.log(render(weeks));
}
