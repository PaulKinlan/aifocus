// POST /api/admin/corpus/sync
// One-click pulls for paul.kinlan.me, public Bluesky feeds, public URLs, and
// client-parsed X monthly digests into the CORPUS_BUCKET R2 bucket.
// Protected by Cloudflare Access (verifyAccess) + same-origin check.

import { verifyAccess, adminActionStmt } from "../../../_lib/access.js";
import {
  extractArticleFromHtml,
  formatArticleMarkdown,
  formatBlueskyPosts,
  formatBrowserChangesTopics,
  formatStatsSeriesSummary,
  isHighValueArticle,
  parseRssFeed,
  parseSitemapXml,
  sanitizeCorpusKey,
  stripHtmlToText,
  toSlug,
} from "../../../_lib/fabric/corpus-parsers.js";
import { isPublicWebhookUrl } from "../../../_lib/fabric/security.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

const MAX_URL_BYTES = 512 * 1024;
const MAX_DIGEST_BYTES = 1024 * 1024;
const HANDLE_RE = /^[a-z0-9.-]+$/i;
const MONTH_RE = /^(?:\d{4}-\d{2}|unknown)$/;

async function auditSync(db, actor, source, detail) {
  if (!db) return;
  try {
    await adminActionStmt(db, {
      actor,
      action: "corpus_sync",
      subject: source,
      before: null,
      after: detail,
      now: Date.now(),
    }).run();
  } catch (err) {
    console.warn("corpus sync audit log failed:", err?.message ?? err);
  }
}

async function readBoundedBytes(res, maxBytes) {
  const cl = Number(res?.headers?.get?.("Content-Length"));
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) return null;
  return new TextDecoder().decode(buf);
}

