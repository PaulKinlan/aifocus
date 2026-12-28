// Tests for the fediverse (ActivityPub) account: WebFinger, actor document,
// HTTP signature signing and verification, inbox Follow/Undo/Delete, delivery
// of new essays to followers, the /ap/* and /api/activitypub/deliver routes,
// and the aifocus-cron Worker calling the delivery job.

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { createD1 } from "./helpers/d1.mjs";
import {
  DELIVERY_BATCH,
  actorDocument,
  apConfig,
  createActivity,
  deliverNewEssays,
  handleInbox,
  parseSignatureHeader,
  signRequest,
  verifyInboxRequest,
  webfingerResponse,
} from "../functions/_lib/activitypub.js";
import { onRequestGet as onWebfinger } from "../functions/.well-known/webfinger.js";
import { onRequest as onAp } from "../functions/ap/[[path]].js";
import { onRequestPost as onDeliver } from "../functions/api/activitypub/deliver.js";
import { runActivityPubDelivery } from "../workers/cron/src/index.js";

const ORIGIN = "https://aifoc.us";
const REMOTE = "https://mastodon.example";
const MIGRATIONS = ["0001_reader.sql", "0012_bluesky.sql", "0016_activitypub.sql"].map((f) =>
  fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)),
);

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-23T12:00:00Z");

function essay(href, date, title = href) {
  return { href, kind: "essay", url: `${ORIGIN}${href}`, title, date, summary: `Summary of ${title}` };
}

function siteEnv(extra = {}) {
  return { SITE_ORIGIN: ORIGIN, READER_DB: createD1(MIGRATIONS), ...extra };
}

// A second "server" with its own key, standing in for a Mastodon instance.
async function remoteServer() {
  const env = { SITE_ORIGIN: REMOTE, READER_DB: createD1(MIGRATIONS) };
  const actor = await actorDocument(env);
  const received = [];
  const fetchFn = async (url, init = {}) => {
    const method = init.method || "GET";
    if (method === "GET" && url === actor.id) {
      return new Response(JSON.stringify(actor), { headers: { "content-type": "application/activity+json" } });
    }
    if (method === "POST" && url === actor.inbox) {
      received.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response("", { status: 202 });
    }
    return new Response("not found", { status: 404 });
  };
  return { env, actor, received, fetchFn };
}

async function signedInboxRequest(remote, activity, { tamper } = {}) {
  const url = `${ORIGIN}/ap/inbox`;
  const body = JSON.stringify(activity);
  const headers = await signRequest(remote.env, { method: "POST", url, body });
  headers.set("host", "aifoc.us");
  return new Request(url, { method: "POST", headers, body: tamper ? body.replace("Follow", "Folloq") : body });
}

function followOf(remote, id = `${REMOTE}/follows/1`) {
  return { "@context": "https://www.w3.org/ns/activitystreams", id, type: "Follow", actor: remote.actor.id, object: `${ORIGIN}/ap/actor` };
}

test("webfinger resolves the configured username and aliases on the site host only", () => {
  const env = { SITE_ORIGIN: ORIGIN, ACTIVITYPUB_USERNAME: "essays", ACTIVITYPUB_ALIASES: "blog, old" };
  const jrd = webfingerResponse(env, "acct:essays@aifoc.us");
  assert.equal(jrd.subject, "acct:essays@aifoc.us");
  assert.deepEqual(jrd.links[0], { rel: "self", type: "application/activity+json", href: `${ORIGIN}/ap/actor` });
  assert.equal(webfingerResponse(env, "acct:blog@aifoc.us").subject, "acct:essays@aifoc.us");
  assert.equal(webfingerResponse(env, "acct:OLD@AIFOC.US").subject, "acct:essays@aifoc.us");
  assert.equal(webfingerResponse(env, `${ORIGIN}/ap/actor`).subject, "acct:essays@aifoc.us");
  assert.equal(webfingerResponse(env, "acct:someone@aifoc.us"), null);
  assert.equal(webfingerResponse(env, "acct:essays@example.com"), null);
  assert.equal(apConfig({ ACTIVITYPUB_USERNAME: "Bad Name!" }).username, "blog");
});

