// Tests for the native Model Gap dashboard on /stats/ (assets/js/stats-model-gap-data.js,
// assets/js/stats-model-gap.js, and the compiled layouts/stats/page.html view).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  CADENCE_SHIFT_MILESTONE,
  computeModelGaps,
  filterMissedFeatures,
  filterModels,
  parseIsoDate,
  prettifyFeature,
} from "../assets/js/stats-model-gap-data.js";

const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

test("prettifyFeature formats web acronyms and capitalizes cleanly", () => {
  assert.equal(prettifyFeature("webgpu-subgroup-id-feature"), "WebGPU subgroup ID feature");
  assert.equal(prettifyFeature("css-anchor-positioning"), "CSS anchor positioning");
  assert.equal(prettifyFeature("prompt-api"), "Prompt API");
  assert.equal(prettifyFeature("html-in-canvas"), "HTML in canvas");
  assert.equal(prettifyFeature("csp-hash-reporting-for-scripts"), "CSP hash reporting for scripts");
  assert.equal(prettifyFeature("indexeddb-sqlite-backend"), "IndexedDB SQLite backend");
  assert.equal(prettifyFeature(""), "");
});

test("parseIsoDate validates real calendar dates at UTC midnight", () => {
  assert.equal(parseIsoDate("2026-06-30"), Date.UTC(2026, 5, 30));
  assert.ok(Number.isNaN(parseIsoDate("2026-02-30")));
  assert.ok(Number.isNaN(parseIsoDate("not-a-date")));
});

test("computeModelGaps respects cutoff boundaries, future milestones and M153 cadence shift", () => {
  const fixture = {
    updated: "2026-10-01",
    models: [
      { vendor: "Alpha", model: "Alpha Lite", cutoff: "2026-06-30", cutoffLabel: "June 2026", card: "" },
      { vendor: "Alpha", model: "Alpha Pro", cutoff: "2026-06-30", cutoffLabel: "June 2026", card: "https://example.test/a1" },
      { vendor: "Beta", model: "Beta One", cutoff: "2026-06-30", cutoffLabel: "June 2026", card: "https://example.test/b1" },
    ],
    chromeMilestones: [
      // On exact cutoff day: NOT missed (strictly after cutoff).
      { m: 150, date: "2026-06-30", features: ["css-text-fit-property"] },
      // After cutoff, before reference date: missed.
      { m: 151, date: "2026-07-28", features: ["aria-actions", "webgpu-feature"] },
      // M153 cadence shift milestone, zero features edge case.
      { m: CADENCE_SHIFT_MILESTONE, date: "2026-09-08", features: [] },
      // After reference date: excluded.
      { m: 154, date: "2026-10-15", features: ["future-feature"] },
    ],
  };

  const out = computeModelGaps(fixture);
  assert.equal(out.referenceDate, "2026-10-01");
  assert.equal(out.currentChrome.m, 153);
  assert.equal(out.cadenceShiftDate, "2026-09-08");
  assert.equal(out.milestones.length, 3);

  const a1 = out.models.find((m) => m.model === "Alpha Pro");
  assert.equal(a1.missedReleases, 2);
  assert.equal(a1.missedFeatures, 2);
  assert.deepEqual(a1.missedMilestones.map((x) => x.m), [151, 153]);
  assert.equal(a1.isFlagship, true);
  assert.equal(out.models.find((m) => m.model === "Alpha Lite").isFlagship, false);
  assert.equal(out.models.find((m) => m.model === "Beta One").isFlagship, true);
});

