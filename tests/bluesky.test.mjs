// Tests for ATProto TIDs, OAuth 2.1 (PAR/PKCE/DPoP/mixup/refresh), Bluesky
// manual publisher, custom post composer (text/external card/1-4 images),
// public /.well-known + /oauth + /xrpc routes, middleware WS passthrough, and
// Access/SameOrigin/audit enforcement across /api/admin/{bluesky,pds,atproto}/*.

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { createD1 } from "./helpers/d1.mjs";
import { AUD, TEAM, makeSigner } from "./helpers/reader-fixtures.mjs";
import { resetAccessCache } from "../functions/_lib/access.js";

import { decodeTid, encodeTid, isValidTid, nextTid } from "../functions/_lib/atproto-tid.js";
import {
  finishOAuthCallback,
  getAtprotoStatus,
  getDomainDid,
  openOAuthClient,
  setDomainDid,
  startOAuthConnect,
} from "../functions/_lib/atproto-oauth.js";
import {
  MAX_GRAPHEMES,
  MAX_THUMB_BYTES,
  buildFacets,
  composeEssayPost,
  getBlueskyStatus,
  publishCustomPost,
  publishEssay,
  seedBlueskyBaseline,
  setEssaySkipped,
} from "../functions/_lib/bluesky.js";

import { onRequest as onMiddleware } from "../functions/_middleware.js";
import { onRequest as onOAuthRoute } from "../functions/oauth/[[path]].js";
import { onRequest as onXrpcRoute } from "../functions/xrpc/[[path]].js";
import { onRequest as onDidJson } from "../functions/.well-known/did.json.js";
import { onRequest as onAtprotoDid } from "../functions/.well-known/atproto-did.js";
import { onRequestGet as onAtprotoCallback } from "../functions/admin/atproto/callback.js";
import { onRequestGet as onBlueskyIndex } from "../functions/api/admin/bluesky/index.js";
import { onRequestPost as onBlueskySeed } from "../functions/api/admin/bluesky/seed.js";
import { onRequestPost as onBlueskySkip } from "../functions/api/admin/bluesky/skip.js";
import { onRequestPost as onBlueskyPublish } from "../functions/api/admin/bluesky/publish.js";
import { onRequestGet as onPdsIndex } from "../functions/api/admin/pds/index.js";
import { onRequestPost as onPdsCrawl } from "../functions/api/admin/pds/crawl.js";
import { onRequestPost as onPdsProfile } from "../functions/api/admin/pds/profile.js";
import { onRequestPost as onPdsProfileImage } from "../functions/api/admin/pds/profile-image.js";
import { onRequestPost as onOAuthConnect } from "../functions/api/admin/atproto/connect.js";
import { onRequestPost as onOAuthDisconnect } from "../functions/api/admin/atproto/disconnect.js";
import { onRequestPost as onDomainDid } from "../functions/api/admin/atproto/did.js";

const ORIGIN = "https://aifoc.us";
const MIGRATIONS = ["0004_og_hooks.sql", "0009_admin_actions.sql", "0012_bluesky.sql"].map((f) =>
  fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)),
);

const ESSAYS = [
  {
    url: `${ORIGIN}/setting-goals/`,
    title: "setting goals",
    date: "2026-12-01T10:00:00Z",
    summary: "Short summary of setting goals with agents.",
  },
  {
    url: `${ORIGIN}/slice-for-agents/`,
    title: "slice for agents: which web primitives matter",
    date: "2026-12-03T10:00:00Z",
    summary: "Mapping SLICE properties directly onto autonomous agent sandboxes.",
  },
];

