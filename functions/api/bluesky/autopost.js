import { autopostNewEssays } from "../../_lib/bluesky-automation.js";
import { json } from "../../_lib/reader.js";

// Called every few minutes by the aifocus-cron Worker (workers/cron). It only
// posts essays that are already deployed, dated within the last two weeks and
// not yet in the ledger, one per call, so calling it early or often has no
// effect beyond posting a new essay sooner. When AUTOPOST_TOKEN is set as a
// secret on both projects, the call must carry it as a Bearer token.
export async function onRequestPost({ request, env }) {
  const token = env?.AUTOPOST_TOKEN;
  if (token && request.headers.get("authorization") !== `Bearer ${token}`) {
    return json({ error: "Forbidden" }, 403);
  }
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  // Preview deployments share the PDS binding but may hold unpublished
  // essays from a branch, so only the production origin may post.
  const url = new URL(request.url);
  const siteOrigin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  if (url.origin !== siteOrigin) return json({ error: "Autopost only runs on the production origin" }, 403);
  try {
    const result = await autopostNewEssays(env, { origin: new URL(request.url).origin });
    return json(result, result.ok ? 200 : 502);
  } catch (err) {
    return json({ ok: false, error: err?.message || "Autopost failed" }, err?.status || 500);
  }
}
