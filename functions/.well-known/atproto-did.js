import { applySecurityHeaders } from "../_lib/headers.js";
import { getDomainDid, handleAtprotoPublic } from "../_lib/atproto-oauth.js";
import { pdsStub } from "../_lib/bluesky.js";

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const override = await getDomainDid(env);
  const stub = pdsStub(env);
  if (override?.did || !stub) {
    return applySecurityHeaders(await handleAtprotoPublic(request, env, url));
  }
  return applySecurityHeaders(await stub.fetch(request));
}
