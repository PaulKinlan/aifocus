import { applySecurityHeaders } from "../_lib/headers.js";
import { getDomainDid, handleAtprotoPublic } from "../_lib/atproto-oauth.js";
import { disposePdsStub, disposePdsStubWhenResponseEnds, pdsStub } from "../_lib/bluesky.js";

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const override = await getDomainDid(env);
  if (override?.did) {
    return applySecurityHeaders(await handleAtprotoPublic(request, env, url));
  }
  const stub = pdsStub(env);
  if (!stub) {
    return applySecurityHeaders(await handleAtprotoPublic(request, env, url));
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
