import { applySecurityHeaders } from "../_lib/headers.js";
import { pdsStub } from "../_lib/bluesky.js";
import { record, routeOf } from "../_lib/telemetry.js";

const isUpgrade = (request) => (request.headers.get("upgrade") || "").toLowerCase() === "websocket";

// The PDS Durable Object failed before it could answer: a restart or eviction,
// or the "instance is no longer active" race a reconnecting relay keeps losing.
// Letting the rejection escape is what Cloudflare records as a Pages
// internalError run with no HTTP response and no 5xx row (gh#180). Refuse
// cleanly instead, so the client sees the status and honours it, Cloudflare
// counts a normal 503 invocation, and a sustained restart loop shows up in the
// daily report's server-error rows instead of nowhere.
function pdsUnavailable(request, url, env, err) {
  const upgrade = isUpgrade(request);
  // WebSocket upgrades skip the middleware, so the telemetry plugin never sees
  // them; record the failure here. Plain requests are recorded by the plugin.
  if (upgrade) {
    record(env, "request", {
      host: url.host,
      route: routeOf(url.pathname),
      method: request.method,
      status: 503,
      name: "pds-unavailable",
      detail: String(err?.message ?? err).slice(0, 600),
    });
    return applySecurityHeaders(new Response(null, {
      status: 503,
      headers: { "retry-after": "30", "cache-control": "no-store" },
    }));
  }
  return applySecurityHeaders(Response.json(
    { error: "TemporarilyUnavailable", message: "The ATProto PDS is restarting; retry shortly." },
    { status: 503, headers: { "retry-after": "30", "access-control-allow-origin": "*", "cache-control": "no-store" } },
  ));
}

export async function onRequest({ request, env }) {
  const stub = pdsStub(env);
  if (!stub) {
    return applySecurityHeaders(
      Response.json(
        { error: "NotFound", message: "No ATProto PDS is bound to this deployment" },
        { status: 404, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } },
      ),
    );
  }
  let res;
  try {
    res = await stub.fetch(request);
  } catch (err) {
    return pdsUnavailable(request, new URL(request.url), env, err);
  }
  if (res.status === 101 || res.webSocket) return res;
  return applySecurityHeaders(res);
}
