// Shared helpers for reader features: reactions, highlights, notes and
// comments, stored in the `aifocus-reader` D1 database (env.READER_DB).
//
// Readers are anonymous. On their first write a random id is set in an
// HttpOnly cookie; that id is what lets a reader see their own pending notes
// and comments, which nobody else sees until they are approved.

export const READER_COOKIE = "aifocus_reader";
const READER_ID_RE = /^[0-9a-f]{32}$/;
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 2;

import { SECURITY_HEADERS } from "./headers.js";
import { codePointToText } from "./html.js";
import { safeAvatarUrl, safeProfileUrl } from "./auth.js";
import { isDraftPath } from "./drafts.js";

export const REACTION_KINDS = ["useful", "new-to-me", "not-convinced"];

// Counts each person once: by account when signed in, otherwise by reader
// cookie. One account can hold rows under several cookies from before
// reactions were matched by account.
export const REACTION_PEOPLE_COUNT = "COUNT(DISTINCT CASE WHEN user_id IS NULL THEN 'r:' || reader ELSE 'u:' || user_id END)";
export const ANNOTATION_TYPES = ["highlight", "note", "comment"];
export const MODERATION_STATUSES = ["pending", "approved", "rejected", "spam"];

export const LIMITS = {
  quote: 1000,
  context: 64,
  body: 2000,
  name: 60,
  // Writes allowed per reader (best effort, live rows) and per client IP
  // (write EVENTS in the append-only write_events ledger, so on/off toggles
  // and deletes cannot erase the count) in a rolling hour. A request with no
  // client IP (no CF-Connecting-IP header) shares one bucket, so a missing
  // IP never means "no limit".
  writesPerHour: 30,
  // Reader-state reads allowed per client IP in a rolling hour, counted in the
  // append-only read_events ledger (migration 0009). Generous on purpose: a
  // reader has to open 600 post pages in an hour to trip it, while an
  // anonymous loop that used to drive unbounded D1 queries now stops at 600.
  readsPerHour: 600,
};

export function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      // The edge never applies static/_headers to Function responses, so the
      // baseline set rides along here (aifocus-w9gv); extraHeaders still wins.
      ...SECURITY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

export function randomId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

// Returns { id, isNew }. A missing or malformed cookie gets a fresh id; the
// caller sets it with readerCookieHeader() when it writes on the reader's behalf.
export function getReader(request) {
  const existing = readCookie(request, READER_COOKIE);
  if (existing && READER_ID_RE.test(existing)) return { id: existing, isNew: false };
  return { id: randomId(), isNew: true };
}

export function readerCookieHeader(id) {
  return `${READER_COOKIE}=${id}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`;
}

// Writes must come from a page on this site. Browsers send Origin on POST and
// DELETE; a missing or foreign Origin is refused.
export function isSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

// Normalize a post reference ("/slug/", "https://aifoc.us/slug/", "/slug")
// to "/slug/". Returns null for anything that is not a single path.
export function normalizePostPath(value) {
  if (typeof value !== "string" || !value || value.length > 300) return null;
  let path;
  try {
    path = new URL(value, "https://aifoc.us").pathname;
  } catch {
    return null;
  }
  if (!/^\/[a-z0-9][a-z0-9/-]*$/i.test(path) || path.includes("//")) return null;
  return path.endsWith("/") ? path : `${path}/`;
}

export function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return Array.from(value.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""))
    .filter((ch) => !/^[\ud800-\udfff]$/.test(ch))
    .slice(0, max)
    .join("")
    .trim();
}

