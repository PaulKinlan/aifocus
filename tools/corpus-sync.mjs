#!/usr/bin/env node
// tools/corpus-sync.mjs - stage external public sources (paul.kinlan.me,
// Bluesky, X archives, and general docs) into clean Markdown/text files for
// Cloudflare R2 + AI Search (e.g. aifocus-corpus).
//
// Zero external npm dependencies. Re-exports pure helpers from
// functions/_lib/fabric/corpus-parsers.js for unit testing.
//
// Examples:
//   node tools/corpus-sync.mjs --source paul-kinlan-me --since 2009-01-01
//   node tools/corpus-sync.mjs --source bluesky --handle paul.kinlan.me --max-pages 5
//   node tools/corpus-sync.mjs --source x --archive ./tweets.js --handle PaulKinlan
//   node tools/corpus-sync.mjs --source docs --dir ./my-reference-docs
//   node tools/corpus-sync.mjs --source paul-kinlan-me --since 2009-01-01 --upload --bucket aifocus-corpus

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  extractArticleFromHtml,
  formatArticleMarkdown,
  formatBlueskyPosts,
  formatBrowserChangesTopics,
  formatStatsSeriesSummary,
  isHighValueArticle,
  parseRssFeed,
  parseSitemapXml,
  parseXArchiveJs,
  sanitizeCorpusKey,
  stripHtmlToText,
  toSlug,
} from "../functions/_lib/fabric/corpus-parsers.js";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export {
  extractArticleFromHtml,
  formatBlueskyPosts,
  isHighValueArticle,
  parseRssFeed,
  parseSitemapXml,
  parseXArchiveJs,
};

const ALLOWED_DOC_EXTS = new Set([".md", ".txt", ".pdf"]);
const SECRET_NAME_RE = /(?:\.env|\.(?:pem|key|p12|pfx)|\.secret|credentials|token)/i;

export function stageLocalDocs(srcDir, outDir) {
  const staged = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (SECRET_NAME_RE.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_DOC_EXTS.has(ext)) continue;
        const rel = path.relative(srcDir, full).replace(/\\/g, "/");
        if (rel.split("/").some((seg) => seg.startsWith(".") || SECRET_NAME_RE.test(seg))) {
          continue;
        }
        const key = `docs/${rel}`;
        const dest = path.join(outDir, key);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(full, dest);
        staged.push(key);
      }
    }
  };
  walk(srcDir);
  return staged;
}

export function syncAifocusSections(outDir, { rootDir, publicDir }) {
  const keys = [];
  const sectionSpecs = [
    { dir: "labs", source: "aifocus-labs", urlBase: "https://aifoc.us/labs/" },
    { dir: "stats", source: "aifocus-stats", urlBase: "https://aifoc.us/stats/" },
    {
      dir: "browser-changes",
      source: "aifocus-browser-changes",
      urlBase: "https://aifoc.us/browser-changes/",
    },
  ];

  const collectIndexMd = (baseDir, curDir = baseDir, acc = []) => {
    let entries;
    try {
      entries = fs.readdirSync(curDir, { withFileTypes: true });
    } catch {
      return acc;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(curDir, entry.name);
      if (entry.isDirectory()) {
        collectIndexMd(baseDir, full, acc);
      } else if (entry.isFile() && entry.name === "index.md") {
        acc.push({
          full,
          relDir: path.relative(baseDir, path.dirname(full)).replace(/\\/g, "/"),
        });
      }
    }
    return acc;
  };

  for (const spec of sectionSpecs) {
    const baseDir = path.join(publicDir, spec.dir);
    const found = collectIndexMd(baseDir).sort((a, b) => a.relDir.localeCompare(b.relDir));
    if (!found.length) throw new Error(`no built pages in ${baseDir}; run \`npm run build\` first`);
    for (const item of found) {
      const segs = item.relDir ? item.relDir.split("/").filter(Boolean) : [];
      let filename;
      if (segs.length === 0) {
        filename = "overview.md";
      } else if (spec.dir === "labs" && segs.length === 1) {
        filename = `${segs[0]}--index.md`;
      } else {
        filename = `${segs.join("--")}.md`;
      }
      const key = sanitizeCorpusKey(spec.source, filename);
      if (!key) continue;
      const raw = fs.readFileSync(item.full, "utf8").trim();
      if (!raw) continue;
      const canonicalUrl = segs.length > 0 ? `${spec.urlBase}${segs.join("/")}/` : spec.urlBase;
      const hasSource = /^(?:Canonical|Source):\s*https?:\/\//im.test(raw);
      const body = hasSource ? `${raw}\n` : `Source: ${canonicalUrl}\n\n${raw}\n`;
      keys.push(writeStagedFile(outDir, key, body));
    }
  }

  const statsPath = path.join(rootDir, "data", "stats.json");
  if (fs.existsSync(statsPath)) {
    try {
      const statsData = JSON.parse(fs.readFileSync(statsPath, "utf8"));
      const key = sanitizeCorpusKey("aifocus-stats", "live-series-summary.md");
      if (key) {
        keys.push(writeStagedFile(outDir, key, formatStatsSeriesSummary(statsData)));
      }
    } catch (err) {
      console.warn(`corpus-sync: skipping data/stats.json summary: ${err?.message ?? err}`);
    }
  }

  const topicsPath = path.join(rootDir, "data", "browserchanges", "topics.json");
  if (fs.existsSync(topicsPath)) {
    try {
      const topicsData = JSON.parse(fs.readFileSync(topicsPath, "utf8"));
      const key = sanitizeCorpusKey("aifocus-browser-changes", "topics.md");
      if (key) {
        keys.push(writeStagedFile(outDir, key, formatBrowserChangesTopics(topicsData)));
      }
    } catch (err) {
      console.warn(`corpus-sync: skipping topics.json summary: ${err?.message ?? err}`);
    }
  }

  return keys;
}