test("computeModelGaps on /model-gap.json matches data/stats.json counts and selects compact vendor coverage", () => {
  const doc = JSON.parse(read("static/model-gap.json"));
  const stats = JSON.parse(read("data/stats.json"));
  const relSeries = stats.series.find((s) => s.id === "model-gap-releases");
  const featSeries = stats.series.find((s) => s.id === "model-gap-features");

  const out = computeModelGaps(doc);
  const vendors = new Set(doc.models.map((m) => m.vendor));
  const flagshipVendors = new Set(out.models.filter((m) => m.isFlagship).map((m) => m.vendor));
  assert.deepEqual(flagshipVendors, vendors, "every vendor has at least one flagship in the default view");
  assert.ok(out.summary.flagshipCount <= 12, `expected <= 12 flagships, got ${out.summary.flagshipCount}`);

  for (const name of ["Claude Opus 5.5", "GPT-6.1 Sol", "Grok 4.7", "Gemini 4 Carbon", "Gemini 3 Pro", "DeepSeek V3"]) {
    const model = out.models.find((m) => m.model === name);
    assert.ok(model, `${name} missing from model-gap.json`);
    const relLatest = relSeries.table.rows.find((r) => r.tool === name).cells.at(-1).v;
    const featLatest = featSeries.table.rows.find((r) => r.tool === name).cells.at(-1).v;
    assert.equal(model.missedReleases, relLatest, `${name} release gap matches stats.json`);
    assert.equal(model.missedFeatures, featLatest, `${name} feature gap matches stats.json`);
  }
});

test("filterModels scopes to flagships, filters vendors, and sorts freshest/stalest", () => {
  const doc = JSON.parse(read("static/model-gap.json"));
  const { models } = computeModelGaps(doc);

  const flagships = filterModels(models, { scope: "flagships" });
  assert.ok(flagships.length > 0 && flagships.length < models.length);

  const anthropicAll = filterModels(models, { scope: "all", vendor: "Anthropic", sort: "freshest" });
  assert.ok(anthropicAll.length >= 5);
  assert.ok(anthropicAll.every((m) => m.vendor === "Anthropic"));
  for (let i = 1; i < anthropicAll.length; i += 1) {
    assert.ok(anthropicAll[i].missedReleases >= anthropicAll[i - 1].missedReleases);
  }

  const stalest = filterModels(models, { scope: "all", sort: "stalest" });
  assert.equal(stalest[0].model, "DeepSeek V3");
});

test("filterMissedFeatures reverses chronologically and filters by query and category", () => {
  const doc = JSON.parse(read("static/model-gap.json"));
  const { models } = computeModelGaps(doc);
  const gemini3 = models.find((m) => m.model === "Gemini 3 Pro");

  const all = filterMissedFeatures(gemini3.missedMilestones, {});
  assert.equal(all.totalMatches, gemini3.missedFeatures);
  assert.ok(all.releases[0].m > all.releases.at(-1).m, "newest Chrome release first");

  const promptMatches = filterMissedFeatures(gemini3.missedMilestones, { query: "prompt api" });
  assert.ok(promptMatches.totalMatches >= 1);
  assert.ok(promptMatches.releases.some((r) => r.features.some((f) => f.slug === "prompt-api")));

  const cssMatches = filterMissedFeatures(gemini3.missedMilestones, { category: "css" });
  assert.ok(cssMatches.totalMatches > 10 && cssMatches.totalMatches < all.totalAllFeatures);

  const aiMatches = filterMissedFeatures(gemini3.missedMilestones, { category: "ai-speech" });
  assert.ok(aiMatches.totalMatches >= 3);

  const depMatches = filterMissedFeatures(gemini3.missedMilestones, { category: "deprecations" });
  assert.ok(depMatches.totalMatches >= 5);
});

test("/stats/ template and built HTML expose unified Model Gap explorer and preserve section anchors", () => {
  const template = read("layouts/stats/section.html");
  assert.match(template, /id="model-gap"/);
  assert.match(template, /id="model-gap-releases"/);
  assert.match(template, /id="model-gap-features"/);
  assert.match(template, /data-model-gap/);
  assert.match(template, /"col" "Model"/);

  const builtPath = fileURLToPath(new URL("../public/stats/index.html", import.meta.url));
  if (existsSync(builtPath)) {
    const built = readFileSync(builtPath, "utf8");
    assert.match(built, /id=["']?model-gap["']?(?=[\s>])/);
    assert.match(built, /id=["']?model-gap-releases["']?(?=[\s>])/);
    assert.match(built, /id=["']?model-gap-features["']?(?=[\s>])/);
    assert.match(built, /data-model-gap/);
    assert.match(built, /<th\b[^>]*>Model(?:<\/th>|<th\b)/);
  }
});
