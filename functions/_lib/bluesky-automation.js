// Automated Bluesky publishing for essays:
//   - backfillEssays: posts back-catalog essays ('seeded' in the ledger) with
//     createdAt set to each essay's publish date, a few per call so a Pages
//     Function stays within its subrequest limit. /admin/ calls it in a loop.
//   - autopostNewEssays: posts essays that are deployed but not yet in the
//     ledger. Called on a schedule by the aifocus-cron Worker. Labs are never
//     posted automatically; they wait in the /admin/ ready queue.

import { loadCatalog, publishEssay } from "./bluesky.js";

export const AUTOPOST_SETTING = "bluesky_autopost";
export const AUTOPOST_MAX_AGE_DAYS = 14;
export const AUTOPOST_MAX_ATTEMPTS = 3;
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

// Publish date as an ISO timestamp. Dates without a time (YYYY-MM-DD) post at
// 09:00 UTC on that day.
export function backfillTimestamp(date) {
  const raw = String(date || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T09:00:00.000Z`;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

async function ledgerByHref(db) {
  const { results = [] } = await db.prepare("SELECT href, kind, status, attempts FROM bluesky_posts").all();
  return new Map(results.map((r) => [r.href, r]));
}

export async function getBackfillStatus(env, { origin, catalog } = {}) {
  const db = requireDb(env);
  const items = catalog || (await loadCatalog(env, origin));
  const ledger = await ledgerByHref(db);
  const essays = items.filter((i) => i.kind === "essay");
  const remaining = essays.filter((e) => ledger.get(e.href)?.status === "seeded");
  const posted = essays.filter((e) => ledger.get(e.href)?.status === "posted");
  return {
    totalEssays: essays.length,
    remaining: remaining.length,
    posted: posted.length,
    nextUp: remaining
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .slice(0, 5)
      .map((e) => ({ href: e.href, title: e.title, date: e.date })),
  };
}

// Posts up to `limit` seeded essays, oldest first. Each keeps its publish
// date. dryRun returns what would be posted without posting.
export async function backfillEssays(env, { origin, limit = BACKFILL_BATCH, dryRun = false, fetchFn } = {}) {
  const db = requireDb(env);
  const catalog = await loadCatalog(env, origin);
  const ledger = await ledgerByHref(db);
  const queue = catalog
    .filter((i) => i.kind === "essay" && ledger.get(i.href)?.status === "seeded")
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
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
    if (!createdAt) {
      failed.push({ href: item.href, error: `No publish date for ${item.href}` });
      continue;
    }
    const res = await publishEssay(env, { origin, href: item.href, createdAt, catalog, fetchFn });
    if (res.ok) {
      posted.push({ href: item.href, title: item.title, createdAt, webUrl: res.entry.webUrl });
    } else {
      failed.push({ href: item.href, error: res.error || "publish failed" });
      // Stop on the first failure so a broken session does not burn the
      // whole batch; the failed item shows in the ready queue with its error.
      break;
    }
  }
  log("backfill-batch", { posted: posted.length, failed: failed.length, remaining: queue.length - posted.length });
  return { ok: failed.length === 0, posted, failed, remaining: queue.length - posted.length };
}

export async function isAutopostEnabled(env) {
  const db = requireDb(env);
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(AUTOPOST_SETTING).first().catch(() => null);
  return row ? row.value !== "off" : true;
}

export async function setAutopostEnabled(env, enabled) {
  const db = requireDb(env);
  await db
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(AUTOPOST_SETTING, enabled ? "on" : "off")
    .run();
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

// One essay per run, so a burst of deploys is spread across runs.
export async function autopostNewEssays(env, { origin, now = Date.now(), fetchFn } = {}) {
  const db = requireDb(env);
  if (!(await isAutopostEnabled(env))) return { ok: true, enabled: false, posted: [] };
  const baseline = await db.prepare("SELECT COUNT(*) AS n FROM bluesky_posts").first();
  if (!Number(baseline?.n || 0)) {
    // Without a baseline every deployed essay would look new.
    return { ok: true, enabled: true, posted: [], skipped: "baseline-not-seeded" };
  }
  const catalog = await loadCatalog(env, origin);
  const ledger = await ledgerByHref(db);
  const [next] = autopostCandidates(catalog, ledger, { now });
  if (!next) return { ok: true, enabled: true, posted: [] };

  const res = await publishEssay(env, { origin, href: next.href, catalog, fetchFn });
  log("autopost", { href: next.href, ok: res.ok, error: res.ok ? null : res.error });
  if (!res.ok) return { ok: false, enabled: true, posted: [], failed: [{ href: next.href, error: res.error }] };
  return { ok: true, enabled: true, posted: [{ href: next.href, title: next.title, webUrl: res.entry.webUrl }] };
}