const FAKE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeStubPds() {
  const blobs = new Map();
  const records = new Map();
  let profile = {
    $type: "app.bsky.actor.profile",
    displayName: "AI Focus",
    description: "Essays and labs by @paul.kinlan.me. https://aifoc.us",
  };
  let seq = 0;
  let lastCrawl = null;

  const stub = {
    async getIdentity(origin = ORIGIN) {
      return {
        did: "did:web:aifoc.us",
        handle: "aifoc.us",
        pdsUrl: origin,
        publicKeyMultibase: "zDnaeFakeKey",
        rev: `rev${seq}`,
        commitCid: `bafyreicommit${seq}`,
        dataCid: `bafyreidata${seq}`,
        recordsCount: records.size + 1,
        postsCount: [...records.keys()].filter((k) => k.startsWith("app.bsky.feed.post/")).length,
        blobsCount: blobs.size,
        firehoseSeq: seq + 3,
        connectedSubscribers: 0,
        lastCrawlAt: lastCrawl?.at || null,
        lastCrawlStatus: lastCrawl?.status || null,
        lastCrawlError: lastCrawl?.error || null,
        lastCrawlRelay: lastCrawl?.relay || null,
      };
    },
    async getProfile() {
      return profile;
    },
    async putBlob(_origin, mimeType, bytes) {
      const cid = `bafkrei${(blobs.size + 1).toString().padStart(20, "a")}`;
      blobs.set(cid, { mimeType, bytes: new Uint8Array(bytes) });
      return { $type: "blob", ref: { $link: cid }, mimeType, size: bytes.length };
    },
    async commitOps(_origin, ops) {
      seq += 1;
      const results = [];
      for (const op of ops) {
        const path = `${op.collection}/${op.rkey}`;
        if (op.action === "delete") {
          records.delete(path);
        } else {
          const cid = `bafyrei${seq.toString().padStart(20, "b")}`;
          records.set(path, { uri: `at://did:web:aifoc.us/${path}`, cid, record: op.record });
          results.push({ action: op.action, uri: `at://did:web:aifoc.us/${path}`, cid });
        }
      }
      return { did: "did:web:aifoc.us", handle: "aifoc.us", rev: `rev${seq}`, commitCid: `bafyreicommit${seq}`, results };
    },
    async getRecordInfo(_origin, collection, rkey) {
      const row = records.get(`${collection}/${rkey}`);
      return row ? { uri: row.uri, cid: row.cid } : null;
    },
    async updateProfile(_origin, patch = {}) {
      if (patch.displayName !== undefined) {
        if ([...String(patch.displayName).trim()].length > 64) {
          throw new Error("InvalidRecord: displayName is limited to 64 characters");
        }
        profile = { ...profile, displayName: String(patch.displayName).trim() };
      }
      if (patch.description !== undefined) {
        profile = { ...profile, description: String(patch.description).trim() };
      }
      for (const slot of ["avatar", "banner"]) {
        if (patch[slot] === undefined) continue;
        if (patch[slot] === null) {
          const next = { ...profile };
          delete next[slot];
          profile = next;
        } else {
          const blob = await stub.putBlob(ORIGIN, patch[slot].mimeType, patch[slot].bytes);
          profile = { ...profile, [slot]: blob };
        }
      }
      return { did: "did:web:aifoc.us", rev: `rev${++seq}`, profile };
    },
    async requestCrawl(_origin, relay = "https://bsky.network") {
      lastCrawl = { ok: true, status: "HTTP 200", error: null, relay, hostname: "aifoc.us", at: Date.now() };
      return lastCrawl;
    },
    async fetch(request) {
      const p = new URL(request.url).pathname;
      if (p === "/.well-known/did.json") return Response.json({ id: "did:web:aifoc.us" });
      if (p === "/.well-known/atproto-did") return new Response("did:web:aifoc.us", { headers: { "content-type": "text/plain" } });
      if (p === "/xrpc/_health") return Response.json({ version: "aifocus-micro-pds/1" });
      if (p === "/xrpc/com.atproto.sync.subscribeRepos") {
        return new Response(null, { status: 200, headers: { "x-ws-mock": "1" } });
      }
      return Response.json({ error: "NotFound" }, { status: 404 });
    },
  };

  return {
    records,
    blobs,
    binding: { getByName: () => stub },
    stub,
  };
}

