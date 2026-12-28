// Pure, runtime-neutral (Workers + Node) parsers and key sanitizers for the
// external Fabric grounding corpus (aifocus-corpus R2 bucket).

export const ALLOWED_CORPUS_SOURCES = [
  "docs",
  "paul-kinlan-me",
  "bluesky",
  "x",
  "aifocus-labs",
  "aifocus-stats",
  "aifocus-browser-changes",
];

export const ALLOWED_UPLOAD_EXTS = new Set([
  ".md",
  ".txt",
  ".pdf",
  ".json",
  ".csv",
]);

import { decodeEntities } from "../html.js";

const SECRET_NAME_RE = /(?:\.env|\.(?:pem|key|p12|pfx)|\.secret|credentials|token)/i;
const VALID_SOURCE_SET = new Set(ALLOWED_CORPUS_SOURCES);

const CDATA_RE = /<!\[CDATA\[([\s\S]*?)\]\]>/g;

// Tags go before references are decoded, so markup that a page shows as text
// ("&lt;script&gt;" in a code example) is kept.
export function stripHtmlToText(html) {
  const text = String(html ?? "")
    .replace(CDATA_RE, "$1")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// The character data of an XML element's content: a CDATA section is literal,
// everything else has one level of references decoded.
function xmlText(raw) {
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(CDATA_RE)) {
    out += decodeEntities(raw.slice(last, m.index)) + m[1];
    last = m.index + m[0].length;
  }
  return (out + decodeEntities(raw.slice(last))).trim();
}

export function toSlug(text, fallback = "item") {
  const slug = String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || fallback;
}

export function sanitizeCorpusKey(source, rawFilename) {
  const cleanSource = String(source ?? "docs").trim().toLowerCase();
  if (!VALID_SOURCE_SET.has(cleanSource)) return null;

  let name = String(rawFilename ?? "").trim().replace(/\\/g, "/");
  name = name.replace(/^\/+/, "");
  if (!name || name.includes("..")) return null;

  // Strip leading source prefix if caller passed it redundantly.
  if (name.startsWith(`${cleanSource}/`)) {
    name = name.slice(cleanSource.length + 1);
  }
  const segments = name.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  const cleanSegs = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].trim();
    if (!seg || seg.startsWith(".") || SECRET_NAME_RE.test(seg)) return null;
    if (i === segments.length - 1) {
      const dotIdx = seg.lastIndexOf(".");
      let stem = dotIdx > 0 ? seg.slice(0, dotIdx) : seg;
      let ext = dotIdx > 0 ? seg.slice(dotIdx).toLowerCase() : ".md";
      if (!ALLOWED_UPLOAD_EXTS.has(ext)) return null;
      stem = stem.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);
      if (!stem || stem.startsWith(".") || SECRET_NAME_RE.test(stem)) return null;
      cleanSegs.push(`${stem}${ext}`);
    } else {
      const dir = seg.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
      if (!dir || dir.startsWith(".") || SECRET_NAME_RE.test(dir)) return null;
      cleanSegs.push(dir);
    }
  }
  return `${cleanSource}/${cleanSegs.join("/")}`;
}

export function isValidCorpusKey(key) {
  const s = String(key ?? "").trim();
  if (!s || s.startsWith("/") || s.includes("..") || s.includes("\\")) return false;
  const slash = s.indexOf("/");
  if (slash <= 0) return false;
  const source = s.slice(0, slash);
  if (!VALID_SOURCE_SET.has(source)) return false;
  const rest = s.slice(slash + 1);
  if (!rest) return false;
  const segments = rest.split("/");
  for (const seg of segments) {
    if (!seg || seg.startsWith(".") || !/^[a-zA-Z0-9._-]+$/.test(seg)) return false;
  }
  return true;
}

function extractXmlTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = re.exec(block);
  return m ? xmlText(m[1]) : "";
}

function extractAtomLink(block) {
  const m = /<link[^>]*href=["']([^"']+)["'][^>]*>/i.exec(block);
  return m ? decodeEntities(m[1]).trim() : "";
}

