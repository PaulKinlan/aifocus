// Two-tier cache for the serving-time `hasApprovedMarginNotes` lookup used by
// functions/_middleware.js to reserve the right-hand margin-note gutter on
// frame 1 without adding a D1 query to every essay page load.
//
//   Tier 1: Isolate-local Map (60s TTL, bounded size)
//   Tier 2: Cloudflare PoP Cache API (caches.default, 5m TTL)
//   Origin: Indexed D1 query (annotations_post_status)
//
// Invalidated on note approval/moderation, auto-approved note creation, and
// approved note deletion.

const MEM_TTL_MS = 60_000;
const EDGE_TTL_SECONDS = 300;
const MAX_MEM_ENTRIES = 256;

const memCache = new Map();

function normalizePostKey(postKey) {
  let p = String(postKey ?? "").trim().split(/[?#]/)[0];
  if (!p) return "";
  p = p.replace(/\/+/g, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  if (!p.endsWith("/")) p += "/";
  return p;
}

function getEdgeCache() {
  return typeof caches !== "undefined" && caches?.default ? caches.default : null;
}

function edgeCacheRequest(origin, postKey) {
  return new Request(new URL(`/__cache/margin-notes${postKey}`, origin || "https://aifoc.us"), {
    method: "GET",
  });
}

function writeMem(postKey, value, now) {
  if (memCache.has(postKey)) memCache.delete(postKey);
  else if (memCache.size >= MAX_MEM_ENTRIES) {
    memCache.delete(memCache.keys().next().value);
  }
  memCache.set(postKey, { value: Boolean(value), expiresAt: now + MEM_TTL_MS });
}

export async function hasApprovedMarginNotes(
  env,
  postKey,
  { origin = "https://aifoc.us", waitUntil, cache = getEdgeCache(), now = Date.now() } = {},
) {
  const key = normalizePostKey(postKey);
  if (!key) return false;

  const mem = memCache.get(key);
  if (mem && mem.expiresAt > now) {
    return mem.value;
  }

  const req = cache ? edgeCacheRequest(origin, key) : null;
  if (cache && req) {
    try {
      const hit = await cache.match(req);
      if (hit) {
        const data = await hit.json();
        const hasNotes = Boolean(data?.hasNotes);
        writeMem(key, hasNotes, now);
        return hasNotes;
      }
    } catch {
      // Cache read failures fall through cleanly to D1.
    }
  }

  const db = env?.READER_DB;
  if (!db || typeof db.prepare !== "function") return false;

  try {
    let row;
    try {
      row = await db
        .prepare("SELECT 1 AS ok FROM annotations WHERE post = ? AND status = 'approved' AND type = 'note' AND resolved_at IS NULL LIMIT 1")
        .bind(key)
        .first();
    } catch (innerErr) {
      if (!/no such column:\s*resolved_at/i.test(String(innerErr?.message || ""))) throw innerErr;
      row = await db
        .prepare("SELECT 1 AS ok FROM annotations WHERE post = ? AND status = 'approved' AND type = 'note' LIMIT 1")
        .bind(key)
        .first();
    }
    const hasNotes = Boolean(row);
    writeMem(key, hasNotes, now);

    if (cache && req) {
      const store = Promise.resolve()
        .then(() =>
          cache.put(
            req,
            new Response(JSON.stringify({ hasNotes }), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": `public, max-age=${EDGE_TTL_SECONDS}`,
              },
            }),
          ),
        )
        .catch(() => {});
      if (typeof waitUntil === "function") waitUntil(store);
      else await store;
    }

    return hasNotes;
  } catch {
    // Never cache transient D1 errors or break HTML serving.
    return false;
  }
}

export async function invalidateMarginNotesCache(
  postKey,
  { origin = "https://aifoc.us", waitUntil, cache = getEdgeCache() } = {},
) {
  const key = normalizePostKey(postKey);
  if (!key) return;
  memCache.delete(key);
  if (!cache) return;
  const req = edgeCacheRequest(origin, key);
  const del = Promise.resolve()
    .then(() => cache.delete(req))
    .catch(() => {});
  if (typeof waitUntil === "function") waitUntil(del);
  else await del;
}

export function resetMarginNotesCache() {
  memCache.clear();
}
