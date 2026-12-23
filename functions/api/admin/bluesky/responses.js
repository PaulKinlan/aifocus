import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { listResponsesForReview, setPersonStatus, setResponseStatus } from "../../../_lib/bluesky-moderation.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  const result = await listResponsesForReview(env);
  return json(result, result.ok ? 200 : result.status || 500);
}

// body: { uri, status: 'approved' | 'hidden' | 'pending' }
//    or { did, handle?, displayName?, person: 'trusted' | 'blocked' | null }
export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ ok: false, error: "Invalid JSON body" }, 400);

  let result;
  let action;
  let subject;
  if (typeof body.did === "string" && "person" in body) {
    result = await setPersonStatus(env, {
      did: body.did,
      handle: typeof body.handle === "string" ? body.handle : null,
      displayName: typeof body.displayName === "string" ? body.displayName : null,
      status: body.person === null ? null : String(body.person),
    });
    action = "bluesky_person";
    subject = body.did;
  } else {
    result = await setResponseStatus(env, { uri: body.uri, status: body.status });
    action = "bluesky_response";
    subject = String(body.uri || "");
  }

  if (result.ok) {
    await db
      .batch([adminActionStmt(db, { actor: who.email, action, subject, before: null, after: result, now: Date.now() })])
      .catch(() => {});
  }
  return json(result, result.ok ? 200 : result.status || 400);
}
