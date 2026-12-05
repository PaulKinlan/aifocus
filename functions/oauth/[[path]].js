import { applySecurityHeaders } from "../_lib/headers.js";
import { handleAtprotoPublic } from "../_lib/atproto-oauth.js";

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  return applySecurityHeaders(await handleAtprotoPublic(request, env, url));
}