function toIsoMonth(dateStr) {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "unknown";
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatArticleMarkdown({ title, url, date, body }) {
  const cleanTitle = String(title ?? "").trim();
  const cleanUrl = String(url ?? "").trim();
  const cleanDate = String(date ?? "").trim();
  const cleanBody = String(body ?? "").trim();
  const parts = [`# ${cleanTitle || "Untitled"}`];
  const meta = [];
  if (cleanUrl) meta.push(`Source: ${cleanUrl}`);
  if (cleanDate) meta.push(`Date: ${cleanDate}`);
  if (meta.length > 0) parts.push(meta.join("\n"));
  if (cleanBody) parts.push(cleanBody);
  return `${parts.join("\n\n")}\n`;
}

export function parseRssFeed(xml) {
  const raw = String(xml ?? "");
  const items = [];

  const rssBlocks = [...raw.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)];
  for (const m of rssBlocks) {
    const block = m[1];
    const title = stripHtmlToText(extractXmlTag(block, "title"));
    const url = extractXmlTag(block, "link") || extractXmlTag(block, "guid");
    const date = extractXmlTag(block, "pubDate") || extractXmlTag(block, "dc:date");
    const bodyRaw =
      extractXmlTag(block, "content:encoded") || extractXmlTag(block, "description");
    const body = stripHtmlToText(bodyRaw);
    if (title || url) items.push({ title, url, date, body });
  }

  if (items.length === 0) {
    const atomBlocks = [...raw.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)];
    for (const m of atomBlocks) {
      const block = m[1];
      const title = stripHtmlToText(extractXmlTag(block, "title"));
      const url = extractAtomLink(block) || extractXmlTag(block, "id");
      const date = extractXmlTag(block, "published") || extractXmlTag(block, "updated");
      const bodyRaw = extractXmlTag(block, "content") || extractXmlTag(block, "summary");
      const body = stripHtmlToText(bodyRaw);
      if (title || url) items.push({ title, url, date, body });
    }
  }

  return items;
}

export function formatBlueskyPosts(feedItems, handle) {
  const cleanHandle = String(handle ?? "").trim().replace(/^@/, "");
  const groups = new Map();

  for (const entry of Array.isArray(feedItems) ? feedItems : []) {
    if (entry?.reason?.$type === "app.bsky.feed.defs#reasonRepost") continue;
    const post = entry?.post;
    if (!post?.record) continue;
    const authorHandle = String(post?.author?.handle ?? "").toLowerCase();
    if (cleanHandle && authorHandle && authorHandle !== cleanHandle.toLowerCase()) {
      continue;
    }

    const replyParentUri = post?.record?.reply?.parent?.uri || "";
    const postDid = String(post?.uri || "").split("/")[2] || "";
    if (replyParentUri && postDid && !replyParentUri.includes(`at://${postDid}/`)) {
      continue;
    }

    const text = String(post?.record?.text ?? "").trim();
    if (!text) continue;
    const createdAt = post?.record?.createdAt || post?.indexedAt || "";
    const rkey = String(post?.uri || "").split("/").pop() || "";
    const url = cleanHandle && rkey
      ? `https://bsky.app/profile/${cleanHandle}/post/${rkey}`
      : "";
    const month = toIsoMonth(createdAt);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push({ createdAt, url, text });
  }

  const out = new Map();
  for (const [month, posts] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    posts.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const lines = [`# Bluesky posts — @${cleanHandle} (${month})`, ""];
    for (const p of posts) {
      lines.push(`## ${p.createdAt}${p.url ? ` — ${p.url}` : ""}`);
      lines.push("", p.text, "");
    }
    out.set(`bluesky/${month}.md`, lines.join("\n"));
  }
  return out;
}

