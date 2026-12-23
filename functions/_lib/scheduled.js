import { claimRun } from "./bluesky-automation.js";
import { json } from "./reader.js";

// Shared guard for the endpoints the aifocus-cron Worker calls (workers/cron).
// They are public but take no input. A job runs at most once per interval, and
// only on the production origin: preview deployments share the D1 database and
// PDS but may hold unpublished essays from a branch. When AUTOPOST_TOKEN is set
// as a secret on both projects, the call must carry it as a Bearer token.
export async function runScheduled({ request, env }, { job, minIntervalMs, run }) {
  const token = env?.AUTOPOST_TOKEN;
  if (token && request.headers.get("authorization") !== `Bearer ${token}`) {
    return json({ error: "Forbidden" }, 403);
  }
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  const { origin } = new URL(request.url);
  const siteOrigin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  if (origin !== siteOrigin) return json({ error: "Scheduled jobs only run on the production origin" }, 403);
  try {
    if (!(await claimRun(env, job, minIntervalMs))) return json({ ok: true, skipped: "ran-recently" });
    const result = await run({ env, origin });
    return json(result, result.ok ? 200 : 502);
  } catch (err) {
    console.error("scheduled job failed", job, err?.message || err);
    return json({ ok: false, error: "Job failed" }, 500);
  }
}
