// Bluesky & ATProto publisher for aifoc.us.
// Supports ATProto-native authentication only:
//   1. Connected external ATProto OAuth 2.1 session (DPoP-bound, stored in READER_DB)
//   2. Self-hosted did:web micro-PDS Durable Object (workers/pds via ATPROTO_PDS)
//
// No cron automation: newly deployed essays appear in /admin/ for manual review
// and publishing, alongside a custom post composer (text + auto URL/hashtag/mention
// facets + external link card or 1-4 image uploads).

import {
  AtprotoError,
  assertPublicHttpsUrl,
  getActiveOAuthSession,
  getAtprotoStatus,
  normalizeHandle,
  oauthClientConfig,
  openOAuthClient,
  randomToken,
  resolveHandle,
} from "./atproto-oauth.js";
import { nextTid } from "./atproto-tid.js";
import { serveCard } from "./og.js";
import { normalizePostPath } from "./reader.js";

export const SELF_HOSTED = "self-hosted-pds";
export const PDS_OBJECT_NAME = "primary";
export const MAX_GRAPHEMES = 300;
export const MAX_THUMB_BYTES = 976_560;
export const MAX_IMAGES = 4;
export const MAX_ALT_GRAPHEMES = 2000;
export const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

const MAX_TITLE_GRAPHEMES = 120;
const MAX_DESCRIPTION_GRAPHEMES = 280;
const MAX_HASHTAG_GRAPHEMES = 64;
const ELLIPSIS = "…";

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const encoder = new TextEncoder();

function log(event, data = {}) {
  console.log(JSON.stringify({ src: "bluesky", event, ...data }));
}

function requireDb(env) {
  if (!env?.READER_DB) {
    const err = new Error("READER_DB binding is not configured");
    err.status = 503;
    throw err;
  }
  return env.READER_DB;
}

// ---------------------------------------------------------------------------
// Text & rich-text facets
// ---------------------------------------------------------------------------

export function graphemes(text) {
  return Array.from(segmenter.segment(String(text ?? "")), (s) => s.segment);
}

export function graphemeLength(text) {
  let n = 0;
  for (const _ of segmenter.segment(String(text ?? ""))) n += 1;
  return n;
}

export function utf8Length(text) {
  return encoder.encode(String(text ?? "")).length;
}

export function truncateGraphemes(text, max) {
  const s = String(text ?? "").trim();
  if (max <= 0) return "";
  const gs = graphemes(s);
  if (gs.length <= max) return s;
  if (max === 1) return ELLIPSIS;
  let cut = gs.slice(0, max - 1).join("");
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > 0 && graphemeLength(cut.slice(0, lastSpace)) >= Math.floor((max - 1) * 0.6)) {
    cut = cut.slice(0, lastSpace);
  }
  return cut.replace(/[\s,;:.\-–—(]+$/u, "") + ELLIPSIS;
}

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", times: "×",
};

