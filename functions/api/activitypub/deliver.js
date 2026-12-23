import { deliverNewEssays } from "../../_lib/activitypub.js";
import { json } from "../../_lib/reader.js";

// Called every 15 minutes by the aifocus-cron Worker (workers/cron). Sends new
// essays to fediverse followers; see deliverNewEssays in
// functions/_lib/activitypub.js. Calling it early or often only sends a new
// essay sooner. When AUTOPOST_TOKEN is set as a secret on both projects, the
// call must carry it as a Bearer token.
export async function onRequestPost({ request, env }) {
  const token = env?.AUTOPOST_TOKEN;
  if (token && request.headers.get("authorization") !== `Bearer ${token}`) {
    return json({ error: "Forbidden" }, 403);
  }
  if (!env?.READER_DB) return json({ error: "Reader features are not configured" }, 503);
  const url = new URL(request.url);
  const siteOrigin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  if (url.origin !== siteOrigin) return json({ error: "Delivery only runs on the production origin" }, 403);
  try {
    const result = await deliverNewEssays(env, { origin: url.origin });
    return json(result, result.ok ? 200 : 502);
  } catch (err) {
    return json({ ok: false, error: err?.message || "Delivery failed" }, err?.status || 500);
  }
}
