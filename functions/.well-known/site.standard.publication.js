import { applySecurityHeaders } from "../_lib/headers.js";
import { pdsStub } from "../_lib/bluesky.js";

export async function onRequest({ request, env }) {
  const stub = pdsStub(env);
  if (!stub) {
    return applySecurityHeaders(
      new Response("No ATProto PDS is bound to this deployment", {
        status: 404,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "access-control-allow-origin": "*",
          "cache-control": "no-store",
        },
      }),
    );
  }
  return applySecurityHeaders(await stub.fetch(request));
}