export function decodeEntities(text) {
  return String(text ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, body) => {
    if (body[0] === "#") {
      const cp = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return m;
        }
      }
      return m;
    }
    const v = NAMED_ENTITIES[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

const MARKUP_TAGS = new Set(["a", "abbr", "b", "br", "cite", "code", "em", "i", "small", "span", "strong", "sub", "sup", "u", "s", "p", "div", "wbr"]);
const BLOCK_TAGS = new Set(["br", "p", "div", "li"]);

export function stripHtml(input) {
  let s = String(input ?? "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  const closers = new Set();
  for (const m of s.matchAll(/<\/([a-z][\w-]*)\s*>/gi)) closers.add(m[1].toLowerCase());
  s = s.replace(/<\/?([a-z][\w-]*)((?:\s[^<>]*)?)\/?>/gi, (m, name, attrs) => {
    const tag = name.toLowerCase();
    const isMarkup = MARKUP_TAGS.has(tag) || closers.has(tag) || /\s(?:href|class|style|id)\s*=/i.test(attrs || "");
    if (!isMarkup) return m;
    return BLOCK_TAGS.has(tag) ? " " : "";
  });
  s = decodeEntities(s);
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

export function firstSentences(text, maxGraphemes) {
  const parts = String(text).split(/(?<=[.!?])\s+/);
  let out = "";
  for (const part of parts) {
    const next = out ? `${out} ${part}` : part;
    if (graphemeLength(next) > maxGraphemes) break;
    out = next;
  }
  if (out && graphemeLength(out) >= Math.floor(maxGraphemes * 0.5)) return out;
  return truncateGraphemes(text, maxGraphemes);
}

function byteRange(text, charIndex, substr) {
  const byteStart = utf8Length(text.slice(0, charIndex));
  return { byteStart, byteEnd: byteStart + utf8Length(substr) };
}

function overlaps(facets, start, end) {
  return facets.some((f) => start < f.index.byteEnd && end > f.index.byteStart);
}

function trimMatchedUrl(raw) {
  let url = raw;
  while (url && /[.,!?;:'"\]]$/.test(url)) url = url.slice(0, -1);
  while (url.endsWith(")")) {
    const opens = (url.match(/\(/g) || []).length;
    const closes = (url.match(/\)/g) || []).length;
    if (closes > opens) url = url.slice(0, -1);
    else break;
  }
  while (url && /[.,!?;:'"]$/.test(url)) url = url.slice(0, -1);
  return url;
}

/**
 * Parse clickable URLs, #hashtags, and @handles with exact UTF-8 byte offsets.
 * Resolves @handles to DIDs when `resolveHandleFn` (default ATProto handle resolution) succeeds.
 */
export async function buildFacets(text, { resolveHandleFn = resolveHandle, fetchFn } = {}) {
  const src = String(text ?? "");
  const facets = [];

  for (const m of src.matchAll(/(^|[\s(>])(https?:\/\/[^\s<>"`]+)/gi)) {
    const startChar = m.index + m[1].length;
    const cleaned = trimMatchedUrl(m[2]);
    if (!cleaned) continue;
    let validUri;
    try {
      const u = new URL(cleaned);
      if (u.protocol !== "https:" && u.protocol !== "http:") continue;
      validUri = cleaned;
    } catch {
      continue;
    }
    const idx = byteRange(src, startChar, cleaned);
    if (!overlaps(facets, idx.byteStart, idx.byteEnd)) {
      facets.push({ index: idx, features: [{ $type: "app.bsky.richtext.facet#link", uri: validUri }] });
    }
  }

  for (const m of src.matchAll(/(^|\s)(#[^\s\u00ad<>`]+)/gu)) {
    const startChar = m.index + m[1].length;
    const rawTagToken = m[2].replace(/[.,!?;:'")\]}]+$/u, "");
    const tag = rawTagToken.slice(1);
    if (!tag || /^\d+$/.test(tag) || graphemeLength(tag) > MAX_HASHTAG_GRAPHEMES) continue;
    const idx = byteRange(src, startChar, rawTagToken);
    if (!overlaps(facets, idx.byteStart, idx.byteEnd)) {
      facets.push({ index: idx, features: [{ $type: "app.bsky.richtext.facet#tag", tag }] });
    }
  }

  const mentionCandidates = [];
  for (const m of src.matchAll(/(^|[^\w.-])(@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+))/gi)) {
    const startChar = m.index + m[1].length;
    const rawToken = m[2];
    const handle = normalizeHandle(m[3]);
    if (!handle) continue;
    const idx = byteRange(src, startChar, rawToken);
    if (!overlaps(facets, idx.byteStart, idx.byteEnd)) {
      mentionCandidates.push({ idx, handle });
    }
  }

  if (mentionCandidates.length && typeof resolveHandleFn === "function") {
    const uniqueHandles = [...new Set(mentionCandidates.map((c) => c.handle))];
    const resolvedMap = new Map();
    await Promise.all(
      uniqueHandles.map(async (h) => {
        try {
          const out = await resolveHandleFn(h, fetchFn ? { fetchFn } : {});
          const did = typeof out === "string" ? out : out?.did;
          if (did) resolvedMap.set(h, did);
        } catch {
          // Leave unresolvable mentions as plain text instead of failing publish.
        }
      }),
    );
    for (const c of mentionCandidates) {
      const did = resolvedMap.get(c.handle);
      if (did && !overlaps(facets, c.idx.byteStart, c.idx.byteEnd)) {
        facets.push({ index: c.idx, features: [{ $type: "app.bsky.richtext.facet#mention", did }] });
      }
    }
  }

  facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
  return facets;
}

// ---------------------------------------------------------------------------
// Config, sessions & PDS stub
// ---------------------------------------------------------------------------

export function wantsExternal(env = {}) {
  return String(env.BLUESKY_PUBLISHER_MODE || "").trim().toLowerCase() === "external";
}

export function pdsStub(env = {}) {
  const binding = env?.ATPROTO_PDS;
  if (!binding) return null;
  if (typeof binding.getByName === "function") return binding.getByName(PDS_OBJECT_NAME);
  if (typeof binding.idFromName === "function" && typeof binding.get === "function") {
    return binding.get(binding.idFromName(PDS_OBJECT_NAME));
  }
  return null;
}

export async function authMode(env = {}) {
  if (env?.READER_DB) {
    try {
      if (await getActiveOAuthSession(env.READER_DB)) return "oauth";
    } catch (err) {
      log("oauth-session-read-error", { error: String(err?.message || err) });
    }
  }
  return !wantsExternal(env) && pdsStub(env) ? SELF_HOSTED : "";
}

export async function openSelfHostedSession(env) {
  const stub = pdsStub(env);
  if (!stub) throw new Error("ATPROTO_PDS Durable Object binding is missing");
  const origin = oauthClientConfig(env).siteOrigin;
  const ident = await stub.getIdentity(origin);
  return { mode: SELF_HOSTED, did: ident.did, handle: ident.handle, pds: ident.pdsUrl, origin, stub };
}

async function xrpcError(res, step) {
  let detail = "";
  try {
    const body = await res.json();
    detail = [body?.error, body?.message].filter(Boolean).join(": ");
  } catch {
    detail = res.statusText || "";
  }
  const err = new Error(`${step} failed (HTTP ${res.status}${detail ? ` ${detail}` : ""})`.slice(0, 400));
  err.status = res.status;
  return err;
}

export async function openSession(env, mode, { fetchFn } = {}) {
  if (mode === SELF_HOSTED) return openSelfHostedSession(env);
  if (env?.READER_DB) {
    const client = await openOAuthClient(env, env.READER_DB, fetchFn ? { fetchFn } : {});
    if (client) return client;
  }
  const err = new Error("No active ATProto OAuth session; connect an account in /admin/#bluesky");
  err.status = 503;
  throw err;
}

export function webUrlFor(session, atUri) {
  const rkey = String(atUri).split("/").pop();
  return `https://bsky.app/profile/${session.handle || session.did}/post/${rkey}`;
}

export async function uploadSessionBlob(session, origin, mimeType, bytes) {
  if (session.mode === SELF_HOSTED) {
    return session.stub.putBlob(origin, mimeType, bytes);
  }
  const res = await session.fetch("/xrpc/com.atproto.repo.uploadBlob", {
    method: "POST",
    headers: { "content-type": mimeType },
    body: bytes,
  });
  if (!res.ok) throw await xrpcError(res, "uploadBlob");
  const data = await res.json();
  if (!data?.blob) throw new Error("uploadBlob returned no blob");
  return data.blob;
}

async function commitFeedPost(session, record, state = {}) {
  if (session.mode === SELF_HOSTED) {
    const rkey = nextTid();
    const collection = "app.bsky.feed.post";
    state.recordAttempted = true;
    try {
      const res = await session.stub.commitOps(session.origin, [{ action: "create", collection, rkey, record }]);
      const r = res?.results?.[0];
      if (!r?.uri) throw new Error("commitOps returned no uri");
      state.recordCreated = true;
      return { uri: r.uri, cid: r.cid || null };
    } catch (err) {
      let found = null;
      try {
        found = await session.stub.getRecordInfo(session.origin, collection, rkey);
      } catch {
        throw err;
      }
      if (found?.uri) {
        state.recordCreated = true;
        return { uri: found.uri, cid: found.cid || null };
      }
      const definite = new Error(`self-hosted PDS commit failed: ${String(err?.message || err)}`.slice(0, 400));
      definite.status = 500;
      throw definite;
    }
  }

  state.recordAttempted = true;
  const res = await session.fetch("/xrpc/com.atproto.repo.createRecord", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo: session.did, collection: "app.bsky.feed.post", record }),
  });
  if (!res.ok) throw await xrpcError(res, "createRecord");
  const data = await res.json();
  if (!data?.uri) throw new Error("createRecord returned no uri");
  state.recordCreated = true;
  return { uri: data.uri, cid: data.cid || null };
}

export async function maybeRequestCrawl(session) {
  if (!session || session.mode !== SELF_HOSTED) return null;
  try {
    const ident = await session.stub.getIdentity(session.origin);
    if (Number(ident?.connectedSubscribers || 0) > 0) {
      return { requested: false, reason: "relay-subscribed", connectedSubscribers: ident.connectedSubscribers };
    }
    const res = await session.stub.requestCrawl(session.origin);
    return { requested: true, ok: Boolean(res?.ok), status: res?.status || null, error: res?.error || null };
  } catch (err) {
    log("request-crawl-error", { error: String(err?.message || err) });
    return { requested: true, ok: false, error: String(err?.message || err) };
  }
}

// ---------------------------------------------------------------------------
// Essay catalog (/index.json + og_hooks) & thumbnail loader
// ---------------------------------------------------------------------------

export async function loadEssays(env, origin) {
  const siteOrigin = oauthClientConfig(env).siteOrigin;
  const baseUrl = origin || siteOrigin;
  let articles = [];
  if (env?.ASSETS?.fetch) {
    const res = await env.ASSETS.fetch(new Request(new URL("/index.json", baseUrl)));
    if (res.ok) {
      const data = await res.json().catch(() => null);
      articles = Array.isArray(data?.articles) ? data.articles : [];
    }
  }
  const hookMap = new Map();
  if (env?.READER_DB) {
    try {
      const { results = [] } = await env.READER_DB.prepare("SELECT path, hook FROM og_hooks").all();
      for (const r of results) hookMap.set(r.path, String(r.hook || "").trim());
    } catch {
      // Optional og_hooks lookup: fall back silently if migration hasn't run.
    }
  }

  return articles
    .map((a) => {
      let path;
      try {
        path = normalizePostPath(new URL(a.url).pathname);
      } catch {
        path = normalizePostPath(String(a?.url || ""));
      }
      if (!path) return null;
      return {
        href: path,
        url: `${siteOrigin}${path}`,
        title: String(a?.title || path).trim(),
        date: String(a?.date || ""),
        summary: String(a?.summary || "").trim(),
        hook: hookMap.get(path) || "",
        ogThumbPath: `/og/${path.replace(/^\/|\/$/g, "")}.png`,
      };
    })
    .filter(Boolean);
}

export function findEssay(essays, href) {
  const norm = normalizePostPath(String(href || ""));
  if (!norm) return null;
  return essays.find((e) => e.href === norm) || null;
}

export async function composeEssayPost(essay, { env = {}, customText, resolveHandleFn = resolveHandle, fetchFn } = {}) {
  const siteOrigin = oauthClientConfig(env).siteOrigin;
  const url = `${siteOrigin}${essay.href}`;
  const title = truncateGraphemes(stripHtml(essay.title || essay.href), MAX_TITLE_GRAPHEMES);
  const summarySource = stripHtml(essay.hook || essay.summary || "");

  let text;
  if (typeof customText === "string" && customText.trim()) {
    text = customText.replace(/\r\n?/g, "\n").trim();
    const len = graphemeLength(text);
    if (len > MAX_GRAPHEMES) {
      const err = new Error(`Post text is ${len} graphemes (max ${MAX_GRAPHEMES})`);
      err.status = 400;
      throw err;
    }
  } else {
    const fixed = `${title}\n\n\n\n${url}`;
    const budget = MAX_GRAPHEMES - graphemeLength(fixed);
    let blurb = "";
    if (summarySource && budget >= 12) {
      blurb = graphemeLength(summarySource) <= budget ? summarySource : firstSentences(summarySource, budget);
    }
    text = blurb ? `${title}\n\n${blurb}\n\n${url}` : `${title}\n\n${url}`;
    if (graphemeLength(text) > MAX_GRAPHEMES) {
      text = `${truncateGraphemes(title, Math.max(1, MAX_GRAPHEMES - graphemeLength(url) - 2))}\n\n${url}`;
    }
  }

  const facets = await buildFacets(text, { resolveHandleFn, fetchFn });
  const description = truncateGraphemes(summarySource || title, MAX_DESCRIPTION_GRAPHEMES);
  return {
    href: essay.href,
    url,
    title,
    text,
    graphemes: graphemeLength(text),
    bytes: utf8Length(text),
    facets,
    embed: {
      $type: "app.bsky.embed.external",
      external: { uri: url, title, description },
    },
  };
}

export async function loadEssayThumb(env, origin, essayPath) {
  const cleanPath = normalizePostPath(essayPath);
  if (cleanPath && env?.ASSETS?.fetch) {
    const trimmed = cleanPath.replace(/^\/|\/$/g, "");
    const parts = trimmed.split("/");
    parts[parts.length - 1] = `${parts[parts.length - 1]}.png`;
    try {
      const cardUrl = new URL(`/og/${parts.join("/")}`, origin);
      const res = await serveCard({ request: new Request(cardUrl.toString()), env, segments: parts });
      if (res && res.status === 200) {
        const mime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (ALLOWED_IMAGE_MIMES.has(mime)) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.length > 0 && bytes.length < MAX_THUMB_BYTES) {
            return { ok: true, path: cardUrl.pathname, mimeType: mime, bytes, size: bytes.length };
          }
        }
      }
    } catch {
      // Fall through to site fallback image.
    }
  }

  if (!env?.ASSETS?.fetch) return { ok: false, reason: "no-assets-binding" };
  for (const fallbackPath of ["/images/card.jpeg"]) {
    try {
      const res = await env.ASSETS.fetch(new Request(new URL(fallbackPath, origin)));
      if (!res.ok) continue;
      const mime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mime)) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > 0 && bytes.length < MAX_THUMB_BYTES) {
        return { ok: true, path: fallbackPath, mimeType: mime, bytes, size: bytes.length };
      }
    } catch {
      continue;
    }
  }
  return { ok: false, reason: "no-thumb-under-limit" };
}

// ---------------------------------------------------------------------------
// D1 ledger helpers
// ---------------------------------------------------------------------------

async function countRows(db) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM bluesky_posts").first();
  return Number(row?.n || 0);
}

export async function seedBlueskyBaseline(env, origin) {
  const db = requireDb(env);
  const essays = await loadEssays(env, origin);
  const now = Date.now();
  let seededCount = 0;
  for (let i = 0; i < essays.length; i += 80) {
    const batch = essays.slice(i, i + 80);
    const results = await db.batch(
      batch.map((e) =>
        db
          .prepare(
            `INSERT INTO bluesky_posts (href, kind, title, status, embed_kind, attempts, created_at, updated_at)
             VALUES (?, 'essay', ?, 'seeded', 'none', 0, ?, ?)
             ON CONFLICT(href) DO NOTHING`,
          )
          .bind(e.href, String(e.title || e.href).slice(0, 300), now, now),
      ),
    );
    for (const r of results || []) seededCount += Number(r?.meta?.changes || 0);
  }
  log("seeded", { seededCount, totalEssays: essays.length });
  return { ok: true, seededCount, totalEssays: essays.length };
}

export async function setEssaySkipped(env, origin, href, skipped = true) {
  const db = requireDb(env);
  const essays = await loadEssays(env, origin);
  const essay = findEssay(essays, href);
  if (!essay) return { ok: false, status: 404, error: `Unknown essay href: ${href}` };

  const existing = await db.prepare("SELECT href, status FROM bluesky_posts WHERE href = ?").bind(essay.href).first();
  if (existing && (existing.status === "posted" || existing.status === "posting")) {
    return { ok: false, status: 409, error: `${essay.href} is already '${existing.status}'` };
  }

  const now = Date.now();
  if (skipped) {
    await db
      .prepare(
        `INSERT INTO bluesky_posts (href, kind, title, status, embed_kind, attempts, created_at, updated_at)
         VALUES (?, 'essay', ?, 'skipped', 'none', 0, ?, ?)
         ON CONFLICT(href) DO UPDATE SET status = 'skipped', title = excluded.title, updated_at = excluded.updated_at
         WHERE bluesky_posts.status IN ('seeded', 'skipped', 'failed')`,
      )
      .bind(essay.href, String(essay.title || essay.href).slice(0, 300), now, now)
      .run();
    log("skipped-essay", { href: essay.href });
    return { ok: true, href: essay.href, status: "skipped" };
  }

  await db.prepare("DELETE FROM bluesky_posts WHERE href = ? AND status IN ('skipped', 'seeded', 'failed')").bind(essay.href).run();
  log("unskipped-essay", { href: essay.href });
  return { ok: true, href: essay.href, status: "ready" };
}

async function claimEssay(db, essay, allowed) {
  const now = Date.now();
  const placeholders = allowed.map(() => "?").join(", ");
  const res = await db
    .prepare(
      `INSERT INTO bluesky_posts (href, kind, title, status, embed_kind, attempts, created_at, updated_at)
       VALUES (?, 'essay', ?, 'posting', 'external', 1, ?, ?)
       ON CONFLICT(href) DO UPDATE SET
         status = 'posting', title = excluded.title, error = NULL,
         attempts = bluesky_posts.attempts + 1, updated_at = excluded.updated_at
       WHERE bluesky_posts.status IN (${placeholders})`,
    )
    .bind(essay.href, String(essay.title || essay.href).slice(0, 300), now, now, ...allowed)
    .run();
  return Number(res?.meta?.changes || 0) === 1;
}

async function markPosted(db, key, { postText, linkUrl = null, embedKind = "none", uri, cid, webUrl }) {
  const now = Date.now();
  await db
    .prepare(
      `UPDATE bluesky_posts
       SET status = 'posted', post_text = ?, link_url = COALESCE(?, link_url), embed_kind = ?,
           at_uri = ?, cid = ?, web_url = ?, error = NULL, posted_at = ?, updated_at = ?
       WHERE href = ? AND status = 'posting'`,
    )
    .bind(postText, linkUrl, embedKind, uri, cid, webUrl, now, now, key)
    .run();
}

async function markFailed(db, key, err, postText) {
  await db
    .prepare("UPDATE bluesky_posts SET status = 'failed', error = ?, post_text = COALESCE(?, post_text), updated_at = ? WHERE href = ? AND status = 'posting'")
    .bind(String(err?.message || err || "unknown error").slice(0, 500), postText || null, Date.now(), key)
    .run();
}

async function markStuck(db, key, message, postText, extra = {}) {
  await db
    .prepare(
      `UPDATE bluesky_posts
       SET error = ?, post_text = COALESCE(?, post_text), at_uri = COALESCE(?, at_uri),
           cid = COALESCE(?, cid), web_url = COALESCE(?, web_url), updated_at = ?
       WHERE href = ? AND status = 'posting'`,
    )
    .bind(String(message).slice(0, 500), postText || null, extra.uri || null, extra.cid || null, extra.webUrl || null, Date.now(), key)
    .run();
}

// ---------------------------------------------------------------------------
// Publish essay
// ---------------------------------------------------------------------------

export async function publishEssay(
  env,
  { origin, href, text: customText, includeCard = true, force = false, dryRun = false, fetchFn, resolveHandleFn = resolveHandle } = {},
) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const essays = await loadEssays(env, siteOrigin);
  const essay = findEssay(essays, href);
  if (!essay) return { ok: false, status: 404, error: `Unknown essay href: ${href}` };

  const composed = await composeEssayPost(essay, { env, customText, resolveHandleFn, fetchFn });
  const existing = await db.prepare("SELECT * FROM bluesky_posts WHERE href = ?").bind(essay.href).first();

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      existing: existing || null,
      preview: {
        href: composed.href,
        text: composed.text,
        graphemes: composed.graphemes,
        bytes: composed.bytes,
        facets: composed.facets,
        embed: includeCard ? composed.embed : null,
        thumbPath: includeCard ? essay.ogThumbPath : null,
      },
    };
  }

  const mode = await authMode(env);
  if (!mode) {
    return { ok: false, status: 503, error: "Bluesky publisher is not configured (connect ATProto OAuth or bind ATPROTO_PDS)" };
  }

  if (existing && (existing.status === "posted" || existing.status === "posting") && !force) {
    return {
      ok: false,
      status: 409,
      error: `${essay.href} is already '${existing.status}'${existing.web_url ? ` (${existing.web_url})` : ""}; pass force: true to repost`,
      existing,
    };
  }

  if ((await countRows(db)) === 0) {
    await seedBlueskyBaseline(env, siteOrigin);
  }

  const allowed = force ? ["seeded", "skipped", "failed", "posted", "posting"] : ["seeded", "skipped", "failed"];
  if (!(await claimEssay(db, essay, allowed))) {
    return { ok: false, status: 409, error: `${essay.href} is currently being posted or not eligible` };
  }

  const state = { recordAttempted: false, recordCreated: false };
  let session;
  let result;
  try {
    session = await openSession(env, mode, { fetchFn });
    const record = {
      $type: "app.bsky.feed.post",
      text: composed.text,
      ...(composed.facets.length ? { facets: composed.facets } : {}),
      createdAt: new Date().toISOString(),
      langs: ["en"],
    };
    let thumbPath = null;
    if (includeCard) {
      const external = { ...composed.embed.external };
      const thumb = await loadEssayThumb(env, siteOrigin, essay.href);
      if (thumb.ok) {
        external.thumb = await uploadSessionBlob(session, session.origin || siteOrigin, thumb.mimeType, thumb.bytes);
        thumbPath = thumb.path;
      }
      record.embed = { $type: "app.bsky.embed.external", external };
    }
    const { uri, cid } = await commitFeedPost(session, record, state);
    result = { uri, cid, webUrl: webUrlFor(session, uri), thumbPath };
  } catch (err) {
    const message = String(err?.message || err);
    if (state.recordAttempted && !err?.status) {
      const note = `ambiguous publish failure; verify before forcing repost: ${message}`;
      await markStuck(db, essay.href, note, composed.text).catch(() => {});
      log("stuck", { href: essay.href, error: message });
      return { ok: false, status: 502, error: note };
    }
    await markFailed(db, essay.href, err, composed.text).catch(() => {});
    log("failed", { href: essay.href, error: message });
    return { ok: false, status: err?.status || 502, error: message };
  }

  try {
    await markPosted(db, essay.href, {
      postText: composed.text,
      linkUrl: composed.url,
      embedKind: includeCard ? "external" : "none",
      uri: result.uri,
      cid: result.cid,
      webUrl: result.webUrl,
    });
  } catch (writeErr) {
    const note = `posted (${result.webUrl}) but D1 write failed: ${String(writeErr?.message || writeErr)}`;
    await markStuck(db, essay.href, note, composed.text, result).catch(() => {});
    return { ok: false, status: 502, error: note };
  }

  const crawl = await maybeRequestCrawl(session);
  log("posted-essay", { href: essay.href, atUri: result.uri });
  return {
    ok: true,
    entry: {
      href: essay.href,
      kind: "essay",
      title: essay.title,
      atUri: result.uri,
      cid: result.cid,
      webUrl: result.webUrl,
      thumbPath: result.thumbPath,
      text: composed.text,
      facets: composed.facets,
    },
    ...(crawl ? { crawl } : {}),
  };
}

// ---------------------------------------------------------------------------
// Publish custom post (text + optional external card OR 1-4 images)
// ---------------------------------------------------------------------------

function normalizeBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

export async function publishCustomPost(
  env,
  { origin, text, embed = { type: "none" }, dryRun = false, fetchFn, resolveHandleFn = resolveHandle } = {},
) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const cleanText = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!cleanText) return { ok: false, status: 400, error: "Post text is required" };
  const gLen = graphemeLength(cleanText);
  if (gLen > MAX_GRAPHEMES) {
    return { ok: false, status: 400, error: `Post text is ${gLen} graphemes (max ${MAX_GRAPHEMES})` };
  }

  const embedType = String(embed?.type || "none");
  if (!["none", "external", "images"].includes(embedType)) {
    return { ok: false, status: 400, error: `Invalid embed type: ${embedType}` };
  }

  let linkUrl = null;
  let validatedExternal = null;
  let validatedImages = null;

  if (embedType === "external") {
    let uriObj;
    try {
      uriObj = assertPublicHttpsUrl(embed?.uri, "Link card URL");
    } catch (err) {
      return { ok: false, status: 400, error: err?.message || "Invalid link card URL" };
    }
    linkUrl = uriObj.toString();
    const title = truncateGraphemes(stripHtml(embed?.title || linkUrl), MAX_TITLE_GRAPHEMES) || linkUrl;
    const description = truncateGraphemes(stripHtml(embed?.description || title), MAX_DESCRIPTION_GRAPHEMES);
    let thumb = null;
    if (embed?.thumb) {
      const bytes = normalizeBytes(embed.thumb.bytes);
      const mimeType = String(embed.thumb.mimeType || "").split(";")[0].trim().toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) return { ok: false, status: 400, error: "Thumbnail must be image/jpeg, image/png, or image/webp" };
      if (!bytes?.length || bytes.length >= MAX_THUMB_BYTES) {
        return { ok: false, status: 400, error: `Thumbnail must be between 1 and ${MAX_THUMB_BYTES - 1} bytes` };
      }
      thumb = { mimeType, bytes, size: bytes.length, path: "uploaded" };
    } else if (embed?.essayPath) {
      const loaded = await loadEssayThumb(env, siteOrigin, String(embed.essayPath));
      if (loaded.ok) thumb = loaded;
    }
    validatedExternal = { uri: linkUrl, title, description, thumb };
  } else if (embedType === "images") {
    const items = Array.isArray(embed?.images) ? embed.images : [];
    if (!items.length || items.length > MAX_IMAGES) {
      return { ok: false, status: 400, error: `Image posts support 1 to ${MAX_IMAGES} images` };
    }
    validatedImages = [];
    for (let i = 0; i < items.length; i += 1) {
      const img = items[i];
      const bytes = normalizeBytes(img?.bytes);
      const mimeType = String(img?.mimeType || "").split(";")[0].trim().toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        return { ok: false, status: 400, error: `Image ${i + 1} must be image/jpeg, image/png, or image/webp` };
      }
      if (!bytes?.length || bytes.length >= MAX_THUMB_BYTES) {
        return { ok: false, status: 400, error: `Image ${i + 1} must be under ${MAX_THUMB_BYTES} bytes` };
      }
      const alt = String(img?.alt ?? "").trim();
      if (graphemeLength(alt) > MAX_ALT_GRAPHEMES) {
        return { ok: false, status: 400, error: `Image ${i + 1} alt text exceeds ${MAX_ALT_GRAPHEMES} graphemes` };
      }
      const width = Number(img?.width);
      const height = Number(img?.height);
      const aspectRatio = Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 ? { width, height } : null;
      validatedImages.push({ mimeType, bytes, size: bytes.length, alt, aspectRatio });
    }
  }

  const facets = await buildFacets(cleanText, { resolveHandleFn, fetchFn });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        text: cleanText,
        graphemes: gLen,
        bytes: utf8Length(cleanText),
        facets,
        embed:
          embedType === "external"
            ? {
                $type: "app.bsky.embed.external",
                external: {
                  uri: validatedExternal.uri,
                  title: validatedExternal.title,
                  description: validatedExternal.description,
                  thumb: validatedExternal.thumb ? { path: validatedExternal.thumb.path, size: validatedExternal.thumb.size, mimeType: validatedExternal.thumb.mimeType } : null,
                },
              }
            : embedType === "images"
              ? {
                  $type: "app.bsky.embed.images",
                  images: validatedImages.map((im) => ({ alt: im.alt, mimeType: im.mimeType, size: im.size, ...(im.aspectRatio ? { aspectRatio: im.aspectRatio } : {}) })),
                }
              : null,
      },
    };
  }

  const mode = await authMode(env);
  if (!mode) {
    return { ok: false, status: 503, error: "Bluesky publisher is not configured (connect ATProto OAuth or bind ATPROTO_PDS)" };
  }

  const key = `custom:${randomToken(9)}`;
  const now = Date.now();
  const titleSummary = truncateGraphemes(cleanText.split(/\r?\n/)[0] || cleanText, 80);
  await db
    .prepare(
      `INSERT INTO bluesky_posts (href, kind, title, status, post_text, link_url, embed_kind, attempts, created_at, updated_at)
       VALUES (?, 'custom', ?, 'posting', ?, ?, ?, 1, ?, ?)`,
    )
    .bind(key, titleSummary, cleanText, linkUrl, embedType, now, now)
    .run();

  const state = { recordAttempted: false, recordCreated: false };
  let session;
  let result;
  try {
    session = await openSession(env, mode, { fetchFn });
    const record = {
      $type: "app.bsky.feed.post",
      text: cleanText,
      ...(facets.length ? { facets } : {}),
      createdAt: new Date().toISOString(),
      langs: ["en"],
    };
    if (embedType === "external") {
      const external = { uri: validatedExternal.uri, title: validatedExternal.title, description: validatedExternal.description };
      if (validatedExternal.thumb) {
        external.thumb = await uploadSessionBlob(session, session.origin || siteOrigin, validatedExternal.thumb.mimeType, validatedExternal.thumb.bytes);
      }
      record.embed = { $type: "app.bsky.embed.external", external };
    } else if (embedType === "images") {
      const images = [];
      for (const im of validatedImages) {
        const blob = await uploadSessionBlob(session, session.origin || siteOrigin, im.mimeType, im.bytes);
        images.push({ image: blob, alt: im.alt, ...(im.aspectRatio ? { aspectRatio: im.aspectRatio } : {}) });
      }
      record.embed = { $type: "app.bsky.embed.images", images };
    }
    const { uri, cid } = await commitFeedPost(session, record, state);
    result = { uri, cid, webUrl: webUrlFor(session, uri) };
  } catch (err) {
    const message = String(err?.message || err);
    if (state.recordAttempted && !err?.status) {
      const note = `ambiguous publish failure; post may exist on Bluesky: ${message}`;
      await markStuck(db, key, note, cleanText).catch(() => {});
      log("stuck-custom", { key, error: message });
      return { ok: false, status: 502, error: note };
    }
    await markFailed(db, key, err, cleanText).catch(() => {});
    log("failed-custom", { key, error: message });
    return { ok: false, status: err?.status || 502, error: message };
  }

  try {
    await markPosted(db, key, {
      postText: cleanText,
      linkUrl,
      embedKind: embedType,
      uri: result.uri,
      cid: result.cid,
      webUrl: result.webUrl,
    });
  } catch (writeErr) {
    const note = `posted (${result.webUrl}) but D1 write failed: ${String(writeErr?.message || writeErr)}`;
    await markStuck(db, key, note, cleanText, result).catch(() => {});
    return { ok: false, status: 502, error: note };
  }

  const crawl = await maybeRequestCrawl(session);
  log("posted-custom", { key, atUri: result.uri, embedType });
  return {
    ok: true,
    entry: {
      href: key,
      kind: "custom",
      title: titleSummary,
      atUri: result.uri,
      cid: result.cid,
      webUrl: result.webUrl,
      embedKind: embedType,
      text: cleanText,
      facets,
    },
    ...(crawl ? { crawl } : {}),
  };
}