function writeStagedFile(outDir, key, content) {
  const dest = path.join(outDir, key);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, "utf8");
  return key;
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length || 1);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function urlToSlug(url, fallback) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split("/").filter(Boolean).pop();
    if (seg) return toSlug(seg, fallback);
  } catch {
    // use fallback
  }
  return toSlug(fallback, "post");
}

async function syncPaulKinlanMe(outDir, { since = "2009-01-01", concurrency = 8, mode = "sitemap" } = {}) {
  if (mode === "sitemap") {
    const res = await fetch("https://paul.kinlan.me/sitemap.xml");
    if (res.ok) {
      const entries = parseSitemapXml(await res.text(), { since, host: "paul.kinlan.me" });
      console.log(`corpus-sync: paul.kinlan.me sitemap matched ${entries.length} post(s) since ${since}`);
      let done = 0;
      let skippedLowValue = 0;
      const keys = await runPool(entries, concurrency, async (entry) => {
        try {
          const pageRes = await fetch(entry.url, { headers: { Accept: "text/html" } });
          if (!pageRes.ok) return null;
          const html = await pageRes.text();
          const { title, body } = extractArticleFromHtml(html);
          if (!body) return null;
          const slug = urlToSlug(entry.url, title);
          const quality = isHighValueArticle({ slug, title, body });
          if (!quality.keep) {
            skippedLowValue += 1;
            return null;
          }
          const key = writeStagedFile(
            outDir,
            `paul-kinlan-me/${slug}.md`,
            formatArticleMarkdown({ title: title || slug, url: entry.url, date: entry.date, body }),
          );
          done += 1;
          if (done % 50 === 0) {
            console.log(`corpus-sync: kept ${done} (${skippedLowValue} low-value skipped)`);
          }
          return key;
        } catch {
          return null;
        }
      });
      console.log(`corpus-sync: paul.kinlan.me kept ${done}, skipped ${skippedLowValue} low-value`);
      return keys.filter(Boolean);
    }
  }

  // RSS fallback
  const res = await fetch("https://paul.kinlan.me/index.xml");
  if (!res.ok) throw new Error(`paul.kinlan.me RSS returned HTTP ${res.status}`);
  const items = parseRssFeed(await res.text());
  let skippedLowValue = 0;
  const kept = [];
  for (const item of items) {
    if (!item.title && !item.body) continue;
    const slug = urlToSlug(item.url, item.title);
    if (!isHighValueArticle({ slug, title: item.title, body: item.body }).keep) {
      skippedLowValue += 1;
      continue;
    }
    kept.push(
      writeStagedFile(
        outDir,
        `paul-kinlan-me/${slug}.md`,
        formatArticleMarkdown(item),
      ),
    );
  }
  console.log(`corpus-sync: paul.kinlan.me RSS kept ${kept.length}, skipped ${skippedLowValue} low-value`);
  return kept;
}

async function syncBluesky(outDir, handle, maxPages = 5) {
  let cursor = "";
  const all = [];
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ actor: handle, limit: "100" });
    if (cursor) params.set("cursor", cursor);
    const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?${params}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Bluesky API returned HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data?.feed)) all.push(...data.feed);
    cursor = data?.cursor || "";
    if (!cursor) break;
  }
  const files = formatBlueskyPosts(all, handle);
  const keys = [];
  for (const [key, content] of files.entries()) {
    keys.push(writeStagedFile(outDir, key, content));
  }
  return keys;
}

function contentTypeForKey(key) {
  const lower = String(key).toLowerCase();
  if (lower.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".csv")) return "text/csv; charset=utf-8";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

