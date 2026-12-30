// Live Bluesky thread, quote-post, and Constellation/AppView network mention
// aggregator for essays and labs, backed by D1 cache (`bluesky_thread_cache`).

import { oauthClientConfig } from "./atproto-oauth.js";
import { DOCUMENT_COLLECTION } from "./bluesky.js";
import { normalizePostPath } from "./reader.js";

export const PUBLIC_APPVIEW = "https://public.api.bsky.app";
export const CONSTELLATION_BASE = "https://constellation.microcosm.blue";
// public.api.bsky.app answers searchPosts with 403; this host serves it.
const SEARCH_APPVIEW = "https://api.bsky.app";
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const ERROR_CACHE_TTL_MS = 2 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 4500;
export const MAX_THREAD_REPLIES = 50;
export const MAX_QUOTES = 20;
export const MAX_MENTIONS = 20;
export const MAX_MENTION_THREADS = 5;

const USER_AGENT = "aifocus-site (+https://aifoc.us)";
const ALLOWED_AVATAR_HOSTS = new Set(["cdn.bsky.app"]);

// AbortSignal.timeout takes a positive integer, so clamp a request timeout to
// the time left in an overall budget shared with the caller. A non-finite
// remaining time means no budget (use the ceiling), and the result is never
// below 1 ms or above the ceiling.
export function clampTimeoutMs(ceilingMs, remainingMs) {
  const ceiling = Number(ceilingMs);
  const cap = Number.isFinite(ceiling) ? ceiling : FETCH_TIMEOUT_MS;
  const left = Number(remainingMs);
  if (!Number.isFinite(left)) return Math.max(1, Math.floor(cap));
  return Math.max(1, Math.floor(Math.min(cap, left)));
}

function isMissingSchemaError(err) {
  return /no such (?:table|column)|has no column named/i.test(String(err?.message || err));
}

function nonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function sanitizeAvatarUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return null;
    if (!ALLOWED_AVATAR_HOSTS.has(u.hostname.toLowerCase())) return null;
    return u.href;
  } catch {
    return null;
  }
}

function parseAtUri(uri) {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(String(uri || "").trim());
  if (!m) return null;
  return { did: m[1], collection: m[2], rkey: m[3] };
}

export function sanitizeBskyPost(postView) {
  const parsed = parseAtUri(postView?.uri);
  if (!parsed || parsed.collection !== "app.bsky.feed.post") return null;

  const did = String(postView?.author?.did || parsed.did || "").trim();
  const handle = String(postView?.author?.handle || "").trim();
  const actorSegment = handle && handle !== "handle.invalid" ? handle : did;
  const displayName = String(postView?.author?.displayName || "").trim().slice(0, 120);
  const name = displayName || (handle && handle !== "handle.invalid" ? `@${handle}` : did);
  const profileUrl = actorSegment ? `https://bsky.app/profile/${encodeURIComponent(actorSegment)}` : null;
  const webUrl = actorSegment
    ? `https://bsky.app/profile/${encodeURIComponent(actorSegment)}/post/${encodeURIComponent(parsed.rkey)}`
    : null;

  const record = postView?.record && typeof postView.record === "object" ? postView.record : {};
  const createdAt = typeof record.createdAt === "string"
    ? record.createdAt
    : typeof postView?.indexedAt === "string"
      ? postView.indexedAt
      : null;

  return {
    uri: postView.uri,
    cid: typeof postView.cid === "string" ? postView.cid : null,
    webUrl,
    text: String(record.text || "").slice(0, 1000),
    createdAt,
    likeCount: nonNegInt(postView.likeCount),
    repostCount: nonNegInt(postView.repostCount),
    replyCount: nonNegInt(postView.replyCount),
    quoteCount: nonNegInt(postView.quoteCount),
    author: {
      did,
      handle: handle || null,
      displayName: displayName || null,
      name,
      profileUrl,
      avatarUrl: sanitizeAvatarUrl(postView?.author?.avatar),
    },
  };
}

function extractReplies(node, depth = 0, state = { remaining: MAX_THREAD_REPLIES, seen: new Set() }) {
  if (!node || !Array.isArray(node.replies) || depth >= 4 || state.remaining <= 0) return [];

  const children = node.replies
    .filter((child) => child && typeof child === "object" && child.post?.uri && parseAtUri(child.post.uri))
    .sort((a, b) => {
      const scoreB = nonNegInt(b.post.likeCount) + nonNegInt(b.post.replyCount);
      const scoreA = nonNegInt(a.post.likeCount) + nonNegInt(a.post.replyCount);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return String(a.post.record?.createdAt || "").localeCompare(String(b.post.record?.createdAt || ""));
    });

  const out = [];
  for (const child of children) {
    if (state.remaining <= 0) break;
    const item = sanitizeBskyPost(child.post);
    if (!item || state.seen.has(item.uri)) continue;
    state.seen.add(item.uri);
    state.remaining -= 1;
    out.push({
      ...item,
      replies: extractReplies(child, depth + 1, state),
    });
  }
  return out;
}

