// ActivityPub publishing for aifoc.us: lets people on Mastodon and other
// fediverse servers follow the blog and receive new essays in their timeline.
//
// This is deliberately not a general ActivityPub server. It implements the
// minimum a Mastodon-compatible server needs to follow a publishing account:
//
//   GET  /.well-known/webfinger   acct:<username>@<site host> -> actor URL
//   GET  /ap/actor                the account profile (Person + RSA public key)
//   POST /ap/inbox                Follow, Undo Follow and account Delete; every
//                                 other activity is accepted (202) and dropped
//   GET  /ap/outbox               the 20 most recent essays as Create activities
//   GET  /ap/followers            follower count only (no list is published)
//   GET  /ap/objects/v2/<path>/   one essay as a Note
//
// New essays reach followers through deliverNewEssays(), which the aifocus-cron
// Worker calls through /api/activitypub/deliver every 15 minutes. Labs are not
// sent. Replies, likes and boosts are not stored.
//
// The actor id (/ap/actor) does not contain the username, so the handle can be
// changed later through ACTIVITYPUB_USERNAME: remote servers key accounts on
// the actor id and pick up a new preferredUsername when they next fetch it.
// Old handles can keep resolving through ACTIVITYPUB_ALIASES.
//
// The RSA signing key is generated on first use and stored in the app_secrets
// D1 table, like the ATProto OAuth client key.

import { readBoundedBytes } from "./read-bounded.js";
import { assertPublicHttpsUrl } from "./atproto-oauth.js";
import { loadEssays } from "./bluesky.js";

export const AS_CONTEXT = "https://www.w3.org/ns/activitystreams";
export const SECURITY_CONTEXT = "https://w3id.org/security/v1";
export const PUBLIC_COLLECTION = "https://www.w3.org/ns/activitystreams#Public";
export const AP_CONTENT_TYPE = "application/activity+json; charset=utf-8";
export const DEFAULT_USERNAME = "blog";
export const KEY_SECRET = "activitypub_actor_key";

export const MAX_INBOX_BYTES = 256 * 1024;
export const MAX_REMOTE_BYTES = 512 * 1024;
export const SIGNATURE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
export const REMOTE_TIMEOUT_MS = 10_000;
export const OUTBOX_SIZE = 20;
export const DELIVERY_MAX_AGE_DAYS = 14;
export const DELIVERY_BATCH = 25;
export const DELIVERY_MAX_ATTEMPTS = 6;

const enc = new TextEncoder();
const dec = new TextDecoder();

function log(event, data = {}) {
  console.log(JSON.stringify({ at: "activitypub", event, ...data }));
}