function makeEnv(extra = {}, pds = makeStubPds()) {
  const db = createD1(MIGRATIONS);
  return {
    db,
    pds,
    env: {
      SITE_ORIGIN: ORIGIN,
      READER_DB: db,
      ATPROTO_PDS: pds.binding,
      ASSETS: {
        fetch: async (req) => {
          const path = new URL(req.url).pathname;
          if (path === "/index.json") {
            return Response.json({ articles: ESSAYS });
          }
          if (path === "/images/card.jpeg") {
            return new Response(FAKE_JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
          }
          if (path === "/images/bluesky-avatar.png" || path === "/images/bluesky-banner.png") {
            return new Response(FAKE_PNG, { status: 200, headers: { "content-type": "image/png" } });
          }
          return new Response("Not Found", { status: 404 });
        },
      },
      ...extra,
    },
  };
}

function adminReq(path, { method = "GET", body, rawBody, contentType, headers = {}, origin = ORIGIN } = {}) {
  const h = new Headers(headers);
  if (origin !== null) h.set("Origin", origin);
  let reqBody;
  if (rawBody !== undefined) {
    reqBody = rawBody;
    if (contentType) h.set("Content-Type", contentType);
  } else if (body !== undefined) {
    reqBody = JSON.stringify(body);
    h.set("Content-Type", "application/json");
  }
  return new Request(`${ORIGIN}${path}`, { method, headers: h, body: reqBody });
}

test("atproto-tid encodes, decodes, validates, and increments strictly monotonically", () => {
  const tid = encodeTid(1700000000000000n, 17);
  assert.equal(isValidTid(tid), true);
  assert.deepEqual(decodeTid(tid), { timestamp: 1700000000000000n, clockId: 17 });
  assert.equal(isValidTid("invalid!"), false);
  const a = nextTid();
  const b = nextTid();
  assert.ok(b > a);
});

test("buildFacets computes accurate UTF-8 byte offsets for URLs, hashtags, and resolvable mentions", async () => {
  const text = "Hi \u{1F680} check https://aifoc.us/slice-for-agents/?a=1. #WebAI @alice.bsky.social and @missing.example!";
  const facets = await buildFacets(text, {
    resolveHandleFn: async (handle) => (handle === "alice.bsky.social" ? { did: "did:plc:alice1234567890123456" } : null),
  });
  const enc = new TextEncoder();
  const bytes = enc.encode(text);
  const dec = new TextDecoder();

  assert.equal(facets.length, 3);
  assert.equal(dec.decode(bytes.slice(facets[0].index.byteStart, facets[0].index.byteEnd)), "https://aifoc.us/slice-for-agents/?a=1");
  assert.equal(facets[0].features[0].$type, "app.bsky.richtext.facet#link");
  assert.equal(dec.decode(bytes.slice(facets[1].index.byteStart, facets[1].index.byteEnd)), "#WebAI");
  assert.equal(facets[1].features[0].tag, "WebAI");
  assert.equal(dec.decode(bytes.slice(facets[2].index.byteStart, facets[2].index.byteEnd)), "@alice.bsky.social");
  assert.equal(facets[2].features[0].did, "did:plc:alice1234567890123456");
});

test("composeEssayPost uses og_hooks override, respects 300-grapheme bound, and rejects over-limit text", async () => {
  const { db, env } = makeEnv();
  await db
    .prepare("INSERT INTO og_hooks (path, hook, source, model, updated_at) VALUES (?, ?, 'manual', NULL, ?)")
    .bind("/setting-goals/", "Custom OG hook line for goal essays.", Date.now())
    .run();

  const status = await getBlueskyStatus(env, ORIGIN);
  assert.equal(status.totalEssays, 2);
  const goal = status.ready.find((e) => e.href === "/setting-goals/");
  assert.match(goal.suggestedText, /Custom OG hook line for goal essays\./);

  const composed = await composeEssayPost(
    { href: "/setting-goals/", title: "Title", hook: "Short hook" },
    { env, resolveHandleFn: null },
  );
  assert.ok(composed.graphemes <= MAX_GRAPHEMES);

  await assert.rejects(
    () => composeEssayPost({ href: "/setting-goals/", title: "Title" }, { env, customText: "a".repeat(301) }),
    /max 300/,
  );
});

test("seedBlueskyBaseline, setEssaySkipped, and publishEssay work end-to-end on self-hosted PDS", async () => {
  const { db, pds, env } = makeEnv();

  const seed1 = await seedBlueskyBaseline(env, ORIGIN);
  assert.equal(seed1.seededCount, 2);
  const seed2 = await seedBlueskyBaseline(env, ORIGIN);
  assert.equal(seed2.seededCount, 0);

  // Move /setting-goals/ back to ready (delete seeded status) and verify dry run + publish.
  const unskip = await setEssaySkipped(env, ORIGIN, "/setting-goals/", false);
  assert.equal(unskip.status, "ready");

  const dry = await publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", dryRun: true, resolveHandleFn: null });
  assert.equal(dry.ok, true);
  assert.equal(dry.preview.thumbPath, "/og/setting-goals.png");

  const pub = await publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", resolveHandleFn: null });
  assert.equal(pub.ok, true);
  assert.equal(pub.entry.href, "/setting-goals/");
  assert.equal(pub.entry.thumbPath, "/images/card.jpeg");
  assert.equal(pds.blobs.size, 1);
  assert.equal(pds.records.size, 1);

  // Duplicate publish returns 409 unless force: true.
  const dup = await publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", resolveHandleFn: null });
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);

  // Skip an unposted essay and fail skip on posted essay.
  const skip = await setEssaySkipped(env, ORIGIN, "/slice-for-agents/", true);
  assert.equal(skip.status, "skipped");
  const skipPosted = await setEssaySkipped(env, ORIGIN, "/setting-goals/", true);
  assert.equal(skipPosted.status, 409);

  const postRow = await db.prepare("SELECT status, at_uri FROM bluesky_posts WHERE href = ?").bind("/setting-goals/").first();
  assert.equal(postRow.status, "posted");
  assert.match(postRow.at_uri, /^at:\/\/did:web:aifoc\.us\/app\.bsky\.feed\.post\//);
});

test("publishCustomPost supports plain text, external link card (auto OG & SSRF guard), and 1-4 images", async () => {
  const { pds, env } = makeEnv();

  // Plain text custom post with mention & hashtag.
  const plain = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Shipping a note on #WebAgents",
    resolveHandleFn: null,
  });
  assert.equal(plain.ok, true);
  assert.equal(plain.entry.embedKind, "none");

  // External link card SSRF guard blocks localhost and http:.
  const badUrl = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Look at this",
    embed: { type: "external", uri: "http://127.0.0.1:8080/secret" },
    resolveHandleFn: null,
  });
  assert.equal(badUrl.ok, false);
  assert.equal(badUrl.status, 400);

  // External link card with essayPath auto-attaches card thumb.
  const card = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Re-reading slice for agents",
    embed: { type: "external", uri: `${ORIGIN}/slice-for-agents/`, title: "Slice", description: "Desc", essayPath: "/slice-for-agents/" },
    dryRun: true,
    resolveHandleFn: null,
  });
  assert.equal(card.ok, true);
  assert.equal(card.preview.embed.external.thumb.path, "/images/card.jpeg");

  // Multi-image post (2 images with alt text and aspectRatio) + validation caps.
  const tooMany = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Five images",
    embed: {
      type: "images",
      images: Array.from({ length: 5 }, () => ({ mimeType: "image/png", bytes: FAKE_PNG, alt: "ok" })),
    },
    resolveHandleFn: null,
  });
  assert.equal(tooMany.status, 400);

  const oversized = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Huge image",
    embed: {
      type: "images",
      images: [{ mimeType: "image/jpeg", bytes: new Uint8Array(MAX_THUMB_BYTES), alt: "big" }],
    },
    resolveHandleFn: null,
  });
  assert.equal(oversized.status, 400);

  const imgsRes = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Two screenshots #demo",
    embed: {
      type: "images",
      images: [
        { mimeType: "image/png", bytes: FAKE_PNG, alt: "First screenshot", width: 800, height: 600 },
        { mimeType: "image/jpeg", bytes: FAKE_JPEG, alt: "Second screenshot", width: 640, height: 480 },
      ],
    },
    resolveHandleFn: null,
  });
  assert.equal(imgsRes.ok, true);
  assert.equal(imgsRes.entry.embedKind, "images");
  assert.equal(pds.blobs.size, 2);
});

