// Automated Bluesky publishing for essays:
//   - backfillEssays: posts older essays with createdAt set to each essay's
//     publish date, a few per call so a Pages Function stays within its
//     subrequest limit. /admin/ starts it; the aifocus-cron Worker carries on
//     with whatever is left, so it does not depend on the page staying open.
//   - autopostNewEssays: queues a newly deployed essay as 'scheduled', emails
//     the draft to the moderator, and posts it AUTOPOST_DELAY_MS after that
//     email was sent. The draft can be edited, posted at once or stopped in
//     /admin/ until then. Labs are never posted automatically.

import {
  OLD_ESSAY_DAYS,
  backfillTimestamp,
  composeEssayPost,
  isOldEssay,
  loadCatalog,
  parseMeta,
  publishEssay,
} from "./bluesky.js";
import { sendModeratorEmail } from "./notify.js";

export { backfillTimestamp };
export const AUTOPOST_SETTING = "bluesky_autopost";
export const BACKFILL_SETTING = "bluesky_backfill";
export const AUTOPOST_MAX_AGE_DAYS = OLD_ESSAY_DAYS;
export const AUTOPOST_MAX_ATTEMPTS = 3;
export const AUTOPOST_DELAY_MS = 60 * 60_000;
export const BACKFILL_BATCH = 3;

function log(event, data = {}) {
  console.log(JSON.stringify({ at: "bluesky-automation", event, ...data }));
}

function requireDb(env) {
  const db = env?.READER_DB;
  if (!db) {
    const err = new Error("Reader features are not configured");
    err.status = 503;
    throw err;
  }
  return db;
}

async function readSetting(db, key) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}

async function writeSetting(db, key, value) {
  await db
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, value)
    .run();
}

