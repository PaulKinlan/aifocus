import { applySecurityHeaders } from "../_lib/headers.js";
import { disposePdsStub, disposePdsStubWhenResponseEnds, pdsStub } from "../_lib/bluesky.js";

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
    throw err;
  }
  return disposePdsStubWhenResponseEnds(stub, applySecurityHeaders(res));
}
