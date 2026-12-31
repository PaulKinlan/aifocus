#!/usr/bin/env node
// tools/fabric-build.mjs - generate content-addressed source snapshot and
// manifest for the Fabric protocol endpoints (/_fabric, /stats/_fabric,
// /browser-changes/_fabric).
//
// Outputs (both inside public/, never committed to git):
//   public/_fabric-manifest.json
//   public/_fabric-src/<sha256>.txt
//
// All blobs use the .txt extension so public/_fabric-src/ contains zero .html
// files (tools/link-check.mjs and tools/csp-hashes.mjs scan public/**/*.html).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHeadersFile } from "../src/static-headers.js";

const TEXT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".ts",
  ".tsx",
  ".html",
  ".css",
  ".md",
  ".json",
  ".toml",
  ".sql",
  ".py",
  ".sh",
  ".tsv",
  ".csv",
  ".txt",
  ".xml",
  ".svg",
  ".yml",
  ".yaml",
]);

const TEXT_BASENAMES = new Set(["_headers", "Makefile", "LICENSE"]);

const EXCLUDED_PREFIXES = [
  "node_modules/",
  "public/",
  "resources/",
  ".git/",
  ".wrangler/",
  ".npmrc",
  "static/images/",
  "assets/images/",
  "src/headers-rules.generated.js",
  ".dev.vars",
  ".env",
];

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_GROUNDING_DOC_CHARS = 16_384;
const MAX_GROUNDING_DOCS_TOTAL_CHARS = 48_000;
const MAX_GROUNDING_ESSAYS = 100;
const MAX_GROUNDING_LABS = 100;
const MAX_GROUNDING_STATS = 60;
const MAX_GROUNDING_BROWSER_CHANGES = 60;

const SCOPES = {
  "/": {
    label: "aifoc.us (whole site)",
    description:
      "Essays, templates, Cloudflare Pages Functions, datasets, stats, browser changes, and standalone tools.",
    matchPrefixes: [""],
  },
  "/stats": {
    label: "AI Focus /stats/",
    description:
      "Empirical observatory tracking AI's impact on the web: collectors, CSVs, compiled datasets, and interactive charts.",
    matchPrefixes: [
      "layouts/stats/",
      "assets/js/stats-",
      "tools/stats/",
      "data/stats",
      "data/statsreports/",
      "static/data/",
      "content/stats/",
    ],
  },
  "/browser-changes": {
    label: "AI Focus /browser-changes/",
    description:
      "Weekly Chromium, Gecko, and WebKit changes analyzed for AI and web agents.",
    matchPrefixes: [
      "layouts/browser-changes/",
      "layouts/_partials/browser-change",
      "assets/js/browser-changes.js",
      "tools/browser-changes/",
      "data/browserchanges/",
      "content/browser-changes/",
    ],
  },
};

const DATASET_DEFS = [
  {
    name: "stats",
    path: "data/stats.json",
    contentType: "application/json; charset=utf-8",
    scope: "/stats",
    description: "Compiled /stats/ metrics document.",
  },
  {
    name: "stats_web",
    path: "data/stats_web.json",
    contentType: "application/json; charset=utf-8",
    scope: "/stats",
    description: "Web telemetry dataset (Cloudflare Radar, Arena, HTTP Archive).",
  },
  {
    name: "browser_changes_topics",
    path: "data/browserchanges/topics.json",
    contentType: "application/json; charset=utf-8",
    scope: "/browser-changes",
    description: "Browser-changes topic index.",
  },
  {
    name: "browser_changes_ledger",
    path: "data/browserchanges/ledger.json",
    contentType: "application/json; charset=utf-8",
    scope: "/browser-changes",
    description: "Browser-changes weekly ledger.",
  },
  {
    name: "model_gap",
    path: "static/model-gap.json",
    contentType: "application/json; charset=utf-8",
    scope: "/",
    description: "Model gap benchmark dataset.",
  },
  {
    name: "model_drops",
    path: "static/model-drops.tsv",
    contentType: "text/tab-separated-values; charset=utf-8",
    scope: "/",
    description: "Model release drops timeline TSV.",
  },
  {
    name: "articles",
    assetPath: "/index.json",
    contentType: "application/json; charset=utf-8",
    scope: "/",
    description: "Published essay index (titles, URLs, dates, summaries).",
  },
];

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function isExcludedPath(relPath) {
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.includes("..")) return true;
  for (const prefix of EXCLUDED_PREFIXES) {
    if (normalized.startsWith(prefix)) return true;
  }
  const base = path.posix.basename(normalized);
  const lower = base.toLowerCase();
  if (
    base === ".env" ||
    base.startsWith(".env.") ||
    base === ".dev.vars" ||
    base === ".npmrc" ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx") ||
    lower.includes(".secret")
  ) {
    return true;
  }
  return false;
}

