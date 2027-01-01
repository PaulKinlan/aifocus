// Bluesky & ATProto publisher for aifoc.us.
// Supports ATProto-native authentication only:
//   1. Connected external ATProto OAuth 2.1 session (DPoP-bound, stored in READER_DB)
//   2. Self-hosted did:web micro-PDS Durable Object (workers/pds via ATPROTO_PDS)
//
// Features:
//   - Essays (/index.json) and Labs (/labs/index.json) publishing & baseline seeding
//   - Multi-post threads (reply.root / reply.parent chaining)
//   - Quote-posts (app.bsky.embed.record & app.bsky.embed.recordWithMedia)
//   - Threadgate & postgate access/embedding controls
//   - Record deletion / unpublishing (with thread + gates cleanup)
//   - Saved composer drafts (bluesky_drafts)
//   - Canonical Standard.site publication & document sync (site.standard.document)

import {
  AtprotoError,
  assertPublicHttpsUrl,
  getActiveOAuthSession,
  getAtprotoStatus,
  normalizeDid,
  normalizeHandle,
  oauthClientConfig,
  openOAuthClient,
  randomToken,
  resolveHandle,
} from "./atproto-oauth.js";
import { decodeTid, deterministicDocTid, isValidTid, nextTid } from "./atproto-tid.js";
import { decodeEntities } from "./html.js";
import { serveCard } from "./og.js";
import { normalizePostPath } from "./reader.js";
import { disposeRpcStub } from "./rpc-dispose.js";

export const SELF_HOSTED = "self-hosted-pds";
export const PDS_OBJECT_NAME = "primary";
export const PUBLIC_APPVIEW = "https://public.api.bsky.app";
export const PUBLICATION_COLLECTION = "site.standard.publication";
export const DOCUMENT_COLLECTION = "site.standard.document";
export const MAX_GRAPHEMES = 300;
export const MAX_THREAD_POSTS = 10;
export const MAX_THUMB_BYTES = 976_560;
export const MAX_IMAGES = 4;
export const MAX_ALT_GRAPHEMES = 2000;
export const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
export const THREADGATE_MODES = new Set([
  "everyone",
  "nobody",
  "mentioned",
  "following",
  "mentioned_and_following",
]);

const MAX_TITLE_GRAPHEMES = 120;
const MAX_DESCRIPTION_GRAPHEMES = 280;
const MAX_HASHTAG_GRAPHEMES = 64;
const MAX_DRAFT_PAYLOAD_BYTES = 20_000;
const MAX_DRAFTS = 50;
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

function isMissingSchemaError(err) {
  return /no such (?:table|column)|has no column named/i.test(String(err?.message || err));
}

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(String(text ?? ""))));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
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

// True when the ATPROTO_PDS Durable Object binding is present and usable —
// the same signal as pdsStub(env) truthiness, but without allocating an RPC
// stub. authMode and the quote resolver only need to know that the PDS is
// bound, and a stub dropped without dispose() makes the runtime log
// "An RPC stub was not disposed properly" (gh#189).
export function hasPdsBinding(env = {}) {
  const binding = env?.ATPROTO_PDS;
  if (!binding) return false;
  return typeof binding.getByName === "function" ||
    (typeof binding.idFromName === "function" && typeof binding.get === "function");
}

// Release an ATProto PDS RPC stub. disposeRpcStub prefers Symbol.dispose()
// (the documented Workers RPC lifecycle hook that `using` compiles to) and
// falls back to a named dispose() for plain test mocks.
export function disposePdsStub(stub) {
  disposeRpcStub(stub);
}