test("ATProto OAuth 2.1 PAR/PKCE/DPoP flow, mixup check, token refresh CAS, disconnect, and strict ATProto-native mode", async () => {
  const { db, env } = makeEnv();
  const targetDid = "did:plc:abcdefghijklmnopqrstuvwx";
  const targetHandle = "author.example";
  const pdsUrl = "https://pds.example";
  const issuer = "https://auth.example";

  let parCount = 0;
  let tokenCount = 0;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://cloudflare-dns.com/dns-query")) {
      return Response.json({ Status: 0, Answer: [{ data: `"did=${targetDid}"` }] });
    }
    if (u === `https://plc.directory/${targetDid}` || u === `https://plc.directory/${encodeURIComponent(targetDid)}`) {
      return Response.json({
        id: targetDid,
        alsoKnownAs: [`at://${targetHandle}`],
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pdsUrl }],
      });
    }
    if (u === `${pdsUrl}/.well-known/oauth-protected-resource`) {
      return Response.json({ resource: pdsUrl, authorization_servers: [issuer] });
    }
    if (u === `${issuer}/.well-known/oauth-authorization-server`) {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/oauth/token`,
        pushed_authorization_request_endpoint: `${issuer}/oauth/par`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
        token_endpoint_auth_signing_alg_values_supported: ["ES256"],
        dpop_signing_alg_values_supported: ["ES256"],
      });
    }
    if (u === `${issuer}/oauth/par`) {
      parCount += 1;
      assert.ok(init.headers?.DPoP || init.headers?.dpop);
      if (parCount === 1) {
        return new Response(JSON.stringify({ error: "use_dpop_nonce" }), {
          status: 400,
          headers: { "content-type": "application/json", "dpop-nonce": "nonce-1" },
        });
      }
      return new Response(JSON.stringify({ request_uri: "urn:ietf:params:oauth:request_uri:req1" }), {
        status: 201,
        headers: { "content-type": "application/json", "dpop-nonce": "nonce-2" },
      });
    }
    if (u === `${issuer}/oauth/token`) {
      tokenCount += 1;
      const params = new URLSearchParams(String(init.body || ""));
      assert.equal(params.get("client_id"), `${ORIGIN}/oauth/client-metadata.json`);
      return new Response(
        JSON.stringify({
          access_token: `tok-${tokenCount}`,
          refresh_token: `ref-${tokenCount}`,
          token_type: "DPoP",
          sub: targetDid,
          scope: "atproto transition:generic",
          expires_in: tokenCount === 1 ? 30 : 3600,
        }),
        { status: 200, headers: { "content-type": "application/json", "dpop-nonce": `nonce-${tokenCount + 2}` } },
      );
    }
    if (u === `${pdsUrl}/xrpc/com.atproto.repo.createRecord`) {
      return Response.json({ uri: `at://${targetDid}/app.bsky.feed.post/3k8zz00000001`, cid: "bafyrei123" });
    }
    throw new Error(`Unexpected mock fetch URL: ${u}`);
  };

  const started = await startOAuthConnect(env, db, targetHandle, { fetchFn: mockFetch });
  assert.equal(parCount, 2);
  const authUrl = new URL(started.authorizeUrl);

  // Mix-up guard rejects mismatched iss parameter on callback.
  const mixupStart = await startOAuthConnect(env, db, targetHandle, { fetchFn: mockFetch });
  const mixupState = new URL(mixupStart.authorizeUrl).searchParams.get("request_uri");
  assert.ok(mixupState);
  const stateRows = (await db.prepare("SELECT state FROM atproto_oauth_states ORDER BY created_at ASC").all()).results;
  assert.equal(stateRows.length, 2);
  await assert.rejects(
    () => finishOAuthCallback(env, db, new URLSearchParams({ state: stateRows[1].state, code: "c1", iss: "https://evil.example" }), { fetchFn: mockFetch }),
    /does not match/,
  );

  // Missing state is also rejected before token exchange.
  await assert.rejects(() => finishOAuthCallback(env, db, new URLSearchParams({ code: "c1" }), { fetchFn: mockFetch }), /missing state/);

  const finished = await finishOAuthCallback(
    env,
    db,
    new URLSearchParams({ state: stateRows[0].state, code: "auth-code-1", iss: issuer }),
    { fetchFn: mockFetch },
  );
  assert.equal(finished.did, targetDid);
  assert.equal(authUrl.searchParams.get("request_uri"), "urn:ietf:params:oauth:request_uri:req1");

  // expires_in was 30s (< 120s REFRESH_SKEW_MS), so openOAuthClient refreshes automatically.
  const client = await openOAuthClient(env, db, { fetchFn: mockFetch });
  assert.equal(tokenCount, 2);
  assert.equal(client.did, targetDid);

  // Publishing while OAuth session is active routes through the OAuth session client instead of self-hosted PDS.
  const oauthPost = await publishCustomPost(env, {
    origin: ORIGIN,
    text: "Posted over OAuth DPoP",
    fetchFn: mockFetch,
    resolveHandleFn: null,
  });
  assert.equal(oauthPost.ok, true);
  assert.equal(oauthPost.entry.webUrl, `https://bsky.app/profile/${targetHandle}/post/3k8zz00000001`);

  // Domain DID override takes precedence over PDS in /.well-known/atproto-did.
  await setDomainDid(env, targetDid);
  const status = await getAtprotoStatus(env);
  assert.equal(status.domainDid.did, targetDid);
  const wkDid = await onAtprotoDid({ request: new Request(`${ORIGIN}/.well-known/atproto-did`), env });
  assert.equal(await wkDid.text(), targetDid);

  // Clearing DID override falls back to self-hosted micro-PDS did:web:aifoc.us.
  await setDomainDid(env, "");
  assert.equal((await getDomainDid(env)).did, null);
  const wkFallback = await onAtprotoDid({ request: new Request(`${ORIGIN}/.well-known/atproto-did`), env });
  assert.equal(await wkFallback.text(), "did:web:aifoc.us");

  // Disconnecting OAuth while BLUESKY_PUBLISHER_MODE=external leaves publisher unconfigured (ATProto-native only).
  resetAccessCache();
  const { sign, fetchImpl } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const jwt = await sign({ aud: AUD, iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 60, email: "paul@aifoc.us" });
    const discRes = await onOAuthDisconnect({
      request: adminReq("/api/admin/atproto/disconnect", {
        method: "POST",
        body: {},
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      }),
      env: { ...env, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD },
    });
    assert.equal(discRes.status, 200);
    assert.equal((await discRes.json()).removed, 1);
  } finally {
    globalThis.fetch = realFetch;
  }

  const extUnconfiguredEnv = { ...env, BLUESKY_PUBLISHER_MODE: "external" };
  const extStatus = await getBlueskyStatus(extUnconfiguredEnv, ORIGIN);
  assert.equal(extStatus.configured, false);
  assert.equal(extStatus.mode, "");

  const extPost = await publishCustomPost(extUnconfiguredEnv, {
    origin: ORIGIN,
    text: "Should refuse without OAuth in external mode",
    resolveHandleFn: null,
  });
  assert.equal(extPost.ok, false);
  assert.equal(extPost.status, 503);
});

