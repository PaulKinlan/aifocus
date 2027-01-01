import { applySecurityHeaders } from "../_lib/headers.js";
import { disposePdsStub, disposePdsStubWhenResponseEnds, pdsStub } from "../_lib/bluesky.js";
import { record, redact, routeOf } from "../_lib/telemetry.js";

const isUpgrade = (request) => (request.headers.get("upgrade") || "").toLowerCase() === "websocket";

// The PDS Durable Object rejected the fetch instead of answering: a restart or
// eviction, or the "instance is no longer active" race a reconnecting relay
// keeps losing. If this rejection escaped, Cloudflare would record the run as
// a Pages internalError with no HTTP response and no telemetry row; refusing
// cleanly turns it into a normal 503 invocation the daily report can see. This
// is the suspected shape of the gh#180 burst, whose evidence is aggregate
// counts only — it does not tie a single run to this path.
function pdsUnavailable(request, url, env, err) {
  const upgrade = isUpgrade(request);
  // WebSocket upgrades skip the middleware, so the telemetry plugin never sees
  // them; record the failure here. Plain requests are recorded by the plugin.
  // redact, not clip: runtime error text can quote the request URL, and a
  // record row must not keep a query string (docs/observability.md).
  if (upgrade) {
    record(env, "request", {
      host: url.host,
      route: routeOf(url.pathname),
      method: request.method,
      status: 503,
      name: "pds-unavailable",
      detail: redact(String(err?.message ?? err), 600),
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
    disposePdsStub(stub);
    return pdsUnavailable(request, new URL(request.url), env, err);
  }
  if (res.status === 101 || res.webSocket) return disposePdsStubWhenResponseEnds(stub, res);
  return disposePdsStubWhenResponseEnds(stub, applySecurityHeaders(res));
}
