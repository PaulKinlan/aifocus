// Scheduled check of the posts on @aifoc.us (called by the aifocus-cron
// Worker): stores like, repost, reply and quote counts for /admin/, finds new
// responses, and emails the moderator when some need review.
//
// One getPosts call covers 25 posts, so counts are read for every post on each
// run. A page's full discussion takes about ten requests, so only pages whose
// reply or quote count changed are read, plus the page read longest ago: other
// people's posts that link to a page do not change its counts.

import { PUBLIC_APPVIEW } from "./bluesky.js";
import { getEssayBlueskyDiscussion } from "./bluesky-social.js";
import { moderateDiscussion } from "./bluesky-moderation.js";
import { sendModeratorEmail } from "./notify.js";

const CHANGED_PER_RUN = 2;
const MAX_IN_EMAIL = 20;
const COUNT_BATCH_TIMEOUT_MS = 8000;
// Keep the handler inside the platform's request limit so a slow upstream
// returns a handled JSON error instead of an edge 502.
export const CHECK_TIME_BUDGET_MS = 20_000;
export const TIME_BUDGET_MESSAGE = "time budget exceeded";

const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

async function fetchCounts(uris, fetchFn, remainingMs) {
  const byUri = new Map();
  for (let i = 0; i < uris.length; i += 25) {
    const left = remainingMs();
    if (left <= 0) throw new Error(TIME_BUDGET_MESSAGE);
    const qs = uris.slice(i, i + 25).map((u) => `uris=${encodeURIComponent(u)}`).join("&");
    const res = await fetchFn(`${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts?${qs}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(Math.max(1, Math.min(COUNT_BATCH_TIMEOUT_MS, left))),
    });
    if (!res.ok) throw new Error(`getPosts failed (HTTP ${res.status})`);
    for (const p of (await res.json())?.posts || []) byUri.set(p.uri, p);
  }
  return byUri;
}

export function buildResponsesEmail({ rows, total, origin }) {
  const verb = { reply: "replied on", quote: "quoted", mention: "shared" };
  const blocks = rows.map((r) => {
    const handle = `@${r.author_handle || r.author_did}`;
    return [
      `${r.author_name ? `${r.author_name} (${handle})` : handle} ${verb[r.kind] || "responded to"} ${r.post}`,
      `> ${String(r.text || "(no text)").replace(/\s+/g, " ").slice(0, 300)}`,
      r.web_url || "",
    ].filter(Boolean).join("\n");
  });
  if (total > rows.length) blocks.push(`…and ${total - rows.length} more.`);
  return {
    subject: `[aifoc.us] ${total} Bluesky ${total === 1 ? "reply needs" : "replies need"} review`,
    text: `${blocks.join("\n\n")}\n\nReview: ${origin}/admin/#bluesky`,
  };
}

// One email for every pending response not yet emailed.
export async function notifyPendingResponses(env, { origin, now = Date.now() } = {}) {
  const db = env.READER_DB;
  const { results = [] } = await db
    .prepare(
      `SELECT uri, post, kind, author_did, author_handle, author_name, text, web_url
       FROM bluesky_responses WHERE status = 'pending' AND notified_at IS NULL ORDER BY first_seen_at LIMIT 200`,
    )
    .all();
  if (!results.length) return 0;
  const email = buildResponsesEmail({ rows: results.slice(0, MAX_IN_EMAIL), total: results.length, origin });
  if (!(await sendModeratorEmail(env, email))) return 0; // retried on the next run
  await db.batch(
    results.map((r) => db.prepare("UPDATE bluesky_responses SET notified_at = ? WHERE uri = ?").bind(now, r.uri)),
  );
  return results.length;
}

export async function checkBluesky(
  env,
  { origin, now = Date.now(), fetchFn = fetch, budgetMs = CHECK_TIME_BUDGET_MS, clock = Date.now } = {},
) {
  const deadline = clock() + budgetMs;
  const remainingMs = () => deadline - clock();
  const db = env.READER_DB;
  const { results: posts = [] } = await db
    .prepare(
      `SELECT p.href, p.at_uri, s.scanned_responses, s.scanned_at
       FROM bluesky_posts p LEFT JOIN bluesky_stats s ON s.href = p.href
       WHERE p.status = 'posted' AND p.at_uri IS NOT NULL AND p.href LIKE '/%'`,
    )
    .all();

  const errors = [];
  let byUri = new Map();
  try {
    byUri = await fetchCounts(posts.map((p) => p.at_uri), fetchFn, remainingMs);
  } catch (err) {
    errors.push(String(err?.message || err));
  }

  const stmts = [];
  for (const p of posts) {
    const view = byUri.get(p.at_uri);
    if (!view) continue;
    p.responses = count(view.replyCount) + count(view.quoteCount);
    stmts.push(
      db
        .prepare(
          `INSERT INTO bluesky_stats (href, likes, reposts, replies, quotes, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(href) DO UPDATE SET likes = excluded.likes, reposts = excluded.reposts,
             replies = excluded.replies, quotes = excluded.quotes, updated_at = excluded.updated_at`,
        )
        .bind(p.href, count(view.likeCount), count(view.repostCount), count(view.replyCount), count(view.quoteCount), now),
    );
  }
  if (stmts.length) await db.batch(stmts);

  const seenAt = (p) => Number(p.scanned_at || 0);
  const known = posts.filter((p) => p.responses !== undefined).sort((a, b) => seenAt(a) - seenAt(b));
  const changed = known.filter((p) => p.responses !== Number(p.scanned_responses || 0)).slice(0, CHANGED_PER_RUN);
  const oldest = known.find((p) => !changed.includes(p));
  const scanned = [];
  for (const p of [...changed, ...(oldest ? [oldest] : [])]) {
    const left = remainingMs();
    if (left <= 0) {
      if (!errors.includes(TIME_BUDGET_MESSAGE)) errors.push(TIME_BUDGET_MESSAGE);
      break;
    }
    try {
      const raw = await getEssayBlueskyDiscussion(env, {
        origin,
        post: p.href,
        bypassCache: true,
        fetchFn,
        now,
        timeoutMs: left,
      });
      await moderateDiscussion(env, raw, { now });
      scanned.push(p.href);
      // After an upstream failure the new count is not recorded as read, so
      // the page is picked again; scanned_at still moves so others get a turn.
      await db
        .prepare("UPDATE bluesky_stats SET scanned_at = ?, scanned_responses = CASE WHEN ? THEN scanned_responses ELSE ? END WHERE href = ?")
        .bind(now, raw?.partial ? 1 : 0, p.responses, p.href)
        .run();
    } catch (err) {
      errors.push(`${p.href}: ${String(err?.message || err)}`);
    }
  }

  let emailed = 0;
  if (remainingMs() > 0) {
    emailed = await notifyPendingResponses(env, { origin, now });
  } else if (!errors.includes(TIME_BUDGET_MESSAGE)) {
    errors.push(TIME_BUDGET_MESSAGE);
  }
  return { ok: errors.length === 0, checked: known.length, scanned, emailed, ...(errors.length ? { errors } : {}) };
}

export async function listStats(env) {
  const { results = [] } = await env.READER_DB
    .prepare(
      `SELECT s.href, p.kind, p.title, p.web_url, s.likes, s.reposts, s.replies, s.quotes, s.updated_at
       FROM bluesky_stats s JOIN bluesky_posts p ON p.href = s.href
       WHERE p.status = 'posted'
       ORDER BY s.likes + s.reposts + s.replies + s.quotes DESC, p.posted_at DESC`,
    )
    .all();
  return results;
}