test("public /oauth, /xrpc, /.well-known routes and WebSocket middleware passthrough", async () => {
  const { env } = makeEnv();

  const metaRes = await onOAuthRoute({ request: new Request(`${ORIGIN}/oauth/client-metadata.json`), env });
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.client_id, `${ORIGIN}/oauth/client-metadata.json`);
  assert.ok(metaRes.headers.get("Strict-Transport-Security"));

  const jwksRes = await onOAuthRoute({ request: new Request(`${ORIGIN}/oauth/jwks.json`), env });
  const jwks = await jwksRes.json();
  assert.equal(jwks.keys.length, 1);

  const didRes = await onDidJson({ request: new Request(`${ORIGIN}/.well-known/did.json`), env });
  assert.equal((await didRes.json()).id, "did:web:aifoc.us");

  const xrpcRes = await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/_health`), env });
  assert.equal((await xrpcRes.json()).version, "aifocus-micro-pds/1");

  // Middleware must not re-wrap WebSocket upgrade requests.
  let nextCalled = false;
  const mockWsRes = new Response(null, { status: 200 });
  const mwRes = await onMiddleware({
    request: new Request(`${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos`, { headers: { Upgrade: "websocket" } }),
    next: async () => {
      nextCalled = true;
      return mockWsRes;
    },
    env,
  });
  assert.equal(nextCalled, true);
  assert.equal(mwRes, mockWsRes);
});

test("admin API routes enforce Access JWT, same-origin POST, validation, and admin_actions audit trail", async () => {
  resetAccessCache();
  const { sign, fetchImpl } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;

  try {
    const { db, env: baseEnv } = makeEnv();
    const env = { ...baseEnv, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
    const jwt = await sign({ aud: AUD, iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, email: "paul@aifoc.us" });
    const auth = { "Cf-Access-Jwt-Assertion": jwt };

    // Unauthenticated -> 403 across endpoints.
    assert.equal((await onBlueskyIndex({ request: adminReq("/api/admin/bluesky"), env })).status, 403);
    assert.equal((await onPdsIndex({ request: adminReq("/api/admin/pds"), env })).status, 403);
    assert.equal((await onAtprotoCallback({ request: adminReq("/admin/atproto/callback"), env })).status, 403);

    // Cross-origin POST -> 403 even with valid JWT.
    assert.equal(
      (await onBlueskySeed({ request: adminReq("/api/admin/bluesky/seed", { method: "POST", body: {}, headers: auth, origin: "https://evil.example" }), env })).status,
      403,
    );
    assert.equal(
      (await onPdsCrawl({ request: adminReq("/api/admin/pds/crawl", { method: "POST", body: {}, headers: auth, origin: "https://evil.example" }), env })).status,
      403,
    );
    assert.equal(
      (await onDomainDid({ request: adminReq("/api/admin/atproto/did", { method: "POST", body: { did: "did:web:aifoc.us" }, headers: auth, origin: "https://evil.example" }), env })).status,
      403,
    );

    // Authenticated GET status & PDS status.
    const idx = await (await onBlueskyIndex({ request: adminReq("/api/admin/bluesky", { headers: auth }), env })).json();
    assert.equal(idx.ok, true);
    assert.equal(idx.moderator, "paul@aifoc.us");

    const pdsIdx = await (await onPdsIndex({ request: adminReq("/api/admin/pds", { headers: auth }), env })).json();
    assert.equal(pdsIdx.identity.did, "did:web:aifoc.us");
    assert.equal(pdsIdx.defaultAvatarPath, "/images/bluesky-avatar.png");
    assert.equal(pdsIdx.defaultBannerPath, "/images/bluesky-banner.png");

    // Seed, skip, publish multipart custom image post.
    const seedRes = await (await onBlueskySeed({ request: adminReq("/api/admin/bluesky/seed", { method: "POST", body: {}, headers: auth }), env })).json();
    assert.equal(seedRes.seededCount, 2);

    const skipRes = await (await onBlueskySkip({ request: adminReq("/api/admin/bluesky/skip", { method: "POST", body: { href: "/setting-goals/", skipped: true }, headers: auth }), env })).json();
    assert.equal(skipRes.status, "skipped");

    const form = new FormData();
    form.set("text", "Multipart custom post");
    form.set("embedType", "images");
    form.append("images", new File([FAKE_PNG], "shot.png", { type: "image/png" }));
    form.append("alts", "Screenshot alt");
    form.append("widths", "800");
    form.append("heights", "600");
    const pubFormRes = await onBlueskyPublish({
      request: new Request(`${ORIGIN}/api/admin/bluesky/publish`, { method: "POST", headers: { ...auth, Origin: ORIGIN }, body: form }),
      env,
    });
    assert.equal(pubFormRes.status, 200);
    assert.equal((await pubFormRes.json()).entry.embedKind, "images");

    // PDS profile, profile image, crawl, and domain DID audit mutations.
    const profRes = await onPdsProfile({
      request: adminReq("/api/admin/pds/profile", { method: "POST", body: { applyDefaults: true }, headers: auth }),
      env,
    });
    const profJson = await profRes.json();
    assert.equal(profJson.ok, true);
    assert.match(profJson.avatarPath, /^\/xrpc\/com\.atproto\.sync\.getBlob\?/);
    assert.match(profJson.bannerPath, /^\/xrpc\/com\.atproto\.sync\.getBlob\?/);

    const badImg = await onPdsProfileImage({
      request: adminReq("/api/admin/pds/profile-image?slot=avatar", {
        method: "POST",
        rawBody: FAKE_PNG,
        contentType: "image/gif",
        headers: auth,
      }),
      env,
    });
    assert.equal(badImg.status, 400);

    const goodImg = await onPdsProfileImage({
      request: adminReq("/api/admin/pds/profile-image?slot=avatar", {
        method: "POST",
        rawBody: FAKE_PNG,
        contentType: "image/png",
        headers: auth,
      }),
      env,
    });
    assert.equal((await goodImg.json()).slot, "avatar");

    const crawlRes = await onPdsCrawl({
      request: adminReq("/api/admin/pds/crawl", { method: "POST", body: { relay: "https://bsky.network" }, headers: auth }),
      env,
    });
    assert.equal((await crawlRes.json()).status, "HTTP 200");

    const didSave = await onDomainDid({
      request: adminReq("/api/admin/atproto/did", { method: "POST", body: { did: "did:plc:abcdefghijklmnopqrstuvwx" }, headers: auth }),
      env,
    });
    assert.equal((await didSave.json()).did, "did:plc:abcdefghijklmnopqrstuvwx");

    const connectBad = await onOAuthConnect({
      request: adminReq("/api/admin/atproto/connect", { method: "POST", body: {}, headers: auth }),
      env,
    });
    assert.equal(connectBad.status, 400);

    const callbackErr = await onAtprotoCallback({
      request: adminReq("/admin/atproto/callback?state=missing", { headers: auth }),
      env,
    });
    assert.equal(callbackErr.status, 400);
    const errHtml = await callbackErr.text();
    assert.doesNotMatch(errHtml, /<script/i);

    const actions = db.raw.prepare("SELECT action, actor FROM admin_actions ORDER BY id").all();
    const actionNames = actions.map((a) => a.action);
    for (const expected of [
      "bluesky_seed",
      "bluesky_skip",
      "bluesky_publish_custom",
      "pds_profile_update",
      "pds_profile_image",
      "pds_crawl",
      "atproto_domain_did",
    ]) {
      assert.ok(actionNames.includes(expected), `Missing audit action ${expected}`);
    }
    assert.ok(actions.every((a) => a.actor === "paul@aifoc.us"));
  } finally {
    globalThis.fetch = realFetch;
  }
});
