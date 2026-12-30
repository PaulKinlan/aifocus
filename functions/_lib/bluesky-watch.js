// Scheduled check of the posts on @aifoc.us (called by the aifocus-cron
// Worker): stores like, repost, reply and quote counts for /admin/, finds new
// responses, and emails the moderator when some need review.
//
// One getPosts call covers 25 posts, so counts are read for every post on each
// run. A page's full discussion takes about ten requests, so only pages whose
// reply or quote count changed are read, plus the page read longest ago: other
// people's posts that link to a page do not change its counts.
//
// One time budget (CHECK_TIME_BUDGET_MS) covers every outbound fetch in a run
// so a slow AppView ends as a handled JSON error instead of running into the
// platform's request limit and an edge 502. The count batches run concurrently
// under one clamp, each page gets a fair slice, and time is held back for the
// closing steps (the moderator email and the D1 writes that record it). The D1
// reads and writes themselves are not clamped, so a run can finish slightly
// past the budget.

import { PUBLIC_APPVIEW } from "./bluesky.js";
import { clampTimeoutMs, getEssayBlueskyDiscussion } from "./bluesky-social.js";
import { moderateDiscussion } from "./bluesky-moderation.js";
import { sendModeratorEmail } from "./notify.js";

const CHANGED_PER_RUN = 2;
const MAX_IN_EMAIL = 20;
const COUNT_BATCH_SIZE = 25;
const COUNT_BATCH_TIMEOUT_MS = 8000;
// Held back from the count batches and the page scans so the closing steps
// still fit in the budget. At most a quarter of the budget when it is small.
const EMAIL_RESERVE_MS = 4000;
// The moderator email stage does not start below this, and the mailer call is
// clamped to the time that is left: a call cut off by the budget would leave
// notified_at unset and email the same responses again on the next run.
const MIN_EMAIL_MS = 1000;
const EMAIL_TIMEOUT_MS = 4000;
export const CHECK_TIME_BUDGET_MS = 20_000;
export const TIME_BUDGET_MESSAGE = "time budget exceeded";

const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