// Lets one caller through per interval. The scheduled endpoints are public, so
// this bounds the work (and email retries) that repeated calls can cause, and
// stops two runs overlapping.
export async function claimRun(env, job, minIntervalMs, now = Date.now()) {
  const res = await requireDb(env)
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?1, ?2)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE CAST(settings.value AS INTEGER) <= ?3`,
    )
    .bind(`last_run_${job}`, String(now), now - minIntervalMs)
    .run();
  return Number(res?.meta?.changes || 0) === 1;
}

async function ledgerByHref(db) {
  const { results = [] } = await db
    .prepare("SELECT href, kind, status, attempts, post_text, meta_json FROM bluesky_posts")
    .all();
  return new Map(results.map((r) => [r.href, r]));
}

// --- Older essays ------------------------------------------------------------

// Everything not posted and not skipped: the seeded back catalog, plus older
// essays that failed or were moved to the ready queue.
function backfillQueue(catalog, ledger, now = Date.now()) {
  return catalog
    .filter((i) => {
      if (i.kind !== "essay") return false;
      const row = ledger.get(i.href);
      if (row?.status === "seeded") return true;
      if (!isOldEssay(i, now)) return false;
      return !row || (row.status === "failed" && Number(row.attempts || 0) < AUTOPOST_MAX_ATTEMPTS);
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export async function isBackfillRunning(env) {
  return (await readSetting(requireDb(env), BACKFILL_SETTING)) === "running";
}

export async function setBackfillRunning(env, running) {
  await writeSetting(requireDb(env), BACKFILL_SETTING, running ? "running" : "stopped");
}

export async function getBackfillStatus(env, { origin, catalog } = {}) {
  const db = requireDb(env);
  const items = catalog || (await loadCatalog(env, origin));
  const ledger = await ledgerByHref(db);
  const essays = items.filter((i) => i.kind === "essay");
  const remaining = backfillQueue(items, ledger);
  return {
    totalEssays: essays.length,
    remaining: remaining.length,
    posted: essays.filter((e) => ledger.get(e.href)?.status === "posted").length,
    running: remaining.length > 0 && (await isBackfillRunning(env)),
    nextUp: remaining.slice(0, 5).map((e) => ({ href: e.href, title: e.title, date: e.date })),
  };
}

// Posts up to `limit` older essays, oldest first. Each keeps its publish
// date. dryRun returns what would be posted without posting.
export async function backfillEssays(env, { origin, limit = BACKFILL_BATCH, dryRun = false, fetchFn } = {}) {
  const db = requireDb(env);
  const catalog = await loadCatalog(env, origin);
  const queue = backfillQueue(catalog, await ledgerByHref(db));
  const batch = queue.slice(0, Math.max(1, Math.min(10, Number(limit) || BACKFILL_BATCH)));

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      remaining: queue.length,
      batch: batch.map((e) => ({ href: e.href, title: e.title, createdAt: backfillTimestamp(e.date) })),
    };
  }

  const posted = [];
  const failed = [];
  for (const item of batch) {
    const createdAt = backfillTimestamp(item.date);
    const res = createdAt
      ? await publishEssay(env, { origin, href: item.href, createdAt, catalog, fetchFn })
      : { ok: false, error: `No publish date for ${item.href}` };
    if (res.ok) {
      posted.push({ href: item.href, title: item.title, createdAt, webUrl: res.entry.webUrl });
    } else if (res.status !== 409) {
      // 409: another run (the page or the cron Worker) already has this one.
      failed.push({ href: item.href, error: res.error || "publish failed" });
      // Stop on the first failure so a broken session does not burn the
      // whole batch; the failed item shows in the ready queue with its error.
      break;
    }
  }
  const remaining = backfillQueue(catalog, await ledgerByHref(db)).length;
  if (!remaining) await setBackfillRunning(env, false);
  log("backfill-batch", { posted: posted.length, failed: failed.length, remaining });
  return { ok: failed.length === 0, posted, failed, remaining };
}

// --- New essays --------------------------------------------------------------

export async function isAutopostEnabled(env) {
  return (await readSetting(requireDb(env), AUTOPOST_SETTING)) !== "off";
}

export async function setAutopostEnabled(env, enabled) {
  const db = requireDb(env);
  await writeSetting(db, AUTOPOST_SETTING, enabled ? "on" : "off");
  // Turning it off returns waiting drafts to the manual queue. Turning it back
  // on starts them again with a new email, not at once with an old one.
  if (!enabled) await db.prepare("DELETE FROM bluesky_posts WHERE status = 'scheduled'").run();
  return { ok: true, enabled: Boolean(enabled) };
}

// Essays eligible for automatic posting: deployed, dated within the last
// AUTOPOST_MAX_AGE_DAYS, and either absent from the ledger or failed fewer
// than AUTOPOST_MAX_ATTEMPTS times. Anything older that is missing from the
// ledger is left for the manual queue rather than posted late.
export function autopostCandidates(catalog, ledger, { now = Date.now() } = {}) {
  const cutoff = now - AUTOPOST_MAX_AGE_DAYS * 86_400_000;
  return catalog
    .filter((i) => i.kind === "essay")
    .filter((i) => {
      const t = Date.parse(String(i.date || ""));
      return Number.isFinite(t) && t >= cutoff && t <= now + 86_400_000;
    })
    .filter((i) => {
      const row = ledger.get(i.href);
      if (!row) return true;
      return row.status === "failed" && Number(row.attempts || 0) < AUTOPOST_MAX_ATTEMPTS;
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

const londonTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export function buildDraftEmail({ title, text, origin, postAfter }) {
  return {
    subject: `[aifoc.us] Posting to Bluesky in an hour: ${title}`,
    text: [
      `This post goes to @aifoc.us shortly after ${londonTime.format(postAfter)} (London time):`,
      "",
      text,
      "",
      `Edit it, post it now or stop it: ${origin}/admin/#bluesky`,
      "If you do nothing, it is posted as above.",
    ].join("\n"),
  };
}

// The hour starts when the email is accepted. If it cannot be sent, the draft
// stays held and is retried on the next run, so nothing is posted unseen.
async function sendDraft(env, db, { href, title, text, origin, now }) {
  const postAfter = now + AUTOPOST_DELAY_MS;
  if (!(await sendModeratorEmail(env, buildDraftEmail({ title, text, origin, postAfter })))) return null;
  await db
    .prepare("UPDATE bluesky_posts SET meta_json = ?, updated_at = ? WHERE href = ? AND status = 'scheduled'")
    .bind(JSON.stringify({ postAfter }), now, href)
    .run();
  return postAfter;
}