export function parseXArchiveJs(rawJs, handle = "") {
  const cleanHandle = String(handle ?? "").trim().replace(/^@/, "");
  const raw = String(rawJs ?? "").trim();
  const jsonText = raw.replace(/^\s*window\.YTD\.tweets\.part\d+\s*=\s*/i, "");
  const entries = JSON.parse(jsonText);
  if (!Array.isArray(entries)) {
    throw new Error("Expected an array of tweet objects in tweets.js");
  }

  const groups = new Map();
  for (const entry of entries) {
    const tweet = entry?.tweet || entry;
    const text = String(tweet?.full_text ?? tweet?.text ?? "").trim();
    if (!text || /^RT\s+@/i.test(text)) continue;
    const id = String(tweet?.id_str ?? tweet?.id ?? "").trim();
    const createdAt = String(tweet?.created_at ?? "").trim();
    const url = cleanHandle && id
      ? `https://x.com/${cleanHandle}/status/${id}`
      : "";
    const month = toIsoMonth(createdAt);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push({ createdAt, url, text });
  }

  const out = new Map();
  for (const [month, tweets] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    tweets.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    const lines = [`# X posts — @${cleanHandle || "archive"} (${month})`, ""];
    for (const t of tweets) {
      lines.push(`## ${t.createdAt}${t.url ? ` — ${t.url}` : ""}`);
      lines.push("", t.text, "");
    }
    out.set(`x/${month}.md`, lines.join("\n"));
  }
  return out;
}

const TAXONOMY_PATH_RE = /\/(?:tags|categories|page|undefined|authors|series)\b/i;

export function parseSitemapXml(xml, { since = "2009-01-01", host = "paul.kinlan.me" } = {}) {
  const raw = String(xml ?? "");
  const allowedHost = String(host || "").trim().toLowerCase();
  const minDate = String(since || "").trim();
  const seen = new Set();
  const entries = [];

  for (const m of raw.matchAll(/<url(?:\s[^>]*)?>([\s\S]*?)<\/url>/gi)) {
    const block = m[1];
    const loc = extractXmlTag(block, "loc");
    if (!loc) continue;
    let parsed;
    try {
      parsed = new URL(loc);
    } catch {
      continue;
    }
    if (allowedHost && parsed.hostname.toLowerCase() !== allowedHost) continue;
    if (parsed.pathname === "/" || TAXONOMY_PATH_RE.test(parsed.pathname)) continue;
    const lastmod = extractXmlTag(block, "lastmod");
    if (minDate && (!lastmod || lastmod.slice(0, 10) < minDate)) continue;
    const canonical = `${parsed.origin}${parsed.pathname}`;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    entries.push({ url: canonical, date: lastmod ? lastmod.slice(0, 10) : "" });
  }

  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.url.localeCompare(b.url));
  return entries;
}

export function extractArticleFromHtml(html) {
  const raw = String(html ?? "");
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  let title = titleMatch ? stripHtmlToText(titleMatch[1]) : "";
  title = title.replace(/\s*[-|–—]\s*Tales of a Developer Advocate\s*$/i, "").trim();

  const articleMatch =
    /<article(?:\s[^>]*)?>([\s\S]*?)<\/article>/i.exec(raw) ||
    /<main(?:\s[^>]*)?>([\s\S]*?)<\/main>/i.exec(raw);
  const bodyHtml = articleMatch ? articleMatch[1] : raw;
  const body = stripHtmlToText(bodyHtml);
  return { title, body };
}

const TEST_STUB_SLUG_RE =
  /(?:^|-)(?:test-post|testing-file|testingblock|notification-test|podcast-test)(?:-|$)/i;
const TEST_STUB_BODY_RE = /^this is (?:just )?(?:a test|testing)\b/i;

export function isHighValueArticle(
  { slug = "", title = "", body = "" } = {},
  { minWords = 100 } = {},
) {
  const cleanSlug = String(slug ?? "").trim().replace(/\.md$/i, "");
  const cleanBody = String(body ?? "").trim();
  const words = cleanBody ? cleanBody.split(/\s+/).filter(Boolean).length : 0;

  if (TEST_STUB_SLUG_RE.test(cleanSlug) || TEST_STUB_BODY_RE.test(cleanBody)) {
    return { keep: false, reason: "test_stub", words };
  }
  if (/^Link:\s/i.test(cleanBody) && words < 120) {
    return { keep: false, reason: "thin_link_post", words };
  }
  if (/\bTODO:/.test(cleanBody) && words < 160) {
    return { keep: false, reason: "todo_stub", words };
  }
  if (cleanSlug.toLowerCase() === "projects" && words < 120) {
    return { keep: false, reason: "boilerplate_page", words };
  }
  if (words < minWords) {
    return { keep: false, reason: "too_short", words };
  }
  return { keep: true, words, title: String(title ?? "").trim() };
}