// Reads counts for every post. All batches run concurrently under one clamp of
// the shared budget, and whatever arrives is kept: a batch cut short by the
// budget or by an upstream error does not throw away the batches that
// answered. Returns the map and the error messages, TIME_BUDGET_MESSAGE when
// the budget cut a batch short.
async function fetchCounts(uris, fetchFn, remainingMs) {
  const byUri = new Map();
  const batches = [];
  for (let i = 0; i < uris.length; i += COUNT_BATCH_SIZE) batches.push(uris.slice(i, i + COUNT_BATCH_SIZE));
  if (!batches.length) return { byUri, errors: [] };

  const left = remainingMs();
  if (left <= 0) return { byUri, errors: [TIME_BUDGET_MESSAGE] };

  const timeoutMs = clampTimeoutMs(COUNT_BATCH_TIMEOUT_MS, left);
  const budgetClamped = timeoutMs < COUNT_BATCH_TIMEOUT_MS;
  const signals = batches.map(() => AbortSignal.timeout(timeoutMs));
  const results = await Promise.allSettled(
    batches.map((batch, i) => {
      const qs = batch.map((u) => `uris=${encodeURIComponent(u)}`).join("&");
      return fetchFn(`${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts?${qs}`, {
        headers: { Accept: "application/json" },
        signal: signals[i],
      }).then(async (res) => {
        if (!res.ok) throw new Error(`getPosts failed (HTTP ${res.status})`);
        for (const p of (await res.json())?.posts || []) byUri.set(p.uri, p);
      });
    }),
  );

  const errors = [];
  results.forEach((res, i) => {
    if (res.status === "fulfilled") return;
    // The signal set here fired: the budget clamp or the per-batch ceiling.
    if (signals[i].aborted) errors.push(budgetClamped ? TIME_BUDGET_MESSAGE : "getPosts timed out");
    else errors.push(String(res.reason?.message || res.reason));
  });
  return { byUri, errors: [...new Set(errors)] };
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

// One email for every pending response not yet emailed. timeoutMs bounds the
// mailer call; the D1 write that marks the responses notified is not clamped.
export async function notifyPendingResponses(env, { origin, now = Date.now(), timeoutMs = null } = {}) {
  const db = env.READER_DB;
  const { results = [] } = await db
    .prepare(
      `SELECT uri, post, kind, author_did, author_handle, author_name, text, web_url
       FROM bluesky_responses WHERE status = 'pending' AND notified_at IS NULL ORDER BY first_seen_at LIMIT 200`,
    )
    .all();
  if (!results.length) return 0;
  const email = buildResponsesEmail({ rows: results.slice(0, MAX_IN_EMAIL), total: results.length, origin });
  if (!(await sendModeratorEmail(env, email, { timeoutMs }))) return 0; // retried on the next run
  await db.batch(
    results.map((r) => db.prepare("UPDATE bluesky_responses SET notified_at = ? WHERE uri = ?").bind(now, r.uri)),
  );
  return results.length;
}

export async function checkBluesky(
  env,
  { origin, now = Date.now(), fetchFn = fetch, budgetMs = CHECK_TIME_BUDGET_MS, clock = Date.now } = {},
) {
  // A non-finite budget means no deadline; a finite one is floored to whole
  // milliseconds so every AbortSignal.timeout gets an integer delay.
  const budget = Number(budgetMs);
  const hasBudget = Number.isFinite(budget);
  const startedAt = clock();
  const deadline = hasBudget ? startedAt + Math.floor(budget) : Infinity;
  const remainingMs = () => deadline - clock();
  // Held back from the fetches so the email and the closing D1 writes fit.
  const reserveMs = hasBudget ? Math.min(EMAIL_RESERVE_MS, Math.max(0, Math.floor(budget / 4))) : 0;
  const fetchBudgetMs = () => remainingMs() - reserveMs;
  const db = env.READER_DB;
  const { results: posts = [] } = await db
    .prepare(
      `SELECT p.href, p.at_uri, s.scanned_responses, s.scanned_at
       FROM bluesky_posts p LEFT JOIN bluesky_stats s ON s.href = p.href
       WHERE p.status = 'posted' AND p.at_uri IS NOT NULL AND p.href LIKE '/%'`,
    )
    .all();

  const errors = [];
  const counts = await fetchCounts(posts.map((p) => p.at_uri), fetchFn, fetchBudgetMs);
  const byUri = counts.byUri;
  for (const message of counts.errors) if (!errors.includes(message)) errors.push(message);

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
  const pages = [...changed, ...(oldest ? [oldest] : [])];
  const scanned = [];
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    const left = fetchBudgetMs();
    if (left <= 0) {
      if (!errors.includes(TIME_BUDGET_MESSAGE)) errors.push(TIME_BUDGET_MESSAGE);
      break;
    }
    // Each page gets a fair share of what is left, so one slow page cannot use
    // the whole budget and starve the others. The page's own deadline is the
    // same clock, so it cannot overshoot this slice.
    const sliceMs = Math.max(1, Math.floor(left / (pages.length - i)));
    try {
      const raw = await getEssayBlueskyDiscussion(env, {
        origin,
        post: p.href,
        bypassCache: true,
        fetchFn,
        now,
        timeoutMs: sliceMs,
        clock,
      });
      await moderateDiscussion(env, raw, { now });
      if (raw?.budgetTruncated) {
        // The budget, not the upstream, cut the discussion short: report it and
        // do not record the page as scanned. scanned_responses stays as it was
        // (raw.partial), so the page is picked again next run.
        if (!errors.includes(TIME_BUDGET_MESSAGE)) errors.push(TIME_BUDGET_MESSAGE);
      } else {
        scanned.push(p.href);
      }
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
  let deferred = null;
  const left = remainingMs();
  if (left > MIN_EMAIL_MS) {
    emailed = await notifyPendingResponses(env, {
      origin,
      now,
      timeoutMs: clampTimeoutMs(EMAIL_TIMEOUT_MS, left),
    });
  } else {
    // Pending responses stay unnotified and go out on the next run.
    deferred = "time-budget";
    if (!errors.includes(TIME_BUDGET_MESSAGE)) errors.push(TIME_BUDGET_MESSAGE);
  }
  return {
    ok: errors.length === 0,
    checked: known.length,
    scanned,
    emailed,
    // Recorded so the budget can be set from measured runs rather than guessed.
    elapsedMs: Math.max(0, Math.round(clock() - startedAt)),
    ...(deferred ? { deferred } : {}),
    ...(errors.length ? { errors } : {}),
  };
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