test("webfinger route returns JRD, 400 without resource, 404 for unknown", async () => {
  const env = { SITE_ORIGIN: ORIGIN };
  const ok = await onWebfinger({ request: new Request(`${ORIGIN}/.well-known/webfinger?resource=acct:blog@aifoc.us`), env });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("content-type"), /application\/jrd\+json/);
  assert.equal(ok.headers.get("access-control-allow-origin"), "*");
  assert.equal((await ok.json()).subject, "acct:blog@aifoc.us");
  assert.equal((await onWebfinger({ request: new Request(`${ORIGIN}/.well-known/webfinger`), env })).status, 400);
  const nf = await onWebfinger({ request: new Request(`${ORIGIN}/.well-known/webfinger?resource=acct:x@aifoc.us`), env });
  assert.equal(nf.status, 404);
});

test("actor document carries a stable RSA key created once", async () => {
  const env = siteEnv();
  const a = await actorDocument(env);
  const b = await actorDocument(env);
  assert.equal(a.id, `${ORIGIN}/ap/actor`);
  assert.equal(a.type, "Person");
  assert.equal(a.preferredUsername, "blog");
  assert.equal(a.inbox, `${ORIGIN}/ap/inbox`);
  assert.equal(a.endpoints.sharedInbox, `${ORIGIN}/ap/inbox`);
  assert.equal(a.publicKey.id, `${ORIGIN}/ap/actor#main-key`);
  assert.match(a.publicKey.publicKeyPem, /^-----BEGIN PUBLIC KEY-----/);
  assert.equal(a.publicKey.publicKeyPem, b.publicKey.publicKeyPem);
  const row = await env.READER_DB.prepare("SELECT COUNT(*) AS n FROM app_secrets").first();
  assert.equal(row.n, 1);
});

test("signatures round-trip and reject tampered bodies, stale dates and missing headers", async () => {
  const remote = await remoteServer();
  const env = siteEnv();
  const activity = followOf(remote);
  const req = await signedInboxRequest(remote, activity);
  const parsed = parseSignatureHeader(req.headers.get("signature"));
  assert.deepEqual(parsed.headers, ["(request-target)", "host", "date", "digest", "content-type"]);
  const actor = await verifyInboxRequest(env, req, JSON.stringify(activity), { fetchFn: remote.fetchFn });
  assert.equal(actor.id, remote.actor.id);

  const tampered = await signedInboxRequest(remote, activity, { tamper: true });
  await assert.rejects(
    verifyInboxRequest(env, tampered, await tampered.clone().text(), { fetchFn: remote.fetchFn }),
    /Digest does not match/,
  );
  await assert.rejects(
    verifyInboxRequest(env, req, JSON.stringify(activity), { fetchFn: remote.fetchFn, now: Date.now() + 13 * 3600_000 }),
    /Date header/,
  );
  const unsigned = new Request(`${ORIGIN}/ap/inbox`, { method: "POST", body: "{}" });
  await assert.rejects(verifyInboxRequest(env, unsigned, "{}", { fetchFn: remote.fetchFn }), /Signature header/);

  // A signature from a key that does not match the published one fails.
  const other = await remoteServer();
  const forged = await signedInboxRequest(other, activity);
  await assert.rejects(
    verifyInboxRequest(env, forged, JSON.stringify(activity), { fetchFn: remote.fetchFn }),
    /does not verify/,
  );
});

test("Follow stores the follower and sends a signed Accept; Undo removes it", async () => {
  const remote = await remoteServer();
  const env = siteEnv();
  const out = await handleInbox(env, await signedInboxRequest(remote, followOf(remote)), { fetchFn: remote.fetchFn });
  assert.equal(out.status, 202);
  assert.equal(out.result.followed, remote.actor.id);
  const row = await env.READER_DB.prepare("SELECT * FROM ap_followers").first();
  assert.equal(row.actor_id, remote.actor.id);
  assert.equal(row.inbox, `${REMOTE}/ap/inbox`);
  assert.equal(row.handle, "@blog@mastodon.example");

  await out.after();
  assert.equal(remote.received.length, 1);
  const accept = remote.received[0];
  assert.equal(accept.body.type, "Accept");
  assert.equal(accept.body.object.id, `${REMOTE}/follows/1`);
  assert.match(accept.headers.get("signature"), /keyId="https:\/\/aifoc\.us\/ap\/actor#main-key"/);

  // Our Accept verifies against our own published key.
  const acceptReq = new Request(accept.url, { method: "POST", headers: accept.headers, body: JSON.stringify(accept.body) });
  acceptReq.headers.set("host", "mastodon.example");
  const ourActor = await actorDocument(env);
  const ourFetch = async () => new Response(JSON.stringify(ourActor));
  assert.equal((await verifyInboxRequest(remote.env, acceptReq, JSON.stringify(accept.body), { fetchFn: ourFetch })).id, ourActor.id);

  const undo = { type: "Undo", id: `${REMOTE}/undo/1`, actor: remote.actor.id, object: followOf(remote) };
  const undone = await handleInbox(env, await signedInboxRequest(remote, undo), { fetchFn: remote.fetchFn });
  assert.equal(undone.result.unfollowed, remote.actor.id);
  assert.equal((await env.READER_DB.prepare("SELECT COUNT(*) AS n FROM ap_followers").first()).n, 0);
});