export function formatStatsSeriesSummary(statsData) {
  const data = statsData && typeof statsData === "object" ? statsData : {};
  const lines = [
    "# aifoc.us /stats/ — Live Series Summary",
    "",
    "Source: https://aifoc.us/stats/",
  ];
  if (data.generated) lines.push(`Generated: ${String(data.generated).trim()}`);
  lines.push("");

  const seriesList = Array.isArray(data.series) ? data.series : [];
  for (const s of seriesList) {
    if (!s || typeof s !== "object") continue;
    const title = String(s.title || s.id || "Series").trim();
    lines.push(`## ${title}`);
    const meta = [];
    if (s.id) meta.push(`ID: \`${s.id}\``);
    if (s.unit) meta.push(`Unit: ${stripHtmlToText(s.unit)}`);
    if (s.granularity) meta.push(`Granularity: ${s.granularity}`);
    if (s.updated) meta.push(`Updated: ${s.updated}`);
    if (s.last_period_label) meta.push(`Latest period: ${s.last_period_label}`);
    if (meta.length > 0) lines.push(meta.join(" | "));
    if (s.how) lines.push("", `Method: ${stripHtmlToText(s.how)}`);
    if (s.risk) lines.push("", `Caveat: ${stripHtmlToText(s.risk)}`);

    const tools = Array.isArray(s.tools) ? s.tools : [];
    if (tools.length > 0) {
      lines.push("");
      for (const t of tools) {
        if (!t || typeof t !== "object") continue;
        const label = String(t.label || t.name || "Unknown").trim();
        const latest = t.latest?.fmt || (t.latest?.v !== undefined ? String(t.latest.v) : "");
        const period = t.latest?.s ? ` (${t.latest.s})` : "";
        const change = t.change_ago?.fmt ? ` — change vs prior period: ${t.change_ago.fmt}` : "";
        if (latest) lines.push(`- **${label}**: ${latest}${period}${change}`);
        else lines.push(`- **${label}**`);
      }
    }

    const derivedList = Array.isArray(s.derived) ? s.derived : [];
    for (const d of derivedList) {
      if (!d || typeof d !== "object") continue;
      lines.push("", `### Derived: ${String(d.title || d.id || "Metric").trim()}`);
      if (d.how) lines.push(stripHtmlToText(d.how));
      const dTools = Array.isArray(d.tools) ? d.tools : [];
      for (const t of dTools) {
        const label = String(t?.label || t?.name || "Unknown").trim();
        const latest = t?.latest?.fmt || (t?.latest?.v !== undefined ? String(t.latest.v) : "");
        const change = t?.change_ago?.fmt ? ` — change: ${t.change_ago.fmt}` : "";
        if (latest) lines.push(`- **${label}**: ${latest}${change}`);
      }
    }
    lines.push("");
  }

  return `${lines.join("\n").trim()}\n`;
}

export function formatBrowserChangesTopics(topicsData) {
  const data = topicsData && typeof topicsData === "object" ? topicsData : {};
  const lines = [
    "# aifoc.us /browser-changes/ — Tracked Topics",
    "",
    "Source: https://aifoc.us/browser-changes/",
    "",
  ];
  const topics = Array.isArray(data.topics) ? data.topics : [];
  for (const topic of topics) {
    if (!topic || typeof topic !== "object") continue;
    const label = String(topic.label || topic.id || "Topic").trim();
    const id = topic.id ? `\`${topic.id}\`` : "";
    const weight = topic.weight !== undefined ? `weight ${topic.weight}` : "";
    const suffix = [id, weight].filter(Boolean).join(", ");
    lines.push(`## ${label}${suffix ? ` (${suffix})` : ""}`);
    const related = Array.isArray(topic.related) ? topic.related : [];
    if (related.length > 0) {
      lines.push(
        "",
        `Related: ${related
          .filter((r) => r?.title && r?.href)
          .map((r) => `[${r.title}](https://aifoc.us${r.href})`)
          .join(", ")}`,
      );
    }
    const keywords = Array.isArray(topic.keywords) ? topic.keywords : [];
    if (keywords.length > 0) {
      lines.push("", `Keywords: ${keywords.slice(0, 60).join(", ")}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trim()}\n`;
}