export async function handleCorpusSync({ request, env, fetchImpl = fetch }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  const bucket = env?.CORPUS_BUCKET;
  if (!bucket || typeof bucket.put !== "function") {
    return json({ error: "CORPUS_BUCKET R2 binding is not configured" }, 503);
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const source = String(input?.source || "").trim().toLowerCase();
  const nowIso = new Date().toISOString();

  if (source === "aifocus-sections") {
    const assets = env?.ASSETS;
    if (!assets || typeof assets.fetch !== "function") {
      return json({ error: "ASSETS binding is not configured" }, 503);
    }

    const offset = Math.max(0, Math.floor(Number(input?.offset) || 0));
    const batchSize = Math.min(Math.max(1, Math.floor(Number(input?.batchSize) || 20)), 30);
    const origin = new URL(request.url).origin;

    const groundingRes = await assets.fetch(new Request(new URL("/_fabric-grounding.json", origin)));
    if (!groundingRes.ok) {
      return json({ error: "Could not load /_fabric-grounding.json from ASSETS" }, 502);
    }
    const grounding = await groundingRes.json();

    let manifest = null;
    try {
      const manifestRes = await assets.fetch(new Request(new URL("/_fabric-manifest.json", origin)));
      if (manifestRes.ok) manifest = await manifestRes.json();
    } catch {
      manifest = null;
    }

    const targets = [];
    const seenKeys = new Set();
    const addTarget = (targetSource, filename, assetPath, canonicalUrl, kind = "md") => {
      const key = sanitizeCorpusKey(targetSource, filename);
      if (!key || seenKeys.has(key)) return;
      seenKeys.add(key);
      targets.push({ source: targetSource, key, assetPath, canonicalUrl, kind });
    };

    const extractPathname = (rawUrl) => {
      try {
        return new URL(rawUrl, origin).pathname;
      } catch {
        return "";
      }
    };

    // Labs overview, track indexes, and individual lab pages.
    addTarget("aifocus-labs", "overview.md", "/labs/index.md", "https://aifoc.us/labs/");
    const labTracks = new Set();
    const labItems = [];
    for (const lab of Array.isArray(grounding?.labs) ? grounding.labs : []) {
      const p = extractPathname(lab?.url);
      if (!p.startsWith("/labs/")) continue;
      const segs = p.slice("/labs/".length).split("/").filter(Boolean);
      if (segs.length >= 2) {
        labTracks.add(segs[0]);
        labItems.push({ segs, url: `https://aifoc.us/labs/${segs.join("/")}/` });
      }
    }
    for (const track of [...labTracks].sort((a, b) => a.localeCompare(b))) {
      addTarget(
        "aifocus-labs",
        `${track}--index.md`,
        `/labs/${track}/index.md`,
        `https://aifoc.us/labs/${track}/`,
      );
    }
    labItems.sort((a, b) => a.segs.join("/").localeCompare(b.segs.join("/")));
    for (const item of labItems) {
      addTarget(
        "aifocus-labs",
        `${item.segs.join("--")}.md`,
        `/labs/${item.segs.join("/")}/index.md`,
        item.url,
      );
    }

    // Stats overview, dated reports, and live series JSON summary.
    addTarget("aifocus-stats", "overview.md", "/stats/index.md", "https://aifoc.us/stats/");
    const statsItems = (Array.isArray(grounding?.statsReports) ? grounding.statsReports : [])
      .map((s) => extractPathname(s?.url))
      .filter((p) => p.startsWith("/stats/"))
      .map((p) => p.slice("/stats/".length).split("/").filter(Boolean))
      .filter((segs) => segs.length > 0)
      .sort((a, b) => a.join("/").localeCompare(b.join("/")));
    for (const segs of statsItems) {
      addTarget(
        "aifocus-stats",
        `${segs.join("--")}.md`,
        `/stats/${segs.join("/")}/index.md`,
        `https://aifoc.us/stats/${segs.join("/")}/`,
      );
    }
    if (manifest?.datasets?.stats?.hash) {
      addTarget(
        "aifocus-stats",
        "live-series-summary.md",
        `/_fabric-src/${manifest.datasets.stats.hash}.txt`,
        "https://aifoc.us/stats/",
        "stats-json",
      );
    }

    // Browser-changes overview, weekly digests, and tracked topics JSON summary.
    addTarget(
      "aifocus-browser-changes",
      "overview.md",
      "/browser-changes/index.md",
      "https://aifoc.us/browser-changes/",
    );
    const bcItems = (Array.isArray(grounding?.browserChanges) ? grounding.browserChanges : [])
      .map((b) => extractPathname(b?.url))
      .filter((p) => p.startsWith("/browser-changes/"))
      .map((p) => p.slice("/browser-changes/".length).split("/").filter(Boolean))
      .filter((segs) => segs.length > 0)
      .sort((a, b) => a.join("/").localeCompare(b.join("/")));
    for (const segs of bcItems) {
      addTarget(
        "aifocus-browser-changes",
        `${segs.join("--")}.md`,
        `/browser-changes/${segs.join("/")}/index.md`,
        `https://aifoc.us/browser-changes/${segs.join("/")}/`,
      );
    }
    if (manifest?.datasets?.browser_changes_topics?.hash) {
      addTarget(
        "aifocus-browser-changes",
        "topics.md",
        `/_fabric-src/${manifest.datasets.browser_changes_topics.hash}.txt`,
        "https://aifoc.us/browser-changes/",
        "topics-json",
      );
    }

    const total = targets.length;
    const slice = targets.slice(offset, offset + batchSize);
    const keys = [];

    for (const target of slice) {
      try {
        const res = await assets.fetch(new Request(new URL(target.assetPath, origin)));
        if (!res.ok) continue;
        let markdown = "";
        if (target.kind === "stats-json") {
          markdown = formatStatsSeriesSummary(await res.json());
        } else if (target.kind === "topics-json") {
          markdown = formatBrowserChangesTopics(await res.json());
        } else {
          const raw = (await res.text()).trim();
          if (!raw) continue;
          const hasSource = /^(?:Canonical|Source):\s*https?:\/\//im.test(raw);
          markdown = hasSource ? `${raw}\n` : `Source: ${target.canonicalUrl}\n\n${raw}\n`;
        }
        await bucket.put(target.key, markdown, {
          httpMetadata: { contentType: "text/markdown; charset=utf-8" },
          customMetadata: {
            source: target.source,
            uploadedBy: who.email,
            uploadedAt: nowIso,
          },
        });
        keys.push(target.key);
      } catch {
        // skip individual asset read failure
      }
    }

    const nextOffset = offset + slice.length < total ? offset + slice.length : null;
    await auditSync(env?.READER_DB, who.email, "aifocus-sections", {
      offset,
      synced: keys.length,
      total,
    });
    return json({ ok: true, source: "aifocus-sections", synced: keys.length, total, nextOffset, keys });
  }

  if (source === "paul-kinlan-me") {
    const mode = String(input?.mode || (input?.since !== undefined || input?.offset !== undefined ? "sitemap" : "rss")).toLowerCase();
    if (mode === "sitemap") {
      const since = typeof input?.since === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.since.trim())
        ? input.since.trim()
        : "2009-01-01";
      const offset = Math.max(0, Math.floor(Number(input?.offset) || 0));
      const batchSize = Math.min(Math.max(1, Math.floor(Number(input?.batchSize) || 20)), 25);

      const smRes = await fetchImpl("https://paul.kinlan.me/sitemap.xml", {
        headers: { Accept: "application/xml, text/xml" },
        redirect: "manual",
      });
      if (smRes.ok) {
        const entries = parseSitemapXml(await smRes.text(), { since, host: "paul.kinlan.me" });
        const total = entries.length;
        const slice = entries.slice(offset, offset + batchSize);
        const keys = [];
        let skippedLowValue = 0;
        await Promise.all(
          slice.map(async (entry) => {
            try {
              const pageRes = await fetchImpl(entry.url, {
                headers: { Accept: "text/html" },
                redirect: "manual",
              });
              if (!pageRes.ok) return;
              const html = await readBoundedBytes(pageRes, MAX_URL_BYTES);
              if (!html) return;
              const { title, body } = extractArticleFromHtml(html);
              if (!body) return;
              let slug = toSlug(title);
              try {
                const seg = new URL(entry.url).pathname.split("/").filter(Boolean).pop();
                if (seg) slug = toSlug(seg, slug);
              } catch {
                // keep title slug
              }
              if (!isHighValueArticle({ slug, title, body }).keep) {
                skippedLowValue += 1;
                return;
              }
              const key = sanitizeCorpusKey("paul-kinlan-me", `${slug}.md`);
              if (!key) return;
              await bucket.put(
                key,
                formatArticleMarkdown({ title: title || slug, url: entry.url, date: entry.date, body }),
                {
                  httpMetadata: { contentType: "text/markdown; charset=utf-8" },
                  customMetadata: { source: "paul-kinlan-me", uploadedBy: who.email, uploadedAt: nowIso },
                },
              );
              keys.push(key);
            } catch {
              // skip individual fetch failure
            }
          }),
        );
        const nextOffset = offset + slice.length < total ? offset + slice.length : null;
        await auditSync(env?.READER_DB, who.email, "paul-kinlan-me", {
          mode: "sitemap",
          since,
          offset,
          synced: keys.length,
          skippedLowValue,
          total,
        });
        return json({ ok: true, source: "paul-kinlan-me", synced: keys.length, skippedLowValue, total, nextOffset, keys });
      }
    }

    const limit = Math.min(Math.max(1, Number(input?.limit) || 50), 200);
    let items = [];
    try {
      const res = await fetchImpl("https://paul.kinlan.me/index.json", {
        headers: { Accept: "application/json" },
        redirect: "manual",
      });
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
      const res = await fetchImpl("https://paul.kinlan.me/index.xml", {
        headers: { Accept: "application/rss+xml, application/xml, text/xml" },
        redirect: "manual",
      });
      if (!res.ok) {
        return json({ error: `paul.kinlan.me feed returned HTTP ${res.status}` }, 502);
      }
      items = parseRssFeed(await res.text());
    }

    const keys = [];
    for (const item of items.slice(0, limit)) {
      if (!item.title && !item.body) continue;
      let slug = toSlug(item.title);
      if (item.url) {
        try {
          const u = new URL(item.url);
          const seg = u.pathname.split("/").filter(Boolean).pop();
          if (seg) slug = toSlug(seg, slug);
        } catch {
          // keep title slug
        }
      }
      const key = sanitizeCorpusKey("paul-kinlan-me", `${slug}.md`);
      if (!key) continue;
      const body = formatArticleMarkdown(item);
      await bucket.put(key, body, {
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
        customMetadata: { source: "paul-kinlan-me", uploadedBy: who.email, uploadedAt: nowIso },
      });
      keys.push(key);
    }

    await auditSync(env?.READER_DB, who.email, "paul-kinlan-me", { synced: keys.length });
    return json({ ok: true, source: "paul-kinlan-me", synced: keys.length, nextOffset: null, keys });
  }

  if (source === "bluesky") {
    const handle = String(input?.handle || "paul.kinlan.me").trim().replace(/^@/, "");
    if (!HANDLE_RE.test(handle) || !handle.includes(".")) {
      return json({ error: "Invalid Bluesky handle" }, 400);
    }
    const maxPages = Math.min(Math.max(1, Number(input?.maxPages) || 3), 10);
    let cursor = typeof input?.cursor === "string" ? input.cursor.trim() : "";
    const all = [];
    for (let page = 0; page < maxPages; page++) {
      const params = new URLSearchParams({ actor: handle, limit: "100" });
      if (cursor) params.set("cursor", cursor);
      const res = await fetchImpl(
        `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?${params}`,
        { headers: { Accept: "application/json" }, redirect: "manual" },
      );
      if (!res.ok) {
        return json({ error: `Bluesky API returned HTTP ${res.status}` }, 502);
      }
      const data = await res.json();
      if (Array.isArray(data?.feed)) all.push(...data.feed);
      cursor = data?.cursor || "";
      if (!cursor) break;
    }

    const digests = formatBlueskyPosts(all, handle);
    const keys = [];
    for (const [key, markdown] of digests.entries()) {
      await bucket.put(key, markdown, {
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
        customMetadata: { source: "bluesky", handle, uploadedBy: who.email, uploadedAt: nowIso },
      });
      keys.push(key);
    }

    await auditSync(env?.READER_DB, who.email, "bluesky", { handle, synced: keys.length });
    return json({ ok: true, source: "bluesky", handle, synced: keys.length, nextCursor: cursor || null, keys });
  }

  if (source === "url") {
    const targetUrl = typeof input?.url === "string" ? input.url.trim() : "";
    if (!isPublicWebhookUrl(targetUrl)) {
      return json(
        { error: "Only public https:// URLs on port 443 are allowed." },
        400,
      );
    }
    let res;
    try {
      res = await fetchImpl(targetUrl, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "text/markdown, text/plain, text/html" },
      });
    } catch {
      return json({ error: "Failed to fetch URL" }, 502);
    }
    if (!res.ok) {
      return json({ error: `Target URL returned HTTP ${res.status}` }, 502);
    }
    const rawText = await readBoundedBytes(res, MAX_URL_BYTES);
    if (rawText === null) {
      return json({ error: "Fetched document exceeds the 512 KiB limit" }, 413);
    }
    const ct = (res.headers.get("Content-Type") || "").toLowerCase();
    const isHtml = ct.includes("text/html") || /^\s*<!doctype\s+html/i.test(rawText);
    const titleInput = typeof input?.title === "string" ? input.title.trim() : "";
    const htmlTitle = isHtml
      ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawText)?.[1]?.trim() || ""
      : "";
    const title = titleInput || htmlTitle || new URL(targetUrl).hostname + new URL(targetUrl).pathname;
    const body = isHtml ? stripHtmlToText(rawText) : rawText.trim();
    if (!body) return json({ error: "URL returned no readable text" }, 422);

    const parsedUrl = new URL(targetUrl);
    const slug = toSlug(titleInput || `${parsedUrl.hostname}-${parsedUrl.pathname}`, "page");
    const key = sanitizeCorpusKey("docs", `${slug}.md`);
    if (!key) return json({ error: "Could not derive valid corpus key" }, 400);

    const markdown = formatArticleMarkdown({
      title,
      url: targetUrl,
      date: nowIso.slice(0, 10),
      body,
    });
    const bytes = new TextEncoder().encode(markdown);
    await bucket.put(key, bytes, {
      httpMetadata: { contentType: "text/markdown; charset=utf-8" },
      customMetadata: { source: "docs", originUrl: targetUrl, uploadedBy: who.email, uploadedAt: nowIso },
    });
    await auditSync(env?.READER_DB, who.email, "url", { key, size: bytes.byteLength });
    return json({ ok: true, source: "docs", key, size: bytes.byteLength }, 201);
  }

  if (source === "x-digest") {
    const month = typeof input?.month === "string" ? input.month.trim() : "";
    if (!MONTH_RE.test(month)) {
      return json({ error: "Invalid month (expected YYYY-MM or unknown)" }, 400);
    }
    const markdown = typeof input?.markdown === "string" ? input.markdown.trim() : "";
    if (!markdown) return json({ error: "Markdown content is required" }, 400);
    const bytes = new TextEncoder().encode(`${markdown}\n`);
    if (bytes.byteLength > MAX_DIGEST_BYTES) {
      return json({ error: "Digest exceeds the 1 MiB limit" }, 413);
    }
    const key = sanitizeCorpusKey("x", `${month}.md`);
    if (!key) return json({ error: "Invalid corpus key" }, 400);
    const handle = typeof input?.handle === "string" ? input.handle.trim().replace(/^@/, "") : "";

    await bucket.put(key, bytes, {
      httpMetadata: { contentType: "text/markdown; charset=utf-8" },
      customMetadata: { source: "x", handle, uploadedBy: who.email, uploadedAt: nowIso },
    });
    await auditSync(env?.READER_DB, who.email, "x-digest", { key, size: bytes.byteLength });
    return json({ ok: true, source: "x", key, size: bytes.byteLength }, 201);
  }

  return json(
    { error: "Unsupported sync source (aifocus-sections, paul-kinlan-me, bluesky, url, x-digest)" },
    400,
  );
}

export async function onRequestPost({ request, env }) {
  return handleCorpusSync({ request, env });
}