test("inbox rejects activities whose actor is not the signer, and ignores other types", async () => {
  const remote = await remoteServer();
  const env = siteEnv();
  const spoof = { ...followOf(remote), actor: `${REMOTE}/users/mallory` };
  await assert.rejects(
    handleInbox(env, await signedInboxRequest(remote, spoof), { fetchFn: remote.fetchFn }),
    /signer is not the activity actor/,
  );
  const like = { type: "Like", id: `${REMOTE}/likes/1`, actor: remote.actor.id, object: `${ORIGIN}/ap/objects/a/` };
  const out = await handleInbox(env, await signedInboxRequest(remote, like), { fetchFn: remote.fetchFn });
  assert.deepEqual(out.result, { ignored: "Like" });
  const otherFollow = { ...followOf(remote), object: `${ORIGIN}/ap/someone-else` };
  const ignored = await handleInbox(env, await signedInboxRequest(remote, otherFollow), { fetchFn: remote.fetchFn });
  assert.equal(ignored.result.ignored, "not a follow of this actor");
});

test("account Delete removes a follower only when the actor URL is gone", async () => {
  const remote = await remoteServer();
  const env = siteEnv();
  await handleInbox(env, await signedInboxRequest(remote, followOf(remote)), { fetchFn: remote.fetchFn });
  const del = { type: "Delete", id: `${REMOTE}/del/1`, actor: remote.actor.id, object: remote.actor.id };
  const unsigned = () => new Request(`${ORIGIN}/ap/inbox`, { method: "POST", body: JSON.stringify(del) });
  const still = await handleInbox(env, unsigned(), { fetchFn: remote.fetchFn });
  assert.equal(still.result.ignored, "actor still exists");
  const gone = await handleInbox(env, unsigned(), { fetchFn: async () => new Response("gone", { status: 410 }) });
  assert.equal(gone.result.removed, remote.actor.id);
  assert.equal((await env.READER_DB.prepare("SELECT COUNT(*) AS n FROM ap_followers").first()).n, 0);
});

async function addFollower(env, n, shared = null, joined = NOW) {
  await env.READER_DB.prepare(
    "INSERT INTO ap_followers (actor_id, inbox, shared_inbox, created_at, updated_at) VALUES (?, ?, ?, ?, 0)",
  )
    .bind(`https://s${n}.example/users/u${n}`, `https://s${n}.example/users/u${n}/inbox`, shared, joined)
    .run();
}

const ok202 = async () => new Response("", { status: 202 });

function recorder() {
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response("", { status: 202 });
  };
  return { sent, fetchFn };
}

const OLD = essay("/2025/01/old/", "2025-01-05");

test("a new follower's server gets the back catalogue once, with original dates", async () => {
  const env = siteEnv();
  const { sent, fetchFn } = recorder();
  const essays = [OLD, essay("/2026/12/recent/", "2026-12-20")];
  assert.equal((await deliverNewEssays(env, { essays, now: NOW, fetchFn })).seeded, 2);
  assert.equal((await deliverNewEssays(env, { essays, now: NOW, fetchFn })).sent, 0, "no followers, nothing to send");

  await addFollower(env, 1, "https://s1.example/inbox");
  assert.equal((await deliverNewEssays(env, { essays, now: NOW, fetchFn })).sent, 2);
  assert.deepEqual(sent.map((s) => s.url), ["https://s1.example/inbox", "https://s1.example/inbox"]);
  assert.deepEqual(sent.map((s) => s.body.object.published).sort(), ["2025-01-05T09:00:00Z", "2026-12-20T09:00:00Z"]);

  // A second follower behind the same shared inbox triggers nothing.
  await env.READER_DB.prepare(
    "INSERT INTO ap_followers (actor_id, inbox, shared_inbox, created_at, updated_at) VALUES ('https://s1.example/users/b', 'https://s1.example/users/b/inbox', 'https://s1.example/inbox', 0, 0)",
  ).run();
  assert.equal((await deliverNewEssays(env, { essays, now: NOW + 60_000, fetchFn })).sent, 0);

  // A follower on another server gets its own copy.
  await addFollower(env, 2);
  assert.equal((await deliverNewEssays(env, { essays, now: NOW + 60_000, fetchFn })).sent, 2);
  assert.equal(sent.at(-1).url, "https://s2.example/users/u2/inbox");
});