export class ActivityPubError extends Error {
  constructor(message, { status = 400 } = {}) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const USERNAME_RE = /^[a-z0-9_][a-z0-9_.-]{0,63}$/;

function cleanUsername(raw) {
  const s = String(raw ?? "").trim().replace(/^@/, "").toLowerCase();
  return USERNAME_RE.test(s) ? s : null;
}

export function apConfig(env = {}) {
  const origin = String(env?.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  const host = new URL(origin).host;
  const username = cleanUsername(env?.ACTIVITYPUB_USERNAME) || DEFAULT_USERNAME;
  const aliases = String(env?.ACTIVITYPUB_ALIASES || "")
    .split(",")
    .map(cleanUsername)
    .filter((a) => a && a !== username);
  const actorId = `${origin}/ap/actor`;
  return {
    origin,
    host,
    username,
    aliases,
    handle: `@${username}@${host}`,
    actorId,
    keyId: `${actorId}#main-key`,
    inbox: `${origin}/ap/inbox`,
    outbox: `${origin}/ap/outbox`,
    followers: `${origin}/ap/followers`,
    profileUrl: `${origin}/follow/`,
    name: String(env?.ACTIVITYPUB_NAME || "AI Focus"),
    summary: String(
      env?.ACTIVITYPUB_SUMMARY ||
        "Essays by Paul Kinlan on how AI is changing the medium of the web and web development."
    ),
    icon: `${origin}/images/bluesky-avatar.png`,
  };
}

export function apHeaders(extra = {}) {
  return {
    "Content-Type": AP_CONTENT_TYPE,
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=300",
    ...extra,
  };
}

export function apResponse(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: apHeaders(extra) });
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

function b64(bytes) {
  let s = "";
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 0x8000) s += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64decode(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function pemFromSpki(spki) {
  const body = b64(spki).match(/.{1,64}/g).join("\n");
  return `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----\n`;
}

export function spkiFromPem(pem) {
  const m = String(pem || "").match(/-----BEGIN PUBLIC KEY-----([\s\S]+?)-----END PUBLIC KEY-----/);
  if (!m) throw new ActivityPubError("publicKeyPem is not an SPKI PEM", { status: 401 });
  return b64decode(m[1].replace(/\s+/g, ""));
}

export async function generateActorKey() {
  const pair = await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"]
  );
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  return { privateJwk, publicKeyPem: pemFromSpki(spki) };
}

const keyCache = new Map();

// Returns { privateJwk, publicKeyPem }, creating and storing the key on first
// use. INSERT OR IGNORE plus a re-read makes concurrent first calls agree.
export async function getActorKey(env) {
  const db = env?.READER_DB;
  if (!db) throw new ActivityPubError("Reader features are not configured", { status: 503 });
  const read = () => db.prepare("SELECT value FROM app_secrets WHERE key = ?").bind(KEY_SECRET).first();
  let row = await read();
  if (!row) {
    const fresh = await generateActorKey();
    await db
      .prepare("INSERT OR IGNORE INTO app_secrets (key, value, created_at) VALUES (?, ?, ?)")
      .bind(KEY_SECRET, JSON.stringify(fresh), Date.now())
      .run();
    row = await read();
    log("key-created");
  }
  return JSON.parse(row.value);
}

async function importPrivate(jwk) {
  const cacheKey = `priv:${jwk.n}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = await crypto.subtle.importKey("jwk", jwk, RSA, false, ["sign"]);
    keyCache.set(cacheKey, key);
  }
  return key;
}

async function importPublicPem(pem) {
  return crypto.subtle.importKey("spki", spkiFromPem(pem), RSA, false, ["verify"]);
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export function webfingerResponse(env, resource) {
  const cfg = apConfig(env);
  const raw = String(resource || "").trim();
  let matched = false;
  if (raw === cfg.actorId || raw === cfg.profileUrl || raw === `${cfg.origin}/`) {
    matched = true;
  } else {
    const m = raw.match(/^(?:acct:)?@?([^@\s]+)@([^@\s]+)$/i);
    if (m && m[2].toLowerCase() === cfg.host.toLowerCase()) {
      const user = m[1].toLowerCase();
      matched = user === cfg.username || cfg.aliases.includes(user);
    }
  }
  if (!matched) return null;
  return {
    subject: `acct:${cfg.username}@${cfg.host}`,
    aliases: [cfg.actorId, cfg.profileUrl],
    links: [
      { rel: "self", type: "application/activity+json", href: cfg.actorId },
      { rel: "http://webfinger.net/rel/profile-page", type: "text/html", href: cfg.profileUrl },
    ],
  };
}

export async function actorDocument(env) {
  const cfg = apConfig(env);
  const { publicKeyPem } = await getActorKey(env);
  return {
    "@context": [AS_CONTEXT, SECURITY_CONTEXT],
    id: cfg.actorId,
    type: "Person",
    preferredUsername: cfg.username,
    name: cfg.name,
    summary: `<p>${escapeHtml(cfg.summary)}</p>`,
    url: cfg.profileUrl,
    icon: { type: "Image", mediaType: "image/png", url: cfg.icon },
    inbox: cfg.inbox,
    outbox: cfg.outbox,
    followers: cfg.followers,
    endpoints: { sharedInbox: cfg.inbox },
    manuallyApprovesFollowers: false,
    discoverable: true,
    indexable: true,
    attachment: [
      {
        type: "PropertyValue",
        name: "Website",
        value: `<a href="${cfg.origin}/" rel="me nofollow noopener" target="_blank">${escapeHtml(cfg.host)}</a>`,
      },
    ],
    publicKey: { id: cfg.keyId, owner: cfg.actorId, publicKeyPem },
  };
}

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripHtml(s) {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

export function publishedIso(date) {
  const raw = String(date || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T09:00:00Z`;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z") : null;
}

// Object ids carry a version because a remote server refuses to accept an id
// again once it has been deleted. The first 45 essays were sent to one server
// under unversioned ids in the wrong order, and had to be deleted and resent.
export const OBJECT_VERSION = "v2";

export function objectIdFor(env, href) {
  return `${apConfig(env).origin}/ap/objects/${OBJECT_VERSION}${href}`;
}

export function retiredObjectIdFor(env, href) {
  return `${apConfig(env).origin}/ap/objects${href}`;
}

export function tombstone(env, href) {
  return { id: retiredObjectIdFor(env, href), type: "Tombstone" };
}

// Deletes the copy of an essay that was sent under its unversioned id.
export function deleteActivity(env, href) {
  const cfg = apConfig(env);
  const object = tombstone(env, href);
  return {
    "@context": AS_CONTEXT,
    id: `${object.id}#delete`,
    type: "Delete",
    actor: cfg.actorId,
    to: [PUBLIC_COLLECTION],
    cc: [cfg.followers],
    object,
  };
}

// An essay as a Note. Mastodon shows Notes in full but reduces Articles to a
// title and link, so a Note with the title, summary and link reads better in
// timelines; Mastodon builds the link preview card from the essay's og tags.
export function essayNote(env, essay) {
  const cfg = apConfig(env);
  const url = essay.url || `${cfg.origin}${essay.href}`;
  const title = stripHtml(essay.title || essay.href);
  const blurb = stripHtml(essay.hook || essay.summary || "");
  const parts = [`<p><strong>${escapeHtml(title)}</strong></p>`];
  if (blurb) parts.push(`<p>${escapeHtml(blurb)}</p>`);
  parts.push(`<p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`);
  return {
    id: objectIdFor(env, essay.href),
    type: "Note",
    attributedTo: cfg.actorId,
    published: publishedIso(essay.date),
    url,
    to: [PUBLIC_COLLECTION],
    cc: [cfg.followers],
    content: parts.join(""),
    contentMap: { en: parts.join("") },
    sensitive: false,
  };
}

export function createActivity(env, essay) {
  const cfg = apConfig(env);
  const note = essayNote(env, essay);
  return {
    "@context": AS_CONTEXT,
    id: `${note.id}#create`,
    type: "Create",
    actor: cfg.actorId,
    published: note.published,
    to: note.to,
    cc: note.cc,
    object: note,
  };
}

export async function outboxDocument(env, essays) {
  const cfg = apConfig(env);
  const items = essays
    .filter((e) => e.kind === "essay")
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  return {
    "@context": AS_CONTEXT,
    id: cfg.outbox,
    type: "OrderedCollection",
    totalItems: items.length,
    orderedItems: items.slice(0, OUTBOX_SIZE).map((e) => createActivity(env, e)),
  };
}

export async function followersDocument(env) {
  const cfg = apConfig(env);
  const row = await env.READER_DB.prepare("SELECT COUNT(*) AS n FROM ap_followers").first();
  return {
    "@context": AS_CONTEXT,
    id: cfg.followers,
    type: "OrderedCollection",
    totalItems: Number(row?.n || 0),
  };
}

// ---------------------------------------------------------------------------
// HTTP Signatures (draft-cavage-http-signatures-12, as Mastodon uses them)
// ---------------------------------------------------------------------------

export async function sha256Digest(body) {
  const hash = await crypto.subtle.digest("SHA-256", typeof body === "string" ? enc.encode(body) : body);
  return `SHA-256=${b64(hash)}`;
}

function signingString(names, { method, url, headers }) {
  const u = new URL(url);
  return names
    .map((name) => {
      if (name === "(request-target)") return `(request-target): ${method.toLowerCase()} ${u.pathname}${u.search}`;
      if (name === "host") return `host: ${headers.get("host") || u.host}`;
      const v = headers.get(name);
      if (v == null) throw new ActivityPubError(`signed header ${name} is missing`, { status: 401 });
      return `${name}: ${v}`;
    })
    .join("\n");
}

// Signs an outgoing request. Returns the headers to send.
export async function signRequest(env, { method, url, body, accept }) {
  const cfg = apConfig(env);
  const { privateJwk } = await getActorKey(env);
  const headers = new Headers();
  headers.set("host", new URL(url).host);
  headers.set("date", new Date().toUTCString());
  const names = ["(request-target)", "host", "date"];
  if (body != null) {
    headers.set("digest", await sha256Digest(body));
    headers.set("content-type", AP_CONTENT_TYPE.split(";")[0]);
    names.push("digest", "content-type");
  }
  const str = signingString(names, { method, url, headers });
  const sig = await crypto.subtle.sign(RSA, await importPrivate(privateJwk), enc.encode(str));
  headers.set(
    "signature",
    `keyId="${cfg.keyId}",algorithm="rsa-sha256",headers="${names.join(" ")}",signature="${b64(sig)}"`
  );
  headers.set("accept", accept || "application/activity+json");
  headers.set("user-agent", `aifocus-activitypub (+${cfg.origin}/follow/)`);
  headers.delete("host");
  return headers;
}

export function parseSignatureHeader(value) {
  const out = {};
  const re = /([a-zA-Z]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(String(value || "")))) out[m[1]] = m[2];
  if (!out.keyId || !out.signature) return null;
  out.headers = (out.headers || "date").toLowerCase().split(/\s+/).filter(Boolean);
  return out;
}