function collectReplyUris(replies, set = new Set()) {
  for (const r of replies) {
    set.add(r.uri);
    if (Array.isArray(r.replies)) collectReplyUris(r.replies, set);
  }
  return set;
}

async function fetchJsonBounded(url, fetchFn, timeoutMs = FETCH_TIMEOUT_MS) {
  const init = {
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
  };
  if (typeof AbortSignal?.timeout === "function") {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  const res = await fetchFn(url, init);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return res.json();
}

function postMentionsCanonicalUrl(postView, siteHost, postPath) {
  const cleanPath = postPath.replace(/\/+$/, "");
  const escapedHost = siteHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedPath = cleanPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const urlRe = new RegExp(`https?:\\/\\/(?:www\\.)?${escapedHost}${escapedPath}(?:\\/|\\?|#|$)`, "i");

  const checkUri = (u) => typeof u === "string" && urlRe.test(u);
  if (checkUri(postView?.embed?.external?.uri)) return true;
  if (checkUri(postView?.embed?.media?.external?.uri)) return true;

  const facets = Array.isArray(postView?.record?.facets) ? postView.record.facets : [];
  for (const f of facets) {
    const features = Array.isArray(f?.features) ? f.features : [];
    for (const feat of features) {
      if (feat?.$type === "app.bsky.richtext.facet#link" && checkUri(feat.uri)) return true;
    }
  }
  return urlRe.test(String(postView?.record?.text || ""));
}

export async function getEssayBlueskyDiscussion(
  env,
  { origin, post, fetchFn = fetch, now = Date.now(), bypassCache = false, timeoutMs = null, clock = Date.now } = {},
) {
  // An explicit timeoutMs bounds the whole discussion, measured on `clock` so it
  // shares one deadline with a caller that passes its own clock; each request
  // also keeps its own FETCH_TIMEOUT_MS ceiling. A non-finite timeoutMs means
  // no overall bound.
  const budgetMs = Number(timeoutMs);
  const deadline = Number.isFinite(budgetMs) && budgetMs > 0 ? clock() + budgetMs : null;
  const remainingMs = () => (deadline === null ? Infinity : deadline - clock());
  const stageTimeoutMs = () => clampTimeoutMs(FETCH_TIMEOUT_MS, remainingMs());
  const outOfTime = () => remainingMs() <= 0;
  const normPost = normalizePostPath(post);
  if (!normPost) return null;

  const siteOrigin = oauthClientConfig(env).siteOrigin;
  const effectiveOrigin = siteOrigin || origin || "https://aifoc.us";
  const siteHost = new URL(effectiveOrigin).hostname.toLowerCase();
  const canonicalUrl = `${effectiveOrigin}${normPost}`;
  const db = env?.READER_DB || null;

  if (db && !bypassCache) {
    try {
      const cachedRow = await db
        .prepare("SELECT payload, expires_at FROM bluesky_thread_cache WHERE post = ?")
        .bind(normPost)
        .first();
      if (cachedRow && Number(cachedRow.expires_at) > now) {
        const parsed = JSON.parse(cachedRow.payload);
        return { ...parsed, cached: true };
      }
    } catch (err) {
      if (!isMissingSchemaError(err)) {
        // Ignore corrupt cache row and refresh.
      }
    }
  }

  let canonicalRow = null;
  let docRow = null;
  if (db) {
    const [postRes, docRes] = await Promise.all([
      db
        .prepare("SELECT at_uri, cid, web_url, posted_at FROM bluesky_posts WHERE href = ? AND status = 'posted'")
        .bind(normPost)
        .first()
        .catch(() => null),
      db
        .prepare("SELECT at_uri, rkey FROM standard_documents WHERE href = ?")
        .bind(normPost)
        .first()
        .catch(() => null),
    ]);
    canonicalRow = postRes;
    docRow = docRes;
  }

  const canonicalAtUri = canonicalRow?.at_uri || null;
  const standardDocument = docRow?.at_uri
    ? {
        atUri: docRow.at_uri,
        rkey: docRow.rkey,
        recordPath: `/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(`did:web:${siteHost}`)}&collection=${encodeURIComponent(DOCUMENT_COLLECTION)}&rkey=${encodeURIComponent(docRow.rkey)}`,
        pdslsUrl: `https://pdsls.dev/${docRow.at_uri}`,
      }
    : null;

  // With no time left before the first request, do not fire requests whose
  // signals would abort at once: the payload stays empty, is marked truncated
  // and is not cached (see below).
  let budgetTruncated = deadline !== null && outOfTime();
  const skipped = { status: "rejected", reason: new Error("time budget exceeded") };
  let threadSettled = skipped;
  let quotesSettled = skipped;
  let extSettled = skipped;
  let facetSettled = skipped;
  let searchSettled = skipped;
  if (!budgetTruncated) {
    const initialTimeoutMs = stageTimeoutMs();
    const threadPromise = canonicalAtUri
      ? fetchJsonBounded(
          `${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(canonicalAtUri)}&depth=4&parentHeight=0`,
          fetchFn,
          initialTimeoutMs,
        )
      : Promise.resolve(null);

    const quotesPromise = canonicalAtUri
      ? fetchJsonBounded(
          `${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getQuotes?uri=${encodeURIComponent(canonicalAtUri)}&limit=${MAX_QUOTES}`,
          fetchFn,
          initialTimeoutMs,
        )
      : Promise.resolve(null);

    const constellationExtPromise = fetchJsonBounded(
      `${CONSTELLATION_BASE}/xrpc/blue.microcosm.links.getBacklinks?subject=${encodeURIComponent(canonicalUrl)}&source=${encodeURIComponent("app.bsky.feed.post:embed.external.uri")}&limit=25`,
      fetchFn,
      initialTimeoutMs,
    );
    const constellationFacetPromise = fetchJsonBounded(
      `${CONSTELLATION_BASE}/xrpc/blue.microcosm.links.getBacklinks?subject=${encodeURIComponent(canonicalUrl)}&source=${encodeURIComponent("app.bsky.feed.post:facets[app.bsky.richtext.facet].features[app.bsky.richtext.facet#link].uri")}&limit=25`,
      fetchFn,
      initialTimeoutMs,
    );
    const searchPromise = fetchJsonBounded(
      `${SEARCH_APPVIEW}/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(canonicalUrl)}&limit=20`,
      fetchFn,
      initialTimeoutMs,
    );

    [threadSettled, quotesSettled, extSettled, facetSettled, searchSettled] = await Promise.allSettled([
      threadPromise,
      quotesPromise,
      constellationExtPromise,
      constellationFacetPromise,
      searchPromise,
    ]);
    if (outOfTime()) budgetTruncated = true;
  }

  // Search only adds posts the backlink index missed, so its failure does not
  // make the discussion incomplete.
  let hadUpstreamFailure =
    extSettled.status === "rejected" ||
    facetSettled.status === "rejected" ||
    (canonicalAtUri ? threadSettled.status === "rejected" || quotesSettled.status === "rejected" : false);

  let canonicalPost = canonicalRow?.at_uri
    ? {
        atUri: canonicalRow.at_uri,
        cid: canonicalRow.cid || null,
        webUrl: canonicalRow.web_url || null,
        postedAt: canonicalRow.posted_at || null,
        text: null,
        likeCount: 0,
        repostCount: 0,
        replyCount: 0,
        quoteCount: 0,
      }
    : null;

  let replies = [];
  if (threadSettled.status === "fulfilled" && threadSettled.value?.thread?.post) {
    const rootPost = sanitizeBskyPost(threadSettled.value.thread.post);
    if (rootPost && canonicalPost) {
      canonicalPost = {
        ...canonicalPost,
        text: rootPost.text,
        webUrl: canonicalPost.webUrl || rootPost.webUrl,
        likeCount: rootPost.likeCount,
        repostCount: rootPost.repostCount,
        replyCount: rootPost.replyCount,
        quoteCount: rootPost.quoteCount,
      };
    }
    const state = {
      remaining: MAX_THREAD_REPLIES,
      seen: new Set(canonicalAtUri ? [canonicalAtUri] : []),
    };
    replies = extractReplies(threadSettled.value.thread, 0, state);
  }

  const quotes = [];
  const quoteUris = new Set();
  if (quotesSettled.status === "fulfilled" && Array.isArray(quotesSettled.value?.posts)) {
    for (const qv of quotesSettled.value.posts) {
      const item = sanitizeBskyPost(qv);
      if (!item || item.uri === canonicalAtUri || quoteUris.has(item.uri)) continue;
      quoteUris.add(item.uri);
      quotes.push(item);
      if (quotes.length >= MAX_QUOTES) break;
    }
  }

  const seenThreadAndQuote = collectReplyUris(replies, new Set([
    ...(canonicalAtUri ? [canonicalAtUri] : []),
    ...quoteUris,
  ]));

  const backlinkUris = [];
  const backlinkSet = new Set();
  for (const res of [extSettled, facetSettled]) {
    if (res.status !== "fulfilled") continue;
    const records = Array.isArray(res.value?.links)
      ? res.value.links
      : Array.isArray(res.value?.linking_records)
        ? res.value.linking_records
        : Array.isArray(res.value?.records)
          ? res.value.records
          : [];
    for (const rec of records) {
      const uri = rec?.did && rec?.collection && rec?.rkey
        ? `at://${rec.did}/${rec.collection}/${rec.rkey}`
        : typeof rec?.uri === "string"
          ? rec.uri
          : null;
      if (!uri) continue;
      const parsed = parseAtUri(uri);
      if (!parsed || parsed.collection !== "app.bsky.feed.post") continue;
      if (seenThreadAndQuote.has(uri) || backlinkSet.has(uri)) continue;
      backlinkSet.add(uri);
      backlinkUris.push(uri);
      if (backlinkUris.length >= 25) break;
    }
  }

  const mentionsMap = new Map();
  if (backlinkUris.length > 0) {
    if (outOfTime()) {
      // Do not fire a request whose signal would abort at once.
      budgetTruncated = true;
      hadUpstreamFailure = true;
    } else {
      try {
        const qs = backlinkUris.map((u) => `uris=${encodeURIComponent(u)}`).join("&");
        const hydrated = await fetchJsonBounded(`${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts?${qs}`, fetchFn, stageTimeoutMs());
        for (const pv of hydrated?.posts || []) {
          const item = sanitizeBskyPost(pv);
          if (!item || seenThreadAndQuote.has(item.uri) || mentionsMap.has(item.uri)) continue;
          mentionsMap.set(item.uri, { ...item, source: "constellation" });
        }
      } catch {
        hadUpstreamFailure = true;
        if (outOfTime()) budgetTruncated = true;
      }
    }
  }

  if (searchSettled.status === "fulfilled" && Array.isArray(searchSettled.value?.posts)) {
    for (const pv of searchSettled.value.posts) {
      if (!postMentionsCanonicalUrl(pv, siteHost, normPost)) continue;
      const item = sanitizeBskyPost(pv);
      if (!item || seenThreadAndQuote.has(item.uri) || mentionsMap.has(item.uri)) continue;
      mentionsMap.set(item.uri, { ...item, source: "search" });
    }
  }

  const mentions = [...mentionsMap.values()]
    .sort((a, b) => {
      const scoreB = b.likeCount + b.repostCount + b.replyCount;
      const scoreA = a.likeCount + a.repostCount + a.replyCount;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    })
    .slice(0, MAX_MENTIONS);

  // Replies to other posts that link here (for example the author sharing an
  // essay from a personal account) are part of the discussion too.
  const replySeen = new Set([...seenThreadAndQuote, ...mentions.map((m) => m.uri)]);
  const withReplies = mentions.filter((m) => m.replyCount > 0).slice(0, MAX_MENTION_THREADS);
  let mentionThreads = [];
  if (withReplies.length > 0 && outOfTime()) {
    budgetTruncated = true;
    hadUpstreamFailure = true;
  } else if (withReplies.length > 0) {
    const mentionTimeoutMs = stageTimeoutMs();
    mentionThreads = await Promise.allSettled(
      withReplies.map((m) =>
        fetchJsonBounded(
          `${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(m.uri)}&depth=4&parentHeight=0`,
          fetchFn,
          mentionTimeoutMs,
        ),
      ),
    );
    if (outOfTime()) budgetTruncated = true;
  }
  const replyBudget = { remaining: MAX_THREAD_REPLIES, seen: replySeen };
  mentionThreads.forEach((res, i) => {
    if (res.status !== "fulfilled" || !res.value?.thread) {
      if (res.status === "rejected") hadUpstreamFailure = true;
      return;
    }
    withReplies[i].replies = extractReplies(res.value.thread, 0, replyBudget);
  });

  const payload = {
    post: normPost,
    canonicalUrl,
    canonicalPost,
    standardDocument,
    replies,
    quotes,
    mentions,
    totals: {
      likes: canonicalPost?.likeCount ?? 0,
      reposts: canonicalPost?.repostCount ?? 0,
      replies: canonicalPost?.replyCount ?? replies.length,
      quotes: canonicalPost?.quoteCount ?? quotes.length,
      mentions: mentions.length,
    },
    fetchedAt: now,
    // partial: some of the discussion is missing. budgetTruncated: the time
    // budget, not an upstream failure, cut it short, so it is not cached for
    // readers and the page is not recorded as scanned.
    partial: hadUpstreamFailure || budgetTruncated,
    budgetTruncated,
    cached: false,
  };

  if (db && !budgetTruncated) {
    const ttl = hadUpstreamFailure ? ERROR_CACHE_TTL_MS : CACHE_TTL_MS;
    await db
      .prepare(
        `INSERT INTO bluesky_thread_cache (post, payload, fetched_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(post) DO UPDATE SET
           payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at`,
      )
      .bind(normPost, JSON.stringify(payload), now, now + ttl)
      .run()
      .catch((err) => {
        if (!isMissingSchemaError(err)) {
          // Non-fatal cache write failure.
        }
      });
  }

  return payload;
}
