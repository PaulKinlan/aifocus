// aifocus-cron: calls the site's scheduled endpoints. See wrangler.toml.

const MAX_ATTEMPTS = 3;
const TRANSIENT_EDGE_STATUSES = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callJob(env, fetchFn, job, path, options = {}) {
  const origin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  const headers = { "User-Agent": "aifocus-cron", Accept: "application/json" };
  if (env?.AUTOPOST_TOKEN) headers.Authorization = `Bearer ${env.AUTOPOST_TOKEN}`;
  const wait = options.sleep || sleep;
  let lastEdgeFailure = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let res;
    try {
      res = await fetchFn(`${origin}${path}`, { method: "POST", headers });
    } catch (err) {
      const message = String(err?.message || err);
      if (attempt === MAX_ATTEMPTS) {
        // scheduled() discards the rejection, so without this line a job whose
        // every attempt threw would leave no trace in Workers Logs.
        console.log(JSON.stringify({ at: "aifocus-cron", job, status: 502, attempt, error: message.slice(0, 500) }));
        throw err;
      }
      lastEdgeFailure = { status: 502, body: message };
      await wait(1000 * 2 ** (attempt - 1));
      continue;
    }

    const body = await res.text();
    const isHandlerJson = (res.headers.get("content-type") || "").toLowerCase().includes("application/json");

    // Heuristic: the first attempt may have reached runScheduled and claimed the
    // run before the edge failed. A retry then answers ran-recently even though
    // the job was interrupted, so report the original edge failure rather than
    // success. It is only a heuristic: a first attempt that finished the job and
    // lost its response looks the same here, so the log carries both the final
    // response status and the edge status, and D1's claimRun row (settings,
    // key last_run_<job>) is the authoritative record of the run.
    if (attempt > 1 && lastEdgeFailure && res.ok && isHandlerJson) {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        // Not JSON despite the header; fall through to the normal handling.
      }
      if (parsed?.skipped === "ran-recently") {
        console.log(JSON.stringify({
          at: "aifocus-cron",
          job,
          status: res.status,
          edgeStatus: lastEdgeFailure.status,
          attempt,
          incomplete: true,
          reason: "edge-failure-then-ran-recently",
          edgeBody: lastEdgeFailure.body.slice(0, 500),
          body: body.slice(0, 500),
        }));
        return { status: lastEdgeFailure.status, body, incomplete: true };
      }
    }

    console.log(JSON.stringify({ at: "aifocus-cron", job, status: res.status, attempt, body: body.slice(0, 500) }));
    const retryable = TRANSIENT_EDGE_STATUSES.has(res.status) && !isHandlerJson;
    if (!retryable || attempt === MAX_ATTEMPTS) return { status: res.status, body };

    // A JSON error came from runScheduled, which has already claimed this run.
    // Retrying it immediately would only return "ran-recently" and hide the
    // original failure. Non-JSON 502/503/504 responses came from the edge.
    lastEdgeFailure = { status: res.status, body };
    await wait(1000 * 2 ** (attempt - 1));
  }
}

export function runAutopost(env, fetchFn = fetch, options) {
  return callJob(env, fetchFn, "bluesky-autopost", "/api/bluesky/autopost", options);
}

export function runBlueskyCheck(env, fetchFn = fetch, options) {
  return callJob(env, fetchFn, "bluesky-check", "/api/bluesky/check", options);
}

export function runActivityPubDelivery(env, fetchFn = fetch, options) {
  return callJob(env, fetchFn, "activitypub-deliver", "/api/activitypub/deliver", options);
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