async function readLimited(res, max = MAX_REMOTE_BYTES) {
  const bytes = await readBoundedBytes(res, max);
  if (!bytes) throw new ActivityPubError(`response too large (over ${max} bytes)`, { status: 502 });
  return dec.decode(bytes);
}

// Signed GET of a remote ActivityPub document. Servers in "secure mode"
// (authorized fetch) refuse unsigned fetches of actors and keys.
export async function fetchRemoteJson(env, rawUrl, { fetchFn = fetch, what = "remote document" } = {}) {
  let u;
  try {
    u = assertPublicHttpsUrl(rawUrl, what);
  } catch (err) {
    throw new ActivityPubError(err.message, { status: 400 });
  }
  u.hash = "";
  const headers = await signRequest(env, {
    method: "GET",
    url: u.toString(),
    accept: 'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
  });
  const res = await fetchFn(u.toString(), {
    method: "GET",
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new ActivityPubError(`${what} returned HTTP ${res.status}`, { status: 401 });
    err.remoteStatus = res.status;
    throw err;
  }
  const text = await readLimited(res);
  try {
    return JSON.parse(text);
  } catch {
    throw new ActivityPubError(`${what} is not valid JSON`, { status: 401 });
  }
}

function idOf(v) {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && typeof v.id === "string") return v.id;
  return null;
}