export async function updateScheduledText(env, { href, text } = {}) {
  const db = requireDb(env);
  const row = await db.prepare("SELECT href, title FROM bluesky_posts WHERE href = ? AND status = 'scheduled'").bind(String(href || "")).first();
  if (!row) return { ok: false, status: 409, error: "This post is no longer waiting to be posted" };
  if (typeof text !== "string" || !text.trim()) return { ok: false, status: 400, error: "Post text is empty" };
  // Applies the same length check as publishing.
  const composed = await composeEssayPost(row, { env, customText: text, resolveHandleFn: null });
  const res = await db
    .prepare("UPDATE bluesky_posts SET post_text = ?, updated_at = ? WHERE href = ? AND status = 'scheduled'")
    .bind(composed.text, Date.now(), row.href)
    .run();
  if (!Number(res?.meta?.changes || 0)) return { ok: false, status: 409, error: "This post is no longer waiting to be posted" };
  return { ok: true, href: row.href, text: composed.text };
}

// Handles one essay per run: posts a draft whose hour is up, or retries a
// failed one, or queues the next new essay and emails its draft.
export async function autopostNewEssays(env, { origin, now = Date.now(), fetchFn } = {}) {
  const db = requireDb(env);
  if (!(await isAutopostEnabled(env))) return { ok: true, enabled: false, posted: [] };
  const ledger = await ledgerByHref(db);
  // Without a baseline every deployed essay would look new.
  if (!ledger.size) return { ok: true, enabled: true, posted: [], skipped: "baseline-not-seeded" };
  const catalog = await loadCatalog(env, origin);
  const deployed = new Map(catalog.map((i) => [i.href, i]));

  const publish = async (item, text, from) => {
    const res = await publishEssay(env, { origin, href: item.href, text, allowedStatuses: [from], catalog, fetchFn });
    log("autopost", { href: item.href, ok: res.ok, error: res.ok ? null : res.error });
    if (!res.ok) return { ok: false, enabled: true, posted: [], failed: [{ href: item.href, error: res.error }] };
    return { ok: true, enabled: true, posted: [{ href: item.href, title: item.title, webUrl: res.entry.webUrl }] };
  };

  const waiting = [...ledger.values()].filter((r) => r.status === "scheduled" && deployed.has(r.href));
  for (const row of waiting) {
    const item = deployed.get(row.href);
    const postAfter = Number(parseMeta(row.meta_json)?.postAfter || 0);
    if (postAfter && postAfter <= now) return publish(item, row.post_text, "scheduled");
    if (!postAfter) {
      const sent = await sendDraft(env, db, { href: row.href, title: item.title, text: row.post_text, origin, now });
      return { ok: Boolean(sent), enabled: true, posted: [], waiting: [{ href: row.href, postAfter: sent }] };
    }
  }

  const [next] = autopostCandidates(catalog, ledger, { now });
  if (!next) return { ok: true, enabled: true, posted: [] };
  const failedRow = ledger.get(next.href);
  // A failed post already had its text approved or its hour of notice.
  if (failedRow?.post_text) return publish(next, failedRow.post_text, "failed");

  const { text } = await composeEssayPost(next, { env, resolveHandleFn: null });
  const res = await db
    .prepare(
      `INSERT INTO bluesky_posts (href, kind, title, status, post_text, embed_kind, attempts, created_at, updated_at)
       VALUES (?, 'essay', ?, 'scheduled', ?, 'external', 0, ?, ?)
       ON CONFLICT(href) DO UPDATE SET status = 'scheduled', post_text = excluded.post_text, meta_json = NULL,
         error = NULL, updated_at = excluded.updated_at
       WHERE bluesky_posts.status = 'failed'`,
    )
    .bind(next.href, String(next.title).slice(0, 300), text, now, now)
    .run();
  if (!Number(res?.meta?.changes || 0)) return { ok: true, enabled: true, posted: [] };
  const postAfter = await sendDraft(env, db, { href: next.href, title: next.title, text, origin, now });
  log("autopost-scheduled", { href: next.href, postAfter });
  return { ok: Boolean(postAfter), enabled: true, posted: [], waiting: [{ href: next.href, postAfter }] };
}
