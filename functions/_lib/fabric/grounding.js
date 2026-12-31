// Cache-friendly static grounding + read-only Worker tools for Fabric inbox.
//
// Design:
//   - buildStaticSystemPrompt() produces a 100% deterministic, byte-identical
//     system prefix for a given build so DeepSeek KV prefix caching hits across
//     every turn, thread, and visitor.
//   - INBOX_TOOLS defines fixed read-only tools over strictly public artifacts
//     (env.ASSETS, aifocus-search, and optional external corpus AI Search).
//   - buildGroundingContext() remains available as a dynamic fallback context
//     builder for non-tool-calling fallback models (attached to the final user
//     message rather than mutating the static system prefix).
// Never reads other threads, private D1 tables, or arbitrary external URLs.

import { searchChunks } from "../ai-search.js";
import { isDraftPath } from "../drafts.js";

const MAX_CONTEXT_CHARS = 24_000;
const MAX_STATIC_DOCS_CHARS = 16_000;
const MAX_DOCS_CHARS = 10_000;
const MAX_CATALOG_ITEMS = 15;
const MAX_PAGES = 2;
const MAX_CHARS_PER_PAGE = 6_000;
const MAX_TOOL_PAGE_CHARS = 12_000;
const MAX_SOURCE_FILES = 2;
const MAX_CHARS_PER_SOURCE_FILE = 4_000;
const MAX_TOOL_SOURCE_CHARS = 8_000;
const MAX_TOOL_DATASET_CHARS = 6_000;
const MAX_CHUNK_CHARS = 1_000;
const MAX_CHUNKS = 6;
const MAX_SEARCH_QUERY_CHARS = 400;

export const DEFAULT_CORPUS_INSTANCE = "aifocus-corpus";

const CORPUS_SOURCES = [
  "paul-kinlan-me",
  "bluesky",
  "x",
  "docs",
  "aifocus-labs",
  "aifocus-stats",
  "aifocus-browser-changes",
];

const REPLY_TO_LINE_RE = /^[ \t]*Reply-To:[ \t]*\S+[ \t]*(?:\r?\n|$)/gim;

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "your", "have", "about",
  "what", "when", "where", "which", "would", "could", "should", "into", "does",
  "how", "are", "was", "were", "can", "not", "but", "you", "they", "them",
  "their", "there", "then", "also", "just", "like", "more", "some", "very",
  "here", "over", "only", "been", "being", "will", "than", "such", "aifoc",
  "https", "http", "www", "com", "org",
]);

const DISALLOWED_SITE_PREFIXES = [
  "/_fabric",
  "/api/",
  "/admin/",
  "/account/",
  "/images/",
  "/assets/",
  "/css/",
  "/js/",
  "/fonts/",
  "/ap/",
];

const STATIC_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg|css|m?js|json|xml|txt|ico|pdf|zip|woff2?|ttf)$/i;

// Fixed tool schemas (always passed in the exact same order for KV prefix caching).
export const INBOX_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_site",
      description:
        "Semantic search over published aifoc.us essays and labs (aifocus-search). Use this to find relevant passages across the site.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Focused search query." },
          limit: {
            type: "integer",
            description: "Maximum passages to return (1-8, default 5).",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_corpus",
      description:
        "Semantic search over Paul Kinlan's broader public corpus (paul.kinlan.me, Bluesky posts, X archive, general reference docs, and aifoc.us /labs, /stats, /browser-changes) when configured.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Focused search query." },
          source: {
            type: "string",
            enum: CORPUS_SOURCES,
            description: "Optional filter to one corpus source folder.",
          },
          limit: {
            type: "integer",
            description: "Maximum passages to return (1-8, default 5).",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_page",
      description:
        "Read the Markdown content (<path>index.md) of any public aifoc.us essay, lab, /stats/ report, or /browser-changes/ weekly digest from static assets. Use paths from the static catalog or search results.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "Root-relative path or aifoc.us URL (for example '/in-browser-ai-router/', '/stats/2026-12-23/', '/browser-changes/2026-w51/', or '/labs/agent-bridges-and-discovery/acp-context-firewall-lab/').",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_source_file",
      description:
        "Read an allowlisted public repository file from the Fabric content-addressed source snapshot.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "Exact repository-relative path (for example 'functions/_lib/fabric/inbox.js' or 'tools/fabric-build.mjs').",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_dataset",
      description:
        "Read a bounded preview of a public dataset listed in /_fabric/data/live.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Dataset key from the static snapshot (for example 'stats', 'model_gap', 'model_drops', 'articles').",
          },
        },
        required: ["name"],
      },
    },
  },
];

export function stripReplyToLines(text) {
  return String(text ?? "")
    .replace(REPLY_TO_LINE_RE, "")
    .replace(/^\s+|\s+$/g, "");
}