// Verifies the request signature and returns the signing actor document.
// The caller must still check that the actor matches the activity.
export async function verifyInboxRequest(env, request, bodyText, { fetchFn = fetch, now = Date.now() } = {}) {
  const parsed = parseSignatureHeader(request.headers.get("signature"));
  if (!parsed) throw new ActivityPubError("missing or malformed Signature header", { status: 401 });
  for (const required of ["(request-target)", "host", "date", "digest"]) {
    if (!parsed.headers.includes(required)) {
      throw new ActivityPubError(`signature does not cover ${required}`, { status: 401 });
    }
  }
  const date = Date.parse(request.headers.get("date") || "");
  if (!Number.isFinite(date) || Math.abs(now - date) > SIGNATURE_MAX_AGE_MS) {
    throw new ActivityPubError("Date header is missing or outside the allowed window", { status: 401 });
  }
  const digest = request.headers.get("digest") || "";
  const expected = await sha256Digest(bodyText);
  const sha = digest.split(",").map((d) => d.trim()).find((d) => /^sha-256=/i.test(d));
  if (!sha || sha.slice(8) !== expected.slice(8)) {
    throw new ActivityPubError("Digest does not match the body", { status: 401 });
  }

  const keyDoc = await fetchRemoteJson(env, parsed.keyId, { fetchFn, what: "signing key" });
  let actor = keyDoc;
  let key = keyDoc?.publicKey;
  if (!key && keyDoc?.publicKeyPem) {
    // keyId pointed at a bare key object; fetch its owner.
    key = keyDoc;
    actor = await fetchRemoteJson(env, keyDoc.owner, { fetchFn, what: "key owner" });
  }
  if (Array.isArray(key)) key = key.find((k) => k?.id === parsed.keyId) || key[0];
  if (!key?.publicKeyPem) throw new ActivityPubError("signing key has no publicKeyPem", { status: 401 });
  if (idOf(key.owner) && idOf(key.owner) !== actor?.id) {
    throw new ActivityPubError("signing key owner does not match the actor document", { status: 401 });
  }
  if (new URL(String(actor?.id)).host !== new URL(parsed.keyId).host) {
    throw new ActivityPubError("signing key and actor are on different hosts", { status: 401 });
  }

  const str = signingString(parsed.headers, { method: request.method, url: request.url, headers: request.headers });
  const ok = await crypto.subtle.verify(
    RSA,
    await importPublicPem(key.publicKeyPem),
    b64decode(parsed.signature),
    enc.encode(str)
  );
  if (!ok) throw new ActivityPubError("signature does not verify", { status: 401 });
  return actor;
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

function remoteHandle(actor) {
  try {
    return actor?.preferredUsername ? `@${actor.preferredUsername}@${new URL(actor.id).host}` : null;
  } catch {
    return null;
  }
}

async function sendSigned(env, inbox, activity, { fetchFn = fetch } = {}) {
  const u = assertPublicHttpsUrl(inbox, "inbox");
  const body = JSON.stringify(activity);
  const headers = await signRequest(env, { method: "POST", url: u.toString(), body });
  return fetchFn(u.toString(), {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
  });
}

// Returns { status, result, after? }: after is a promise-returning function
// the caller runs with waitUntil (the Accept for a Follow).
export async function handleInbox(env, request, { fetchFn = fetch, now = Date.now() } = {}) {
  const cfg = apConfig(env);
  const db = env?.READER_DB;
  if (!db) throw new ActivityPubError("Reader features are not configured", { status: 503 });

  const bodyBytes = await readBoundedBytes(request, MAX_INBOX_BYTES);
  if (!bodyBytes) throw new ActivityPubError("activity too large", { status: 413 });
  const bodyText = dec.decode(bodyBytes);
  let activity;
  try {
    activity = JSON.parse(bodyText);
  } catch {
    throw new ActivityPubError("body is not JSON", { status: 400 });
  }
  const type = String(activity?.type || "");
  const actorId = idOf(activity?.actor);
  if (!actorId) throw new ActivityPubError("activity has no actor", { status: 400 });

  // Account deletions arrive after the key is gone, so they cannot be
  // verified. Only act on them when the actor URL itself is gone.
  if (type === "Delete" && idOf(activity.object) === actorId) {
    const known = await db.prepare("SELECT actor_id FROM ap_followers WHERE actor_id = ?").bind(actorId).first();
    if (!known) return { status: 202, result: { ignored: "unknown actor" } };
    try {
      await fetchRemoteJson(env, actorId, { fetchFn, what: "actor" });
      return { status: 202, result: { ignored: "actor still exists" } };
    } catch (err) {
      if (err.remoteStatus === 404 || err.remoteStatus === 410) {
        await db.prepare("DELETE FROM ap_followers WHERE actor_id = ?").bind(actorId).run();
        log("follower-deleted", { actor: actorId });
        return { status: 202, result: { removed: actorId } };
      }
      return { status: 202, result: { ignored: "actor lookup failed" } };
    }
  }

  const signer = await verifyInboxRequest(env, request, bodyText, { fetchFn, now });
  if (signer.id !== actorId) throw new ActivityPubError("signer is not the activity actor", { status: 401 });

  if (type === "Follow") {
    if (idOf(activity.object) !== cfg.actorId) return { status: 202, result: { ignored: "not a follow of this actor" } };
    const inbox = signer.inbox;
    const sharedInbox = signer.endpoints?.sharedInbox || null;
    assertPublicHttpsUrl(inbox, "follower inbox");
    if (sharedInbox) assertPublicHttpsUrl(sharedInbox, "follower shared inbox");
    await db
      .prepare(
        `INSERT INTO ap_followers (actor_id, inbox, shared_inbox, handle, name, follow_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(actor_id) DO UPDATE SET inbox = excluded.inbox, shared_inbox = excluded.shared_inbox,
           handle = excluded.handle, name = excluded.name, follow_id = excluded.follow_id, updated_at = excluded.updated_at`
      )
      .bind(
        actorId,
        inbox,
        sharedInbox,
        remoteHandle(signer),
        String(signer.name || "").slice(0, 200) || null,
        idOf(activity) || null,
        now,
        now
      )
      .run();
    log("follow", { actor: actorId });
    const accept = {
      "@context": AS_CONTEXT,
      id: `${cfg.actorId}#accepts/${crypto.randomUUID()}`,
      type: "Accept",
      actor: cfg.actorId,
      object: activity,
    };
    const after = async () => {
      try {
        const res = await sendSigned(env, inbox, accept, { fetchFn });
        log("accept-sent", { actor: actorId, status: res.status });
      } catch (err) {
        log("accept-failed", { actor: actorId, error: err?.message });
      }
    };
    return { status: 202, result: { followed: actorId }, after };
  }

  if (type === "Undo" && String(activity.object?.type || "") === "Follow") {
    if (idOf(activity.object.actor) && idOf(activity.object.actor) !== actorId) {
      throw new ActivityPubError("Undo of someone else's Follow", { status: 403 });
    }
    await db.prepare("DELETE FROM ap_followers WHERE actor_id = ?").bind(actorId).run();
    log("unfollow", { actor: actorId });
    return { status: 202, result: { unfollowed: actorId } };
  }

  return { status: 202, result: { ignored: type || "unknown" } };
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

function deliveryCandidates(essays, known, { now }) {
  const cutoff = now - DELIVERY_MAX_AGE_DAYS * 86_400_000;
  return essays
    .filter((e) => e.kind === "essay" && !known.has(e.href))
    .map((e) => ({ essay: e, t: Date.parse(String(e.date || "")) }))
    .sort((a, b) => String(a.essay.date).localeCompare(String(b.essay.date)))
    .map(({ essay, t }) => ({ essay, recent: Number.isFinite(t) && t >= cutoff && t <= now + 86_400_000 }));
}

// One run of the delivery job:
//   1. On the first run, every deployed essay is recorded as 'seeded' (back
//      catalogue).
//   2. Essays not yet recorded are recorded as 'queued' if dated within the
//      last DELIVERY_MAX_AGE_DAYS, otherwise as 'seeded'.
//   3. Every follower inbox gets one delivery row for every recorded essay it
//      has no row for. This sends new essays, and also sends the back catalogue
//      to a server when someone on it first follows: Mastodon does not read the
//      outbox, so a profile shows only the posts its server has been sent.
//      Older essays keep their original published date. An essay 'seeded' after
//      a server's newest follower joined is an old essay added late: it is not
//      sent there, only to servers that gain a follower afterwards.
//   4. Up to DELIVERY_BATCH due deliveries are sent, oldest essay first:
//      Mastodon lists a profile in arrival order, not by published date. A new
//      essay goes ahead of other servers' back catalogues, but waits for the
//      back catalogue of its own server. Failures
//      retry with backoff up to DELIVERY_MAX_ATTEMPTS. A 4xx is final except
//      401 (the server could not fetch our key), 408 and 429.
//
// Setting a delivery's status to 'resend' by hand deletes the copy sent under
// the unversioned id and sends the essay again. All of an inbox's deletes go
// out before any of its essays, so the resent essays arrive oldest first.
export async function deliverNewEssays(env, { origin, now = Date.now(), fetchFn = fetch, essays } = {}) {
  const db = env?.READER_DB;
  if (!db) throw new ActivityPubError("Reader features are not configured", { status: 503 });
  const catalog = essays || (await loadEssays(env, origin));
  // An empty catalogue means index.json could not be read. Stop here rather than
  // failing every pending delivery as "no longer deployed".
  if (!catalog.length) return { ok: true, seeded: 0, queued: [], sent: 0, failed: 0, note: "no essays found" };
  const byHref = new Map(catalog.map((e) => [e.href, e]));
  const { results: postRows = [] } = await db.prepare("SELECT href FROM ap_posts").all();
  const known = new Set(postRows.map((r) => r.href));

  if (!known.size) {
    await db.batch(
      catalog.map((e) =>
        db
          .prepare("INSERT OR IGNORE INTO ap_posts (href, status, created_at, updated_at) VALUES (?, 'seeded', ?, ?)")
          .bind(e.href, now, now)
      )
    );
    log("seeded", { count: catalog.length });
    return { ok: true, seeded: catalog.length, queued: [], sent: 0, failed: 0 };
  }

  const queued = [];
  let seeded = 0;
  const candidates = deliveryCandidates(catalog, known, { now });
  if (candidates.length) {
    await db.batch(
      candidates.map(({ essay, recent }) =>
        db
          .prepare("INSERT OR IGNORE INTO ap_posts (href, status, created_at, updated_at) VALUES (?, ?, ?, ?)")
          .bind(essay.href, recent ? "queued" : "seeded", now, now)
      )
    );
    for (const { essay, recent } of candidates) {
      if (recent) queued.push({ href: essay.href, title: essay.title });
      else seeded += 1;
    }
    if (queued.length) log("queued", { essays: queued.map((q) => q.href) });
  }

  await db.batch([
    // Inboxes nobody follows from any more.
    db.prepare(
      `DELETE FROM ap_deliveries WHERE status IN ('pending', 'resend')
         AND inbox NOT IN (SELECT COALESCE(shared_inbox, inbox) FROM ap_followers)`
    ),
    db
      .prepare(
        `INSERT OR IGNORE INTO ap_deliveries (href, inbox, status, attempts, next_at, created_at, updated_at)
         SELECT p.href, f.target, 'pending', 0, ?, ?, ?
         FROM (SELECT COALESCE(shared_inbox, inbox) AS target, MAX(created_at) AS joined
               FROM ap_followers GROUP BY target) f
         CROSS JOIN ap_posts p
         WHERE p.status <> 'seeded' OR p.created_at <= f.joined`
      )
      .bind(now, now, now),
  ]);


  let sent = 0;
  let failed = 0;
  let deleted = 0;
  // Inboxes that failed in this run. Their other deliveries wait for the same
  // backoff, so one unreachable server cannot use up the batch.
  const unreachable = new Set();

  // Sends one activity and returns the statements that record a failure, or
  // null when the server accepted it.
  const attempt = async (d, activity) => {
    let status = 0;
    let error = null;
    try {
      const res = await sendSigned(env, d.inbox, activity, { fetchFn });
      status = res.status;
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (err) {
      error = err?.message || "request failed";
    }
    if (!error) return null;
    const attempts = Number(d.attempts || 0) + 1;
    const retryable = status < 400 || status >= 500 || [401, 408, 429].includes(status);
    const final = !retryable || attempts >= DELIVERY_MAX_ATTEMPTS;
    const nextAt = now + attempts * attempts * 15 * 60_000;
    if (final) failed += 1;
    const stmts = [];
    if (retryable) {
      unreachable.add(d.inbox);
      stmts.push(
        db
          .prepare(
            "UPDATE ap_deliveries SET next_at = ? WHERE inbox = ? AND status IN ('pending', 'resend') AND next_at < ?"
          )
          .bind(nextAt, d.inbox, nextAt)
      );
    }
    stmts.push(
      db
        .prepare(
          "UPDATE ap_deliveries SET status = ?, attempts = ?, last_error = ?, next_at = ?, updated_at = ? WHERE id = ?"
        )
        .bind(final ? "failed" : d.status, attempts, error.slice(0, 300), nextAt, now, d.id)
    );
    if (status === 410) {
      stmts.push(
        db.prepare("DELETE FROM ap_followers WHERE inbox = ? AND shared_inbox IS NULL").bind(d.inbox)
      );
    }
    return stmts;
  };

  const { results: toDelete = [] } = await db
    .prepare(
      `SELECT id, href, inbox, attempts, status FROM ap_deliveries
       WHERE status = 'resend' AND next_at <= ? ORDER BY id LIMIT ?`
    )
    .bind(now, DELIVERY_BATCH)
    .all();
  const deletes = [];
  for (const d of toDelete) {
    if (unreachable.has(d.inbox)) continue;
    const failure = await attempt(d, deleteActivity(env, d.href));
    if (failure) {
      deletes.push(...failure);
      continue;
    }
    deleted += 1;
    deletes.push(
      db
        .prepare(
          "UPDATE ap_deliveries SET status = 'pending', attempts = 0, last_error = NULL, next_at = ?, updated_at = ? WHERE id = ?"
        )
        .bind(now, now, d.id)
    );
  }
  if (deletes.length) await db.batch(deletes);

  const oldestFirst = [...catalog]
    .sort((a, b) => String(publishedIso(a.date) || "").localeCompare(String(publishedIso(b.date) || "")))
    .map((e) => e.href);
  const { results: due = [] } = await db
    .prepare(
      `SELECT d.id, d.href, d.inbox, d.attempts, d.status FROM ap_deliveries d
       JOIN ap_posts p ON p.href = d.href
       LEFT JOIN json_each(?) o ON o.value = d.href
       WHERE d.status = 'pending' AND d.next_at <= ?
         AND d.inbox NOT IN (SELECT inbox FROM ap_deliveries WHERE status = 'resend')
       ORDER BY (p.status = 'queued' AND NOT EXISTS (
           SELECT 1 FROM ap_deliveries b JOIN ap_posts bp ON bp.href = b.href
           WHERE b.inbox = d.inbox AND b.status = 'pending' AND bp.status <> 'queued')) DESC,
         o.key, d.id
       LIMIT ?`
    )
    .bind(JSON.stringify(oldestFirst), now, DELIVERY_BATCH - toDelete.length)
    .all();

  const updates = [];
  for (const d of due) {
    if (unreachable.has(d.inbox)) continue;
    const essay = byHref.get(d.href);
    if (!essay) {
      updates.push(
        db
          .prepare("UPDATE ap_deliveries SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?")
          .bind("essay no longer deployed", now, d.id)
      );
      failed += 1;
      continue;
    }
    const failure = await attempt(d, createActivity(env, essay));
    if (failure) {
      updates.push(...failure);
      continue;
    }
    sent += 1;
    updates.push(
      db
        .prepare("UPDATE ap_deliveries SET status = 'sent', attempts = ?, last_error = NULL, updated_at = ? WHERE id = ?")
        .bind(Number(d.attempts || 0) + 1, now, d.id)
    );
  }
  if (updates.length) await db.batch(updates);

  // Mark essays whose deliveries are all settled.
  await db
    .prepare(
      `UPDATE ap_posts SET status = 'sent', updated_at = ?
       WHERE status = 'queued' AND NOT EXISTS (
         SELECT 1 FROM ap_deliveries d WHERE d.href = ap_posts.href AND d.status IN ('pending', 'resend'))`
    )
    .bind(now)
    .run();

  const attempted = toDelete.length + due.length;
  if (attempted) log("delivered", { sent, deleted, failed, attempted });
  return { ok: true, seeded, queued, sent, deleted, failed };
}
