// Moderation for Bluesky replies, quote posts and mentions shown on essay and
// lab pages (migration 0015). The aggregated discussion is cached raw in
// bluesky_thread_cache; this filter runs on every response so an approval in
// /admin/ shows on the page straight away.
//
// A response is shown when its author is trusted (allow list) or the response
// itself was approved. Responses from blocked people and hidden responses are
// dropped. Anything else is recorded as 'pending' for review and not shown.
// Replies under a response that is not shown are dropped with it.

const RESPONSE_STATUSES = new Set(["pending", "approved", "hidden"]);
const PERSON_STATUSES = new Set(["trusted", "blocked"]);

// Always shown, also before migration 0015 is applied: the site's own account
// and the author's personal account (the migration seeds both as trusted).
export const OWNER_DIDS = new Set(["did:web:aifoc.us", "did:plc:pyiweakbkw2vqgku25f5fy5u"]);

function isMissingSchemaError(err) {
  return /no such (?:table|column)|has no column named/i.test(String(err?.message || err));
}

function walk(items, kind, out = []) {
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.uri) continue;
    out.push({ item, kind });
    if (Array.isArray(item.replies)) walk(item.replies, "reply", out);
  }
  return out;
}

async function loadDecisions(db, uris, dids) {
  const people = new Map();
  const responses = new Map();
  if (!db) return { people, responses, schema: false };
  try {
    // D1 caps bound parameters per statement at 100; chunk both lookups.
    for (let i = 0; i < dids.length; i += 90) {
      const chunk = dids.slice(i, i + 90);
      const { results = [] } = await db
        .prepare(`SELECT did, status FROM bluesky_people WHERE did IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk)
        .all();
      for (const r of results) people.set(r.did, r.status);
    }
    for (let i = 0; i < uris.length; i += 90) {
      const chunk = uris.slice(i, i + 90);
      const { results = [] } = await db
        .prepare(`SELECT uri, status FROM bluesky_responses WHERE uri IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk)
        .all();
      for (const r of results) responses.set(r.uri, r.status);
    }
    return { people, responses, schema: true };
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    return { people, responses, schema: false };
  }
}

function decide(item, decisions) {
  const did = item?.author?.did || "";
  if (OWNER_DIDS.has(did)) return "show";
  const person = decisions.people.get(did);
  if (person === "blocked") return "drop";
  const response = decisions.responses.get(item.uri);
  if (response === "hidden") return "drop";
  if (response === "approved" || person === "trusted") return "show";
  return response === "pending" ? "pending-known" : "pending-new";
}

function filterTree(items, decisions, fresh, post, kind) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.uri) continue;
    const verdict = decide(item, decisions);
    if (verdict === "pending-new") fresh.push({ item, kind, post });
    if (verdict !== "show") continue;
    const next = { ...item };
    if (Array.isArray(item.replies)) next.replies = filterTree(item.replies, decisions, fresh, post, "reply");
    out.push(next);
  }
  return out;
}

async function recordPending(db, fresh, now) {
  if (!db || !fresh.length) return;
  const stmts = fresh.map(({ item, kind, post }) =>
    db
      .prepare(
        `INSERT INTO bluesky_responses
           (uri, post, kind, author_did, author_handle, author_name, text, web_url, posted_at, status, first_seen_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
         ON CONFLICT(uri) DO NOTHING`,
      )
      .bind(
        item.uri,
        post,
        kind,
        String(item.author?.did || ""),
        item.author?.handle || null,
        item.author?.displayName || null,
        String(item.text || "").slice(0, 1000),
        item.webUrl || null,
        item.createdAt || null,
        now,
        now,
      ),
  );
  for (let i = 0; i < stmts.length; i += 50) {
    await db.batch(stmts.slice(i, i + 50)).catch((err) => {
      if (!isMissingSchemaError(err)) throw err;
    });
  }
}

// Returns a copy of the discussion payload holding only the responses that
// may be shown, and records responses seen for the first time as pending.
export async function moderateDiscussion(env, payload, { now = Date.now() } = {}) {
  if (!payload || typeof payload !== "object") return payload;
  const db = env?.READER_DB || null;
  const all = [
    ...walk(payload.replies, "reply"),
    ...walk(payload.quotes, "quote"),
    ...walk(payload.mentions, "mention"),
  ];
  const uris = [...new Set(all.map((e) => e.item.uri))];
  const dids = [...new Set(all.map((e) => e.item.author?.did).filter(Boolean))];
  const decisions = await loadDecisions(db, uris, dids);

  const fresh = [];
  const post = String(payload.post || "");
  const replies = filterTree(payload.replies, decisions, fresh, post, "reply");
  const quotes = filterTree(payload.quotes, decisions, fresh, post, "quote");
  const mentions = filterTree(payload.mentions, decisions, fresh, post, "mention");

  if (decisions.schema) {
    const seen = new Set();
    await recordPending(
      db,
      fresh.filter(({ item }) => (seen.has(item.uri) ? false : seen.add(item.uri))),
      now,
    );
  }

  return {
    ...payload,
    replies,
    quotes,
    mentions,
    totals: { ...(payload.totals || {}), mentions: mentions.length },
  };
}

