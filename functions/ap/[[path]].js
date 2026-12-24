import { applySecurityHeaders } from "../_lib/headers.js";
import { loadEssays } from "../_lib/bluesky.js";
import { normalizePostPath } from "../_lib/reader.js";
import {
  ActivityPubError,
  AS_CONTEXT,
  actorDocument,
  apConfig,
  apResponse,
  OBJECT_VERSION,
  essayNote,
  followersDocument,
  handleInbox,
  outboxDocument,
  tombstone,
} from "../_lib/activitypub.js";

// ActivityPub routes for the fediverse account. See functions/_lib/activitypub.js.

function wantsHtml(request) {
  const accept = request.headers.get("accept") || "";
  return accept.includes("text/html") && !/activity\+json|ld\+json/.test(accept);
}

function errorResponse(err) {
  const status = err instanceof ActivityPubError ? err.status : err?.status || 500;
  return apResponse({ error: err?.message || "Request failed" }, status, { "Cache-Control": "no-store" });
}

async function handle({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const sub = url.pathname.replace(/^\/ap\/?/, "");
  const cfg = apConfig(env);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type, signature, digest, date",
      },
    });
  }

  if (sub === "inbox") {
    if (request.method !== "POST") return apResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
    if (!env?.READER_DB) return apResponse({ error: "Not configured" }, 503);
    // Preview deployments share the database, so only production accepts follows.
    if (url.origin !== cfg.origin) return apResponse({ error: "Inbox only runs on the production origin" }, 403);
    try {
      const out = await handleInbox(env, request);
      if (out.after) waitUntil(out.after());
      return apResponse(out.result, out.status, { "Cache-Control": "no-store" });
    } catch (err) {
      console.log(JSON.stringify({ at: "activitypub", event: "inbox-rejected", error: err?.message }));
      return errorResponse(err);
    }
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return apResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
  }

  try {
    if (sub === "actor") {
      if (wantsHtml(request)) return Response.redirect(cfg.profileUrl, 302);
      if (!env?.READER_DB) return apResponse({ error: "Not configured" }, 503);
      return apResponse(await actorDocument(env));
    }
    if (sub === "outbox") {
      return apResponse(await outboxDocument(env, await loadEssays(env, url.origin)));
    }
    if (sub === "followers") {
      if (!env?.READER_DB) return apResponse({ error: "Not configured" }, 503);
      return apResponse(await followersDocument(env));
    }
    if (sub.startsWith("objects/")) {
      const rest = sub.slice("objects/".length);
      const current = rest.startsWith(`${OBJECT_VERSION}/`);
      const href = normalizePostPath(`/${current ? rest.slice(OBJECT_VERSION.length + 1) : rest}`);
      const essays = await loadEssays(env, url.origin);
      const essay = href && essays.find((e) => e.href === href);
      if (!essay) return apResponse({ error: "Not found" }, 404);
      if (wantsHtml(request)) return Response.redirect(essay.url, 302);
      if (!current) return apResponse({ "@context": AS_CONTEXT, ...tombstone(env, essay.href) }, 410);
      return apResponse({ "@context": AS_CONTEXT, ...essayNote(env, essay) });
    }
  } catch (err) {
    return errorResponse(err);
  }
  return apResponse({ error: "Not found" }, 404);
}

export async function onRequest(context) {
  return applySecurityHeaders(await handle(context));
}