test("an old essay added later goes only to servers that gain a follower afterwards (#130)", async () => {
  const env = siteEnv();
  const { sent, fetchFn } = recorder();
  const recent = essay("/2026/12/recent/", "2026-12-20");
  await deliverNewEssays(env, { essays: [recent], now: NOW });
  await addFollower(env, 1);
  await deliverNewEssays(env, { essays: [recent], now: NOW, fetchFn });
  assert.equal(sent.length, 1);

  const late = { essays: [recent, OLD], fetchFn };
  assert.equal((await deliverNewEssays(env, { ...late, now: NOW + DAY })).seeded, 1);
  assert.equal((await deliverNewEssays(env, { ...late, now: NOW + 2 * DAY })).sent, 0);
  assert.equal(sent.length, 1);

  await addFollower(env, 2, null, NOW + 3 * DAY);
  assert.equal((await deliverNewEssays(env, { ...late, now: NOW + 3 * DAY })).sent, 2);
  assert.ok(sent.slice(1).every((s) => s.url.startsWith("https://s2.example/")));
});

test("each server receives essays oldest first, across runs", async () => {
  const env = siteEnv();
  const { sent, fetchFn } = recorder();
  // Path order is the reverse of date order.
  const old = Array.from({ length: DELIVERY_BATCH + 5 }, (_, i) =>
    essay(`/old-${String(99 - i)}/`, new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)),
  );
  await deliverNewEssays(env, { essays: old, now: NOW });
  await addFollower(env, 1);
  const essays = [essay("/2026/12/new/", "2026-12-22", "New essay"), ...old];
  assert.equal((await deliverNewEssays(env, { essays, now: NOW, fetchFn })).sent, DELIVERY_BATCH);
  assert.equal((await deliverNewEssays(env, { essays, now: NOW + 1, fetchFn })).sent, 6);
  const dates = sent.map((s) => s.body.object.published);
  assert.deepEqual(dates, [...dates].sort());
  assert.equal(sent.at(-1).body.object.url, `${ORIGIN}/2026/12/new/`);
});

test("a new essay goes ahead of another server's back catalogue", async () => {
  const env = siteEnv();
  const { sent, fetchFn } = recorder();
  const old = Array.from({ length: DELIVERY_BATCH }, (_, i) => essay(`/old-${i}/`, "2025-01-05"));
  await deliverNewEssays(env, { essays: old, now: NOW });
  await addFollower(env, 1);
  assert.equal((await deliverNewEssays(env, { essays: old, now: NOW, fetchFn })).sent, DELIVERY_BATCH);
  sent.length = 0;

  await addFollower(env, 2);
  const fresh = essay("/2026/12/new/", "2026-12-22", "New essay");
  const run = await deliverNewEssays(env, { essays: [...old, fresh], now: NOW, fetchFn });
  assert.deepEqual(run.queued.map((q) => q.href), ["/2026/12/new/"]);
  assert.equal(sent[0].url, "https://s1.example/users/u1/inbox");
  const { object, type } = sent[0].body;
  assert.equal(type, "Create");
  assert.equal(object.type, "Note");
  assert.equal(object.id, `${ORIGIN}/ap/objects/v2/2026/12/new/`);
  assert.equal(object.url, `${ORIGIN}/2026/12/new/`);
  assert.equal(object.published, "2026-12-22T09:00:00Z");
  assert.match(object.content, /<strong>New essay<\/strong>/);
  await deliverNewEssays(env, { essays: [...old, fresh], now: NOW + 1, fetchFn });
  const post = await env.READER_DB.prepare("SELECT status FROM ap_posts WHERE href = ?").bind(fresh.href).first();
  assert.equal(post.status, "sent");
});