// ---------------------------------------------------------------------------
// Admin status dashboard payload
// ---------------------------------------------------------------------------

export async function getBlueskyStatus(env, origin) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const essays = await loadEssays(env, siteOrigin);

  const [countRes, historyRes, allRowsRes] = await Promise.all([
    db.prepare("SELECT status, COUNT(*) AS n FROM bluesky_posts GROUP BY status").all(),
    db
      .prepare(
        `SELECT href, kind, title, status, post_text, link_url, embed_kind, at_uri, web_url, error, attempts, posted_at, updated_at
         FROM bluesky_posts
         WHERE status IN ('posted', 'failed', 'posting', 'skipped')
         ORDER BY COALESCE(posted_at, updated_at) DESC LIMIT 50`,
      )
      .all(),
    db.prepare("SELECT href, kind, status, attempts, error, web_url, posted_at FROM bluesky_posts").all(),
  ]);

  const counts = { seeded: 0, skipped: 0, posting: 0, posted: 0, failed: 0, ready: 0 };
  for (const r of countRes.results || []) counts[r.status] = Number(r.n || 0);

  const byHref = new Map((allRowsRes.results || []).map((r) => [r.href, r]));
  const baselineSeeded = (allRowsRes.results || []).some((r) => r.kind === "essay");

  const readyEssays = [];
  for (const essay of essays) {
    const row = byHref.get(essay.href);
    if (!row || row.status === "failed") {
      const composed = await composeEssayPost(essay, { env, resolveHandleFn: null });
      readyEssays.push({
        href: essay.href,
        title: essay.title,
        date: essay.date,
        url: composed.url,
        ogThumbPath: essay.ogThumbPath,
        status: row ? row.status : "new",
        attempts: Number(row?.attempts || 0),
        error: row?.error || null,
        suggestedText: composed.text,
        graphemes: composed.graphemes,
      });
    }
  }
  counts.ready = readyEssays.length;

  const atproto = await getAtprotoStatus(env);
  const oauth = atproto.oauth;
  const stub = pdsStub(env);
  let selfHosted = null;
  if (stub) {
    try {
      selfHosted = { available: true, ...(await stub.getIdentity(siteOrigin)) };
    } catch (err) {
      selfHosted = { available: false, error: String(err?.message || err) };
    }
  }
  const mode = oauth.connected ? "oauth" : !wantsExternal(env) && selfHosted?.available ? SELF_HOSTED : "";
  if (selfHosted) selfHosted.active = mode === SELF_HOSTED;
  const labels = {
    oauth: "ATProto OAuth (DPoP)",
    [SELF_HOSTED]: "Self-hosted ATProto micro-PDS",
  };

  return {
    configured: Boolean(mode),
    mode,
    modeLabel: labels[mode] || "Unconfigured",
    handle: oauth.connected ? oauth.handle : mode === SELF_HOSTED ? selfHosted.handle : "",
    did: oauth.connected ? oauth.did : mode === SELF_HOSTED ? selfHosted.did : null,
    pds: oauth.connected ? oauth.pdsUrl : mode === SELF_HOSTED ? selfHosted.pdsUrl : null,
    publisherModeVar: env?.BLUESKY_PUBLISHER_MODE || null,
    selfHosted,
    oauth,
    domainDid: atproto.domainDid,
    clientId: atproto.clientId,
    redirectUri: atproto.redirectUri,
    baselineSeeded,
    totalEssays: essays.length,
    counts,
    ready: readyEssays,
    history: historyRes.results || [],
    essays: essays.map((e) => {
      const row = byHref.get(e.href);
      return {
        href: e.href,
        title: e.title,
        date: e.date,
        url: e.url,
        ogThumbPath: e.ogThumbPath,
        status: row?.status || "new",
        webUrl: row?.web_url || null,
      };
    }),
  };
}