function isAllowedTextPath(relPath) {
  const base = path.posix.basename(relPath);
  if (TEXT_BASENAMES.has(base)) return true;
  const ext = path.posix.extname(base).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function walkFiles(dir, rootDir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, "/");
    if (isExcludedPath(rel + (entry.isDirectory() ? "/" : ""))) continue;
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function discoverFiles(rootDir) {
  try {
    const raw = execFileSync("git", ["ls-files", "-z"], {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
    return raw
      .toString("utf8")
      .split("\0")
      .filter(Boolean)
      .map((p) => p.replace(/\\/g, "/"))
      .sort();
  } catch {
    return walkFiles(rootDir, rootDir).sort();
  }
}

function tryGit(rootDir, args) {
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString("utf8")
      .trim();
  } catch {
    return null;
  }
}

function extractHtmlTitle(text, fallbackName) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  if (!match) return fallbackName;
  const cleaned = match[1]
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallbackName;
}

function cleanSummary(text, maxChars) {
  return String(text ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

function readJsonArray(filePath, key) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const data = JSON.parse(raw);
    return Array.isArray(data?.[key]) ? data[key] : [];
  } catch {
    return [];
  }
}

function parseSimpleFrontmatter(raw) {
  const text = String(raw ?? "");
  if (!text.startsWith("---")) return {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return {};
  const allowed = new Set([
    "title",
    "description",
    "date",
    "run_date",
    "week",
    "window_start",
    "window_end",
    "slug",
    "draft",
    "unlisted",
  ]);
  const out = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.trimStart().startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (!allowed.has(key)) continue;
    let val = line.slice(colon + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function readSectionEntries(rootDir, sectionDir, basePath, { maxItems = 60, kind }) {
  const dir = path.join(rootDir, sectionDir);
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (name.startsWith(".") || name === "_index.md" || !name.endsWith(".md")) continue;
    const stem = name.slice(0, -3);
    let raw;
    try {
      raw = fs.readFileSync(path.join(dir, name), "utf8");
    } catch {
      continue;
    }
    const fm = parseSimpleFrontmatter(raw);
    if (String(fm.draft || "").toLowerCase() === "true") continue;
    const url = `https://aifoc.us${basePath}${stem}/`;
    const title = cleanSummary(fm.title || stem, 160);
    const summary = cleanSummary(fm.description, 220);
    if (kind === "browser-changes") {
      items.push({
        title,
        url,
        week: fm.week || stem,
        date: String(fm.date || fm.window_end || "").slice(0, 10),
        summary,
      });
    } else {
      items.push({
        title,
        url,
        date: String(fm.run_date || fm.date || stem).slice(0, 10),
        summary,
      });
    }
  }
  if (kind === "browser-changes") {
    items.sort((a, b) => String(b.week).localeCompare(String(a.week)) || a.url.localeCompare(b.url));
  } else {
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.url.localeCompare(b.url));
  }
  return items.slice(0, maxItems);
}

function readGroundingDocs(rootDir) {
  const dir = path.join(rootDir, "docs", "fabric-grounding");
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(".") && /\.(?:md|txt)$/i.test(name))
    .sort((a, b) => a.localeCompare(b));

  const docs = [];
  let totalChars = 0;
  for (const name of names) {
    const relPath = `docs/fabric-grounding/${name}`;
    if (isExcludedPath(relPath)) continue;
    const fullPath = path.join(dir, name);
    let stat;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
    const buf = fs.readFileSync(fullPath);
    if (buf.includes(0)) continue;
    let content = buf.toString("utf8").replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!content) continue;
    if (content.length > MAX_GROUNDING_DOC_CHARS) {
      content = `${content.slice(0, MAX_GROUNDING_DOC_CHARS)}\n...(truncated)`;
    }
    if (totalChars + content.length > MAX_GROUNDING_DOCS_TOTAL_CHARS) {
      const remaining = MAX_GROUNDING_DOCS_TOTAL_CHARS - totalChars;
      if (remaining <= 0) break;
      content = `${content.slice(0, remaining)}\n...(truncated)`;
    }
    docs.push({ name, path: relPath, content });
    totalChars += content.length;
    if (totalChars >= MAX_GROUNDING_DOCS_TOTAL_CHARS) break;
  }
  return docs;
}

