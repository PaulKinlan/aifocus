// Shared helpers for PDS and ATProto admin API endpoints.
// Keeps Pages Functions decoupled from workers/pds/src/pds-do.js (which imports
// cloudflare:workers and cannot be imported directly in Node unit tests).

import { adminActionStmt, verifyAccess } from "./access.js";
import { oauthClientConfig } from "./atproto-oauth.js";
import { SELF_HOSTED, disposePdsStub, maybeRequestCrawl, pdsStub } from "./bluesky.js";
import { isSameOrigin, json } from "./reader.js";

export const PROFILE_MAX_IMAGE_BYTES = 1_000_000;
export const PROFILE_ALLOWED_MIMES = ["image/jpeg", "image/png"];
export const DEFAULT_AVATAR_PATH = "/images/bluesky-avatar.png";
export const DEFAULT_BANNER_PATH = "/images/bluesky-banner.png";

export function recommendedProfile(hostname) {
  return {
    displayName: "AI Focus",
    description: `Essays and live web-platform labs by @paul.kinlan.me on agents, browser sandboxes, protocols, and AI-assisted development.\n\nhttps://${hostname}`,
  };
}

export function profileBlobPath(did, blob) {
  const cid = blob?.ref?.$link;
  if (!did || !cid) return null;
  return `/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`;
}

export async function loadSiteAssetImage(env, origin, assetPath) {
  if (!assetPath || !env?.ASSETS?.fetch) return undefined;
  try {
    const res = await env.ASSETS.fetch(new Request(new URL(assetPath, origin)));
    if (!res.ok) return undefined;
    const mimeType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!PROFILE_ALLOWED_MIMES.includes(mimeType)) return undefined;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length || bytes.length > PROFILE_MAX_IMAGE_BYTES) return undefined;
    return { mimeType, bytes };
  } catch {
    return undefined;
  }
}

export async function bestEffortPdsCrawl(stub, origin) {
  return maybeRequestCrawl({ mode: SELF_HOSTED, stub, origin });
}

export async function requireAdmin(request, env, { sameOrigin = false, needDb = true, needStub = false } = {}) {
  const who = await verifyAccess(request, env);
  if (!who) return { ok: false, response: json({ error: "Forbidden" }, 403) };
  if (sameOrigin && !isSameOrigin(request)) {
    return { ok: false, response: json({ error: "Forbidden" }, 403) };
  }
  const db = env?.READER_DB || null;
  if (needDb && !db) {
    return { ok: false, response: json({ error: "Reader features are not configured" }, 503) };
  }
  const stub = needStub ? pdsStub(env) : null;
  if (needStub && !stub) {
    return { ok: false, response: json({ ok: false, error: "ATPROTO_PDS Durable Object binding is missing" }, 503) };
  }
  return {
    ok: true,
    who,
    db,
    stub,
    siteOrigin: oauthClientConfig(env).siteOrigin,
    requestOrigin: new URL(request.url).origin,
  };
}

export function releaseAdminStub(ctx) {
  disposePdsStub(ctx?.stub);
}

export async function auditAdminAction(db, entry) {
  try {
    await db.batch([adminActionStmt(db, entry)]);
  } catch (err) {
    // The PDS change has already been made, so report it rather than fail it.
    console.error("admin audit row not written:", entry?.action, entry?.subject, err?.message ?? err);
  }
}

export function pdsErrorResponse(err) {
  const message = String(err?.message || err);
  const status = /^(Invalid|Record|BlobTooLarge)/.test(message) ? 400 : 500;
  return json({ ok: false, error: message }, status);
}