// Keep a PDS stub alive until a passthrough response has been fully consumed
// (or the WebSocket closes). Disposing right after stub.fetch() would cut off
// a response body that streams through the Durable Object RPC handle.
export function disposePdsStubWhenResponseEnds(stub, response) {
  if (!response) {
    disposePdsStub(stub);
    return response;
  }
  const ws = response.webSocket;
  if (ws) {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      disposePdsStub(stub);
    };
    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("close", release, { once: true });
      ws.addEventListener("error", release, { once: true });
    } else if (typeof ws === "object") {
      const previousClose = ws.onclose;
      ws.onclose = (...args) => {
        release();
        if (typeof previousClose === "function") return previousClose.apply(ws, args);
        return undefined;
      };
      const previousError = ws.onerror;
      ws.onerror = (...args) => {
        release();
        if (typeof previousError === "function") return previousError.apply(ws, args);
        return undefined;
      };
    } else {
      // No close signal is available (e.g. a plain test mock).
      release();
    }
    return response;
  }
  if (!response.body) {
    disposePdsStub(stub);
    return response;
  }
  const reader = response.body.getReader();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    disposePdsStub(stub);
  };
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          release();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        release();
        controller.error(err);
      }
    },
    async cancel(reason) {
      release();
      try {
        await reader.cancel(reason);
      } catch {
        // The response is already being cancelled; nothing else to release.
      }
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export async function authMode(env = {}) {
  if (env?.READER_DB) {
    try {
      if (await getActiveOAuthSession(env.READER_DB)) return "oauth";
    } catch (err) {
      // No sessions table means no account can be connected. Any other failure
      // leaves the connected account unknown, and guessing "self-hosted" could
      // publish to the wrong one, so the operation stops here.
      if (!isMissingSchemaError(err)) {
        log("oauth-session-read-error", { error: String(err?.message || err) });
        const unknown = new Error("Could not read which Bluesky account is connected; nothing was changed. Try again.");
        unknown.status = 503;
        throw unknown;
      }
    }
  }
  return !wantsExternal(env) && hasPdsBinding(env) ? SELF_HOSTED : "";
}

export async function openSelfHostedSession(env) {
  const stub = pdsStub(env);
  if (!stub) throw new Error("ATPROTO_PDS Durable Object binding is missing");
  try {
    const origin = oauthClientConfig(env).siteOrigin;
    const ident = await stub.getIdentity(origin);
    return { mode: SELF_HOSTED, did: ident.did, handle: ident.handle, pds: ident.pdsUrl, origin, stub };
  } catch (err) {
    disposePdsStub(stub);
    throw err;
  }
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

async function commitRecord(session, { collection, rkey, record, action = "create", state = {} }) {
  if (session.mode === SELF_HOSTED) {
    const targetRkey = rkey || nextTid();
    state.recordAttempted = true;
    try {
      const res = await session.stub.commitOps(session.origin, [
        { action, collection, rkey: targetRkey, record },
      ]);
      const r = res?.results?.[0];
      if (!r?.uri) throw new Error("commitOps returned no uri");
      state.recordCreated = true;
      return { uri: r.uri, cid: r.cid || null };
    } catch (err) {
      let found = null;
      try {
        found = await session.stub.getRecordInfo(session.origin, collection, targetRkey);
      } catch {
        throw err;
      }
      if (found?.uri && action === "create") {
        state.recordCreated = true;
        return { uri: found.uri, cid: found.cid || null };
      }
      const definite = new Error(`self-hosted PDS commit failed: ${String(err?.message || err)}`.slice(0, 400));
      definite.status = 500;
      definite.notCreated = true;
      throw definite;
    }
  }

  state.recordAttempted = true;
  const endpoint = action === "update" ? "/xrpc/com.atproto.repo.putRecord" : "/xrpc/com.atproto.repo.createRecord";
  const body = {
    repo: session.did,
    collection,
    ...(rkey ? { rkey } : {}),
    record,
  };
  const res = await session.fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await xrpcError(res, action === "update" ? "putRecord" : "createRecord");
  const data = await res.json();
  if (!data?.uri) throw new Error("createRecord returned no uri");
  state.recordCreated = true;
  return { uri: data.uri, cid: data.cid || null };
}

// Whether a failed publish may have left something on Bluesky. It has when an
// earlier record of the thread was created, and it may have when the request
// that failed was not clearly refused: a network error or a 5xx can arrive
// after the record was stored. Such a post must not be retried as if new.
function publishMayExist(state, err) {
  if (state.recordCreated) return true;
  if (!state.recordAttempted || err?.notCreated) return false;
  return !(err?.status >= 400 && err.status < 500);
}

async function commitFeedPost(session, record, state = {}) {
  return commitRecord(session, { collection: "app.bsky.feed.post", record, action: "create", state });
}

function parseAtUriParts(atUri) {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(String(atUri || "").trim());
  if (!m) return null;
  return { did: m[1], collection: m[2], rkey: m[3] };
}

async function applyPostGates(session, rootUri, { threadgate = "everyone", disableQuotes = false } = {}) {
  const parts = parseAtUriParts(rootUri);
  if (!parts) return { threadgateUri: null, postgateUri: null };
  const rootRkey = parts.rkey;
  const out = { threadgateUri: null, postgateUri: null };

  if (threadgate && threadgate !== "everyone") {
    let allow = [];
    if (threadgate === "nobody") {
      allow = [];
    } else if (threadgate === "mentioned") {
      allow = [{ $type: "app.bsky.feed.threadgate#mentionRule" }];
    } else if (threadgate === "following") {
      allow = [{ $type: "app.bsky.feed.threadgate#followingRule" }];
    } else if (threadgate === "mentioned_and_following") {
      allow = [
        { $type: "app.bsky.feed.threadgate#mentionRule" },
        { $type: "app.bsky.feed.threadgate#followingRule" },
      ];
    }
    const tg = await commitRecord(session, {
      collection: "app.bsky.feed.threadgate",
      rkey: rootRkey,
      record: {
        $type: "app.bsky.feed.threadgate",
        post: rootUri,
        allow,
        createdAt: new Date().toISOString(),
      },
      action: "create",
    });
    out.threadgateUri = tg.uri;
  }

  if (disableQuotes === true) {
    const pg = await commitRecord(session, {
      collection: "app.bsky.feed.postgate",
      rkey: rootRkey,
      record: {
        $type: "app.bsky.feed.postgate",
        post: rootUri,
        embeddingRules: [{ $type: "app.bsky.feed.postgate#disableRule" }],
        createdAt: new Date().toISOString(),
      },
      action: "create",
    });
    out.postgateUri = pg.uri;
  }

  return out;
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
// Catalog (/index.json essays + /labs/index.json labs + og_hooks) & thumbs
// ---------------------------------------------------------------------------

// Share-card hook lines (og_hooks), keyed by page path.
async function loadHooks(env) {
  const hooks = new Map();
  if (!env?.READER_DB) return hooks;
  try {
    const { results = [] } = await env.READER_DB.prepare("SELECT path, hook FROM og_hooks").all();
    for (const r of results) hooks.set(r.path, String(r.hook || "").trim());
  } catch {
    // Optional og_hooks lookup: fall back silently if migration hasn't run.
  }
  return hooks;
}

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
  const hookMap = await loadHooks(env);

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
        kind: "essay",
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

export async function loadLabs(env, origin) {
  const siteOrigin = oauthClientConfig(env).siteOrigin;
  const baseUrl = origin || siteOrigin;
  let labs = [];
  if (env?.ASSETS?.fetch) {
    try {
      const res = await env.ASSETS.fetch(new Request(new URL("/labs/index.json", baseUrl)));
      if (res.ok) {
        const data = await res.json().catch(() => null);
        labs = Array.isArray(data?.labs) ? data.labs : [];
      }
    } catch {
      return [];
    }
  }
  const hookMap = await loadHooks(env);
  return labs
    .map((item) => {
      let path;
      try {
        path = normalizePostPath(new URL(item.url).pathname);
      } catch {
        path = normalizePostPath(String(item?.url || ""));
      }
      if (!path) return null;
      return {
        href: path,
        kind: "lab",
        url: `${siteOrigin}${path}`,
        title: String(item?.title || path).trim(),
        date: String(item?.date || ""),
        summary: String(item?.summary || "").trim(),
        track: String(item?.track || "").trim(),
        labStatus: String(item?.status || "experiment").trim(),
        hook: hookMap.get(path) || "",
        ogThumbPath: `/og/${path.replace(/^\/|\/$/g, "")}.png`,
      };
    })
    .filter(Boolean);
}

export async function loadCatalog(env, origin) {
  const [essays, labs] = await Promise.all([loadEssays(env, origin), loadLabs(env, origin)]);
  return [...essays, ...labs].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}

export function findCatalogItem(items, href) {
  const norm = normalizePostPath(String(href || ""));
  if (!norm) return null;
  return items.find((e) => e.href === norm) || null;
}

export const findEssay = findCatalogItem;

export const OLD_ESSAY_DAYS = 14;

// Publish date as an ISO timestamp. Dates without a time (YYYY-MM-DD) post at
// 09:00 UTC on that day.
export function backfillTimestamp(date) {
  const raw = String(date || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T09:00:00.000Z`;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// Essays older than OLD_ESSAY_DAYS keep their publish date when posted.
export function isOldEssay(item, now = Date.now()) {
  const t = Date.parse(String(item?.date || ""));
  return item?.kind === "essay" && Number.isFinite(t) && t < now - OLD_ESSAY_DAYS * 86_400_000;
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
// Quote-posts & embed builder
// ---------------------------------------------------------------------------

export function parsePostRefInput(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return null;

  const atMatch = /^at:\/\/([^/\s]+)\/app\.bsky\.feed\.post\/([a-zA-Z0-9._:~-]+)$/.exec(trimmed);
  if (atMatch) {
    return { actor: atMatch[1], rkey: atMatch[2] };
  }

  let u;
  try {
    u = new URL(trimmed);
  } catch {
    const err = new Error("Quote reference must be an at:// post URI or https://bsky.app/profile/.../post/... URL");
    err.status = 400;
    throw err;
  }
  if (u.protocol !== "https:" || (u.hostname !== "bsky.app" && u.hostname !== "www.bsky.app")) {
    const err = new Error("Quote URL must be on bsky.app");
    err.status = 400;
    throw err;
  }
  const webMatch = /^\/profile\/([^/]+)\/post\/([a-zA-Z0-9._:~-]+)\/?$/.exec(u.pathname);
  if (!webMatch) {
    const err = new Error("Quote URL must match https://bsky.app/profile/<handle>/post/<rkey>");
    err.status = 400;
    throw err;
  }
  return { actor: decodeURIComponent(webMatch[1]), rkey: decodeURIComponent(webMatch[2]) };
}

export async function resolveQuoteRef(rawInput, { env = {}, origin, session, fetchFn = fetch, resolveHandleFn = resolveHandle } = {}) {
  const parsed = parsePostRefInput(rawInput);
  if (!parsed) return null;
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const { actor, rkey } = parsed;

  let did;
  if (actor.startsWith("did:")) {
    did = normalizeDid(actor);
    if (!did) {
      const err = new Error(`Unsupported quote DID: ${actor}`);
      err.status = 400;
      throw err;
    }
  } else if (session?.handle && actor.toLowerCase() === String(session.handle).toLowerCase()) {
    did = session.did;
  } else {
    const siteHost = new URL(siteOrigin).hostname.toLowerCase();
    const cleanActor = actor.toLowerCase().replace(/^@/, "");
    if (cleanActor === siteHost && hasPdsBinding(env)) {
      did = `did:web:${siteHost}`;
    } else {
      const handle = normalizeHandle(actor);
      if (!handle) {
        const err = new Error(`Invalid quote handle: ${actor}`);
        err.status = 400;
        throw err;
      }
      const res = await resolveHandleFn(handle, fetchFn ? { fetchFn } : {});
      did = typeof res === "string" ? res : res?.did;
      if (!did) {
        const err = new Error(`Could not resolve handle @${handle}`);
        err.status = 404;
        throw err;
      }
    }
  }

  const atUri = `at://${did}/app.bsky.feed.post/${rkey}`;
  const localDid = `did:web:${new URL(siteOrigin).hostname.toLowerCase()}`;
  if (did === localDid) {
    const stub = pdsStub(env);
    if (stub) {
      try {
        const info = await stub.getRecordInfo(siteOrigin, "app.bsky.feed.post", rkey);
        if (info?.uri && info?.cid) {
          return {
            uri: info.uri,
            cid: info.cid,
            webUrl: `https://bsky.app/profile/${new URL(siteOrigin).hostname}/post/${rkey}`,
            authorHandle: new URL(siteOrigin).hostname,
            authorName: "",
            text: "",
          };
        }
      } finally {
        disposePdsStub(stub);
      }
    }
  }

  let res;
  try {
    res = await fetchFn(`${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(atUri)}`, {
      headers: { Accept: "application/json" },
    });
  } catch (err) {
    const e = new Error(`Failed to fetch quoted post: ${String(err?.message || err)}`);
    e.status = 502;
    throw e;
  }
  if (!res.ok) {
    const e = new Error(`Quoted post lookup failed (HTTP ${res.status})`);
    e.status = res.status >= 400 && res.status < 500 ? res.status : 502;
    throw e;
  }
  const body = await res.json().catch(() => null);
  const post = Array.isArray(body?.posts) ? body.posts[0] : null;
  if (!post?.uri || !post?.cid) {
    const e = new Error(`Quoted post not found: ${atUri}`);
    e.status = 404;
    throw e;
  }
  const authorHandle = String(post.author?.handle || did);
  return {
    uri: post.uri,
    cid: post.cid,
    webUrl: `https://bsky.app/profile/${encodeURIComponent(authorHandle)}/post/${encodeURIComponent(rkey)}`,
    authorHandle,
    authorName: String(post.author?.displayName || ""),
    text: String(post.record?.text || "").slice(0, 300),
  };
}

export function buildPostEmbed({ mediaEmbed, quoteRef } = {}) {
  const hasMedia = Boolean(mediaEmbed && mediaEmbed.$type);
  const hasQuote = Boolean(quoteRef?.uri && quoteRef?.cid);

  if (hasMedia && hasQuote) {
    return {
      embedKind: "recordWithMedia",
      embed: {
        $type: "app.bsky.embed.recordWithMedia",
        record: {
          $type: "app.bsky.embed.record",
          record: { uri: quoteRef.uri, cid: quoteRef.cid },
        },
        media: mediaEmbed,
      },
    };
  }
  if (hasQuote) {
    return {
      embedKind: "record",
      embed: {
        $type: "app.bsky.embed.record",
        record: { uri: quoteRef.uri, cid: quoteRef.cid },
      },
    };
  }
  if (hasMedia) {
    return {
      embedKind: mediaEmbed.$type === "app.bsky.embed.images" ? "images" : "external",
      embed: mediaEmbed,
    };
  }
  return { embedKind: "none", embed: undefined };
}

function validateThreadgateOption(threadgate) {
  const mode = String(threadgate || "everyone").trim() || "everyone";
  if (!THREADGATE_MODES.has(mode)) {
    const err = new Error(`Invalid threadgate mode: ${mode}`);
    err.status = 400;
    throw err;
  }
  return mode;
}

// ---------------------------------------------------------------------------
// D1 ledger helpers
// ---------------------------------------------------------------------------

export function parseMeta(raw) {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function countRows(db) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM bluesky_posts").first();
  return Number(row?.n || 0);
}

export async function seedBlueskyBaseline(env, origin) {
  const db = requireDb(env);
  const [essays, labs] = await Promise.all([loadEssays(env, origin), loadLabs(env, origin)]);
  const catalog = [...essays, ...labs];
  const now = Date.now();
  let seededCount = 0;
  for (let i = 0; i < catalog.length; i += 80) {
    const batch = catalog.slice(i, i + 80);
    const results = await db.batch(
      batch.map((e) =>
        db
          .prepare(
            `INSERT INTO bluesky_posts (href, kind, title, status, embed_kind, attempts, created_at, updated_at)
             VALUES (?, ?, ?, 'seeded', 'none', 0, ?, ?)
             ON CONFLICT(href) DO NOTHING`,
          )
          .bind(e.href, e.kind || "essay", String(e.title || e.href).slice(0, 300), now, now),
      ),
    );
    for (const r of results || []) seededCount += Number(r?.meta?.changes || 0);
  }
  log("seeded", { seededCount, totalEssays: essays.length, totalLabs: labs.length });
  return { ok: true, seededCount, totalEssays: essays.length, totalLabs: labs.length, totalItems: catalog.length };
}

export async function setEssaySkipped(env, origin, href, skipped = true) {
  const db = requireDb(env);
  const catalog = await loadCatalog(env, origin);
  const item = findCatalogItem(catalog, href);
  if (!item) return { ok: false, status: 404, error: `Unknown catalog href: ${href}` };

  const existing = await db.prepare("SELECT href, status FROM bluesky_posts WHERE href = ?").bind(item.href).first();
  if (existing && (existing.status === "posted" || existing.status === "posting")) {
    return { ok: false, status: 409, error: `${item.href} is already '${existing.status}'` };
  }

  const now = Date.now();
  if (skipped) {
    await db
      .prepare(
        `INSERT INTO bluesky_posts (href, kind, title, status, embed_kind, attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'skipped', 'none', 0, ?, ?)
         ON CONFLICT(href) DO UPDATE SET status = 'skipped', kind = excluded.kind, title = excluded.title, updated_at = excluded.updated_at
         WHERE bluesky_posts.status IN ('seeded', 'scheduled', 'skipped', 'failed', 'deleted')`,
      )
      .bind(item.href, item.kind || "essay", String(item.title || item.href).slice(0, 300), now, now)
      .run();
    log("skipped-item", { href: item.href, kind: item.kind });
    return { ok: true, href: item.href, kind: item.kind, status: "skipped" };
  }

  await db
    .prepare("DELETE FROM bluesky_posts WHERE href = ? AND status IN ('skipped', 'seeded', 'scheduled', 'failed', 'deleted')")
    .bind(item.href)
    .run();
  log("unskipped-item", { href: item.href, kind: item.kind });
  return { ok: true, href: item.href, kind: item.kind, status: "ready" };
}

async function claimEssay(db, item, allowed) {
  const now = Date.now();
  const placeholders = allowed.map(() => "?").join(", ");
  const res = await db
    .prepare(
      `INSERT INTO bluesky_posts (href, kind, title, status, embed_kind, attempts, created_at, updated_at)
       VALUES (?, ?, ?, 'posting', 'external', 1, ?, ?)
       ON CONFLICT(href) DO UPDATE SET
         status = 'posting', kind = excluded.kind, title = excluded.title, error = NULL,
         attempts = bluesky_posts.attempts + 1, updated_at = excluded.updated_at
       WHERE bluesky_posts.status IN (${placeholders})`,
    )
    .bind(item.href, item.kind || "essay", String(item.title || item.href).slice(0, 300), now, now, ...allowed)
    .run();
  return Number(res?.meta?.changes || 0) === 1;
}

async function markPosted(db, key, { postText, linkUrl = null, embedKind = "none", uri, cid, webUrl, meta = null }) {
  const now = Date.now();
  const metaJson = meta ? JSON.stringify(meta) : null;
  try {
    await db
      .prepare(
        `UPDATE bluesky_posts
         SET status = 'posted', post_text = ?, link_url = COALESCE(?, link_url), embed_kind = ?,
             at_uri = ?, cid = ?, web_url = ?, meta_json = ?, error = NULL, posted_at = ?, updated_at = ?
         WHERE href = ? AND status = 'posting'`,
      )
      .bind(postText, linkUrl, embedKind, uri, cid, webUrl, metaJson, now, now, key)
      .run();
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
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
}

// Every post in the connected account's own repo.
async function listFeedPosts(session) {
  const records = [];
  let cursor = "";
  do {
    const params = new URLSearchParams({ repo: session.did, collection: "app.bsky.feed.post", limit: "100" });
    if (cursor) params.set("cursor", cursor);
    const path = `/xrpc/com.atproto.repo.listRecords?${params}`;
    const res =
      session.mode === SELF_HOSTED
        ? await session.stub.fetch(new Request(new URL(path, session.origin)))
        : await session.fetch(path, { method: "GET" });
    // Without a complete list, "not found" would be a guess that could double post.
    if (!res.ok) throw new Error(`listRecords failed (HTTP ${res.status})`);
    const page = await res.json();
    if (!Array.isArray(page?.records)) throw new Error("listRecords returned no records array");
    records.push(...page.records);
    cursor = page.cursor || "";
  } while (cursor);
  return records;
}

// When a post was written, from its record key. Unlike createdAt, the key is
// not backdated for older essays.
function writtenAt(uri) {
  const rkey = String(uri).split("/").pop();
  return isValidTid(rkey) ? Number(decodeTid(rkey).timestamp / 1000n) : 0;
}

// The thread that starts at `root`: each post that answers the one before it.
function selfThreadUris(root, records) {
  const next = new Map(
    records.filter((r) => r.value?.reply?.root?.uri === root.uri).map((r) => [r.value.reply.parent?.uri, r.uri]),
  );
  const uris = [root.uri];
  while (next.has(uris.at(-1)) && uris.length < MAX_THREAD_POSTS) uris.push(next.get(uris.at(-1)));
  return uris;
}

// A request that is cut off after claiming an item leaves it 'posting', and
// nothing retries it. The connected account's repo is the authority on whether
// the post exists: if it does, the ledger is completed from it; if not, the
// item becomes 'failed' and can be posted again.
export async function recoverStuckPosts(env, { now = Date.now(), olderThanMs = 10 * 60_000, fetchFn } = {}) {
  const db = requireDb(env);
  const { results: stuck = [] } = await db
    .prepare("SELECT href, title, at_uri, updated_at FROM bluesky_posts WHERE status = 'posting' AND href LIKE '/%' AND updated_at < ?")
    .bind(now - olderThanMs)
    .all();
  const mode = stuck.length ? await authMode(env) : "";
  if (!mode) return { recovered: [], released: [] };

  const session = await openSession(env, mode, { fetchFn });
  try {
    const siteOrigin = oauthClientConfig(env).siteOrigin;
    const records = await listFeedPosts(session);
    const byUrl = new Map();
    for (const rec of records) {
      if (rec.value?.reply) continue;
      const links = [
        rec.value?.embed?.external?.uri,
        rec.value?.embed?.media?.external?.uri,
        ...(rec.value?.facets || []).flatMap((f) => (f.features || []).map((x) => x.uri)),
      ];
      for (const link of new Set(links)) if (link) byUrl.set(link, [...(byUrl.get(link) || []), rec]);
    }

    const recovered = [];
    const released = [];
    for (const row of stuck) {
      // Written to an account that is no longer the connected one: its repo is
      // not the one just listed, so leave the row for /admin/.
      if (row.at_uri && !String(row.at_uri).startsWith(`at://${session.did}/`)) continue;
      // A connected personal account can hold older posts that link to the same
      // essay. Only one written around the attempt can be the interrupted one.
      const rec = (byUrl.get(`${siteOrigin}${row.href}`) || []).findLast(
        (r) => r.uri === row.at_uri || mode === SELF_HOSTED || writtenAt(r.uri) >= Number(row.updated_at) - 60 * 60_000,
      );
      if (rec) {
        await markPosted(db, row.href, {
          postText: String(rec.value?.text || ""),
          linkUrl: `${siteOrigin}${row.href}`,
          embedKind: rec.value?.embed ? "external" : "none",
          uri: rec.uri,
          cid: rec.cid,
          webUrl: webUrlFor(session, rec.uri),
          meta: { recovered: true, threadUris: selfThreadUris(rec, records) },
        });
        recovered.push(row.href);
      } else {
        await markFailed(db, row.href, new Error("Interrupted before the post was created; safe to post again."));
        released.push(row.href);
      }
    }
    log("recovered-stuck", { recovered, released });
    return { recovered, released };
  } finally {
    disposePdsStub(session?.stub);
  }
}
async function markFailed(db, key, err, postText) {
  await db
    .prepare("UPDATE bluesky_posts SET status = 'failed', error = ?, post_text = COALESCE(?, post_text), updated_at = ? WHERE href = ? AND status = 'posting'")
    .bind(String(err?.message || err || "unknown error").slice(0, 500), postText || null, Date.now(), key)
    .run();
}

// The ledger fields for a thread whose first post was created.
function stuckRoot(session, threadUris) {
  return threadUris.length ? { uri: threadUris[0], webUrl: webUrlFor(session, threadUris[0]) } : {};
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

async function invalidateThreadCache(db, href) {
  if (!db || !href || !href.startsWith("/")) return;
  await db.prepare("DELETE FROM bluesky_thread_cache WHERE post = ?").bind(href).run().catch(() => {});
}

// ---------------------------------------------------------------------------
// Standard.site Publication & Document sync (did:web micro-PDS)
// ---------------------------------------------------------------------------

async function buildStandardDocumentRecord(item, publicationUri, { bskyPostRef = null } = {}) {
  const rkey = await deterministicDocTid(item.date, item.href);
  const ymd = String(item.date || "").trim().slice(0, 10);
  const publishedAt = /^\d{4}-\d{2}-\d{2}$/.test(ymd) ? `${ymd}T00:00:00.000Z` : new Date().toISOString();
  const desc = truncateGraphemes(stripHtml(item.hook || item.summary || ""), 500);
  const record = {
    $type: DOCUMENT_COLLECTION,
    site: publicationUri,
    path: item.href,
    title: truncateGraphemes(stripHtml(item.title || item.href), 128),
    publishedAt,
    ...(desc ? { description: desc } : {}),
    ...(bskyPostRef?.uri && bskyPostRef?.cid ? { bskyPostRef: { uri: bskyPostRef.uri, cid: bskyPostRef.cid } } : {}),
  };
  const contentHash = await sha256Hex(JSON.stringify(record));
  return { rkey, record, contentHash };
}

export async function syncStandardDocument(env, { origin, item, bskyPostRef = null, force = false } = {}) {
  const stub = pdsStub(env);
  if (!stub) return { ok: false, skipped: true, reason: "no-pds" };
  try {
    const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
    const db = env?.READER_DB || null;

    const pub = await stub.ensurePublication(siteOrigin);
    const { rkey, record, contentHash } = await buildStandardDocumentRecord(item, pub.uri, { bskyPostRef });
    const existingInfo = await stub.getRecordInfo(siteOrigin, DOCUMENT_COLLECTION, rkey);

    let ledgerRow = null;
    if (db) {
      try {
        ledgerRow = await db.prepare("SELECT * FROM standard_documents WHERE href = ?").bind(item.href).first();
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        return { ok: false, skipped: true, reason: "schema-missing" };
      }
    }

    if (!force && existingInfo?.uri && ledgerRow?.content_hash === contentHash) {
      return {
        ok: true,
        skipped: true,
        atUri: existingInfo.uri,
        cid: existingInfo.cid,
        rkey,
        publicationUri: pub.uri,
      };
    }

    const commitRes = await stub.commitOps(siteOrigin, [
      { action: existingInfo ? "update" : "create", collection: DOCUMENT_COLLECTION, rkey, record },
    ]);
    const res = commitRes?.results?.[0];
    if (!res?.uri || !res?.cid) {
      throw new Error(`Failed to commit Standard.site document for ${item.href}`);
    }

    const now = Date.now();
    if (db) {
      await db
        .prepare(
          `INSERT INTO standard_documents (href, kind, rkey, at_uri, cid, publication_uri, bsky_post_uri, bsky_post_cid, content_hash, synced_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(href) DO UPDATE SET
             kind = excluded.kind,
             rkey = excluded.rkey,
             at_uri = excluded.at_uri,
             cid = excluded.cid,
             publication_uri = excluded.publication_uri,
             bsky_post_uri = excluded.bsky_post_uri,
             bsky_post_cid = excluded.bsky_post_cid,
             content_hash = excluded.content_hash,
             synced_at = excluded.synced_at,
             updated_at = excluded.updated_at`,
        )
        .bind(
          item.href,
          item.kind || "essay",
          rkey,
          res.uri,
          res.cid,
          pub.uri,
          bskyPostRef?.uri || null,
          bskyPostRef?.cid || null,
          contentHash,
          now,
          now,
        )
        .run()
        .catch((err) => {
          if (!isMissingSchemaError(err)) throw err;
        });
      await invalidateThreadCache(db, item.href);
    }

    return {
      ok: true,
      skipped: false,
      atUri: res.uri,
      cid: res.cid,
      rkey,
      publicationUri: pub.uri,
    };
  } finally {
    disposePdsStub(stub);
  }
}
export async function syncAllStandardDocuments(env, { origin, force = false } = {}) {
  const db = requireDb(env);
  const stub = pdsStub(env);
  if (!stub) {
    return { ok: false, status: 503, error: "ATPROTO_PDS Durable Object binding is missing" };
  }
  try {
    const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
    const catalog = await loadCatalog(env, siteOrigin);
    const pub = await stub.ensurePublication(siteOrigin);

    const [ledgerRes, postsRes] = await Promise.all([
      db.prepare("SELECT href, rkey, at_uri, cid, content_hash FROM standard_documents").all().catch((err) => {
        if (isMissingSchemaError(err)) {
          const e = new Error("D1 migration 0013_bluesky_enhancements.sql must be applied before syncing Standard.site documents");
          e.status = 503;
          throw e;
        }
        throw err;
      }),
      db.prepare("SELECT href, at_uri, cid FROM bluesky_posts WHERE status = 'posted' AND at_uri IS NOT NULL").all(),
    ]);

    const ledgerByHref = new Map((ledgerRes.results || []).map((r) => [r.href, r]));
    const postByHref = new Map((postsRes.results || []).map((r) => [r.href, r]));

    const pending = [];
    let skippedCount = 0;

    for (const item of catalog) {
      const postRow = postByHref.get(item.href);
      const bskyPostRef = postRow?.at_uri && postRow?.cid ? { uri: postRow.at_uri, cid: postRow.cid } : null;
      const built = await buildStandardDocumentRecord(item, pub.uri, { bskyPostRef });
      const existingLedger = ledgerByHref.get(item.href);

      let inPds = null;
      if (!force && existingLedger?.content_hash === built.contentHash) {
        inPds = await stub.getRecordInfo(siteOrigin, DOCUMENT_COLLECTION, built.rkey);
        if (inPds?.uri) {
          skippedCount += 1;
          continue;
        }
      } else {
        inPds = await stub.getRecordInfo(siteOrigin, DOCUMENT_COLLECTION, built.rkey);
      }

      pending.push({
        item,
        bskyPostRef,
        action: inPds?.uri ? "update" : "create",
        ...built,
      });
    }

    let syncedCount = 0;
    const now = Date.now();
    for (let i = 0; i < pending.length; i += 50) {
      const chunk = pending.slice(i, i + 50);
      const commitRes = await stub.commitOps(
        siteOrigin,
        chunk.map((p) => ({ action: p.action, collection: DOCUMENT_COLLECTION, rkey: p.rkey, record: p.record })),
      );
      const results = commitRes?.results || [];
      const stmts = [];
      for (let j = 0; j < chunk.length; j += 1) {
        const p = chunk[j];
        const committed = results[j];
        if (!committed?.uri || !committed?.cid) continue;
        syncedCount += 1;
        stmts.push(
          db
            .prepare(
              `INSERT INTO standard_documents (href, kind, rkey, at_uri, cid, publication_uri, bsky_post_uri, bsky_post_cid, content_hash, synced_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(href) DO UPDATE SET
                 kind = excluded.kind,
                 rkey = excluded.rkey,
                 at_uri = excluded.at_uri,
                 cid = excluded.cid,
                 publication_uri = excluded.publication_uri,
                 bsky_post_uri = excluded.bsky_post_uri,
                 bsky_post_cid = excluded.bsky_post_cid,
                 content_hash = excluded.content_hash,
                 synced_at = excluded.synced_at,
                 updated_at = excluded.updated_at`,
            )
            .bind(
              p.item.href,
              p.item.kind || "essay",
              p.rkey,
              committed.uri,
              committed.cid,
              pub.uri,
              p.bskyPostRef?.uri || null,
              p.bskyPostRef?.cid || null,
              p.contentHash,
              now,
              now,
            ),
        );
        stmts.push(db.prepare("DELETE FROM bluesky_thread_cache WHERE post = ?").bind(p.item.href));
      }
      if (stmts.length) await db.batch(stmts);
    }

    const crawl = await maybeRequestCrawl({ mode: SELF_HOSTED, stub, origin: siteOrigin });
    log("synced-standard-docs", { syncedCount, skippedCount, totalCount: catalog.length });
    return {
      ok: true,
      publicationUri: pub.uri,
      syncedCount,
      skippedCount,
      totalCount: catalog.length,
      ...(crawl ? { crawl } : {}),
    };
  } finally {
    disposePdsStub(stub);
  }
}

// ---------------------------------------------------------------------------
// Publish essay or lab (+ optional thread, quote-post, gates, Standard.site)
// ---------------------------------------------------------------------------

async function prepareFollowUpPosts(rawExtraPosts, { resolveHandleFn = resolveHandle, fetchFn } = {}) {
  const list = Array.isArray(rawExtraPosts) ? rawExtraPosts : [];
  const prepared = [];
  for (let i = 0; i < list.length; i += 1) {
    const clean = String(list[i] ?? "").replace(/\r\n?/g, "\n").trim();
    if (!clean) {
      const err = new Error(`Thread post ${i + 2} is empty`);
      err.status = 400;
      throw err;
    }
    const len = graphemeLength(clean);
    if (len > MAX_GRAPHEMES) {
      const err = new Error(`Thread post ${i + 2} is ${len} graphemes (max ${MAX_GRAPHEMES})`);
      err.status = 400;
      throw err;
    }
    const facets = await buildFacets(clean, { resolveHandleFn, fetchFn });
    prepared.push({ text: clean, graphemes: len, bytes: utf8Length(clean), facets });
  }
  return prepared;
}

export async function publishEssay(
  env,
  {
    origin,
    href,
    text: customText,
    posts,
    extraPosts = [],
    includeCard = true,
    quote = "",
    threadgate = "everyone",
    disableQuotes = false,
    force = false,
    dryRun = false,
    createdAt = null,
    keepOldDate = false,
    allowedStatuses = null,
    catalog: preloadedCatalog = null,
    fetchFn,
    resolveHandleFn = resolveHandle,
  } = {},
) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const catalog = Array.isArray(preloadedCatalog) ? preloadedCatalog : await loadCatalog(env, siteOrigin);
  const item = findCatalogItem(catalog, href);
  // Backfilled posts keep the essay's publish date as createdAt; Bluesky
  // sorts on the earlier of createdAt and indexedAt, so they land in the
  // profile's history and not at the top of followers' timelines.
  let backdatedMs = null;
  const requestedDate = createdAt || (keepOldDate && isOldEssay(item) ? backfillTimestamp(item.date) : null);
  if (requestedDate) {
    const t = Date.parse(String(requestedDate));
    if (!Number.isFinite(t)) return { ok: false, status: 400, error: `Invalid createdAt: ${createdAt}` };
    backdatedMs = Math.min(t, Date.now());
  }
  const postTimestamp = (offsetMs = 0) =>
    new Date(backdatedMs !== null ? backdatedMs + offsetMs : Date.now()).toISOString();
  if (!item) return { ok: false, status: 404, error: `Unknown catalog href: ${href}` };

  const gateMode = validateThreadgateOption(threadgate);
  const threadArray = Array.isArray(posts) ? posts : null;
  const leadOverride = customText !== undefined ? customText : threadArray?.[0];
  const rawFollowUps = [...(threadArray ? threadArray.slice(1) : []), ...(Array.isArray(extraPosts) ? extraPosts : [])];
  if (1 + rawFollowUps.length > MAX_THREAD_POSTS) {
    return { ok: false, status: 400, error: `Threads are limited to ${MAX_THREAD_POSTS} posts` };
  }

  const composed = await composeEssayPost(item, { env, customText: leadOverride, resolveHandleFn, fetchFn });
  const followUps = await prepareFollowUpPosts(rawFollowUps, { resolveHandleFn, fetchFn });

  let quoteRef = null;
  if (typeof quote === "string" && quote.trim()) {
    quoteRef = await resolveQuoteRef(quote, { env, origin: siteOrigin, fetchFn, resolveHandleFn });
  }

  const previewMedia = includeCard ? composed.embed : null;
  const previewBuilt = buildPostEmbed({ mediaEmbed: previewMedia, quoteRef });
  const existing = await db.prepare("SELECT * FROM bluesky_posts WHERE href = ?").bind(item.href).first();

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      existing: existing || null,
      preview: {
        href: composed.href,
        kind: item.kind,
        text: composed.text,
        graphemes: composed.graphemes,
        bytes: composed.bytes,
        facets: composed.facets,
        embed: previewBuilt.embed || null,
        embedKind: previewBuilt.embedKind,
        quote: quoteRef,
        threadgate: gateMode,
        disableQuotes: Boolean(disableQuotes),
        posts: [
          { text: composed.text, graphemes: composed.graphemes, bytes: composed.bytes, facets: composed.facets },
          ...followUps,
        ],
        thumbPath: includeCard ? item.ogThumbPath : null,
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
      error: `${item.href} is already '${existing.status}'${existing.web_url ? ` (${existing.web_url})` : ""}; pass force: true to repost`,
      existing,
    };
  }

  if ((await countRows(db)) === 0) {
    await seedBlueskyBaseline(env, siteOrigin);
  }

  const allowed = Array.isArray(allowedStatuses)
    ? allowedStatuses
    : force
      ? ["seeded", "scheduled", "skipped", "failed", "deleted", "posted", "posting"]
      : ["seeded", "scheduled", "skipped", "failed", "deleted"];
  if (!(await claimEssay(db, item, allowed))) {
    return { ok: false, status: 409, error: `${item.href} is currently being posted or not eligible` };
  }

  let session;
  const state = { recordAttempted: false, recordCreated: false };
  try {
    let result;
    let gates = { threadgateUri: null, postgateUri: null };
    let threadUris = [];
    let finalEmbedKind = previewBuilt.embedKind;
    try {
      session = await openSession(env, mode, { fetchFn });
      let thumbPath = null;
      let mediaEmbed = null;
      if (includeCard) {
        const external = { ...composed.embed.external };
        const thumb = await loadEssayThumb(env, siteOrigin, item.href);
        if (thumb.ok) {
          external.thumb = await uploadSessionBlob(session, session.origin || siteOrigin, thumb.mimeType, thumb.bytes);
          thumbPath = thumb.path;
        }
        mediaEmbed = { $type: "app.bsky.embed.external", external };
      }
      const built = buildPostEmbed({ mediaEmbed, quoteRef });
      finalEmbedKind = built.embedKind;

      const record = {
        $type: "app.bsky.feed.post",
        text: composed.text,
        ...(composed.facets.length ? { facets: composed.facets } : {}),
        ...(built.embed ? { embed: built.embed } : {}),
        createdAt: postTimestamp(0),
        langs: ["en"],
      };

      const root = await commitFeedPost(session, record, state);
      threadUris = [root.uri];
      let prev = root;
      for (const part of followUps) {
        const replyRec = {
          $type: "app.bsky.feed.post",
          text: part.text,
          ...(part.facets.length ? { facets: part.facets } : {}),
          reply: {
            root: { uri: root.uri, cid: root.cid },
            parent: { uri: prev.uri, cid: prev.cid },
          },
          createdAt: postTimestamp(threadUris.length * 1000),
          langs: ["en"],
        };
        const nextRef = await commitFeedPost(session, replyRec, state);
        threadUris.push(nextRef.uri);
        prev = nextRef;
      }

      gates = await applyPostGates(session, root.uri, {
        threadgate: gateMode,
        disableQuotes: Boolean(disableQuotes),
      });

      result = { uri: root.uri, cid: root.cid, webUrl: webUrlFor(session, root.uri), thumbPath };
    } catch (err) {
      const message = String(err?.message || err);
      if (publishMayExist(state, err)) {
        const note = threadUris.length
          ? `the post is live but a later step failed; verify before forcing repost: ${message}`
          : `ambiguous publish failure; verify before forcing repost: ${message}`;
        await markStuck(db, item.href, note, composed.text, stuckRoot(session, threadUris)).catch(() => {});
        log("stuck", { href: item.href, error: message });
        return { ok: false, status: 502, error: note };
      }
      await markFailed(db, item.href, err, composed.text).catch(() => {});
      log("failed", { href: item.href, error: message });
      return { ok: false, status: err?.status || 502, error: message };
    }

    try {
      await markPosted(db, item.href, {
        postText: composed.text,
        linkUrl: composed.url,
        embedKind: finalEmbedKind,
        uri: result.uri,
        cid: result.cid,
        webUrl: result.webUrl,
        meta: {
          kind: item.kind,
          threadUris,
          ...(quoteRef ? { quoteUri: quoteRef.uri } : {}),
          threadgate: gateMode,
          disableQuotes: Boolean(disableQuotes),
          ...(backdatedMs !== null ? { backdatedTo: new Date(backdatedMs).toISOString() } : {}),
          ...(gates.threadgateUri ? { threadgateUri: gates.threadgateUri } : {}),
          ...(gates.postgateUri ? { postgateUri: gates.postgateUri } : {}),
        },
      });
    } catch (writeErr) {
      const note = `posted (${result.webUrl}) but D1 write failed: ${String(writeErr?.message || writeErr)}`;
      await markStuck(db, item.href, note, composed.text, result).catch(() => {});
      return { ok: false, status: 502, error: note };
    }

    await invalidateThreadCache(db, item.href);
    let standardDocument = null;
    try {
      standardDocument = await syncStandardDocument(env, {
        origin: siteOrigin,
        item,
        bskyPostRef: result.uri && result.cid ? { uri: result.uri, cid: result.cid } : null,
      });
    } catch (syncErr) {
      log("standard-doc-sync-error", { href: item.href, error: String(syncErr?.message || syncErr) });
    }

    const crawl = await maybeRequestCrawl(session);
    log("posted-item", { href: item.href, kind: item.kind, atUri: result.uri, threadLength: threadUris.length });
    return {
      ok: true,
      entry: {
        href: item.href,
        kind: item.kind || "essay",
        title: item.title,
        atUri: result.uri,
        cid: result.cid,
        webUrl: result.webUrl,
        thumbPath: result.thumbPath,
        embedKind: finalEmbedKind,
        threadUris,
        ...(gates.threadgateUri ? { threadgateUri: gates.threadgateUri } : {}),
        ...(gates.postgateUri ? { postgateUri: gates.postgateUri } : {}),
        text: composed.text,
        facets: composed.facets,
        ...(standardDocument?.ok ? { standardDocument } : {}),
      },
      ...(crawl ? { crawl } : {}),
    };
  } finally {
    disposePdsStub(session?.stub);
  }
}

// ---------------------------------------------------------------------------
// Publish custom post (single or thread + external card / 1-4 images / quote)
// ---------------------------------------------------------------------------

function normalizeBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

export async function publishCustomPost(
  env,
  {
    origin,
    text,
    posts,
    embed = { type: "none" },
    quote = "",
    threadgate = "everyone",
    disableQuotes = false,
    dryRun = false,
    fetchFn,
    resolveHandleFn = resolveHandle,
  } = {},
) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const gateMode = validateThreadgateOption(threadgate);

  const rawPosts = Array.isArray(posts) && posts.length > 0 ? posts : [text];
  if (rawPosts.length > MAX_THREAD_POSTS) {
    return { ok: false, status: 400, error: `Threads are limited to ${MAX_THREAD_POSTS} posts` };
  }

  const postInputs = [];
  for (let i = 0; i < rawPosts.length; i += 1) {
    const clean = String(rawPosts[i] ?? "").replace(/\r\n?/g, "\n").trim();
    if (!clean) {
      return { ok: false, status: 400, error: i === 0 ? "Post text is required" : `Thread post ${i + 1} is empty` };
    }
    const gLen = graphemeLength(clean);
    if (gLen > MAX_GRAPHEMES) {
      return {
        ok: false,
        status: 400,
        error: `${i === 0 ? "Post" : `Thread post ${i + 1}`} text is ${gLen} graphemes (max ${MAX_GRAPHEMES})`,
      };
    }
    postInputs.push({ text: clean, graphemes: gLen, bytes: utf8Length(clean) });
  }
  const cleanText = postInputs[0].text;
  const gLen = postInputs[0].graphemes;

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

  let quoteRef = null;
  if (typeof quote === "string" && quote.trim()) {
    quoteRef = await resolveQuoteRef(quote, { env, origin: siteOrigin, fetchFn, resolveHandleFn });
  }

  const computedPosts = [];
  for (const p of postInputs) {
    computedPosts.push({
      ...p,
      facets: await buildFacets(p.text, { resolveHandleFn, fetchFn }),
    });
  }
  const facets = computedPosts[0].facets;

  const previewMedia =
    embedType === "external"
      ? {
          $type: "app.bsky.embed.external",
          external: {
            uri: validatedExternal.uri,
            title: validatedExternal.title,
            description: validatedExternal.description,
            thumb: validatedExternal.thumb
              ? { path: validatedExternal.thumb.path, size: validatedExternal.thumb.size, mimeType: validatedExternal.thumb.mimeType }
              : null,
          },
        }
      : embedType === "images"
        ? {
            $type: "app.bsky.embed.images",
            images: validatedImages.map((im) => ({
              alt: im.alt,
              mimeType: im.mimeType,
              size: im.size,
              ...(im.aspectRatio ? { aspectRatio: im.aspectRatio } : {}),
            })),
          }
        : null;
  const previewBuilt = buildPostEmbed({ mediaEmbed: previewMedia, quoteRef });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        text: cleanText,
        graphemes: gLen,
        bytes: utf8Length(cleanText),
        facets,
        embed: previewBuilt.embed || null,
        embedKind: previewBuilt.embedKind,
        quote: quoteRef,
        threadgate: gateMode,
        disableQuotes: Boolean(disableQuotes),
        posts: computedPosts,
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
    .bind(key, titleSummary, cleanText, linkUrl, previewBuilt.embedKind, now, now)
    .run();

  let session;
  const state = { recordAttempted: false, recordCreated: false };
  try {
    let result;
    let gates = { threadgateUri: null, postgateUri: null };
    let threadUris = [];
    let finalEmbedKind = previewBuilt.embedKind;
    try {
      session = await openSession(env, mode, { fetchFn });
      let mediaEmbed = null;
      if (embedType === "external") {
        const external = { uri: validatedExternal.uri, title: validatedExternal.title, description: validatedExternal.description };
        if (validatedExternal.thumb) {
          external.thumb = await uploadSessionBlob(session, session.origin || siteOrigin, validatedExternal.thumb.mimeType, validatedExternal.thumb.bytes);
        }
        mediaEmbed = { $type: "app.bsky.embed.external", external };
      } else if (embedType === "images") {
        const images = [];
        for (const im of validatedImages) {
          const blob = await uploadSessionBlob(session, session.origin || siteOrigin, im.mimeType, im.bytes);
          images.push({ image: blob, alt: im.alt, ...(im.aspectRatio ? { aspectRatio: im.aspectRatio } : {}) });
        }
        mediaEmbed = { $type: "app.bsky.embed.images", images };
      }

      const built = buildPostEmbed({ mediaEmbed, quoteRef });
      finalEmbedKind = built.embedKind;

      const rootRecord = {
        $type: "app.bsky.feed.post",
        text: computedPosts[0].text,
        ...(computedPosts[0].facets.length ? { facets: computedPosts[0].facets } : {}),
        ...(built.embed ? { embed: built.embed } : {}),
        createdAt: new Date().toISOString(),
        langs: ["en"],
      };

      const root = await commitFeedPost(session, rootRecord, state);
      threadUris = [root.uri];
      let prev = root;
      for (let i = 1; i < computedPosts.length; i += 1) {
        const part = computedPosts[i];
        const replyRec = {
          $type: "app.bsky.feed.post",
          text: part.text,
          ...(part.facets.length ? { facets: part.facets } : {}),
          reply: {
            root: { uri: root.uri, cid: root.cid },
            parent: { uri: prev.uri, cid: prev.cid },
          },
          createdAt: new Date().toISOString(),
          langs: ["en"],
        };
        const nextRef = await commitFeedPost(session, replyRec, state);
        threadUris.push(nextRef.uri);
        prev = nextRef;
      }

      gates = await applyPostGates(session, root.uri, {
        threadgate: gateMode,
        disableQuotes: Boolean(disableQuotes),
      });

      result = { uri: root.uri, cid: root.cid, webUrl: webUrlFor(session, root.uri) };
    } catch (err) {
      const message = String(err?.message || err);
      if (publishMayExist(state, err)) {
        const note = threadUris.length
          ? `the post is live but a later step failed: ${message}`
          : `ambiguous publish failure; post may exist on Bluesky: ${message}`;
        await markStuck(db, key, note, cleanText, stuckRoot(session, threadUris)).catch(() => {});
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
        embedKind: finalEmbedKind,
        uri: result.uri,
        cid: result.cid,
        webUrl: result.webUrl,
        meta: {
          kind: "custom",
          threadUris,
          ...(quoteRef ? { quoteUri: quoteRef.uri } : {}),
          threadgate: gateMode,
          disableQuotes: Boolean(disableQuotes),
          ...(gates.threadgateUri ? { threadgateUri: gates.threadgateUri } : {}),
          ...(gates.postgateUri ? { postgateUri: gates.postgateUri } : {}),
        },
      });
    } catch (writeErr) {
      const note = `posted (${result.webUrl}) but D1 write failed: ${String(writeErr?.message || writeErr)}`;
      await markStuck(db, key, note, cleanText, result).catch(() => {});
      return { ok: false, status: 502, error: note };
    }

    const crawl = await maybeRequestCrawl(session);
    log("posted-custom", { key, atUri: result.uri, embedKind: finalEmbedKind, threadLength: threadUris.length });
    return {
      ok: true,
      entry: {
        href: key,
        kind: "custom",
        title: titleSummary,
        atUri: result.uri,
        cid: result.cid,
        webUrl: result.webUrl,
        embedKind: finalEmbedKind,
        threadUris,
        ...(gates.threadgateUri ? { threadgateUri: gates.threadgateUri } : {}),
        ...(gates.postgateUri ? { postgateUri: gates.postgateUri } : {}),
        text: cleanText,
        facets,
      },
      ...(crawl ? { crawl } : {}),
    };
  } finally {
    disposePdsStub(session?.stub);
  }
}

// ---------------------------------------------------------------------------
// Delete / unpublish Bluesky post (thread + gates cleanup)
// ---------------------------------------------------------------------------

export async function deletePublishedPost(env, { origin, href, fetchFn } = {}) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const rawHref = String(href || "").trim();
  if (!rawHref) return { ok: false, status: 400, error: "href is required" };
  const lookupHref = rawHref.startsWith("custom:") ? rawHref : normalizePostPath(rawHref) || rawHref;

  let row;
  try {
    row = await db
      .prepare("SELECT href, kind, status, at_uri, cid, meta_json FROM bluesky_posts WHERE href = ?")
      .bind(lookupHref)
      .first();
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    row = await db
      .prepare("SELECT href, kind, status, at_uri, cid FROM bluesky_posts WHERE href = ?")
      .bind(lookupHref)
      .first();
  }

  if (!row) return { ok: false, status: 404, error: `Unknown post entry: ${lookupHref}` };
  if (!row.at_uri || !["posted", "posting"].includes(row.status)) {
    return { ok: false, status: 409, error: `${row.href} is '${row.status}' and has no published ATProto record` };
  }

  const mode = await authMode(env);
  if (!mode) {
    return { ok: false, status: 503, error: "Bluesky publisher is not configured" };
  }

  const session = await openSession(env, mode, { fetchFn });
  try {
    let meta = {};
    if (row.meta_json) {
      try {
        meta = JSON.parse(row.meta_json) || {};
      } catch {
        meta = {};
      }
    }

    const targetUris = [];
    const seen = new Set();
    const pushUri = (u) => {
      if (typeof u === "string" && u.startsWith("at://") && !seen.has(u)) {
        seen.add(u);
        targetUris.push(u);
      }
    };
    pushUri(meta.threadgateUri);
    pushUri(meta.postgateUri);
    const threadList = Array.isArray(meta.threadUris) ? [...meta.threadUris].reverse() : [];
    for (const u of threadList) pushUri(u);
    pushUri(row.at_uri);

    const parsedTargets = targetUris.map((u) => ({ uri: u, parts: parseAtUriParts(u) })).filter((t) => t.parts);
    if (!parsedTargets.length) {
      return { ok: false, status: 400, error: `Malformed at_uri: ${row.at_uri}` };
    }
    const ownerMismatch = parsedTargets.find((t) => t.parts.did !== session.did);
    if (ownerMismatch) {
      return {
        ok: false,
        status: 409,
        error: `Record belongs to ${ownerMismatch.parts.did}, but active publisher is ${session.did}`,
      };
    }

    const deletedUris = [];
    if (session.mode === SELF_HOSTED) {
      const ops = [];
      for (const t of parsedTargets) {
        const exists = await session.stub.getRecordInfo(siteOrigin, t.parts.collection, t.parts.rkey);
        if (exists?.uri) {
          ops.push({ action: "delete", collection: t.parts.collection, rkey: t.parts.rkey });
          deletedUris.push(t.uri);
        }
      }
      if (ops.length) {
        await session.stub.commitOps(siteOrigin, ops);
      }
    } else {
      for (const t of parsedTargets) {
        const res = await session.fetch("/xrpc/com.atproto.repo.deleteRecord", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ repo: session.did, collection: t.parts.collection, rkey: t.parts.rkey }),
        });
        if (res.ok || res.status === 404) {
          deletedUris.push(t.uri);
          continue;
        }
        const errBody = await res.clone().json().catch(() => null);
        if (res.status === 400 && /not\s*found/i.test(String(errBody?.error || errBody?.message || ""))) {
          deletedUris.push(t.uri);
          continue;
        }
        throw await xrpcError(res, "deleteRecord");
      }
    }

    const now = Date.now();
    await db
      .prepare("UPDATE bluesky_posts SET status = 'deleted', error = NULL, updated_at = ? WHERE href = ?")
      .bind(now, row.href)
      .run();

    await invalidateThreadCache(db, row.href);
    if (row.href.startsWith("/")) {
      try {
        const catalog = await loadCatalog(env, siteOrigin);
        const item = findCatalogItem(catalog, row.href);
        if (item) {
          const docRow = await db.prepare("SELECT href FROM standard_documents WHERE href = ?").bind(row.href).first().catch(() => null);
          if (docRow) {
            await syncStandardDocument(env, { origin: siteOrigin, item, bskyPostRef: null, force: true });
          }
        }
      } catch {
        // Best-effort Standard.site ref cleanup.
      }
    }

    const crawl = await maybeRequestCrawl(session);
    log("deleted-post", { href: row.href, deletedUris });
    return { ok: true, href: row.href, deletedUris, ...(crawl ? { crawl } : {}) };
  } finally {
    disposePdsStub(session?.stub);
  }
}