test("'resend' deletes every old copy, then sends the essays again oldest first", async () => {
  const env = siteEnv();
  const { sent, fetchFn } = recorder();
  const n = DELIVERY_BATCH + 5;
  const essays = Array.from({ length: n }, (_, i) =>
    essay(`/old-${99 - i}/`, new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)),
  );
  await deliverNewEssays(env, { essays, now: NOW });
  await addFollower(env, 1);
  await deliverNewEssays(env, { essays, now: NOW, fetchFn });
  await deliverNewEssays(env, { essays, now: NOW, fetchFn });
  assert.equal(sent.length, n);
  sent.length = 0;

  await env.READER_DB.prepare("UPDATE ap_deliveries SET status = 'resend', attempts = 0").run();
  // One failed delete holds back every essay for that inbox.
  const down = await deliverNewEssays(env, { essays, now: NOW, fetchFn: async () => new Response("", { status: 503 }) });
  assert.deepEqual([down.deleted, down.sent], [0, 0]);

  const runs = [];
  for (let i = 0; i < 4; i++) {
    const run = await deliverNewEssays(env, { essays, now: NOW + DAY + i, fetchFn });
    assert.ok(run.deleted + run.sent <= DELIVERY_BATCH);
    runs.push([run.deleted, run.sent]);
  }
  assert.deepEqual(runs, [[25, 0], [5, 20], [0, 10], [0, 0]]);
  assert.deepEqual(sent.map((s) => s.body.type), [...Array(n).fill("Delete"), ...Array(n).fill("Create")]);
  assert.deepEqual(
    new Set(sent.slice(0, n).map((s) => s.body.object.id)),
    new Set(essays.map((e) => `${ORIGIN}/ap/objects${e.href}`)),
  );
  assert.deepEqual(sent.slice(n).map((s) => s.body.object.id), essays.map((e) => `${ORIGIN}/ap/objects/v2${e.href}`));
});

test("delivery retries server errors with backoff and gives up on 4xx", async () => {
  const env = siteEnv();
  await deliverNewEssays(env, { essays: [OLD], now: NOW });
  await addFollower(env, 1);
  await addFollower(env, 2);
  const fetchFn = async (url) => new Response("", { status: url.includes("s1.") ? 503 : 403 });
  const r1 = await deliverNewEssays(env, { essays: [OLD], now: NOW, fetchFn });
  assert.equal(r1.sent, 0);
  assert.equal(r1.failed, 1);
  const rows = (await env.READER_DB.prepare("SELECT status, attempts, next_at FROM ap_deliveries ORDER BY inbox").all()).results;
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[0].attempts, 1);
  assert.ok(rows[0].next_at > NOW);
  assert.equal(rows[1].status, "failed");
  assert.equal((await deliverNewEssays(env, { essays: [OLD], now: NOW + 60_000, fetchFn: ok202 })).sent, 0);
  assert.equal((await deliverNewEssays(env, { essays: [OLD], now: NOW + DAY, fetchFn: ok202 })).sent, 1);
});

test("an unreachable server is tried once per run and does not block others", async () => {
  const env = siteEnv();
  const essays = [OLD, essay("/b/", "2025-02-01"), essay("/c/", "2025-03-01")];
  await deliverNewEssays(env, { essays, now: NOW });
  await addFollower(env, 1);
  await addFollower(env, 2);
  let down = 0;
  const fetchFn = async (url) => {
    if (!url.includes("s1.")) return new Response("", { status: 202 });
    down += 1;
    throw new Error("connection refused");
  };
  assert.equal((await deliverNewEssays(env, { essays, now: NOW, fetchFn })).sent, 3);
  assert.equal(down, 1);
  await deliverNewEssays(env, { essays, now: NOW + 60_000, fetchFn });
  assert.equal(down, 1);
  assert.equal((await deliverNewEssays(env, { essays, now: NOW + DAY, fetchFn: ok202 })).sent, 3);
});

test("pending deliveries survive an unreadable catalogue and are dropped after an unfollow", async () => {
  const env = siteEnv();
  const pending = async () =>
    (await env.READER_DB.prepare("SELECT COUNT(*) AS n FROM ap_deliveries WHERE status = 'pending'").first()).n;
  await deliverNewEssays(env, { essays: [OLD], now: NOW });
  await addFollower(env, 1);
  await deliverNewEssays(env, { essays: [OLD], now: NOW, fetchFn: async () => new Response("", { status: 503 }) });
  assert.equal(await pending(), 1);
  assert.equal((await deliverNewEssays(env, { essays: [], now: NOW + DAY, fetchFn: ok202 })).note, "no essays found");
  assert.equal(await pending(), 1);
  await env.READER_DB.prepare("DELETE FROM ap_followers").run();
  assert.equal((await deliverNewEssays(env, { essays: [OLD], now: NOW + DAY, fetchFn: ok202 })).sent, 0);
  assert.equal(await pending(), 0);
});