// Arguments to `npx` for one upload. Wrangler is pinned in package.json;
// --no-install stops npx from fetching some other version. --remote matters:
// without it Wrangler writes to its local simulator, not to R2.
export function uploadArgs(bucket, key, file) {
  return [
    "--no-install",
    "wrangler",
    "r2",
    "object",
    "put",
    `${bucket}/${key}`,
    "--file",
    file,
    "--content-type",
    contentTypeForKey(key),
    "--remote",
  ];
}

export async function uploadChanged(outDir, keys, bucket, { concurrency = 8, dryRun = false } = {}) {
  const manifestPath = path.join(outDir, ".corpus-manifest.json");
  let manifest = {};
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    manifest = {};
  }

  const toUpload = [];
  let skipped = 0;
  for (const key of keys) {
    const full = path.join(outDir, key);
    const hash = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    if (manifest[key] === hash) {
      skipped++;
    } else {
      toUpload.push({ key, full, hash });
    }
  }

  if (dryRun) {
    for (const item of toUpload) console.log(`npx ${uploadArgs(bucket, item.key, item.full).join(" ")}`);
    return { uploaded: 0, skipped, failed: 0 };
  }

  let uploaded = 0;
  let failed = 0;
  await runPool(toUpload, concurrency, async (item) => {
    try {
      await execFileAsync("npx", uploadArgs(bucket, item.key, item.full), { cwd: ROOT });
      manifest[item.key] = item.hash;
      uploaded += 1;
      if (uploaded % 25 === 0 || uploaded === toUpload.length) {
        console.log(`corpus-sync: uploaded ${uploaded}/${toUpload.length}`);
      }
    } catch (err) {
      failed += 1;
      console.warn(`corpus-sync: upload failed for ${item.key}: ${err?.message ?? err}`);
    }
  });

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { uploaded, skipped, failed };
}

function parseArgs(argv) {
  const args = {
    out: ".corpus-stage",
    publicDir: "public",
    maxPages: 5,
    since: "2009-01-01",
    concurrency: 8,
    mode: "sitemap",
    upload: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--source") args.source = argv[++i];
    else if (a === "--handle") args.handle = argv[++i];
    else if (a === "--archive") args.archive = argv[++i];
    else if (a === "--dir") args.dir = argv[++i];
    else if (a === "--public") args.publicDir = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--bucket") args.bucket = argv[++i];
    else if (a === "--since") args.since = argv[++i];
    else if (a === "--mode") args.mode = argv[++i];
    else if (a === "--concurrency") args.concurrency = Math.max(1, Math.min(16, Number(argv[++i]) || 8));
    else if (a === "--max-pages") args.maxPages = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--upload") args.upload = true;
    else if (a === "--dry-run") args.dryRun = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args.out);
  const rootDir = ROOT;
  let keys = [];

  if (args.source === "aifocus-sections") {
    keys = syncAifocusSections(outDir, {
      rootDir,
      publicDir: path.resolve(args.publicDir),
    });
  } else if (args.source === "paul-kinlan-me") {
    keys = await syncPaulKinlanMe(outDir, {
      since: args.since,
      concurrency: args.concurrency,
      mode: args.mode,
    });
  } else if (args.source === "bluesky") {
    if (!args.handle) throw new Error("--handle is required for --source bluesky");
    keys = await syncBluesky(outDir, args.handle, args.maxPages);
  } else if (args.source === "x") {
    if (!args.archive) throw new Error("--archive <path-to-tweets.js> is required for --source x");
    const raw = fs.readFileSync(path.resolve(args.archive), "utf8");
    const files = parseXArchiveJs(raw, args.handle || "");
    for (const [key, content] of files.entries()) {
      keys.push(writeStagedFile(outDir, key, content));
    }
  } else if (args.source === "docs") {
    if (!args.dir) throw new Error("--dir <path> is required for --source docs");
    keys = stageLocalDocs(path.resolve(args.dir), outDir);
  } else {
    console.error(
      "Usage: node tools/corpus-sync.mjs --source <aifocus-sections|paul-kinlan-me|bluesky|x|docs> [--public public] [--since 2009-01-01] [--concurrency 8] [--handle H] [--archive F] [--dir D] [--out .corpus-stage] [--upload --bucket aifocus-corpus [--dry-run]]",
    );
    process.exit(1);
  }

  console.log(`corpus-sync: staged ${keys.length} file(s) under ${outDir}`);
  if (args.upload) {
    if (!args.bucket) throw new Error("--bucket <name> is required with --upload");
    const { uploaded, skipped, failed } = await uploadChanged(
      outDir,
      keys,
      args.bucket,
      { concurrency: args.concurrency, dryRun: args.dryRun },
    );
    if (args.dryRun) return;
    console.log(
      `corpus-sync: uploaded ${uploaded}, skipped ${skipped} unchanged, failed ${failed} in ${args.bucket}`,
    );
    if (failed > 0) process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error("corpus-sync failed:", err?.message ?? err);
    process.exit(1);
  });
}
