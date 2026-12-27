// Split-retrieval grounding loader for the Fabric inbox Worker.
// Loads ONLY strictly public site artifacts:
//   - public/_fabric-grounding.json (docs/fabric-grounding/*, essays/labs/tools/datasets)
//   - Directly referenced <slug>/index.md pages from env.ASSETS
//   - Directly referenced allowlisted source blobs from public/_fabric-src/<sha256>.txt
//   - Semantic passages from Cloudflare AI Search (sanitized current-turn query only)
// Never reads other threads, private D1 tables, or external URLs.

import { searchChunks } from "../ai-search.js";

const MAX_CONTEXT_CHARS = 24_000;
const MAX_DOCS_CHARS = 10_000;
const MAX_CATALOG_ITEMS = 15;
const MAX_PAGES = 2;
const MAX_CHARS_PER_PAGE = 6_000;
const MAX_SOURCE_FILES = 2;
const MAX_CHARS_PER_SOURCE_FILE = 4_000;
const MAX_CHUNK_CHARS = 1_000;
const MAX_CHUNKS = 6;
const MAX_SEARCH_QUERY_CHARS = 400;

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
  "/css/",
  "/js/",
  "/fonts/",
  "/ap/",
];

const STATIC_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg|css|m?js|json|xml|txt|ico|pdf|zip|woff2?|ttf)$/i;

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

function normalizeCandidateSitePath(rawPath) {
  let p = String(rawPath ?? "").trim();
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

  // Absolute URLs pointing to aifoc.us or current origin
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

  // Root-relative paths mentioned in prose (e.g. /building-a-browser-at-runtime/)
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

function selectCatalogItems(essays, labs, query, maxItems = MAX_CATALOG_ITEMS) {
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

  const catalog = selectCatalogItems(pack.essays, pack.labs, searchQuery, MAX_CATALOG_ITEMS);
  if (catalog.length > 0) {
    const lines = catalog.map((item) => {
      const meta = item.date ? ` (${item.date})` : "";
      const summary = item.summary ? ` — ${item.summary}` : "";
      return `- [${item.kind}] ${item.title}${meta}: ${item.url}${summary}`;
    });
    sections.push(`## Matching & Recent Essays/Labs\n${lines.join("\n")}`);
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

export function extractAiText(out) {
  if (!out || typeof out !== "object") return "";
  let text = "";
  const chatContent = out?.choices?.[0]?.message?.content;
  if (typeof chatContent === "string") text = chatContent;
  else if (typeof out?.response === "string") text = out.response;
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}