test("Create activity uses hook text over summary and escapes HTML", () => {
  const env = { SITE_ORIGIN: ORIGIN };
  const act = createActivity(env, { ...essay("/2026/12/x/", "2026-12-22", "A <b>title</b>"), hook: "Hook & more" });
  assert.match(act.object.content, /A &lt;b&gt;title&lt;\/b&gt;|A title/);
  assert.match(act.object.content, /Hook &amp; more/);
  assert.equal(act.id, `${ORIGIN}/ap/objects/v2/2026/12/x/#create`);
});

function assetsWith(essays) {
  return {
    fetch: async () =>
      new Response(JSON.stringify({ articles: essays.map((e) => ({ url: e.url, title: e.title, date: e.date })) })),
  };
}

test("/ap routes: actor JSON or redirect, outbox, followers count, objects, inbox method and origin checks", async () => {
  const essays = [essay("/2026/12/new/", "2026-12-22", "New essay")];
  const env = siteEnv({ ASSETS: assetsWith(essays) });
  const ctx = (path, init = {}) => ({ request: new Request(`${ORIGIN}${path}`, init), env, waitUntil() {} });

  const actor = await onAp(ctx("/ap/actor", { headers: { accept: "application/activity+json" } }));
  assert.equal(actor.status, 200);
  assert.match(actor.headers.get("content-type"), /application\/activity\+json/);
  assert.equal((await actor.json()).id, `${ORIGIN}/ap/actor`);
  assert.ok(actor.headers.get("content-security-policy"));

  const html = await onAp(ctx("/ap/actor", { headers: { accept: "text/html" } }));
  assert.equal(html.status, 302);
  assert.equal(html.headers.get("location"), `${ORIGIN}/follow/`);

  const outbox = await (await onAp(ctx("/ap/outbox"))).json();
  assert.equal(outbox.totalItems, 1);
  assert.equal(outbox.orderedItems[0].object.url, `${ORIGIN}/2026/12/new/`);

  assert.equal((await (await onAp(ctx("/ap/followers"))).json()).totalItems, 0);

  const obj = await onAp(ctx("/ap/objects/v2/2026/12/new/", { headers: { accept: "application/activity+json" } }));
  assert.equal((await obj.json()).type, "Note");
  assert.equal((await onAp(ctx("/ap/objects/v2/2026/12/missing/"))).status, 404);
  const retired = await onAp(ctx("/ap/objects/2026/12/new/", { headers: { accept: "application/activity+json" } }));
  assert.equal(retired.status, 410);
  assert.equal((await retired.json()).type, "Tombstone");

  assert.equal((await onAp(ctx("/ap/inbox"))).status, 405);
  const preview = await onAp({
    request: new Request("https://abc.aifocus.pages.dev/ap/inbox", { method: "POST", body: "{}" }),
    env,
    waitUntil() {},
  });
  assert.equal(preview.status, 403);
  const unsigned = await onAp(ctx("/ap/inbox", { method: "POST", body: JSON.stringify({ type: "Follow", actor: `${REMOTE}/u` }) }));
  assert.equal(unsigned.status, 401);
});

test("/api/activitypub/deliver checks the token and origin", async () => {
  const env = siteEnv({ AUTOPOST_TOKEN: "s3cret", ASSETS: assetsWith([]) });
  const call = (url, headers = {}) => onDeliver({ request: new Request(url, { method: "POST", headers }), env });
  assert.equal((await call(`${ORIGIN}/api/activitypub/deliver`)).status, 403);
  assert.equal((await call("https://preview.example/api/activitypub/deliver", { authorization: "Bearer s3cret" })).status, 403);
  const ok = await call(`${ORIGIN}/api/activitypub/deliver`, { authorization: "Bearer s3cret" });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).note, "no essays found");
  // Repeated calls do no work until the interval has passed (#116).
  const again = await call(`${ORIGIN}/api/activitypub/deliver`, { authorization: "Bearer s3cret" });
  assert.equal((await again.json()).skipped, "ran-recently");
});

test("aifocus-cron calls the delivery endpoint with the token", async () => {
  let seen;
  await runActivityPubDelivery({ SITE_ORIGIN: ORIGIN, AUTOPOST_TOKEN: "s3cret" }, async (url, init) => {
    seen = { url, init };
    return new Response("{}");
  });
  assert.equal(seen.url, `${ORIGIN}/api/activitypub/deliver`);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.Authorization, "Bearer s3cret");
});