function scrubSensitiveText(text) {
  return String(text ?? "")
    .replace(/(https?:\/\/[^\s?#)]*)\?[^\s)#]*/gi, "$1")
    .replace(/(\/[^\s?#)]*)\?[^\s)#]*/g, "$1")
    .replace(/\?[A-Za-z0-9_.-]+=[^\s)#]*/g, "")
    .replace(/Bearer\s+\S+/gi, "")
    .replace(/\b(?:aif|fsk)_agent_[A-Za-z0-9_-]+/g, "")
    .replace(/\bAIF-[A-Za-z0-9_-]+/g, "")
    .replace(/\bFSK-[A-Za-z0-9_-]+/g, "")
    .replace(/[^\s<>()"':,;@]{1,64}@[^\s<>()"':,;@]{1,200}\.\w+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeSearchQuery(message, history = []) {
  const cleanCurrent = scrubSensitiveText(stripReplyToLines(message)).slice(
    0,
    MAX_SEARCH_QUERY_CHARS,
  );
  if (cleanCurrent.length >= 40) return cleanCurrent;

  const lastVisitor = [...(Array.isArray(history) ? history : [])]
    .reverse()
    .find((m) => m && m.role === "visitor" && typeof m.body === "string");
  if (!lastVisitor) return cleanCurrent;

  const hint = scrubSensitiveText(stripReplyToLines(lastVisitor.body)).slice(0, 160);
  if (!hint) return cleanCurrent;
  return `${hint} ${cleanCurrent}`.trim().slice(0, MAX_SEARCH_QUERY_CHARS);
}

function extractKeywords(text) {
  const matches = String(text ?? "")
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9._/-]{2,}/g);
  if (!matches) return [];
  const out = new Set();
  for (const raw of matches) {
    const cleaned = raw.replace(/^[./_-]+|[./_-]+$/g, "");
    if (cleaned.length < 3 || STOP_WORDS.has(cleaned)) continue;
    out.add(cleaned);
    for (const part of cleaned.split(/[/_.-]+/)) {
      if (part.length >= 3 && !STOP_WORDS.has(part)) out.add(part);
    }
  }
  return [...out];
}

export function normalizeCandidateSitePath(rawPath) {
  let p = String(rawPath ?? "").trim();
  if (/^https?:\/\//i.test(p)) {
    try {
      const u = new URL(p);
      const host = u.hostname.toLowerCase();
      if (host !== "aifoc.us" && host !== "www.aifoc.us") return null;
      p = u.pathname;
    } catch {
      return null;
    }
  }
  if (!p.startsWith("/")) return null;
  p = p.split(/[?#]/)[0];
  if (p.includes("..") || p.includes("//")) return null;
  if (p === "/" || p === "/index.md" || p === "/index.html") return null;
  if (p.endsWith("/index.md")) p = p.slice(0, -"index.md".length);
  else if (p.endsWith("index.md")) p = p.slice(0, -"index.md".length);
  if (STATIC_EXT_RE.test(p)) return null;
  const lower = p.toLowerCase();
  if (DISALLOWED_SITE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return null;
  }
  if (!/^[a-z0-9/_-]+$/i.test(p)) return null;
  if (!p.endsWith("/")) p = `${p}/`;
  return p;
}

export function extractSitePaths(text, origin = "https://aifoc.us") {
  const raw = stripReplyToLines(text);
  const allowedHosts = new Set(["aifoc.us", "www.aifoc.us"]);
  try {
    allowedHosts.add(new URL(origin).hostname.toLowerCase());
  } catch {
    // ignore malformed origin
  }

  const seen = new Set();
  const out = [];
  const add = (p) => {
    const norm = normalizeCandidateSitePath(p);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push(norm);
  };

  const urlRe = /https?:\/\/[^\s)>"'`\],;]+/gi;
  for (const match of raw.matchAll(urlRe)) {
    try {
      const u = new URL(match[0].replace(/[.,;:!?)]+$/, ""));
      if (!allowedHosts.has(u.hostname.toLowerCase())) continue;
      add(u.pathname);
    } catch {
      // ignore invalid URL
    }
    if (out.length >= MAX_PAGES) return out;
  }

  const relRe = /(?:^|[\s(`"'[])(\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)*\/?)/gi;
  for (const match of raw.matchAll(relRe)) {
    add(match[1]);
    if (out.length >= MAX_PAGES) return out;
  }

  return out;
}

export function extractRepoPaths(text, manifest) {
  const files = manifest?.files;
  if (!files || typeof files !== "object") return [];
  const raw = stripReplyToLines(text);
  const seen = new Set();
  const out = [];
  const tokenRe = /[a-zA-Z0-9._-]+\/[a-zA-Z0-9._/-]+/g;
  for (const match of raw.matchAll(tokenRe)) {
    let candidate = match[0].replace(/^[./]+/, "").replace(/[.,;:!?)'"`\]}]+$/, "");
    if (!candidate || seen.has(candidate)) continue;
    if (Object.hasOwn(files, candidate)) {
      seen.add(candidate);
      out.push(candidate);
      if (out.length >= MAX_SOURCE_FILES) break;
    }
  }
  return out;
}

export function selectRelevantGroundingDocs(docs, query, maxChars = MAX_DOCS_CHARS) {
  if (!Array.isArray(docs) || docs.length === 0) return [];
  const total = docs.reduce((sum, d) => sum + String(d?.content ?? "").length, 0);
  if (total <= maxChars) return docs;

  const keywords = extractKeywords(query);
  const scored = docs.map((doc, idx) => {
    const name = String(doc?.name ?? "").toLowerCase();
    const content = String(doc?.content ?? "").toLowerCase();
    let score = /^0[12]-/.test(name) ? 2 : 0;
    for (const kw of keywords) {
      if (name.includes(kw)) score += 4;
      if (content.includes(kw)) score += 1;
    }
    return { doc, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected = [];
  let used = 0;
  for (const { doc } of scored) {
    const len = String(doc?.content ?? "").length;
    if (selected.length > 0 && used + len > maxChars) continue;
    if (len > maxChars) {
      selected.push({ ...doc, content: `${doc.content.slice(0, maxChars)}\n...(truncated)` });
      used = maxChars;
      break;
    }
    selected.push(doc);
    used += len;
  }
  return selected;
}

export async function loadGroundingPack(env, origin, manifest) {
  const fallback = {
    version: manifest?.version || "unknown",
    scopes: manifest?.scopes || {},
    tools: Array.isArray(manifest?.tools) ? manifest.tools : [],
    datasets: manifest?.datasets || {},
    essays: [],
    labs: [],
    statsReports: [],
    browserChanges: [],
    docs: [],
  };

  const assets = env?.ASSETS;
  if (!assets || typeof assets.fetch !== "function") return fallback;

  try {
    const res = await assets.fetch(new Request(new URL("/_fabric-grounding.json", origin)));
    if (!res.ok) return fallback;
    const data = await res.json();
    if (!data || typeof data !== "object") return fallback;
    return {
      version: data.version || fallback.version,
      scopes: data.scopes && typeof data.scopes === "object" ? data.scopes : fallback.scopes,
      tools: Array.isArray(data.tools) ? data.tools : fallback.tools,
      datasets: data.datasets && typeof data.datasets === "object" ? data.datasets : fallback.datasets,
      essays: Array.isArray(data.essays) ? data.essays : [],
      labs: Array.isArray(data.labs) ? data.labs : [],
      statsReports: Array.isArray(data.statsReports) ? data.statsReports : [],
      browserChanges: Array.isArray(data.browserChanges) ? data.browserChanges : [],
      docs: Array.isArray(data.docs) ? data.docs : [],
    };
  } catch {
    return fallback;
  }
}

export async function loadReferencedMarkdown(
  env,
  origin,
  paths,
  { maxPages = MAX_PAGES, maxCharsPerPage = MAX_CHARS_PER_PAGE } = {},
) {
  const assets = env?.ASSETS;
  if (!assets || typeof assets.fetch !== "function" || !Array.isArray(paths) || paths.length === 0) {
    return [];
  }

  const targets = paths.slice(0, maxPages);
  const results = await Promise.all(
    targets.map(async (sitePath) => {
      if (await isDraftPath(env, origin, sitePath)) return null;
      try {
        const res = await assets.fetch(new Request(new URL(`${sitePath}index.md`, origin)));
        if (!res.ok) return null;
        const text = (await res.text()).trim();
        if (!text) return null;
        return {
          path: sitePath,
          url: `${origin}${sitePath}`,
          content:
            text.length > maxCharsPerPage
              ? `${text.slice(0, maxCharsPerPage)}\n...(truncated)`
              : text,
        };
      } catch {
        return null;
      }
    }),
  );
  return results.filter(Boolean);
}

export async function loadReferencedSourceFiles(
  env,
  origin,
  manifest,
  repoPaths,
  { maxFiles = MAX_SOURCE_FILES, maxCharsPerFile = MAX_CHARS_PER_SOURCE_FILE } = {},
) {
  const assets = env?.ASSETS;
  const files = manifest?.files;
  if (
    !assets ||
    typeof assets.fetch !== "function" ||
    !files ||
    typeof files !== "object" ||
    !Array.isArray(repoPaths) ||
    repoPaths.length === 0
  ) {
    return [];
  }

  const targets = repoPaths.slice(0, maxFiles);
  const results = await Promise.all(
    targets.map(async (repoPath) => {
      const hash = Object.hasOwn(files, repoPath) ? files[repoPath] : null;
      if (!hash) return null;
      try {
        const res = await assets.fetch(
          new Request(new URL(`/_fabric-src/${hash}.txt`, origin)),
        );
        if (!res.ok) return null;
        const text = (await res.text()).trim();
        if (!text) return null;
        return {
          path: repoPath,
          content:
            text.length > maxCharsPerFile
              ? `${text.slice(0, maxCharsPerFile)}\n...(truncated)`
              : text,
        };
      } catch {
        return null;
      }
    }),
  );
  return results.filter(Boolean);
}

// Deterministic, byte-identical static system prefix for DeepSeek KV prefix caching.
// NEVER include per-request, per-thread, or per-query content here.
export function buildStaticSystemPrompt({
  systemPrompt,
  pack,
  scope = "/",
  manifest,
  corpusConfigured = false,
}) {
  const safePack = pack || {};
  const datasetsObj = safePack.datasets || manifest?.datasets || {};
  const datasetNames = Object.keys(datasetsObj).sort((a, b) => a.localeCompare(b));
  const datasetLines = datasetNames.map((name) => {
    const desc = datasetsObj[name]?.description;
    return desc ? `- ${name}: ${desc}` : `- ${name}`;
  });

  const toolsSorted = [...(Array.isArray(safePack.tools) ? safePack.tools : manifest?.tools || [])]
    .filter((t) => t?.url)
    .sort((a, b) => String(a.url).localeCompare(String(b.url)));
  const toolLines = toolsSorted.map((t) => `- ${t.name || t.url}: ${t.url}`);

  const docsSorted = [...(Array.isArray(safePack.docs) ? safePack.docs : [])]
    .filter((d) => d?.content)
    .sort((a, b) => String(a.path || a.name).localeCompare(String(b.path || b.name)));
  const docBlocks = [];
  let usedDocs = 0;
  for (const d of docsSorted) {
    let content = String(d.content).trim();
    if (!content) continue;
    if (usedDocs >= MAX_STATIC_DOCS_CHARS) break;
    if (usedDocs + content.length > MAX_STATIC_DOCS_CHARS) {
      content = `${content.slice(0, MAX_STATIC_DOCS_CHARS - usedDocs)}\n...(truncated)`;
    }
    docBlocks.push(`### ${d.path || d.name}\n${content}`);
    usedDocs += content.length;
  }

  const essayLines = (Array.isArray(safePack.essays) ? safePack.essays : [])
    .filter((e) => e?.title && e?.url)
    .map((e) => `- ${e.date || "undated"} | ${e.title} | ${e.url}`);

  const labLines = (Array.isArray(safePack.labs) ? safePack.labs : [])
    .filter((l) => l?.title && l?.url)
    .map((l) => `- [${l.track || "lab"}] ${l.title} | ${l.url}`);

  const statsLines = (Array.isArray(safePack.statsReports) ? safePack.statsReports : [])
    .filter((s) => s?.title && s?.url)
    .map((s) => `- ${s.date || "undated"} | ${s.title} | ${s.url}`);

  const browserChangeLines = (Array.isArray(safePack.browserChanges) ? safePack.browserChanges : [])
    .filter((b) => b?.title && b?.url)
    .map((b) => `- ${b.week || b.date || "undated"} | ${b.title} | ${b.url}`);

  const sections = [
    "## Site Snapshot",
    `Site: aifoc.us (scope: ${scope})`,
    `Version: ${safePack.version || manifest?.version || "unknown"}`,
    `External corpus search (search_corpus): ${corpusConfigured ? "enabled (paul-kinlan-me, bluesky, x, docs, aifocus-labs, aifocus-stats, aifocus-browser-changes)" : "not configured yet"}`,
  ];

  if (datasetLines.length > 0) {
    sections.push(["## Public Datasets (/_fabric/data/live)", ...datasetLines].join("\n"));
  }
  if (toolLines.length > 0) {
    sections.push(["## Standalone Tools", ...toolLines].join("\n"));
  }
  if (docBlocks.length > 0) {
    sections.push(["## Site & Infrastructure Docs", ...docBlocks].join("\n\n"));
  }
  if (essayLines.length > 0) {
    sections.push(["## Essays Catalog", ...essayLines].join("\n"));
  }
  if (labLines.length > 0) {
    sections.push(["## Labs Catalog", ...labLines].join("\n"));
  }
  if (statsLines.length > 0) {
    sections.push(["## Stats Reports Catalog (/stats/)", ...statsLines].join("\n"));
  }
  if (browserChangeLines.length > 0) {
    sections.push(["## Browser Changes Weekly Catalog (/browser-changes/)", ...browserChangeLines].join("\n"));
  }

  return `${systemPrompt}\n\n<static_site_grounding>\n${sections.join("\n\n")}\n</static_site_grounding>`;
}

function inferCorpusSource(key) {
  const s = String(key ?? "");
  for (const prefix of CORPUS_SOURCES) {
    if (s.startsWith(`${prefix}/`) || s.includes(`/${prefix}/`)) return prefix;
  }
  return "corpus";
}

function clampLimit(val, fallback = 5) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(8, Math.floor(n)));
}

// Read-only tool dispatcher strictly scoped to public site/corpus artifacts.
export async function executeInboxTool(
  name,
  rawArgs,
  { env, origin = "https://aifoc.us", manifest, fetchImpl = fetch } = {},
) {
  let args = {};
  if (rawArgs && typeof rawArgs === "object") {
    args = rawArgs;
  } else if (typeof rawArgs === "string" && rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return { error: "Invalid JSON arguments" };
    }
  }

  if (name === "search_site") {
    const query = sanitizeSearchQuery(args?.query || "");
    if (query.length < 2) return { error: "Provide a non-empty search query." };
    const canSearch = Boolean(
      env?.AI_SEARCH || env?.AI?.autorag || env?.AI_SEARCH_PUBLIC_URL,
    );
    if (!canSearch) return { configured: false, results: [] };
    try {
      const limit = clampLimit(args?.limit, 5);
      const { chunks } = await searchChunks(env, query, limit, { fetchImpl });
      return {
        results: (chunks || []).slice(0, limit).map((c) => ({
          key: c.key || "",
          score: c.score ?? 0,
          text: String(c.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_CHUNK_CHARS),
        })),
      };
    } catch (err) {
      return { error: `search_site failed: ${err?.message ?? "unavailable"}` };
    }
  }

  if (name === "search_corpus") {
    const instanceName = String(env?.CORPUS_AI_SEARCH_INSTANCE || "").trim();
    const publicUrl = String(env?.CORPUS_AI_SEARCH_PUBLIC_URL || "").trim();
    const bucket = env?.CORPUS_BUCKET;
    if (!instanceName && !publicUrl && !bucket) {
      return {
        configured: false,
        results: [],
        note: "External corpus search is not configured yet.",
      };
    }
    const query = sanitizeSearchQuery(args?.query || "");
    if (query.length < 2) return { error: "Provide a non-empty search query." };
    const source =
      typeof args?.source === "string" && CORPUS_SOURCES.includes(args.source)
        ? args.source
        : undefined;
    const limit = clampLimit(args?.limit, 5);
    let results = [];
    let aiSearchErr = null;
    if (instanceName || publicUrl) {
      try {
        const { chunks } = await searchChunks(env, query, limit, {
          fetchImpl,
          instanceName: instanceName || DEFAULT_CORPUS_INSTANCE,
          publicUrl: publicUrl || undefined,
          filters: source ? { folder: `${source}/` } : undefined,
        });
        results = (chunks || []).slice(0, limit).map((c) => ({
          source: source || inferCorpusSource(c.key),
          key: c.key || "",
          score: c.score ?? 0,
          text: String(c.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_CHUNK_CHARS),
        }));
      } catch (err) {
        aiSearchErr = err;
      }
    }

    if (results.length > 0) {
      return {
        configured: true,
        source: source || "all",
        results,
      };
    }

    // Bounded R2 keyword fallback so newly uploaded docs are immediately
    // searchable before AI Search finishes indexing.
    if (bucket && typeof bucket.list === "function" && typeof bucket.get === "function") {
      try {
        const listed = await bucket.list({
          prefix: source ? `${source}/` : "",
          limit: 60,
        });
        const candidates = (listed?.objects || [])
          .filter((o) => o?.key && /\.(?:md|txt|json|csv)$/i.test(o.key))
          .sort((a, b) => new Date(b.uploaded || 0).getTime() - new Date(a.uploaded || 0).getTime())
          .slice(0, 15);
        const keywords = extractKeywords(query);
        const scored = [];
        for (const obj of candidates) {
          const item = await bucket.get(obj.key);
          if (!item) continue;
          const rawText = (await item.text()).slice(0, 32_768);
          const lower = rawText.toLowerCase();
          let score = 0;
          let firstHit = -1;
          for (const kw of keywords) {
            const idx = lower.indexOf(kw);
            if (idx !== -1) {
              score += 1;
              if (firstHit === -1 || idx < firstHit) firstHit = idx;
            }
          }
          if (score > 0 || keywords.length === 0) {
            const start = Math.max(0, firstHit - 160);
            const snippet = rawText
              .slice(start, start + MAX_CHUNK_CHARS)
              .replace(/\s+/g, " ")
              .trim();
            scored.push({
              source: source || inferCorpusSource(obj.key),
              key: obj.key,
              score,
              text: snippet,
            });
          }
        }
        scored.sort((a, b) => b.score - a.score);
        if (scored.length > 0) {
          return {
            configured: true,
            fallback: "r2_recent",
            source: source || "all",
            results: scored.slice(0, limit),
          };
        }
      } catch (err) {
        console.warn("fabric inbox corpus r2 fallback failed:", err?.message ?? err);
      }
    }

    if (aiSearchErr) {
      return { error: `search_corpus failed: ${aiSearchErr?.message ?? "unavailable"}` };
    }
    return {
      configured: true,
      source: source || "all",
      results: [],
    };
  }

  if (name === "read_page") {
    const normalized = normalizeCandidateSitePath(args?.path || args?.url);
    if (!normalized || (await isDraftPath(env, origin, normalized))) {
      return { error: "Invalid or disallowed site path. Pass a public essay or lab path." };
    }
    const assets = env?.ASSETS;
    if (!assets || typeof assets.fetch !== "function") {
      return { error: "Site assets binding is unavailable." };
    }
    try {
      const res = await assets.fetch(new Request(new URL(`${normalized}index.md`, origin)));
      if (!res.ok) return { error: `Page not found: ${normalized}` };
      const text = (await res.text()).trim();
      return {
        path: normalized,
        url: `${origin}${normalized}`,
        content:
          text.length > MAX_TOOL_PAGE_CHARS
            ? `${text.slice(0, MAX_TOOL_PAGE_CHARS)}\n...(truncated)`
            : text,
      };
    } catch {
      return { error: `Failed to read page: ${normalized}` };
    }
  }

  if (name === "read_source_file") {
    const repoPath = String(args?.path ?? "").trim().replace(/^\/+/, "");
    const files = manifest?.files;
    if (!files || typeof files !== "object" || !Object.hasOwn(files, repoPath)) {
      return { error: "Path is not in the public Fabric source allowlist." };
    }
    const assets = env?.ASSETS;
    if (!assets || typeof assets.fetch !== "function") {
      return { error: "Site assets binding is unavailable." };
    }
    try {
      const res = await assets.fetch(
        new Request(new URL(`/_fabric-src/${files[repoPath]}.txt`, origin)),
      );
      if (!res.ok) return { error: `Source blob not found for ${repoPath}` };
      const text = (await res.text()).trim();
      return {
        path: repoPath,
        content:
          text.length > MAX_TOOL_SOURCE_CHARS
            ? `${text.slice(0, MAX_TOOL_SOURCE_CHARS)}\n...(truncated)`
            : text,
      };
    } catch {
      return { error: `Failed to read source file: ${repoPath}` };
    }
  }

  if (name === "read_dataset") {
    const dsName = String(args?.name ?? "").trim();
    const datasets = manifest?.datasets;
    if (!datasets || typeof datasets !== "object" || !Object.hasOwn(datasets, dsName)) {
      return { error: "Dataset not found in /_fabric/data/live." };
    }
    const assets = env?.ASSETS;
    if (!assets || typeof assets.fetch !== "function") {
      return { error: "Site assets binding is unavailable." };
    }
    const info = datasets[dsName];
    const assetUrl = info?.assetPath
      ? new URL(info.assetPath, origin)
      : info?.hash
        ? new URL(`/_fabric-src/${info.hash}.txt`, origin)
        : null;
    if (!assetUrl) return { error: `Dataset ${dsName} has no readable asset.` };
    try {
      const res = await assets.fetch(new Request(assetUrl));
      if (!res.ok) return { error: `Failed to load dataset ${dsName}` };
      const text = (await res.text()).trim();
      return {
        name: dsName,
        contentType: info?.contentType || "text/plain",
        truncated: text.length > MAX_TOOL_DATASET_CHARS,
        preview:
          text.length > MAX_TOOL_DATASET_CHARS
            ? `${text.slice(0, MAX_TOOL_DATASET_CHARS)}\n...(truncated)`
            : text,
      };
    } catch {
      return { error: `Failed to read dataset ${dsName}` };
    }
  }

  return { error: `Unknown tool: ${String(name)}` };
}

function selectCatalogItems(
  essays,
  labs,
  query,
  maxItems = MAX_CATALOG_ITEMS,
  { statsReports = [], browserChanges = [] } = {},
) {
  const combined = [
    ...(Array.isArray(essays) ? essays : []).map((e) => ({
      kind: "essay",
      title: e.title || "",
      url: e.url || "",
      date: e.date || "",
      summary: e.summary || "",
    })),
    ...(Array.isArray(labs) ? labs : []).map((l) => ({
      kind: "lab",
      title: l.title || "",
      url: l.url || "",
      date: l.track || "",
      summary: l.summary || "",
    })),
    ...(Array.isArray(statsReports) ? statsReports : []).map((s) => ({
      kind: "stats",
      title: s.title || "",
      url: s.url || "",
      date: s.date || "",
      summary: s.summary || "",
    })),
    ...(Array.isArray(browserChanges) ? browserChanges : []).map((b) => ({
      kind: "browser-changes",
      title: b.title || "",
      url: b.url || "",
      date: b.week || b.date || "",
      summary: b.summary || "",
    })),
  ].filter((item) => item.title && item.url);

  if (combined.length === 0) return [];
  const keywords = extractKeywords(query);
  if (keywords.length === 0) return combined.slice(0, maxItems);

  const scored = combined.map((item, idx) => {
    const haystack = `${item.title} ${item.url} ${item.summary}`.toLowerCase();
    let score = 0;
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1;
    }
    return { item, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, maxItems).map((s) => s.item);
}

function normalizeChunkKeyToPath(key, origin) {
  const raw = String(key ?? "");
  if (!raw) return "";
  try {
    const u = new URL(raw, origin);
    const p = u.pathname;
    return p.endsWith("/") ? p : `${p}/`;
  } catch {
    return raw.toLowerCase();
  }
}

export async function buildGroundingContext({
  env,
  origin = "https://aifoc.us",
  scope = "/",
  manifest,
  history = [],
  message = "",
  fetchImpl = fetch,
}) {
  const cleanMsg = stripReplyToLines(message);
  const lastVisitorBody = [...(Array.isArray(history) ? history : [])]
    .reverse()
    .find((m) => m && m.role === "visitor" && typeof m.body === "string")?.body;
  const pathSearchText = lastVisitorBody ? `${cleanMsg}\n${lastVisitorBody}` : cleanMsg;

  const sitePaths = extractSitePaths(pathSearchText, origin);
  const repoPaths = extractRepoPaths(cleanMsg, manifest);
  const searchQuery = sanitizeSearchQuery(cleanMsg, history);

  const canSearch = Boolean(
    env?.AI_SEARCH || env?.AI?.autorag || env?.AI_SEARCH_PUBLIC_URL,
  );

  const [pack, pages, sourceFiles, searchResult] = await Promise.all([
    loadGroundingPack(env, origin, manifest),
    loadReferencedMarkdown(env, origin, sitePaths),
    loadReferencedSourceFiles(env, origin, manifest, repoPaths),
    canSearch && searchQuery.length >= 3
      ? searchChunks(env, searchQuery, MAX_CHUNKS, { fetchImpl }).catch((err) => {
          console.warn("fabric inbox searchChunks failed:", err?.message ?? err);
          return { chunks: [] };
        })
      : Promise.resolve({ chunks: [] }),
  ]);

  const sections = [];

  const datasetNames = Object.keys(pack.datasets || {});
  const datasetLines = datasetNames.map((name) => {
    const d = pack.datasets[name];
    return d?.description ? `${name} (${d.description})` : name;
  });
  const toolSummary = (pack.tools || [])
    .slice(0, 20)
    .map((t) => `${t.name} (${t.url})`)
    .join("; ");

  sections.push(
    [
      "## Site Snapshot",
      `Site: aifoc.us (scope: ${scope})`,
      `Version: ${pack.version || manifest?.version || "unknown"}`,
      `Datasets at /_fabric/data/live: ${datasetLines.join(", ") || "none"}`,
      `Standalone tools (${(pack.tools || []).length}): ${toolSummary || "none"}`,
    ].join("\n"),
  );

  const selectedDocs = selectRelevantGroundingDocs(pack.docs, searchQuery, MAX_DOCS_CHARS);
  if (selectedDocs.length > 0) {
    const docBlocks = selectedDocs.map(
      (d) => `### ${d.path || d.name}\n${String(d.content || "").trim()}`,
    );
    sections.push(`## Site & Infrastructure Notes\n${docBlocks.join("\n\n")}`);
  }

  const catalog = selectCatalogItems(pack.essays, pack.labs, searchQuery, MAX_CATALOG_ITEMS, {
    statsReports: pack.statsReports,
    browserChanges: pack.browserChanges,
  });
  if (catalog.length > 0) {
    const lines = catalog.map((item) => {
      const meta = item.date ? ` (${item.date})` : "";
      const summary = item.summary ? ` — ${item.summary}` : "";
      return `- [${item.kind}] ${item.title}${meta}: ${item.url}${summary}`;
    });
    sections.push(`## Matching & Recent Essays/Labs/Reports\n${lines.join("\n")}`);
  }

  const loadedPaths = new Set(pages.map((p) => p.path));
  if (pages.length > 0) {
    const pageBlocks = pages.map((p) => `### ${p.url}\n${p.content}`);
    sections.push(`## Referenced Page Content (Markdown)\n${pageBlocks.join("\n\n")}`);
  }

  if (sourceFiles.length > 0) {
    const srcBlocks = sourceFiles.map((f) => `### ${f.path}\n\`\`\`\n${f.content}\n\`\`\``);
    sections.push(`## Referenced Public Source Files\n${srcBlocks.join("\n\n")}`);
  }

  const rawChunks = Array.isArray(searchResult?.chunks) ? searchResult.chunks : [];
  const filteredChunks = [];
  for (const chunk of rawChunks) {
    if (!chunk?.text) continue;
    const chunkPath = normalizeChunkKeyToPath(chunk.key, origin);
    if (chunkPath && loadedPaths.has(chunkPath)) continue;
    const text = String(chunk.text).replace(/\s+/g, " ").trim().slice(0, MAX_CHUNK_CHARS);
    if (!text) continue;
    filteredChunks.push(`- [${chunk.key || "archive"}]: ${text}`);
    if (filteredChunks.length >= MAX_CHUNKS) break;
  }
  if (filteredChunks.length > 0) {
    sections.push(`## Retrieved Archive Passages\n${filteredChunks.join("\n")}`);
  }

  let contextText = sections.join("\n\n");
  if (contextText.length > MAX_CONTEXT_CHARS) {
    contextText = `${contextText.slice(0, MAX_CONTEXT_CHARS)}\n...(truncated)`;
  }
  return {
    contextText,
    searchQuery,
    loadedPages: [...loadedPaths],
    loadedSourceFiles: sourceFiles.map((f) => f.path),
    chunkCount: filteredChunks.length,
    docCount: selectedDocs.length,
  };
}

export function stripDsmlMarkup(text) {
  return String(text ?? "")
    .replace(/<[｜|]\s*DSML\s*[｜|]\s*(?:function_)?calls>[\s\S]*?<\/[｜|]\s*DSML\s*[｜|]\s*(?:function_)?calls>/gi, "")
    .replace(/<[｜|]\s*DSML\s*[｜|]\s*invoke[\s\S]*?<\/[｜|]\s*DSML\s*[｜|]\s*invoke\s*>/gi, "")
    .replace(/<\/?[｜|]\s*DSML\s*[｜|][^>]*>/gi, "")
    .trim();
}

export function parseToolCallsFromMessage(assistantMsg, round = 0) {
  if (Array.isArray(assistantMsg?.tool_calls) && assistantMsg.tool_calls.length > 0) {
    return assistantMsg.tool_calls;
  }
  const content = typeof assistantMsg?.content === "string" ? assistantMsg.content : "";
  if (!content || !/[｜|]\s*DSML\s*[｜|]/i.test(content)) return [];

  const calls = [];
  const invokeRe =
    /<[｜|]\s*DSML\s*[｜|]\s*invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/[｜|]\s*DSML\s*[｜|]\s*invoke\s*>/gi;
  const paramRe =
    /<[｜|]\s*DSML\s*[｜|]\s*parameter\s+name="([^"]+)"(?:\s+string="(true|false)")?\s*>([\s\S]*?)<\/[｜|]\s*DSML\s*[｜|]\s*parameter\s*>/gi;

  let idx = 0;
  for (const m of content.matchAll(invokeRe)) {
    const name = m[1].trim();
    const inner = m[2];
    const params = {};
    for (const pm of inner.matchAll(paramRe)) {
      const key = pm[1].trim();
      const isStringFlag = pm[2];
      const rawVal = pm[3].trim();
      if (isStringFlag === "false") {
        try {
          params[key] = JSON.parse(rawVal);
        } catch {
          params[key] = rawVal;
        }
      } else {
        params[key] = rawVal;
      }
    }
    if (name) {
      calls.push({
        id: `dsml_${round}_${idx++}`,
        type: "function",
        function: { name, arguments: JSON.stringify(params) },
      });
    }
  }
  return calls;
}

export function extractAiText(out) {
  if (!out || typeof out !== "object") return "";
  let text = "";
  const chatContent = out?.choices?.[0]?.message?.content;
  if (typeof chatContent === "string") text = chatContent;
  else if (typeof out?.response === "string") text = out.response;
  return stripDsmlMarkup(text.replace(/<think>[\s\S]*?<\/think>/gi, ""));
}
