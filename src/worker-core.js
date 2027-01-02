// Cloudflare Workers entrypoint adapter for aifoc.us.
//
// Runs `functions/_middleware.js` in front of every request, dispatches API and
// protocol routes via `src/routes.js`, falls back to `env.ASSETS.fetch()`, and
// applies `static/_headers` rules idempotently so responses match Pages parity.

import { onRequest as middlewareOnRequest } from "../functions/_middleware.js";
import { dispatchRoute, matchRoute } from "./routes.js";
import { applyStaticHeaders } from "./static-headers.js";

const SCHEDULED_JOBS = [
  ["bluesky-autopost", "/api/bluesky/autopost"],
  ["bluesky-check", "/api/bluesky/check"],
  ["activitypub-deliver", "/api/activitypub/deliver"],
];

function resolveNextRequest(currentRequest, nextInput) {
  if (!nextInput) return currentRequest;
  if (nextInput instanceof Request) return nextInput;
  return new Request(nextInput, currentRequest);
}

export function createWorkerHandler(headerRules = []) {
  async function serveAsset(req, env) {
    if (!env?.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return new Response("Not found", { status: 404 });
    }
    const res = await env.ASSETS.fetch(req);
    return applyStaticHeaders(new URL(req.url).pathname, res, headerRules);
  }

  async function dispatch(req, env, ctx, data) {
    const pathname = new URL(req.url).pathname;
    const match = matchRoute(pathname);
    if (!match) {
      return serveAsset(req, env);
    }
    const routeContext = {
      request: req,
      env,
      params: match.params,
      data,
      waitUntil: (promise) => ctx?.waitUntil?.(promise),
      passThroughOnException: () => ctx?.passThroughOnException?.(),
      next: (nextInput) => serveAsset(resolveNextRequest(req, nextInput), env),
    };
    return dispatchRoute(match.mod, routeContext);
  }

  return {
    async fetch(request, env, ctx) {
      const data = {};
      const pagesContext = {
        request,
        env,
        params: {},
        data,
        waitUntil: (promise) => ctx?.waitUntil?.(promise),
        passThroughOnException: () => ctx?.passThroughOnException?.(),
        next: (nextInput) => dispatch(resolveNextRequest(request, nextInput), env, ctx, data),
      };
      return middlewareOnRequest(pagesContext);
    },

    async scheduled(_controller, env, ctx) {
      const origin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
      const headers = { "User-Agent": "aifocus-scheduled", Accept: "application/json" };
      if (env?.AUTOPOST_TOKEN) headers.Authorization = `Bearer ${env.AUTOPOST_TOKEN}`;

      const run = async (job, path) => {
        const req = new Request(`${origin}${path}`, { method: "POST", headers });
        let status = 500;
        let body;
        try {
          const res = await dispatch(req, env, ctx, {});
          status = res.status;
          body = await res.text();
        } catch (err) {
          // Without this line a job that throws would leave no trace.
          status = 500;
          body = `${err?.name || "Error"}: ${err?.message || err}`;
        }
        console.log(
          JSON.stringify({
            at: "aifocus-scheduled",
            job,
            status,
            body: body.slice(0, 500),
          }),
        );
      };

      const work = Promise.allSettled(SCHEDULED_JOBS.map(([job, path]) => run(job, path)));
      if (ctx?.waitUntil) ctx.waitUntil(work);
      else await work;
    },
  };
}