// ---------------------------------------------------------------------------
// Composer drafts CRUD (bluesky_drafts)
// ---------------------------------------------------------------------------

export async function listBlueskyDrafts(env) {
  const db = requireDb(env);
  try {
    const { results = [] } = await db
      .prepare("SELECT id, title, payload, created_at, updated_at FROM bluesky_drafts ORDER BY updated_at DESC LIMIT ?")
      .bind(MAX_DRAFTS)
      .all();
    return results.map((r) => {
      let data = {};
      try {
        data = JSON.parse(r.payload) || {};
      } catch {
        data = {};
      }
      return {
        id: r.id,
        title: r.title,
        data,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });
  } catch (err) {
    if (isMissingSchemaError(err)) return [];
    throw err;
  }
}

export async function saveBlueskyDraft(env, { id, title, data } = {}) {
  const db = requireDb(env);
  if (!data || typeof data !== "object") {
    return { ok: false, status: 400, error: "Draft payload object is required" };
  }
  const posts = Array.isArray(data.posts)
    ? data.posts.slice(0, MAX_THREAD_POSTS).map((p) => String(p ?? "").slice(0, 2000))
    : [String(data.text ?? "").slice(0, 2000)];
  const sanitized = {
    posts,
    embedType: ["none", "external", "images"].includes(data.embedType) ? data.embedType : "none",
    essayPath: String(data.essayPath || "").slice(0, 300),
    linkUrl: String(data.linkUrl || "").slice(0, 1000),
    title: String(data.title || "").slice(0, 200),
    description: String(data.description || "").slice(0, 500),
    quoteInput: String(data.quoteInput || "").slice(0, 500),
    threadgate: THREADGATE_MODES.has(data.threadgate) ? data.threadgate : "everyone",
    disableQuotes: Boolean(data.disableQuotes),
  };
  const payload = JSON.stringify(sanitized);
  if (utf8Length(payload) > MAX_DRAFT_PAYLOAD_BYTES) {
    return { ok: false, status: 400, error: "Draft payload too large" };
  }

  const draftId = typeof id === "string" && /^[a-zA-Z0-9_-]{4,64}$/.test(id.trim()) ? id.trim() : `draft_${randomToken(8)}`;
  const rawTitle = String(title || sanitized.posts[0]?.split(/\r?\n/)[0] || sanitized.title || "Untitled draft").trim();
  const cleanTitle = truncateGraphemes(rawTitle || "Untitled draft", 80);
  const now = Date.now();

  await db
    .prepare(
      `INSERT INTO bluesky_drafts (id, title, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, payload = excluded.payload, updated_at = excluded.updated_at`,
    )
    .bind(draftId, cleanTitle, payload, now, now)
    .run();

  return {
    ok: true,
    draft: { id: draftId, title: cleanTitle, data: sanitized, updatedAt: now },
  };
}

export async function deleteBlueskyDraft(env, id) {
  const db = requireDb(env);
  const draftId = String(id || "").trim();
  if (!draftId) return { ok: false, status: 400, error: "Draft id is required" };
  const res = await db.prepare("DELETE FROM bluesky_drafts WHERE id = ?").bind(draftId).run();
  return { ok: true, id: draftId, deleted: Number(res?.meta?.changes || 0) > 0 };
}

// ---------------------------------------------------------------------------
// Admin status dashboard payload
// ---------------------------------------------------------------------------

export async function getBlueskyStatus(env, origin) {
  const db = requireDb(env);
  const siteOrigin = origin || oauthClientConfig(env).siteOrigin;
  const [essays, labs] = await Promise.all([loadEssays(env, siteOrigin), loadLabs(env, siteOrigin)]);
  const catalog = [...essays, ...labs].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  let historyRes;
  try {
    historyRes = await db
      .prepare(
        `SELECT href, kind, title, status, post_text, link_url, embed_kind, at_uri, web_url, meta_json, error, attempts, posted_at, updated_at
         FROM bluesky_posts
         WHERE status IN ('posted', 'failed', 'posting', 'skipped', 'deleted')
         ORDER BY COALESCE(posted_at, updated_at) DESC LIMIT 50`,
      )
      .all();
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    historyRes = await db
      .prepare(
        `SELECT href, kind, title, status, post_text, link_url, embed_kind, at_uri, web_url, error, attempts, posted_at, updated_at
         FROM bluesky_posts
         WHERE status IN ('posted', 'failed', 'posting', 'skipped', 'deleted')
         ORDER BY COALESCE(posted_at, updated_at) DESC LIMIT 50`,
      )
      .all();
  }

  const [countRes, allRowsRes, stdRes, drafts] = await Promise.all([
    db.prepare("SELECT status, COUNT(*) AS n FROM bluesky_posts GROUP BY status").all(),
    db.prepare("SELECT * FROM bluesky_posts").all(),
    db
      .prepare("SELECT href, at_uri, rkey, synced_at FROM standard_documents")
      .all()
      .catch((err) => {
        if (isMissingSchemaError(err)) return { results: [] };
        throw err;
      }),
    listBlueskyDrafts(env),
  ]);

  const counts = { seeded: 0, skipped: 0, posting: 0, posted: 0, failed: 0, deleted: 0, ready: 0 };
  for (const r of countRes.results || []) counts[r.status] = Number(r.n || 0);

  const byHref = new Map((allRowsRes.results || []).map((r) => [r.href, r]));
  const stdByHref = new Map((stdRes.results || []).map((r) => [r.href, r]));
  const baselineSeeded = (allRowsRes.results || []).some((r) => r.kind === "essay" || r.kind === "lab");

  const readyItems = [];
  for (const item of catalog) {
    const row = byHref.get(item.href);
    // Labs are never posted automatically, so unposted labs ('seeded' back
    // catalog included) stay in the ready queue until published or skipped.
    const unpostedLab = item.kind === "lab" && row?.status === "seeded";
    if (!row || row.status === "failed" || row.status === "scheduled" || unpostedLab) {
      const composed = await composeEssayPost(item, { env, resolveHandleFn: null });
      readyItems.push({
        href: item.href,
        kind: item.kind,
        title: item.title,
        date: item.date,
        track: item.track || null,
        url: composed.url,
        ogThumbPath: item.ogThumbPath,
        status: row ? row.status : "new",
        attempts: Number(row?.attempts || 0),
        error: row?.error || null,
        suggestedText: row?.status === "scheduled" && row.post_text ? row.post_text : composed.text,
        graphemes: composed.graphemes,
        keepsDate: isOldEssay(item) ? String(item.date).slice(0, 10) : null,
        postAfter: row?.status === "scheduled" ? parseMeta(row.meta_json)?.postAfter || null : null,
        cardTitle: composed.embed.external.title,
        cardDescription: composed.embed.external.description,
      });
    }
  }
  counts.ready = readyItems.length;

  const atproto = await getAtprotoStatus(env);
  const oauth = atproto.oauth;
  const stub = pdsStub(env);
  let selfHosted = null;
  if (stub) {
    try {
      selfHosted = { available: true, ...(await stub.getIdentity(siteOrigin)) };
    } catch (err) {
      selfHosted = { available: false, error: String(err?.message || err) };
    } finally {
      disposePdsStub(stub);
    }
  }
  const mode = oauth.connected ? "oauth" : !wantsExternal(env) && selfHosted?.available ? SELF_HOSTED : "";
  if (selfHosted) selfHosted.active = mode === SELF_HOSTED;
  const labels = {
    oauth: "ATProto OAuth (DPoP)",
    [SELF_HOSTED]: "Self-hosted ATProto micro-PDS",
  };

  const mapCatalogRow = (e) => {
    const row = byHref.get(e.href);
    const std = stdByHref.get(e.href);
    return {
      href: e.href,
      kind: e.kind,
      title: e.title,
      date: e.date,
      track: e.track || null,
      url: e.url,
      ogThumbPath: e.ogThumbPath,
      status: row?.status || "new",
      webUrl: row?.web_url || null,
      standardDocUri: std?.at_uri || null,
    };
  };

  const history = (historyRes.results || []).map((r) => {
    let meta = null;
    if (r.meta_json) {
      try {
        meta = JSON.parse(r.meta_json);
      } catch {
        meta = null;
      }
    }
    return { ...r, meta };
  });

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
    totalLabs: labs.length,
    totalItems: catalog.length,
    counts,
    ready: readyItems,
    history,
    essays: essays.map(mapCatalogRow),
    catalog: catalog.map(mapCatalogRow),
    drafts,
    standardDocs: {
      publicationUri: selfHosted?.publicationUri || null,
      syncedCount: stdByHref.size,
      totalCount: catalog.length,
    },
  };
}