export function buildFabricGrounding(rootDir, publicDir, manifest) {
  const articlesRaw = readJsonArray(path.join(publicDir, "index.json"), "articles");
  const essays = articlesRaw
    .slice(0, MAX_GROUNDING_ESSAYS)
    .map((a) => ({
      title: cleanSummary(a?.title, 160),
      url: typeof a?.url === "string" ? a.url : "",
      date: typeof a?.date === "string" ? a.date : "",
      summary: cleanSummary(a?.summary || a?.description, 240),
    }))
    .filter((a) => a.title && a.url);

  const labsRaw = readJsonArray(path.join(publicDir, "labs", "index.json"), "labs");
  const labs = labsRaw
    .slice(0, MAX_GROUNDING_LABS)
    .map((l) => ({
      title: cleanSummary(l?.title, 160),
      url: typeof l?.url === "string" ? l.url : "",
      track: typeof l?.track === "string" ? l.track : "",
      summary: cleanSummary(l?.summary || l?.description, 200),
    }))
    .filter((l) => l.title && l.url);

  const statsReports = readSectionEntries(rootDir, "content/stats", "/stats/", {
    maxItems: MAX_GROUNDING_STATS,
    kind: "stats",
  });
  const browserChanges = readSectionEntries(
    rootDir,
    "content/browser-changes",
    "/browser-changes/",
    { maxItems: MAX_GROUNDING_BROWSER_CHANGES, kind: "browser-changes" },
  );

  const datasets = {};
  for (const [name, info] of Object.entries(manifest?.datasets || {})) {
    datasets[name] = {
      scope: info?.scope || "/",
      description: info?.description || "",
    };
  }

  const docs = readGroundingDocs(rootDir);
  const grounding = {
    version: manifest?.version || "unknown",
    builtAt: manifest?.builtAt || new Date().toISOString(),
    scopes: manifest?.scopes || SCOPES,
    datasets,
    tools: (manifest?.tools || []).map((t) => ({ name: t.name, url: t.url })),
    essays,
    labs,
    statsReports,
    browserChanges,
    docs,
  };

  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(
    path.join(publicDir, "_fabric-grounding.json"),
    JSON.stringify(grounding),
  );
  return grounding;
}

const DRAFT_SOURCE_LINE_RE = /^Source: (content\/posts\/[a-zA-Z0-9._-]+\.md) \(/gm;

function toDraftSlug(text, fallback = "draft") {
  const s = String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return s || fallback;
}

export function buildFabricDrafts(rootDir, publicDir) {
  const postsDir = path.join(rootDir, "content", "posts");
  const draftSources = new Set();
  const fallbackSlugs = new Set();

  let postEntries = [];
  try {
    postEntries = fs.readdirSync(postsDir, { withFileTypes: true });
  } catch {
    postEntries = [];
  }

  for (const entry of postEntries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (name.startsWith(".") || name === "_index.md" || !name.endsWith(".md")) continue;
    let raw;
    try {
      raw = fs.readFileSync(path.join(postsDir, name), "utf8");
    } catch {
      continue;
    }
    const fm = parseSimpleFrontmatter(raw);
    const isDraft = String(fm.draft || "").toLowerCase() === "true";
    const isUnlisted = String(fm.unlisted || "").toLowerCase() === "true";
    if (!isDraft && !isUnlisted) continue;

    draftSources.add(`content/posts/${name}`);
    const stem = name.slice(0, -3);
    const slug = (fm.slug || toDraftSlug(fm.title || stem, stem)).toLowerCase();
    fallbackSlugs.add(slug);
  }

  const builtPaths = new Set();
  const claimedSources = new Set();
  let pubEntries = [];
  try {
    pubEntries = fs.readdirSync(publicDir, { withFileTypes: true });
  } catch {
    pubEntries = [];
  }

  for (const entry of pubEntries) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    if (slug.startsWith(".") || slug.startsWith("_")) continue;
    const mdPath = path.join(publicDir, slug, "index.md");
    if (!fs.existsSync(mdPath)) continue;
    let mdText = "";
    try {
      mdText = fs.readFileSync(mdPath, "utf8");
    } catch {
      continue;
    }
    const sourceMatch = [...mdText.matchAll(DRAFT_SOURCE_LINE_RE)].at(-1)?.[1];
    if (sourceMatch) {
      if (draftSources.has(sourceMatch)) {
        builtPaths.add(`/${slug}/`);
        claimedSources.add(sourceMatch);
      }
    } else if (fallbackSlugs.has(slug.toLowerCase())) {
      builtPaths.add(`/${slug}/`);
    }
  }

  const sorted = [...builtPaths].sort((a, b) => a.localeCompare(b));
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, "_fabric-drafts.json"), JSON.stringify(sorted));
  return sorted;
}