// Loose comparison text: lowercase letters and digits only. Rendered DOM text
// and server-side stripped HTML differ in whitespace, entities and quotes;
// this keeps a real quote matching while still rejecting invented text.
export function looseText(value) {
  return (value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
};

export function htmlToText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => codePointToText(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => codePointToText(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (_, n) => ENTITIES[n.toLowerCase()] ?? " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Whether `post` (already normalized) is an essay or lab in the built indexes,
// or an unlisted draft listed in /_fabric-drafts.json whose index.md exists in ASSETS.
export async function isPublishedPage(env, origin, post) {
  const fetcher = env?.ASSETS;
  if (!fetcher) return false;
  for (const [path, key] of [["/index.json", "articles"], ["/labs/index.json", "labs"]]) {
    const res = await fetcher.fetch(new Request(new URL(path, origin)));
    if (!res.ok) continue;
    const items = (await res.json().catch(() => null))?.[key];
    if (Array.isArray(items) && items.some((item) => normalizePostPath(item?.url) === post)) return true;
  }
  if (await isDraftPath(env, origin, post)) {
    const res = await fetcher.fetch(new Request(new URL(`${post}index.md`, origin)));
    return Boolean(res?.ok);
  }
  return false;
}

// Fetch the built post and return the text of its article body, or null when
// the path is not a published essay or existing unlisted draft.
export async function loadPostText(env, origin, post) {
  const fetcher = env?.ASSETS;
  if (!fetcher) return null;
  let known = false;
  const index = await fetcher.fetch(new Request(new URL("/index.json", origin)));
  if (index.ok) {
    const { articles = [] } = await index.json();
    known = articles.some((a) => normalizePostPath(a.url) === post);
  }
  if (!known && await isDraftPath(env, origin, post)) {
    const md = await fetcher.fetch(new Request(new URL(`${post}index.md`, origin)));
    known = Boolean(md?.ok);
  }
  if (!known) return null;
  const page = await fetcher.fetch(new Request(new URL(post, origin)));
  if (!page.ok) return null;
  const html = await page.text();
  const start = html.search(/<div[^>]*class=["']?e-content/i);
  const body = start >= 0 ? html.slice(start) : html;
  const end = body.search(/<\/article>/i);
  return htmlToText(end >= 0 ? body.slice(0, end) : body);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Client IPs are only used for rate limiting and are stored as a salted hash.
// The salt is generated once and kept in the settings table.
export async function hashIp(db, ip) {
  if (!ip) return null;
  let row = await db.prepare("SELECT value FROM settings WHERE key = 'ip_salt'").first();
  if (!row) {
    await db
      .prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('ip_salt', ?)")
      .bind(randomId() + randomId())
      .run();
    row = await db.prepare("SELECT value FROM settings WHERE key = 'ip_salt'").first();
  }
  return sha256Hex(`${row.value}:${ip}`);
}

// Bucket key for requests/writes with no client IP (no CF-Connecting-IP
// header, e.g. local dev): folds into one constant coarse bucket so missing
// client IP never means "no limit" and no NULL-keyed row is ever written.
export const UNKNOWN_IP_BUCKET = "unknown";

// The per-reader half of the write budget: live annotation/reaction rows per
// reader, best effort (a client can rotate the cookie, so this is the
// auxiliary bound). The per-IP half is enforced ATOMICALLY by
// reserveWriteEvent(), which the endpoints call before doing any work.
export async function isRateLimited(db, reader, now = Date.now()) {
  const since = now - 60 * 60 * 1000;
  try {
    const row = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM annotations WHERE reader = ?1 AND created_at > ?2) +
           (SELECT COUNT(*) FROM reactions WHERE reader = ?1 AND created_at > ?2) AS by_reader`,
      )
      .bind(reader, since)
      .first();
    return (row?.by_reader ?? 0) >= LIMITS.writesPerHour;
  } catch (err) {
    if (/no such table|no such column|has no column named/i.test(err?.message ?? "")) {
      // Schema not applied yet (functions deployed before the D1 migrations):
      // fail closed and say exactly why. Any live-row fallback is either
      // erasable by the toggle flood it exists to stop or strict enough to
      // lock ordinary traffic out site-wide - so the write path is uniformly,
      // visibly OFF until the migrations run (one command).
      console.error("reader writes denied: apply D1 migrations (annotations/reactions missing)");
      return true;
    }
    // Any other database error: fail closed. Silently answering with a pass
    // would switch the security control off while the endpoint keeps working
    // - the same class of bug as the original bypass.
    console.error("rate-limit fail-closed: isRateLimited query failed", err);
    return true;
  }
}

// Atomically reserve one write event per client IP: the conditional INSERT is
// the limiter itself, so a concurrent burst cannot all read the same
// pre-burst count and slip through the gap between check and ledger insert
// (aifocus-e2o - on the comment path the AI-screening await used to sit in
// exactly that gap). Returns false - DENY - when the IP is over budget, when
// the ledger is missing (schema behind the deploy), or on any database
// error; it never answers "allow" on a storage failure.
export async function reserveWriteEvent(db, ipHash, now = Date.now()) {
  const key = ipHash ?? UNKNOWN_IP_BUCKET;
  try {
    // One round trip: reserve only if under the cap, and prune the ledger
    // (the window looks back 60 minutes, so anything older than two is dead
    // weight; created_at is indexed for exactly this DELETE).
    const results = await db.batch([
      db.prepare(
        `INSERT INTO write_events (ip_hash, created_at)
         SELECT ?1, ?2
         WHERE (SELECT COUNT(*) FROM write_events WHERE ip_hash = ?1 AND created_at > ?3) < ?4`,
      ).bind(key, now, now - 60 * 60 * 1000, LIMITS.writesPerHour),
      db.prepare("DELETE FROM write_events WHERE created_at <= ?").bind(now - 2 * 60 * 60 * 1000),
    ]);
    return (results[0]?.meta?.changes ?? results[0]?.changes ?? 0) > 0;
  } catch (err) {
    if (/no such table/i.test(err?.message ?? "")) {
      // Migration 0006 not applied yet: fail closed and say exactly why -
      // the write path is OFF until the migration runs (one command).
      console.error("reader writes denied: write_events missing; apply D1 migration 0006");
    } else {
      // Any other database error: fail closed. The limiter must never
      // answer "allow" because its storage hiccuped.
      console.error("rate-limit fail-closed: write reservation failed", err);
    }
    return false;
  }
}

// Pre-migration fallback for the read budget. Until migration 0010 is applied
// the D1 ledger does not exist, and an unmetered fallback is exactly the hole
// the limiter closes (aifocus-s9o: 605 same-IP reads, 605 accepted). A per-IP
// counter in this isolate's memory stands in instead. It is best effort - each
// isolate has its own map and isolates are short-lived - which is the same
// class of bound as the per-reader half of the write budget, but a loop in one
// isolate is capped rather than unbounded, and the log line still names the
// migration.
const memoryReads = new Map();
const MEMORY_BUDGET_WINDOW_MS = 60 * 60 * 1000;
const MEMORY_BUDGET_MAX_KEYS = 5000;
let warnedMissingLedger = false;

const memoryReadAllowed = (key, now) => {
  let entry = memoryReads.get(key);
  if (!entry || now - entry.start >= MEMORY_BUDGET_WINDOW_MS) {
    if (!entry && memoryReads.size >= MEMORY_BUDGET_MAX_KEYS) {
      // A full map must not become a memory leak: drop expired windows first,
      // and the oldest key if every window is still live. A dropped key only
      // restarts its window.
      for (const [otherKey, other] of memoryReads) {
        if (now - other.start >= MEMORY_BUDGET_WINDOW_MS) memoryReads.delete(otherKey);
      }
      if (memoryReads.size >= MEMORY_BUDGET_MAX_KEYS) {
        memoryReads.delete(memoryReads.keys().next().value);
      }
    }
    entry = { start: now, count: 0 };
    memoryReads.set(key, entry);
  }
  entry.count += 1;
  return entry.count <= LIMITS.readsPerHour;
};

// Atomically reserve one reader-state read per client IP. The conditional
// INSERT is the limiter itself, so a concurrent burst cannot all read the same
// pre-burst count and slip through. Returns "ok" (reserved), "limited" (over
// budget, DENY) or "error" (the storage failed, and the caller fails closed).
//
// Unlike the write path, a MISSING table does not deny the read: refusing reads
// would take reactions, notes and comments off every post until an operator
// runs one migration command, and this repo has no deploy gate to enforce the
// order. It is still capped - by the per-isolate counter above - so a
// pre-migration deployment is bounded rather than unmetered (aifocus-s9o).
export async function reserveReadEvent(db, ipHash, now = Date.now()) {
  const key = ipHash ?? UNKNOWN_IP_BUCKET;
  try {
    // One round trip: reserve only if under the cap, and prune expired rows
    // (the window looks back 60 minutes, so anything older than two is dead
    // weight; created_at is indexed for exactly this DELETE).
    const results = await db.batch([
      db.prepare(
        `INSERT INTO read_events (ip_hash, created_at)
         SELECT ?1, ?2
         WHERE (SELECT COUNT(*) FROM read_events WHERE ip_hash = ?1 AND created_at > ?3) < ?4`,
      ).bind(key, now, now - 60 * 60 * 1000, LIMITS.readsPerHour),
      db.prepare("DELETE FROM read_events WHERE created_at <= ?").bind(now - 2 * 60 * 60 * 1000),
    ]);
    const changes = results[0]?.meta?.changes ?? results[0]?.changes ?? 0;
    return changes > 0 ? "ok" : "limited";
  } catch (err) {
    if (/no such table|no such column|has no column named/i.test(err?.message ?? "")) {
      if (!warnedMissingLedger) {
        warnedMissingLedger = true;
        console.error(
          "reader reads capped in-process: read_events missing; apply D1 migration 0010 " +
            "(the cap is per isolate until then)",
        );
      }
      return memoryReadAllowed(key, now) ? "ok" : "limited";
    }
    console.error("rate-limit fail-closed: read reservation failed", err);
    return "error";
  }
}

// Screen free text with a Workers AI safety model. The result is advisory: it
// is shown in the moderation queue, and every note and comment still waits for
// approval. Returns "safe", "unsafe:<categories>" or "error".
export async function screenText(env, text) {
  if (!env?.AI || typeof env.AI.run !== "function") return "error";
  try {
    const out = await env.AI.run("@cf/meta/llama-guard-3-8b", {
      messages: [{ role: "user", content: text }],
    });
    const verdict = out?.response ?? out;
    if (verdict?.safe === true) return "safe";
    if (verdict?.safe === false) {
      const cats = Array.isArray(verdict.categories) ? verdict.categories.join(",") : "";
      return `unsafe:${cats}`.slice(0, 120);
    }
    return "error";
  } catch {
    return "error";
  }
}

// Shape a row for the browser. `mine` rows include their moderation status so
// the reader can see that a note is awaiting approval.
export function publicAnnotation(row, { mine = false, canResolve = false } = {}) {
  const out = {
    id: row.id,
    type: row.type,
    quote: row.quote_exact
      ? { exact: row.quote_exact, prefix: row.quote_prefix || "", suffix: row.quote_suffix || "" }
      : null,
    body: row.body || null,
    name: row.user_display_name || row.author_name || null,
    avatarUrl: safeAvatarUrl(row.user_avatar_url),
    profileUrl: safeProfileUrl(row.user_profile_url),
    createdAt: row.created_at,
  };
  if (row.parent_id) out.parentId = row.parent_id;
  if (row.is_site_author) out.isAuthor = true;
  if (row.reader === "agent:paul" || (typeof row.reader === "string" && row.reader.startsWith("agent:"))) out.isAgent = true;
  if (row.resolved_at) {
    out.resolved = true;
    out.resolvedAt = row.resolved_at;
    out.resolvedBy = row.resolved_by || null;
  }
  if (canResolve) out.canResolve = true;
  if (mine) {
    out.mine = true;
    out.status = row.status;
  }
  return out;
}
