// tools/stats/render-png.mjs - PNG versions of a stats report's charts, for the
// RSS feed and the newsletter (email clients do not show SVG).
//
//   node tools/stats/render-png.mjs 2026-12-23
//
// Run tools/stats/report.py build <date> first. Needs Playwright with Chromium,
// which is installed in the cloud sessions that run the monthly update; it is
// not a dependency of the site.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const date = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  console.error("usage: node tools/stats/render-png.mjs YYYY-MM-DD");
  process.exit(2);
}

function loadPlaywright() {
  const globalModules = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  for (const base of [import.meta.url, join(globalModules, "_.js")]) {
    try {
      return createRequire(base)("playwright");
    } catch {}
  }
  throw new Error("Playwright is not installed");
}

const escape = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const { charts } = JSON.parse(readFileSync(join(root, "data/statsreports", `${date}.json`), "utf8"));
// The page's light palette (layouts/stats/page.html reads the same file).
const palette = Object.entries(JSON.parse(readFileSync(join(root, "data/statsreportpalette.json"), "utf8")))
  .map(([name, colour]) => `--sr-${name}:${colour.light};`)
  .join(" ");
const out = join(root, "static/images/stats", date);
mkdirSync(out, { recursive: true });

const browser = await loadPlaywright().chromium.launch();
const page = await browser.newPage({ viewport: { width: 512, height: 400 }, deviceScaleFactor: 2.5 });
const wanted = new Set();
for (const [id, chart] of Object.entries(charts)) {
  const svg = readFileSync(join(root, "assets/stats-reports", date, `${id}-email.svg`), "utf8");
  await page.setContent(`<!doctype html><style>
    :root { ${palette} }
    body { margin:0; background:var(--sr-bg); font-family:system-ui,sans-serif; color:var(--sr-ink); }
    figure { margin:0; padding:16px; width:480px; }
    h1 { font-size:19px; line-height:1.25; margin:0 0 4px; }
    p { font-size:13.5px; line-height:1.35; color:var(--sr-soft); margin:0 0 12px; }
    svg { display:block; width:480px; font-family:inherit; }
    footer { font-size:12px; color:var(--sr-soft); margin-top:8px; }
  </style><figure><h1>${escape(chart.title)}</h1><p>${escape(chart.note)}</p>${svg}<footer>aifoc.us/stats</footer></figure>`);
  const file = `${id}-${chart.png}.png`;
  await page.locator("figure").screenshot({ path: join(out, file) });
  wanted.add(file);
}
await browser.close();
// a changed chart gets a new file name, so mail clients never show a cached old one
for (const file of readdirSync(out)) if (file.endsWith(".png") && !wanted.has(file)) rmSync(join(out, file));
console.log(`rendered ${wanted.size} PNGs into static/images/stats/${date}/`);