// --- Admin -----------------------------------------------------------------

export async function listResponsesForReview(env, { limit = 50 } = {}) {
  const db = env?.READER_DB;
  if (!db) return { ok: false, status: 503, error: "Reader features are not configured" };
  try {
    const [pendingRes, peopleRes, countRes] = await Promise.all([
      db
        .prepare(
          `SELECT uri, post, kind, author_did, author_handle, author_name, text, web_url, posted_at, first_seen_at
           FROM bluesky_responses WHERE status = 'pending'
           ORDER BY first_seen_at DESC LIMIT ?`,
        )
        .bind(Math.max(1, Math.min(200, Number(limit) || 50)))
        .all(),
      db.prepare("SELECT did, handle, display_name, status, updated_at FROM bluesky_people ORDER BY status, handle").all(),
      db.prepare("SELECT status, COUNT(*) AS n FROM bluesky_responses GROUP BY status").all(),
    ]);
    const counts = { pending: 0, approved: 0, hidden: 0 };
    for (const r of countRes.results || []) counts[r.status] = Number(r.n || 0);
    return { ok: true, pending: pendingRes.results || [], people: peopleRes.results || [], counts };
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    return { ok: true, pending: [], people: [], counts: { pending: 0, approved: 0, hidden: 0 }, schemaMissing: true };
  }
}

async function invalidateCacheFor(db, posts) {
  for (const post of posts) {
    if (typeof post === "string" && post.startsWith("/")) {
      await db.prepare("DELETE FROM bluesky_thread_cache WHERE post = ?").bind(post).run().catch(() => {});
    }
  }
}

export async function setResponseStatus(env, { uri, status } = {}) {
  const db = env?.READER_DB;
  if (!db) return { ok: false, status: 503, error: "Reader features are not configured" };
  if (!RESPONSE_STATUSES.has(status)) return { ok: false, status: 400, error: "status must be pending, approved or hidden" };
  const row = await db.prepare("SELECT uri, post FROM bluesky_responses WHERE uri = ?").bind(String(uri || "")).first();
  if (!row) return { ok: false, status: 404, error: "Unknown response" };
  await db.prepare("UPDATE bluesky_responses SET status = ?, updated_at = ? WHERE uri = ?").bind(status, Date.now(), row.uri).run();
  return { ok: true, uri: row.uri, post: row.post, status };
}

// status 'trusted' or 'blocked' sets the person's standing; null removes it.
// Trusting someone also approves their pending responses so the queue clears.
export async function setPersonStatus(env, { did, handle = null, displayName = null, status } = {}) {
  const db = env?.READER_DB;
  if (!db) return { ok: false, status: 503, error: "Reader features are not configured" };
  const cleanDid = String(did || "").trim();
  if (!/^did:(?:plc|web):[A-Za-z0-9._:%-]+$/.test(cleanDid)) return { ok: false, status: 400, error: "A valid DID is required" };
  if (status !== null && !PERSON_STATUSES.has(status)) return { ok: false, status: 400, error: "status must be trusted, blocked or null" };
  if (OWNER_DIDS.has(cleanDid) && status !== "trusted") {
    return { ok: false, status: 400, error: "The site and author accounts are always trusted" };
  }
  const now = Date.now();
  if (status === null) {
    await db.prepare("DELETE FROM bluesky_people WHERE did = ?").bind(cleanDid).run();
  } else {
    await db
      .prepare(
        `INSERT INTO bluesky_people (did, handle, display_name, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(did) DO UPDATE SET status = excluded.status,
           handle = COALESCE(excluded.handle, bluesky_people.handle),
           display_name = COALESCE(excluded.display_name, bluesky_people.display_name),
           updated_at = excluded.updated_at`,
      )
      .bind(cleanDid, handle ? String(handle).slice(0, 253) : null, displayName ? String(displayName).slice(0, 120) : null, status, now, now)
      .run();
    const next = status === "trusted" ? "approved" : "hidden";
    await db
      .prepare("UPDATE bluesky_responses SET status = ?, updated_at = ? WHERE author_did = ? AND status = 'pending'")
      .bind(next, now, cleanDid)
      .run();
  }
  const { results = [] } = await db.prepare("SELECT DISTINCT post FROM bluesky_responses WHERE author_did = ?").bind(cleanDid).all();
  await invalidateCacheFor(db, results.map((r) => r.post));
  return { ok: true, did: cleanDid, status };
}
