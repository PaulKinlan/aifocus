import { applySecurityHeaders } from "../_lib/headers.js";
import { webfingerResponse } from "../_lib/activitypub.js";

// WebFinger for the fediverse account (functions/_lib/activitypub.js).
// Mastodon looks up acct:<username>@aifoc.us here to find the actor URL.
export async function onRequestGet({ request, env }) {
  const resource = new URL(request.url).searchParams.get("resource");
  const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" };
  if (!resource) {
    return applySecurityHeaders(new Response("resource parameter is required", { status: 400, headers }));
  }
  const jrd = webfingerResponse(env, resource);
  if (!jrd) return applySecurityHeaders(new Response("Not found", { status: 404, headers }));
  return applySecurityHeaders(
    new Response(JSON.stringify(jrd), {
      headers: { ...headers, "Content-Type": "application/jrd+json; charset=utf-8" },
    })
  );
}
