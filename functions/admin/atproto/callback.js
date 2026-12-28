import { adminActionStmt, verifyAccess } from "../../_lib/access.js";
import { finishOAuthCallback } from "../../_lib/atproto-oauth.js";
import { applySecurityHeaders } from "../../_lib/headers.js";
import { escapeHtml } from "../../_lib/html.js";
import { json } from "../../_lib/reader.js";

function renderErrorPage(err) {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>ATProto OAuth Error - aifoc.us</title>
  <style>body{font-family:system-ui,-apple-system,sans-serif;max-width:38rem;margin:3rem auto;padding:0 1rem;line-height:1.5}</style>
</head>
<body>
  <h1>Could not connect ATProto account</h1>
  <p>${escapeHtml(String(err?.message || err || "Unknown OAuth error"))}</p>
  <p>No session was stored. <a href="/admin/#bluesky">Back to /admin/</a> to try again.</p>
</body>
</html>`;
  return applySecurityHeaders(
    new Response(html, {
      status: err?.status || 400,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    }),
  );
}

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const url = new URL(request.url);
  let session;
  try {
    session = await finishOAuthCallback(env, db, url.searchParams);
    await db
      .batch([
        adminActionStmt(db, {
          actor: who.email,
          action: "atproto_oauth_connect",
          subject: session.did,
          before: null,
          after: { handle: session.handle, pdsUrl: session.pdsUrl, issuer: session.issuer },
          now: Date.now(),
        }),
      ])
      .catch(() => {});
  } catch (err) {
    console.log(JSON.stringify({ src: "atproto-oauth", event: "callback-error", error: String(err?.message || err) }));
    return renderErrorPage(err);
  }

  return applySecurityHeaders(
    new Response(null, {
      status: 302,
      headers: {
        Location: new URL("/admin/#bluesky", url.origin).toString(),
        "Cache-Control": "no-store",
      },
    }),
  );
}
