#!/usr/bin/env node
// tools/corpus-sync.mjs - stage external public sources (paul.kinlan.me,
// Bluesky, X archives, and general docs) into clean Markdown/text files for
// Cloudflare R2 + AI Search (e.g. aifocus-corpus).
//
// Zero external npm dependencies. Re-exports pure helpers from
// functions/_lib/fabric/corpus-parsers.js for unit testing.
//
// Examples:
//   node tools/corpus-sync.mjs --source paul-kinlan-me
//   node tools/corpus-sync.mjs --source bluesky --handle paul.kinlan.me --max-pages 5
//   node tools/corpus-sync.mjs --source x --archive ./tweets.js --handle PaulKinlan
//   node tools/corpus-sync.mjs --source docs --dir ./my-reference-docs
//   node tools/corpus-sync.mjs --source paul-kinlan-me --upload --bucket aifocus-corpus

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatArticleMarkdown,
  formatBlueskyPosts,
  parseRssFeed,
  parseXArchiveJs,
  stripHtmlToText,
  toSlug,
} from "../functions/_lib/fabric/corpus-parsers.js";

export { formatBlueskyPosts, parseRssFeed, parseXArchiveJs };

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

function writeStagedFile(outDir, key, content) {
  const dest = path.join(outDir, key);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, "utf8");
  return key;
}

async function syncPaulKinlanMe(outDir) {
  const keys = [];
  let items = [];
  try {
    const res = await fetch("https://paul.kinlan.me/index.json");
    if (res.ok) {
      const data = await res.json();
      const arr = Array.isArray(data) ? data : data?.articles || data?.items || [];
      items = arr.map((a) => ({
        title: String(a?.title ?? "").trim(),
        url: String(a?.url ?? a?.permalink ?? "").trim(),
        date: String(a?.date ?? "").trim(),
        body: stripHtmlToText(a?.content || a?.summary || a?.description || ""),
      }));
    }
  } catch {
    // Fall back to RSS below.
  }

  if (items.length === 0) {
    const res = await fetch("https://paul.kinlan.me/index.xml");
    if (!res.ok) throw new Error(`paul.kinlan.me RSS returned HTTP ${res.status}`);
    items = parseRssFeed(await res.text());
  }

  for (const item of items) {
    if (!item.title && !item.body) continue;
    let slug = toSlug(item.title);
    if (item.url) {
      try {
        const u = new URL(item.url);
        const seg = u.pathname.split("/").filter(Boolean).pop();
        if (seg) slug = toSlug(seg, slug);
      } catch {
        // use title slug
      }
    }
    keys.push(writeStagedFile(outDir, `paul-kinlan-me/${slug}.md`, formatArticleMarkdown(item)));
  }
  return keys;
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

function uploadChanged(outDir, keys, bucket) {
  const manifestPath = path.join(outDir, ".corpus-manifest.json");
  let manifest = {};
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    manifest = {};
  }

  let uploaded = 0;
  let skipped = 0;
  for (const key of keys) {
    const full = path.join(outDir, key);
    const hash = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    if (manifest[key] === hash) {
      skipped++;
      continue;
    }
    execFileSync(
      "npx",
      ["wrangler", "r2", "object", "put", `${bucket}/${key}`, "--file", full, "--remote"],
      { stdio: "inherit" },
    );
    manifest[key] = hash;
    uploaded++;
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { uploaded, skipped };
}

function parseArgs(argv) {
  const args = { out: ".corpus-stage", maxPages: 5, upload: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--source") args.source = argv[++i];
    else if (a === "--handle") args.handle = argv[++i];
    else if (a === "--archive") args.archive = argv[++i];
    else if (a === "--dir") args.dir = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--bucket") args.bucket = argv[++i];
    else if (a === "--max-pages") args.maxPages = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--upload") args.upload = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args.out);
  let keys = [];

  if (args.source === "paul-kinlan-me") {
    keys = await syncPaulKinlanMe(outDir);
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
      "Usage: node tools/corpus-sync.mjs --source <paul-kinlan-me|bluesky|x|docs> [--handle H] [--archive F] [--dir D] [--out .corpus-stage] [--upload --bucket aifocus-corpus]",
    );
    process.exit(1);
  }

  console.log(`corpus-sync: staged ${keys.length} file(s) under ${outDir}`);
  if (args.upload) {
    if (!args.bucket) throw new Error("--bucket <name> is required with --upload");
    const { uploaded, skipped } = uploadChanged(outDir, keys, args.bucket);
    console.log(`corpus-sync: uploaded ${uploaded}, skipped ${skipped} unchanged in ${args.bucket}`);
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
