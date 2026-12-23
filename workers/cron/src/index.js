// aifocus-cron: calls the site's scheduled endpoints. See wrangler.toml.

async function callJob(env, fetchFn, job, path) {
  const origin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  const headers = { "User-Agent": "aifocus-cron", Accept: "application/json" };
  if (env?.AUTOPOST_TOKEN) headers.Authorization = `Bearer ${env.AUTOPOST_TOKEN}`;
  const res = await fetchFn(`${origin}${path}`, { method: "POST", headers });
  const body = await res.text();
  console.log(JSON.stringify({ at: "aifocus-cron", job, status: res.status, body: body.slice(0, 500) }));
  return { status: res.status, body };
}

export function runAutopost(env, fetchFn = fetch) {
  return callJob(env, fetchFn, "bluesky-autopost", "/api/bluesky/autopost");
}

export function runBlueskyCheck(env, fetchFn = fetch) {
  return callJob(env, fetchFn, "bluesky-check", "/api/bluesky/check");
}

export function runActivityPubDelivery(env, fetchFn = fetch) {
  return callJob(env, fetchFn, "activitypub-deliver", "/api/activitypub/deliver");
}

export default {
  async scheduled(_controller, env, ctx) {
    // Independent jobs: one failing must not stop the others.
    ctx.waitUntil(Promise.allSettled([runAutopost(env), runBlueskyCheck(env), runActivityPubDelivery(env)]));
  },
  fetch() {
    return new Response("Not found", { status: 404 });
  },
};
