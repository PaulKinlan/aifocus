// aifocus-cron: calls the site's scheduled endpoints. See wrangler.toml.

export async function runAutopost(env, fetchFn = fetch) {
  const origin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  const headers = { "User-Agent": "aifocus-cron", Accept: "application/json" };
  if (env?.AUTOPOST_TOKEN) headers.Authorization = `Bearer ${env.AUTOPOST_TOKEN}`;
  const res = await fetchFn(`${origin}/api/bluesky/autopost`, { method: "POST", headers });
  const body = await res.text();
  console.log(JSON.stringify({ at: "aifocus-cron", job: "bluesky-autopost", status: res.status, body: body.slice(0, 500) }));
  return { status: res.status, body };
}

export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runAutopost(env));
  },
  fetch() {
    return new Response("Not found", { status: 404 });
  },
};