export function buildStaticHeaderRules(rootDir) {
  const headersPath = path.join(rootDir, "static", "_headers");
  let rules = [];
  try {
    const raw = fs.readFileSync(headersPath, "utf8");
    rules = parseHeadersFile(raw);
  } catch {
    rules = [];
  }
  const outDir = path.join(rootDir, "src");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "headers-rules.generated.js");
  const code = [
    "// Generated by tools/fabric-build.mjs from static/_headers. Do not edit.",
    `export const STATIC_HEADER_RULES = ${JSON.stringify(rules, null, 2)};`,
    "",
  ].join("\n");
  fs.writeFileSync(outPath, code);
  return rules;
}

export function buildFabricManifest(rootDir, publicDir) {
  const srcDir = path.join(publicDir, "_fabric-src");
  fs.rmSync(srcDir, { recursive: true, force: true });
  fs.mkdirSync(srcDir, { recursive: true });

  const candidates = discoverFiles(rootDir);
  const files = {};
  const sizes = {};
  const writtenHashes = new Set();
  const tools = [];

  for (const relPath of candidates) {
    if (isExcludedPath(relPath) || !isAllowedTextPath(relPath)) continue;
    const fullPath = path.join(rootDir, relPath);
    let stat;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;

    const buf = fs.readFileSync(fullPath);
    if (buf.includes(0)) continue;

    const hash = sha256Hex(buf);
    files[relPath] = hash;
    sizes[relPath] = buf.byteLength;

    if (!writtenHashes.has(hash)) {
      fs.writeFileSync(path.join(srcDir, `${hash}.txt`), buf);
      writtenHashes.add(hash);
    }

    if (relPath.startsWith("static/") && relPath.endsWith(".html")) {
      const url = `/${relPath.slice("static/".length)}`;
      const fallback = path.posix.basename(relPath, ".html");
      const name = extractHtmlTitle(buf.toString("utf8"), fallback);
      tools.push({ name, path: relPath, url, size: buf.byteLength });
    }
  }

  tools.sort((a, b) => a.path.localeCompare(b.path));

  const sortedEntries = Object.keys(files)
    .sort()
    .map((p) => `${p}:${files[p]}`)
    .join("\n");
  const fallbackVersion = createHash("sha256")
    .update(sortedEntries)
    .digest("hex")
    .slice(0, 12);

  const commit = tryGit(rootDir, ["rev-parse", "HEAD"]);
  const shortCommit = tryGit(rootDir, ["rev-parse", "--short", "HEAD"]);
  const builtAt =
    tryGit(rootDir, ["log", "-1", "--format=%cI"]) || new Date().toISOString();

  const datasets = {};
  for (const def of DATASET_DEFS) {
    if (def.assetPath) {
      datasets[def.name] = {
        assetPath: def.assetPath,
        contentType: def.contentType,
        scope: def.scope,
        description: def.description,
      };
    } else if (def.path && Object.hasOwn(files, def.path)) {
      datasets[def.name] = {
        path: def.path,
        hash: files[def.path],
        size: sizes[def.path],
        contentType: def.contentType,
        scope: def.scope,
        description: def.description,
      };
    }
  }

  const manifest = {
    version: shortCommit || fallbackVersion,
    commit: commit || null,
    builtAt,
    fileCount: Object.keys(files).length,
    uniqueBlobs: writtenHashes.size,
    scopes: SCOPES,
    tools,
    datasets,
    files,
    sizes,
  };

  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(
    path.join(publicDir, "_fabric-manifest.json"),
    JSON.stringify(manifest),
  );
  const grounding = buildFabricGrounding(rootDir, publicDir, manifest);
  const drafts = buildFabricDrafts(rootDir, publicDir);
  const headerRules = buildStaticHeaderRules(rootDir);
  manifest._groundingStats = {
    docs: grounding.docs.length,
    essays: grounding.essays.length,
    labs: grounding.labs.length,
    statsReports: grounding.statsReports.length,
    browserChanges: grounding.browserChanges.length,
    drafts: drafts.length,
    headerRules: headerRules.length,
  };

  return manifest;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const publicDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(rootDir, "public");
  const manifest = buildFabricManifest(rootDir, publicDir);
  const g = manifest._groundingStats || {
    docs: 0,
    essays: 0,
    labs: 0,
    statsReports: 0,
    browserChanges: 0,
    drafts: 0,
  };
  console.log(
    `fabric-build: wrote ${manifest.fileCount} files (${manifest.uniqueBlobs} unique blobs, ${manifest.tools.length} tools, ${g.docs} grounding docs, ${g.essays} essays, ${g.labs} labs, ${g.statsReports} stats reports, ${g.browserChanges} browser-changes, ${g.drafts} drafts, version ${manifest.version})`,
  );
}
