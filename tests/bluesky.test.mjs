// Tests for ATProto TIDs, OAuth 2.1 (PAR/PKCE/DPoP/mixup/refresh), Bluesky
// manual publisher, custom post composer (text/external card/1-4 images),
// public /.well-known + /oauth + /xrpc routes, middleware WS passthrough, and
// Access/SameOrigin/audit enforcement across /api/admin/{bluesky,pds,atproto}/*.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createD1 } from "./helpers/d1.mjs";
import { AUD, TEAM, makeSigner } from "./helpers/reader-fixtures.mjs";
import { resetAccessCache } from "../functions/_lib/access.js";

import { decodeTid, deterministicDocTid, encodeTid, isValidTid, nextTid } from "../functions/_lib/atproto-tid.js";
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
  MAX_THREAD_POSTS,
  MAX_THUMB_BYTES,
  buildFacets,
  buildPostEmbed,
  composeEssayPost,
  deletePublishedPost,
  getBlueskyStatus,
  hasPdsBinding,
  loadLabs,
  publishCustomPost,
  publishEssay,
  authMode,
  openSelfHostedSession,
  recoverStuckPosts,
  SELF_HOSTED,
  resolveQuoteRef,
  seedBlueskyBaseline,
  setEssaySkipped,
  syncAllStandardDocuments,
  syncStandardDocument,
} from "../functions/_lib/bluesky.js";
import { getEssayBlueskyDiscussion } from "../functions/_lib/bluesky-social.js";
import {
  autopostCandidates,
  autopostNewEssays,
  backfillEssays,
  backfillTimestamp,
  claimRun,
  getBackfillStatus,
  isBackfillRunning,
  setAutopostEnabled,
  setBackfillRunning,
  updateScheduledText,
} from "../functions/_lib/bluesky-automation.js";
import { moderateDiscussion } from "../functions/_lib/bluesky-moderation.js";
import { onRequestGet as onBackfillGet, onRequestPost as onBackfillPost } from "../functions/api/admin/bluesky/backfill.js";
import { onRequestGet as onAutopostSettingGet, onRequestPost as onAutopostSettingPost } from "../functions/api/admin/bluesky/autopost.js";
import { onRequestGet as onResponsesGet, onRequestPost as onResponsesPost } from "../functions/api/admin/bluesky/responses.js";
import { onRequestPost as onPublicAutopost } from "../functions/api/bluesky/autopost.js";
import { onRequestPost as onPublicCheck } from "../functions/api/bluesky/check.js";
import { onRequestGet as onStatsGet } from "../functions/api/admin/bluesky/stats.js";
import { checkBluesky, listStats } from "../functions/_lib/bluesky-watch.js";
import cronWorker, { runAutopost } from "../workers/cron/src/index.js";

import { onRequest as onMiddleware } from "../functions/_middleware.js";
import { onRequest as onOAuthRoute } from "../functions/oauth/[[path]].js";
import { onRequest as onXrpcRoute } from "../functions/xrpc/[[path]].js";
import { onRequest as onDidJson } from "../functions/.well-known/did.json.js";
import { onRequest as onAtprotoDid } from "../functions/.well-known/atproto-did.js";
import { onRequest as onStandardPub } from "../functions/.well-known/site.standard.publication.js";
import { onRequestGet as onAtprotoCallback } from "../functions/admin/atproto/callback.js";
import { onRequestGet as onBlueskyIndex } from "../functions/api/admin/bluesky/index.js";
import { onRequestPost as onBlueskySeed } from "../functions/api/admin/bluesky/seed.js";
import { onRequestPost as onBlueskySkip } from "../functions/api/admin/bluesky/skip.js";
import { onRequestPost as onBlueskyPublish } from "../functions/api/admin/bluesky/publish.js";
import { onRequestPost as onBlueskyDelete } from "../functions/api/admin/bluesky/delete.js";
import { onRequestPost as onBlueskySyncDocs } from "../functions/api/admin/bluesky/sync-docs.js";
import {
  onRequestDelete as onBlueskyDraftDelete,
  onRequestGet as onBlueskyDraftGet,
  onRequestPost as onBlueskyDraftPost,
} from "../functions/api/admin/bluesky/drafts.js";
import { onRequestGet as onReaderBluesky } from "../functions/api/reader/bluesky.js";
import { onRequestGet as onPdsIndex } from "../functions/api/admin/pds/index.js";
import { onRequestPost as onPdsCrawl } from "../functions/api/admin/pds/crawl.js";
import { onRequestPost as onPdsProfile } from "../functions/api/admin/pds/profile.js";
import { onRequestPost as onPdsProfileImage } from "../functions/api/admin/pds/profile-image.js";
import { onRequestPost as onOAuthConnect } from "../functions/api/admin/atproto/connect.js";
import { onRequestPost as onOAuthDisconnect } from "../functions/api/admin/atproto/disconnect.js";
import { onRequestPost as onDomainDid } from "../functions/api/admin/atproto/did.js";

const ORIGIN = "https://aifoc.us";
const MIGRATIONS = ["0004_og_hooks.sql", "0009_admin_actions.sql", "0012_bluesky.sql", "0013_bluesky_enhancements.sql", "0015_bluesky_responses.sql", "0017_bluesky_engagement.sql"].map((f) =>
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

const LABS = [
  {
    url: `${ORIGIN}/labs/browser-containment/slice-capability-mesh/`,
    title: "Slice capability mesh",
    date: "2026-12-03",
    summary: "Exploring browser-level containment for autonomous tool runners.",
    track: "Browser Containment",
    status: "experiment",
  },
  {
    url: `${ORIGIN}/labs/reactive-prompts/reactive-goal-ui/`,
    title: "Reactive goal UI",
    date: "2026-12-03",
    summary: "Declarative goal state attached directly to DOM views.",
    track: "Reactive Prompts",
    status: "iterating",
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
  let pubRkey = null;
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
        standardDocsCount: [...records.keys()].filter((k) => k.startsWith("site.standard.document/")).length,
        publicationUri: pubRkey ? `at://did:web:aifoc.us/site.standard.publication/${pubRkey}` : null,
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
    async ensurePublication(origin = ORIGIN, patch = {}) {
      const rkey = pubRkey || "3k7pub0000001";
      const existing = records.get(`site.standard.publication/${rkey}`);
      const record = {
        $type: "site.standard.publication",
        url: origin,
        name: patch.name || existing?.record?.name || profile.displayName || "AI Focus",
        description: patch.description || existing?.record?.description || "Essays and labs",
        preferences: { showInDiscover: true },
        ...(profile.avatar ? { icon: profile.avatar } : {}),
      };
      if (existing && JSON.stringify(existing.record) === JSON.stringify(record)) {
        return { uri: existing.uri, cid: existing.cid, rkey, record: existing.record, created: false };
      }
      const res = await stub.commitOps(origin, [
        { action: existing ? "update" : "create", collection: "site.standard.publication", rkey, record },
      ]);
      pubRkey = rkey;
      return { uri: res.results[0].uri, cid: res.results[0].cid, rkey, record, created: !existing };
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
        const pathKey = `${op.collection}/${op.rkey}`;
        if (op.action === "delete") {
          records.delete(pathKey);
          results.push({ action: "delete", uri: `at://did:web:aifoc.us/${pathKey}`, cid: null });
        } else {
          const cid = `bafyrei${seq.toString().padStart(20, "b")}${results.length}`;
          records.set(pathKey, { uri: `at://did:web:aifoc.us/${pathKey}`, cid, record: op.record });
          results.push({ action: op.action, uri: `at://did:web:aifoc.us/${pathKey}`, cid });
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
      if (p === "/.well-known/site.standard.publication") {
        const pub = await stub.ensurePublication(ORIGIN);
        return new Response(pub.uri, { headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      if (p === "/xrpc/com.atproto.repo.listRecords") {
        const prefix = `${new URL(request.url).searchParams.get("collection")}/`;
        return Response.json({
          records: [...records.entries()].filter(([k]) => k.startsWith(prefix)).map(([, r]) => ({ uri: r.uri, cid: r.cid, value: r.record })),
        });
      }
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

function makeEnv({ labs = null, ...extra } = {}, pds = makeStubPds()) {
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
          const p = new URL(req.url).pathname;
          if (p === "/index.json") {
            return Response.json({ articles: ESSAYS });
          }
          if (p === "/labs/index.json" && labs) {
            return Response.json({ section: "labs", labs });
          }
          if (p === "/images/card.jpeg") {
            return new Response(FAKE_JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
          }
          if (p === "/images/bluesky-avatar.png" || p === "/images/bluesky-banner.png") {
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
  // 1 app.bsky.feed.post + 1 site.standard.publication + 1 site.standard.document
  assert.equal(pds.records.size, 3);
  assert.ok(pub.entry.standardDocument?.atUri);

  const stdRow = await db.prepare("SELECT at_uri, bsky_post_uri, bsky_post_cid FROM standard_documents WHERE href = ?").bind("/setting-goals/").first();
  assert.equal(stdRow.bsky_post_uri, pub.entry.atUri);
  assert.equal(stdRow.bsky_post_cid, pub.entry.cid);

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
  let createFailure = 0;
  const listed = [];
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
    if (u.startsWith(`${pdsUrl}/xrpc/com.atproto.repo.listRecords?`)) {
      assert.equal(init.method, "GET");
      assert.equal(new URL(u).searchParams.get("repo"), targetDid);
      return Response.json({ records: listed });
    }
    if (u === `${pdsUrl}/xrpc/com.atproto.repo.createRecord`) {
      if (createFailure) return Response.json({ error: "Failed" }, { status: createFailure });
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

  // A 5xx can follow a stored record, so the essay is held rather than retried; a 4xx is a clear refusal (#131).
  const publish = () => publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", includeCard: false, fetchFn: mockFetch, resolveHandleFn: null });
  const ledger = (href = "/setting-goals/") => db.prepare("SELECT status, at_uri FROM bluesky_posts WHERE href = ?").bind(href).first();
  createFailure = 400;
  assert.equal((await publish()).ok, false);
  assert.equal((await ledger()).status, "failed");
  createFailure = 502;
  assert.equal((await publish()).ok, false);
  assert.equal((await ledger()).status, "posting");
  createFailure = 0;

  // Recovery reads the connected account's own repo (#136). An older post that
  // links to the same essay is not the interrupted one.
  const claimedAt = Date.now() - 3 * 60 * 60_000;
  await db.prepare("UPDATE bluesky_posts SET updated_at = ? WHERE status = 'posting'").bind(claimedAt).run();
  const feedPost = (href, at) => ({
    uri: `at://${targetDid}/app.bsky.feed.post/${encodeTid(BigInt(at) * 1000n)}`,
    cid: "bafyrec",
    value: { text: "t", embed: { external: { uri: `${ORIGIN}${href}` } } },
  });
  await db
    .prepare("INSERT OR REPLACE INTO bluesky_posts (href, kind, title, status, created_at, updated_at) VALUES ('/slice-for-agents/', 'essay', 'x', 'posting', ?1, ?1)")
    .bind(claimedAt)
    .run();
  listed.push(feedPost("/setting-goals/", claimedAt - 30 * 86_400_000), feedPost("/slice-for-agents/", claimedAt + 5000));
  assert.deepEqual(await recoverStuckPosts(env, { fetchFn: mockFetch }), {
    recovered: ["/slice-for-agents/"],
    released: ["/setting-goals/"],
  });
  assert.equal((await ledger("/slice-for-agents/")).at_uri, listed[1].uri);

  // When the connected account cannot be read, nothing is published anywhere (#133).
  const failing = {
    ...env,
    READER_DB: {
      ...db,
      prepare: (sql) => {
        if (/FROM atproto_sessions/.test(sql)) throw new Error("D1_ERROR: Network connection lost.");
        return db.prepare(sql);
      },
    },
  };
  await assert.rejects(authMode(failing), (err) => err.status === 503);
  await assert.rejects(publishEssay(failing, { origin: ORIGIN, href: "/setting-goals/", resolveHandleFn: null }), /nothing was changed/);
  assert.equal((await ledger()).status, "failed");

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

  const pubWkRes = await onStandardPub({ request: new Request(`${ORIGIN}/.well-known/site.standard.publication`), env });
  assert.equal(pubWkRes.status, 200);
  assert.ok(pubWkRes.headers.get("Strict-Transport-Security"));
  assert.match(await pubWkRes.text(), /^at:\/\/did:web:aifoc\.us\/site\.standard\.publication\//);

  const noPdsPub = await onStandardPub({ request: new Request(`${ORIGIN}/.well-known/site.standard.publication`), env: {} });
  assert.equal(noPdsPub.status, 404);
  assert.ok(noPdsPub.headers.get("Strict-Transport-Security"));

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

test("deterministicDocTid matches built Hugo HTML <link rel='site.standard.document'>, rel='me', footer, and /labs/index.json", async (t) => {
  const tidA = await deterministicDocTid("2026-12-03", "/labs/browser-containment/slice-capability-mesh/");
  const tidB = await deterministicDocTid("2026-12-03", "/labs/reactive-prompts/reactive-goal-ui/");
  assert.equal(isValidTid(tidA), true);
  assert.equal(isValidTid(tidB), true);
  assert.notEqual(tidA, tidB);
  assert.equal(await deterministicDocTid("2026-12-03T18:30:00Z", "/labs/browser-containment/slice-capability-mesh/"), tidA);

  const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
  if (!fs.existsSync(publicDir)) {
    t.skip("public/ does not exist yet (run npm run build first)");
    return;
  }

  const rootIdx = JSON.parse(fs.readFileSync(path.join(publicDir, "index.json"), "utf8"));
  const labsIdx = JSON.parse(fs.readFileSync(path.join(publicDir, "labs/index.json"), "utf8"));
  const labPages = fs.readdirSync(path.join(publicDir, "../content/labs"), { recursive: true })
    .filter((file) => file.endsWith(".md") && path.basename(file) !== "_index.md");
  assert.equal(labsIdx.labs.length, labPages.length);
  assert.equal(rootIdx.articles.some((a) => /\/labs\//.test(a.url || "")), false);

  const seenTids = new Set();
  for (const entry of [...rootIdx.articles, ...labsIdx.labs]) {
    const p = new URL(entry.url).pathname;
    const html = fs.readFileSync(path.join(publicDir, p.slice(1), "index.html"), "utf8");
    const match = /site\.standard\.document\/([2-7a-z]{13})/.exec(html);
    assert.ok(match, `Missing <link rel='site.standard.document'> on ${p}`);
    const expectedTid = await deterministicDocTid(entry.date, p);
    assert.equal(match[1], expectedTid, `TID mismatch on ${p}`);
    assert.equal(seenTids.has(expectedTid), false, `TID collision on ${expectedTid}`);
    seenTids.add(expectedTid);
    assert.match(html, /https:\/\/bsky\.app\/profile\/aifoc\.us/, `Missing @aifoc.us discovery link on ${p}`);
  }
});

test("labs catalog integration, multi-post threads, quote-posts, threadgate/postgate, delete/unpublish, drafts, and Standard.site bulk sync", async () => {
  const { db, pds, env } = makeEnv({ labs: LABS });

  // 1. Catalog & seeding cover both essays and labs.
  const loadedLabs = await loadLabs(env, ORIGIN);
  assert.equal(loadedLabs.length, 2);

  const seeded = await seedBlueskyBaseline(env, ORIGIN);
  assert.equal(seeded.seededCount, 4);
  assert.equal(seeded.totalEssays, 2);
  assert.equal(seeded.totalLabs, 2);

  // Unskip one lab and publish it as a 2-post thread with threadgate + postgate.
  await setEssaySkipped(env, ORIGIN, "/labs/reactive-prompts/reactive-goal-ui/", false);
  const labPub = await publishEssay(env, {
    origin: ORIGIN,
    href: "/labs/reactive-prompts/reactive-goal-ui/",
    text: "Shipping Reactive Goal UI lab https://aifoc.us/labs/reactive-prompts/reactive-goal-ui/",
    extraPosts: ["Includes live declarative DOM demos and hypothesis checks."],
    threadgate: "mentioned_and_following",
    disableQuotes: true,
    resolveHandleFn: null,
  });
  assert.equal(labPub.ok, true);
  assert.equal(labPub.entry.kind, "lab");
  assert.equal(labPub.entry.threadUris.length, 2);
  assert.ok(labPub.entry.threadgateUri);
  assert.ok(labPub.entry.postgateUri);

  // Verify reply chaining on PDS post #2 + matching rkey on threadgate & postgate.
  const rootRkey = labPub.entry.atUri.split("/").pop();
  const replyRkey = labPub.entry.threadUris[1].split("/").pop();
  const replyRec = pds.records.get(`app.bsky.feed.post/${replyRkey}`)?.record;
  assert.equal(replyRec.reply.root.uri, labPub.entry.atUri);
  assert.equal(replyRec.reply.parent.uri, labPub.entry.atUri);
  assert.ok(pds.records.has(`app.bsky.feed.threadgate/${rootRkey}`));
  assert.ok(pds.records.has(`app.bsky.feed.postgate/${rootRkey}`));

  // 2. Thread bounds & quote-post + recordWithMedia validation.
  const overPosts = await publishCustomPost(env, {
    origin: ORIGIN,
    posts: Array.from({ length: MAX_THREAD_POSTS + 1 }, (_, i) => `Post ${i + 1}`),
    resolveHandleFn: null,
  });
  assert.equal(overPosts.ok, false);
  assert.equal(overPosts.status, 400);

  const quoteFetch = async (url) => {
    const u = String(url);
    if (u.startsWith("https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts")) {
      return Response.json({
        posts: [
          {
            uri: "at://did:plc:quoteduser000000000000/app.bsky.feed.post/3k111",
            cid: "bafyreiquotedcid",
            author: { handle: "alice.bsky.social", displayName: "Alice" },
            record: { text: "Original insight" },
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  const quoteOnly = await publishCustomPost(env, {
    origin: ORIGIN,
    posts: ["Thread post 1", "Thread post 2", "Thread post 3"],
    quote: "https://bsky.app/profile/alice.bsky.social/post/3k111?s=1",
    resolveHandleFn: async () => ({ did: "did:plc:quoteduser000000000000" }),
    fetchFn: quoteFetch,
  });
  assert.equal(quoteOnly.ok, true);
  assert.equal(quoteOnly.entry.embedKind, "record");
  assert.equal(quoteOnly.entry.threadUris.length, 3);

  const builtMediaQuote = buildPostEmbed({
    mediaEmbed: { $type: "app.bsky.embed.external", external: { uri: `${ORIGIN}/setting-goals/`, title: "Goals", description: "D" } },
    quoteRef: { uri: "at://did:plc:quoteduser000000000000/app.bsky.feed.post/3k111", cid: "bafyreiquotedcid" },
  });
  assert.equal(builtMediaQuote.embedKind, "recordWithMedia");
  assert.equal(builtMediaQuote.embed.$type, "app.bsky.embed.recordWithMedia");

  // 3. Delete / unpublish cleans up root, thread replies, gates, cache, and clears Standard.site bskyPostRef.
  await db
    .prepare("INSERT INTO bluesky_thread_cache (post, payload, fetched_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind("/labs/reactive-prompts/reactive-goal-ui/", "{}", Date.now(), Date.now() + 60000)
    .run();

  const delRes = await deletePublishedPost(env, {
    origin: ORIGIN,
    href: "/labs/reactive-prompts/reactive-goal-ui/",
  });
  assert.equal(delRes.ok, true);
  assert.equal(delRes.deletedUris.length, 4);
  assert.equal(pds.records.has(`app.bsky.feed.post/${rootRkey}`), false);
  assert.equal(pds.records.has(`app.bsky.feed.post/${replyRkey}`), false);
  assert.equal(pds.records.has(`app.bsky.feed.threadgate/${rootRkey}`), false);
  assert.equal(pds.records.has(`app.bsky.feed.postgate/${rootRkey}`), false);
  assert.equal(
    (await db.prepare("SELECT status FROM bluesky_posts WHERE href = ?").bind("/labs/reactive-prompts/reactive-goal-ui/").first()).status,
    "deleted",
  );
  assert.equal(
    await db.prepare("SELECT post FROM bluesky_thread_cache WHERE post = ?").bind("/labs/reactive-prompts/reactive-goal-ui/").first(),
    null,
  );
  const stdAfterDel = await db
    .prepare("SELECT bsky_post_uri FROM standard_documents WHERE href = ?")
    .bind("/labs/reactive-prompts/reactive-goal-ui/")
    .first();
  assert.equal(stdAfterDel.bsky_post_uri, null);

  // DID ownership mismatch refuses deletion cleanly with 409.
  await db
    .prepare(
      `INSERT INTO bluesky_posts (href, kind, title, status, at_uri, created_at, updated_at)
       VALUES ('custom:foreign', 'custom', 'Foreign', 'posted', 'at://did:plc:someoneelse/app.bsky.feed.post/3k999', 1, 1)`,
    )
    .run();
  const foreignDel = await deletePublishedPost(env, { origin: ORIGIN, href: "custom:foreign" });
  assert.equal(foreignDel.ok, false);
  assert.equal(foreignDel.status, 409);

  // 4. Bulk Standard.site sync (create then incremental skip) + admin endpoints + drafts CRUD.
  const sync1 = await syncAllStandardDocuments(env, { origin: ORIGIN });
  assert.equal(sync1.ok, true);
  assert.equal(sync1.totalCount, 4);
  assert.ok(sync1.syncedCount >= 3);

  const sync2 = await syncAllStandardDocuments(env, { origin: ORIGIN });
  assert.equal(sync2.syncedCount, 0);
  assert.equal(sync2.skippedCount, 4);

  resetAccessCache();
  const { sign, fetchImpl } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const jwt = await sign({ aud: AUD, iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, email: "paul@aifoc.us" });
    const auth = { "Cf-Access-Jwt-Assertion": jwt };
    const authEnv = { ...env, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

    // Cross-origin & unauth guards on new admin routes.
    assert.equal((await onBlueskyDelete({ request: adminReq("/api/admin/bluesky/delete", { method: "POST", body: { target: quoteOnly.entry.href } }), env: authEnv })).status, 403);
    assert.equal((await onBlueskySyncDocs({ request: adminReq("/api/admin/bluesky/sync-docs", { method: "POST", body: {}, headers: auth, origin: "https://evil.example" }), env: authEnv })).status, 403);
    assert.equal((await onBlueskyDraftGet({ request: adminReq("/api/admin/bluesky/drafts"), env: authEnv })).status, 403);

    // Drafts CRUD lifecycle via routes.
    const saveDraft = await (
      await onBlueskyDraftPost({
        request: adminReq("/api/admin/bluesky/drafts", {
          method: "POST",
          body: { posts: ["Draft post one", "Draft follow-up"], threadgate: "following", disableQuotes: true },
          headers: auth,
        }),
        env: authEnv,
      })
    ).json();
    assert.equal(saveDraft.ok, true);
    const listDrafts = await (await onBlueskyDraftGet({ request: adminReq("/api/admin/bluesky/drafts", { headers: auth }), env: authEnv })).json();
    assert.equal(listDrafts.drafts.length, 1);
    assert.equal(listDrafts.drafts[0].data.posts.length, 2);

    const statusPayload = await getBlueskyStatus(authEnv, ORIGIN);
    assert.equal(statusPayload.drafts.length, 1);
    assert.equal(statusPayload.totalLabs, 2);
    assert.equal(statusPayload.standardDocs.syncedCount, 4);

    const delDraft = await (
      await onBlueskyDraftDelete({
        request: adminReq(`/api/admin/bluesky/drafts?id=${encodeURIComponent(saveDraft.draft.id)}`, { method: "DELETE", headers: auth }),
        env: authEnv,
      })
    ).json();
    assert.equal(delDraft.deleted, true);

    const apiSync = await (
      await onBlueskySyncDocs({
        request: adminReq("/api/admin/bluesky/sync-docs", { method: "POST", body: { force: true }, headers: auth }),
        env: authEnv,
      })
    ).json();
    assert.equal(apiSync.syncedCount, 4);

    const apiDel = await (
      await onBlueskyDelete({
        request: adminReq("/api/admin/bluesky/delete", {
          method: "POST",
          body: { target: quoteOnly.entry.href },
          headers: auth,
        }),
        env: authEnv,
      })
    ).json();
    assert.equal(apiDel.ok, true);
    assert.equal(apiDel.deletedUris.length, 3);

    const actions = db.raw.prepare("SELECT action FROM admin_actions ORDER BY id").all().map((r) => r.action);
    for (const expected of ["bluesky_draft_save", "bluesky_draft_delete", "bluesky_sync_docs", "bluesky_delete"]) {
      assert.ok(actions.includes(expected), `Missing audit action ${expected}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("getEssayBlueskyDiscussion and GET /api/reader/bluesky aggregate thread, quotes, Constellation backlinks, cache, and sanitize inputs", async () => {
  const { db, env } = makeEnv();
  const essayHref = "/slice-for-agents/";
  const canonicalAtUri = "at://did:web:aifoc.us/app.bsky.feed.post/3kroot000001";

  await db
    .prepare(
      `INSERT INTO bluesky_posts (href, kind, title, status, post_text, at_uri, cid, web_url, posted_at, created_at, updated_at)
       VALUES (?, 'essay', 'Slice', 'posted', 'Essay lead', ?, 'bafyrootcid', 'https://bsky.app/profile/aifoc.us/post/3kroot000001', 1000, 1000, 1000)`,
    )
    .bind(essayHref, canonicalAtUri)
    .run();

  await db
    .prepare(
      `INSERT INTO standard_documents (href, kind, rkey, at_uri, cid, publication_uri, bsky_post_uri, bsky_post_cid, content_hash, synced_at, updated_at)
       VALUES (?, 'essay', '3kstd0000001', 'at://did:web:aifoc.us/site.standard.document/3kstd0000001', 'bafystd', 'at://did:web:aifoc.us/site.standard.publication/3kpub', ?, 'bafyrootcid', 'hash1', 1000, 1000)`,
    )
    .bind(essayHref, canonicalAtUri)
    .run();

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls += 1;
    const u = String(url);
    if (u.includes("/xrpc/app.bsky.feed.getPostThread")) {
      return Response.json({
        thread: {
          post: {
            uri: canonicalAtUri,
            cid: "bafyrootcid",
            likeCount: 14,
            repostCount: 4,
            replyCount: 1,
            quoteCount: 1,
            author: { did: "did:web:aifoc.us", handle: "aifoc.us", avatar: "https://cdn.bsky.app/img/avatar/plain/aifoc/ok" },
            record: { text: "Essay lead", createdAt: "2026-12-03T10:00:00Z" },
          },
          replies: [
            {
              post: {
                uri: "at://did:plc:bob000000000000/app.bsky.feed.post/3kreply1",
                cid: "bafyreply1",
                likeCount: 5,
                repostCount: 1,
                replyCount: 0,
                author: {
                  did: "did:plc:bob000000000000",
                  handle: "bob.example",
                  displayName: "Bob",
                  // Untrusted avatar host must be stripped to null.
                  avatar: "https://tracker.evil.example/pixel.png",
                },
                record: { text: "Great point about containment.", createdAt: "2026-12-03T10:05:00Z" },
              },
              replies: [],
            },
          ],
        },
      });
    }
    if (u.includes("/xrpc/app.bsky.feed.getQuotes")) {
      return Response.json({
        posts: [
          {
            uri: "at://did:plc:carol0000000000/app.bsky.feed.post/3kquote1",
            cid: "bafyquote1",
            likeCount: 7,
            author: { did: "did:plc:carol0000000000", handle: "carol.example", avatar: "https://cdn.bsky.app/img/avatar/plain/carol/1" },
            record: { text: "Worth reading!", createdAt: "2026-12-03T11:00:00Z" },
          },
        ],
      });
    }
    if (u.startsWith("https://constellation.microcosm.blue/") && u.includes("embed.external.uri")) {
      return Response.json({
        links: [
          // Already seen as canonical / quote / reply -> must be deduplicated out of mentions.
          { did: "did:plc:carol0000000000", collection: "app.bsky.feed.post", rkey: "3kquote1" },
          // Organic network share.
          { did: "did:plc:dan000000000000", collection: "app.bsky.feed.post", rkey: "3kmention1" },
        ],
      });
    }
    if (u.startsWith("https://constellation.microcosm.blue/")) {
      return Response.json({ links: [] });
    }
    if (u.includes("/xrpc/app.bsky.feed.getPosts")) {
      return Response.json({
        posts: [
          {
            uri: "at://did:plc:dan000000000000/app.bsky.feed.post/3kmention1",
            cid: "bafymention1",
            likeCount: 9,
            author: { did: "did:plc:dan000000000000", handle: "dan.example", displayName: "Dan" },
            record: { text: "Shared organically!", createdAt: "2026-12-03T12:00:00Z" },
          },
        ],
      });
    }
    if (u.includes("/xrpc/app.bsky.feed.searchPosts")) {
      return Response.json({
        posts: [
          {
            uri: "at://did:plc:erin00000000000/app.bsky.feed.post/3ksearchmatch",
            cid: "bafysearchmatch",
            likeCount: 3,
            author: { did: "did:plc:erin00000000000", handle: "erin.example" },
            record: { text: "Reading https://aifoc.us/slice-for-agents/ tonight", createdAt: "2026-12-03T13:00:00Z" },
          },
          {
            uri: "at://did:plc:noise0000000000/app.bsky.feed.post/3knoise",
            cid: "bafynoise",
            author: { did: "did:plc:noise0000000000", handle: "noise.example" },
            record: { text: "Unrelated fuzzy text result without the URL", createdAt: "2026-12-03T13:05:00Z" },
          },
        ],
      });
    }
    throw new Error(`Unexpected social fetch URL: ${u}`);
  };

  const baseNow = Date.now();
  const first = await getEssayBlueskyDiscussion(env, { origin: ORIGIN, post: essayHref, fetchFn: mockFetch, now: baseNow });
  assert.equal(first.cached, false);
  assert.equal(first.totals.likes, 14);
  assert.equal(first.totals.reposts, 4);
  assert.equal(first.replies.length, 1);
  assert.equal(first.replies[0].author.avatarUrl, null); // untrusted host stripped
  assert.equal(first.quotes.length, 1);
  assert.equal(first.mentions.length, 2); // Dan (Constellation) + Erin (search match); Carol deduped, noise filtered out
  assert.equal(first.standardDocument.rkey, "3kstd0000001");
  assert.equal(first.standardDocument.pdslsUrl, "https://pdsls.dev/at://did:web:aifoc.us/site.standard.document/3kstd0000001");
  const firstCalls = fetchCalls;

  // Second read hits D1 cache without touching upstream fetchFn.
  const second = await getEssayBlueskyDiscussion(env, { origin: ORIGIN, post: essayHref, fetchFn: mockFetch, now: baseNow + 500 });
  assert.equal(second.cached, true);
  assert.equal(fetchCalls, firstCalls);

  // HTTP endpoint check (served directly from D1 cache populated above): security headers + Cache-Control + invalid path check.
  const routeRes = await onReaderBluesky({ request: new Request(`${ORIGIN}/api/reader/bluesky?post=${encodeURIComponent(essayHref)}`), env });
  assert.equal(routeRes.status, 200);
  assert.equal(routeRes.headers.get("Cache-Control"), "public, max-age=180, stale-while-revalidate=600");
  assert.ok(routeRes.headers.get("Strict-Transport-Security"));
  const routeBody = await routeRes.json();
  assert.equal(routeBody.cached, true);
  assert.equal(routeBody.totals.likes, 14);
  // Responses from people who are not allow-listed wait for review.
  assert.equal(routeBody.replies.length, 0);
  assert.equal(routeBody.quotes.length, 0);
  assert.equal(routeBody.mentions.length, 0);
  const pendingRows = await db.prepare("SELECT uri, kind FROM bluesky_responses WHERE status = 'pending' ORDER BY uri").all();
  assert.equal(pendingRows.results.length, 4);

  const badRes = await onReaderBluesky({ request: new Request(`${ORIGIN}/api/reader/bluesky?post=//evil.example/x`), env });
  assert.equal(badRes.status, 400);

  // Only published pages reach the upstream services, and reads are metered (#112).
  const unknown = await onReaderBluesky({ request: new Request(`${ORIGIN}/api/reader/bluesky?post=/x1/`), env });
  assert.equal(unknown.status, 404);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM bluesky_thread_cache WHERE post = '/x1/'").first()).n, 0);

  // Graceful degradation when upstream endpoints fail.
  const degraded = await getEssayBlueskyDiscussion(env, {
    origin: ORIGIN,
    post: essayHref,
    bypassCache: true,
    fetchFn: async () => {
      throw new Error("Network down");
    },
    now: baseNow + 100_000,
  });
  assert.equal(degraded.canonicalPost.atUri, canonicalAtUri);
  assert.deepEqual(degraded.replies, []);
  assert.deepEqual(degraded.mentions, []);
});

// --- Backfill, auto-post, reply moderation (migration 0015) -----------------

function fakeMailer() {
  const mail = { status: 200, sent: [] };
  mail.binding = {
    fetch: async (_url, init) => {
      if (mail.status === 200) mail.sent.push(JSON.parse(init.body));
      return new Response("{}", { status: mail.status });
    },
  };
  return mail;
}

function addSettingsTable(db) {
  return db.prepare("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
}

test("backfillEssays posts seeded essays oldest first with their original publish dates", async () => {
  const { db, pds, env } = makeEnv({ labs: LABS });
  await addSettingsTable(db);
  await seedBlueskyBaseline(env, ORIGIN);

  assert.equal(backfillTimestamp("2026-12-01"), "2026-12-01T09:00:00.000Z");
  assert.equal(backfillTimestamp("2026-12-01T10:00:00Z"), "2026-12-01T10:00:00.000Z");
  assert.equal(backfillTimestamp("not a date"), null);

  const status = await getBackfillStatus(env, { origin: ORIGIN });
  assert.equal(status.totalEssays, 2);
  assert.equal(status.remaining, 2);
  assert.equal(status.nextUp[0].href, "/setting-goals/");

  const dry = await backfillEssays(env, { origin: ORIGIN, limit: 1, dryRun: true });
  assert.equal(dry.remaining, 2);
  assert.deepEqual(dry.batch.map((b) => b.href), ["/setting-goals/"]);
  assert.equal(pds.records.size, 0);

  const first = await backfillEssays(env, { origin: ORIGIN, limit: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.posted.length, 1);
  assert.equal(first.remaining, 1);
  const posts = [...pds.records.entries()].filter(([k]) => k.startsWith("app.bsky.feed.post/"));
  assert.equal(posts.length, 1);
  assert.equal(posts[0][1].record.createdAt, "2026-12-01T10:00:00.000Z");

  const second = await backfillEssays(env, { origin: ORIGIN });
  assert.equal(second.posted.length, 1);
  assert.equal(second.remaining, 0);

  // Labs are never part of the backfill.
  const labRows = await db.prepare("SELECT status FROM bluesky_posts WHERE kind = 'lab'").all();
  assert.ok(labRows.results.every((r) => r.status === "seeded"));
  const row = await db.prepare("SELECT meta_json FROM bluesky_posts WHERE href = '/slice-for-agents/'").first();
  assert.equal(JSON.parse(row.meta_json).backdatedTo, "2026-12-03T10:00:00.000Z");

  // Unposted labs stay in the admin ready queue, with a card preview.
  const st = await getBlueskyStatus(env, ORIGIN);
  const readyLabs = st.ready.filter((r) => r.kind === "lab");
  assert.equal(readyLabs.length, 2);
  assert.equal(readyLabs[0].ogThumbPath.replace(/[^/]+$/, ""), readyLabs[0].href.replace(/^/, "/og").replace(/[^/]+\/$/, ""));
  assert.ok(readyLabs[0].cardDescription);
});

test("autopostNewEssays emails a draft, posts it an hour later, never posts labs, and respects the off switch", async () => {
  const mail = fakeMailer();
  const { db, pds, env } = makeEnv({ labs: LABS, MAILER: mail.binding });
  await addSettingsTable(db);
  const now = Date.parse("2026-12-05T00:00:00Z");

  // No baseline yet: nothing is posted.
  const noBaseline = await autopostNewEssays(env, { origin: ORIGIN, now });
  assert.equal(noBaseline.skipped, "baseline-not-seeded");

  // Baseline holds only /setting-goals/; /slice-for-agents/ and both labs are new.
  await db
    .prepare("INSERT INTO bluesky_posts (href, kind, title, status, created_at, updated_at) VALUES ('/setting-goals/', 'essay', 'x', 'seeded', 0, 0)")
    .run();
  const catalog = [
    { href: "/setting-goals/", kind: "essay", date: "2026-12-01" },
    { href: "/slice-for-agents/", kind: "essay", date: "2026-12-03" },
    { href: "/old-essay/", kind: "essay", date: "2026-01-01" },
    { href: "/labs/x/", kind: "lab", date: "2026-12-04" },
  ];
  const ledger = new Map([["/setting-goals/", { status: "seeded" }]]);
  assert.deepEqual(autopostCandidates(catalog, ledger, { now }).map((c) => c.href), ["/slice-for-agents/"]);

  await setAutopostEnabled(env, false);
  const off = await autopostNewEssays(env, { origin: ORIGIN, now });
  assert.equal(off.enabled, false);
  assert.equal(pds.records.size, 0);

  await setAutopostEnabled(env, true);
  const HOUR = 60 * 60_000;
  // The mailer is down: the draft is held, not posted, however long it takes.
  mail.status = 502;
  const unsent = await autopostNewEssays(env, { origin: ORIGIN, now });
  assert.equal(unsent.ok, false);
  await autopostNewEssays(env, { origin: ORIGIN, now: now + 2 * HOUR });
  assert.equal(pds.records.size, 0);

  // The hour runs from the email that was accepted.
  mail.status = 200;
  mail.sent.length = 0;
  const sentAt = now + 3 * HOUR;
  const drafted = await autopostNewEssays(env, { origin: ORIGIN, now: sentAt });
  assert.equal(drafted.waiting[0].postAfter, sentAt + HOUR);
  assert.equal(mail.sent.length, 1);
  assert.match(mail.sent[0].text, /slice for agents/);
  assert.match(mail.sent[0].text, /\/admin\/#bluesky/);
  const early = await autopostNewEssays(env, { origin: ORIGIN, now: sentAt + HOUR - 1 });
  assert.deepEqual(early.posted, []);
  assert.equal(mail.sent.length, 1);

  // It is listed for review with its time, and an edit is what gets posted.
  const listed = (await getBlueskyStatus(env, ORIGIN)).ready.find((r) => r.href === "/slice-for-agents/");
  assert.equal(listed.status, "scheduled");
  assert.equal(listed.postAfter, sentAt + HOUR);
  await assert.rejects(updateScheduledText(env, { href: "/slice-for-agents/", text: "x".repeat(MAX_GRAPHEMES + 1) }), /max 300/);
  assert.equal((await updateScheduledText(env, { href: "/slice-for-agents/", text: "Edited text" })).ok, true);
  const on = await autopostNewEssays(env, { origin: ORIGIN, now: sentAt + HOUR });
  assert.deepEqual(on.posted.map((p) => p.href), ["/slice-for-agents/"]);
  const [, record] = [...pds.records.entries()].find(([k]) => k.startsWith("app.bsky.feed.post/"));
  assert.equal(record.record.text, "Edited text");
  assert.equal((await updateScheduledText(env, { href: "/slice-for-agents/", text: "Too late" })).status, 409);
  const again = await autopostNewEssays(env, { origin: ORIGIN, now: sentAt + 2 * HOUR });
  assert.deepEqual(again.posted, []);
  const labRows = await db.prepare("SELECT COUNT(*) AS n FROM bluesky_posts WHERE kind = 'lab'").first();
  assert.equal(labRows.n, 0);

  // Public route: production origin only, optional bearer token.
  const preview = await onPublicAutopost({ request: new Request("https://abc.aifocus.pages.dev/api/bluesky/autopost", { method: "POST" }), env });
  assert.equal(preview.status, 403);
  const tokenEnv = { ...env, AUTOPOST_TOKEN: "s3cret" };
  const noToken = await onPublicAutopost({ request: new Request(`${ORIGIN}/api/bluesky/autopost`, { method: "POST" }), env: tokenEnv });
  assert.equal(noToken.status, 403);
  const withToken = await onPublicAutopost({
    request: new Request(`${ORIGIN}/api/bluesky/autopost`, { method: "POST", headers: { Authorization: "Bearer s3cret" } }),
    env: tokenEnv,
  });
  assert.equal(withToken.status, 200);

  // The cron Worker calls the endpoint with the token when one is set.
  const calls = [];
  const out = await runAutopost({ SITE_ORIGIN: ORIGIN, AUTOPOST_TOKEN: "s3cret" }, async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  });
  assert.equal(out.status, 200);
  assert.equal(calls[0].url, `${ORIGIN}/api/bluesky/autopost`);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer s3cret");
});

test("moderateDiscussion shows owners, trusted people and approved responses; records the rest as pending", async () => {
  const { db, env } = makeEnv();
  const author = (did, handle) => ({ did, handle, name: handle });
  const payload = {
    post: "/setting-goals/",
    replies: [
      {
        uri: "at://did:plc:bob/app.bsky.feed.post/1",
        author: author("did:plc:bob", "bob.example"),
        text: "first",
        replies: [{ uri: "at://did:web:aifoc.us/app.bsky.feed.post/2", author: author("did:web:aifoc.us", "aifoc.us"), text: "thanks", replies: [] }],
      },
      { uri: "at://did:plc:spam/app.bsky.feed.post/3", author: author("did:plc:spam", "spam.example"), text: "buy", replies: [] },
    ],
    quotes: [],
    mentions: [
      {
        uri: "at://did:plc:pyiweakbkw2vqgku25f5fy5u/app.bsky.feed.post/4",
        author: author("did:plc:pyiweakbkw2vqgku25f5fy5u", "paul.kinlan.me"),
        text: "new essay",
        replies: [{ uri: "at://did:plc:carol/app.bsky.feed.post/5", author: author("did:plc:carol", "carol.example"), text: "nice", replies: [] }],
      },
    ],
    totals: { likes: 1, mentions: 1 },
  };

  const first = await moderateDiscussion(env, payload);
  assert.equal(first.replies.length, 0); // bob pending, so the owner's reply under it is dropped too
  assert.equal(first.mentions.length, 1);
  assert.equal(first.mentions[0].replies.length, 0);
  const pending = await db.prepare("SELECT uri, kind, post FROM bluesky_responses ORDER BY uri").all();
  assert.deepEqual(pending.results.map((r) => r.kind), ["reply", "reply", "reply"]);
  assert.ok(pending.results.every((r) => r.post === "/setting-goals/"));

  // Admin: approve one response, trust one person, block another.
  resetAccessCache();
  const { sign, fetchImpl } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const aenv = { ...env, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
    const jwt = await sign({ aud: AUD, iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, email: "paul@aifoc.us" });
    const auth = { "Cf-Access-Jwt-Assertion": jwt };

    assert.equal((await onResponsesGet({ request: adminReq("/api/admin/bluesky/responses"), env: aenv })).status, 403);
    assert.equal(
      (await onResponsesPost({ request: adminReq("/api/admin/bluesky/responses", { method: "POST", body: { uri: "x", status: "approved" }, headers: auth, origin: "https://evil.example" }), env: aenv })).status,
      403,
    );
    const list = await (await onResponsesGet({ request: adminReq("/api/admin/bluesky/responses", { headers: auth }), env: aenv })).json();
    assert.equal(list.pending.length, 3);
    assert.equal(list.people.length, 2); // seeded owner accounts

    const approve = await onResponsesPost({ request: adminReq("/api/admin/bluesky/responses", { method: "POST", body: { uri: "at://did:plc:bob/app.bsky.feed.post/1", status: "approved" }, headers: auth }), env: aenv });
    assert.equal(approve.status, 200);
    const trust = await onResponsesPost({ request: adminReq("/api/admin/bluesky/responses", { method: "POST", body: { did: "did:plc:carol", handle: "carol.example", person: "trusted" }, headers: auth }), env: aenv });
    assert.equal(trust.status, 200);
    const block = await onResponsesPost({ request: adminReq("/api/admin/bluesky/responses", { method: "POST", body: { did: "did:plc:spam", person: "blocked" }, headers: auth }), env: aenv });
    assert.equal(block.status, 200);
    const blockOwner = await onResponsesPost({ request: adminReq("/api/admin/bluesky/responses", { method: "POST", body: { did: "did:web:aifoc.us", person: "blocked" }, headers: auth }), env: aenv });
    assert.equal(blockOwner.status, 400);
    const badStatus = await onResponsesPost({ request: adminReq("/api/admin/bluesky/responses", { method: "POST", body: { uri: "at://did:plc:bob/app.bsky.feed.post/1", status: "deleted" }, headers: auth }), env: aenv });
    assert.equal(badStatus.status, 400);

    const audit = await db.prepare("SELECT COUNT(*) AS n FROM admin_actions WHERE action IN ('bluesky_response', 'bluesky_person')").first();
    assert.equal(audit.n, 3);

    // Backfill and auto-post admin routes need Access too.
    assert.equal((await onBackfillGet({ request: adminReq("/api/admin/bluesky/backfill"), env: aenv })).status, 403);
    assert.equal((await onBackfillPost({ request: adminReq("/api/admin/bluesky/backfill", { method: "POST", body: {} }), env: aenv })).status, 403);
    assert.equal((await onAutopostSettingGet({ request: adminReq("/api/admin/bluesky/autopost"), env: aenv })).status, 403);
    assert.equal(
      (await onAutopostSettingPost({ request: adminReq("/api/admin/bluesky/autopost", { method: "POST", body: { enabled: false }, headers: auth, origin: "https://evil.example" }), env: aenv })).status,
      403,
    );
    const dryRes = await onBackfillPost({ request: adminReq("/api/admin/bluesky/backfill", { method: "POST", body: { dryRun: true }, headers: auth }), env: aenv });
    assert.equal(dryRes.status, 200);
  } finally {
    globalThis.fetch = realFetch;
    resetAccessCache();
  }

  const second = await moderateDiscussion(env, payload);
  assert.equal(second.replies.length, 1);
  assert.equal(second.replies[0].uri, "at://did:plc:bob/app.bsky.feed.post/1");
  assert.equal(second.replies[0].replies.length, 1); // owner reply now visible under approved parent
  assert.equal(second.mentions[0].replies.length, 1); // carol trusted
  const states = await db.prepare("SELECT uri, status FROM bluesky_responses ORDER BY uri").all();
  assert.deepEqual(Object.fromEntries(states.results.map((r) => [r.uri, r.status])), {
    "at://did:plc:bob/app.bsky.feed.post/1": "approved",
    "at://did:plc:carol/app.bsky.feed.post/5": "approved",
    "at://did:plc:spam/app.bsky.feed.post/3": "hidden",
  });
});

test("a stopped draft is not posted, and turning auto-post off returns drafts to the manual queue", async () => {
  const mail = fakeMailer();
  const { db, pds, env } = makeEnv({ MAILER: mail.binding });
  await addSettingsTable(db);
  await db
    .prepare("INSERT INTO bluesky_posts (href, kind, title, status, created_at, updated_at) VALUES ('/setting-goals/', 'essay', 'x', 'seeded', 0, 0)")
    .run();
  const now = Date.parse("2026-12-05T00:00:00Z");
  const later = now + 2 * 60 * 60_000;

  await autopostNewEssays(env, { origin: ORIGIN, now });
  await setAutopostEnabled(env, false);
  await setAutopostEnabled(env, true);
  assert.equal(await db.prepare("SELECT 1 FROM bluesky_posts WHERE href = '/slice-for-agents/'").first(), null);

  // Back on: a new email starts a new hour.
  const restarted = await autopostNewEssays(env, { origin: ORIGIN, now: later });
  assert.deepEqual(restarted.posted, []);
  assert.equal(mail.sent.length, 2);
  assert.equal((await setEssaySkipped(env, ORIGIN, "/slice-for-agents/", true)).status, "skipped");
  const after = await autopostNewEssays(env, { origin: ORIGIN, now: later + 2 * 60 * 60_000 });
  assert.deepEqual(after.posted, []);
  assert.equal(pds.records.size, 0);
});

test("recoverStuckPosts completes posts the PDS has, releases ones it does not, and the cron run finishes a backfill", async () => {
  const { db, pds, env } = makeEnv();
  await addSettingsTable(db);
  await seedBlueskyBaseline(env, ORIGIN);
  await publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", resolveHandleFn: null });
  const uri = (await db.prepare("SELECT at_uri FROM bluesky_posts WHERE href = '/setting-goals/'").first()).at_uri;

  // Both cut off after the claim; only the first reached the PDS.
  await db.prepare("UPDATE bluesky_posts SET status = 'posting', at_uri = NULL, attempts = 1, updated_at = ?").bind(Date.now()).run();
  assert.deepEqual(await recoverStuckPosts(env), { recovered: [], released: [] }); // too recent: may still be running
  await db.prepare("UPDATE bluesky_posts SET updated_at = 1").run();

  // An unreadable list must not be taken as "not posted".
  const realFetch = pds.stub.fetch;
  pds.stub.fetch = async () => new Response("{}", { status: 500 });
  await assert.rejects(recoverStuckPosts(env), /listRecords/);
  pds.stub.fetch = realFetch;

  const out = await recoverStuckPosts(env);
  assert.deepEqual(out, { recovered: ["/setting-goals/"], released: ["/slice-for-agents/"] });
  const row = await db.prepare("SELECT status, at_uri FROM bluesky_posts WHERE href = '/setting-goals/'").first();
  assert.deepEqual({ ...row }, { status: "posted", at_uri: uri });

  // The released essay is old, so a running backfill picks it up from cron.
  await db.prepare("UPDATE bluesky_posts SET post_text = NULL WHERE status = 'failed'").run();
  await db.prepare("INSERT INTO settings (key, value) VALUES ('bluesky_autopost', 'off')").run();
  await setBackfillRunning(env, true);
  const res = await onPublicAutopost({ request: new Request(`${ORIGIN}/api/bluesky/autopost`, { method: "POST" }), env });
  const body = await res.json();
  assert.deepEqual(body.backfill.posted.map((p) => p.href), ["/slice-for-agents/"]);
  assert.equal(await isBackfillRunning(env), false);
  const post = [...pds.records.values()].find((r) => r.record.embed?.external?.uri === `${ORIGIN}/slice-for-agents/`);
  assert.equal(post.record.createdAt, "2026-12-03T10:00:00.000Z");

  // Calls in quick succession are ignored.
  const repeat = await (await onPublicAutopost({ request: new Request(`${ORIGIN}/api/bluesky/autopost`, { method: "POST" }), env })).json();
  assert.equal(repeat.skipped, "ran-recently");
  assert.equal(await claimRun(env, "x", 1000, 5000), true);
  assert.equal(await claimRun(env, "x", 1000, 5999), false);
  assert.equal(await claimRun(env, "x", 1000, 6000), true);
});

test("a thread that fails after its first post is held, then recovered with the parts that were made (#131)", async () => {
  const { db, pds, env } = makeEnv();
  await addSettingsTable(db);
  await seedBlueskyBaseline(env, ORIGIN);
  const realCommit = pds.stub.commitOps;
  let commits = 0;
  pds.stub.commitOps = async (...args) => {
    commits += 1;
    if (commits === 3) throw new Error("storage error");
    return realCommit(...args);
  };
  const res = await publishEssay(env, {
    origin: ORIGIN,
    href: "/setting-goals/",
    extraPosts: ["second", "third"],
    resolveHandleFn: null,
  });
  pds.stub.commitOps = realCommit;
  assert.equal(res.ok, false);
  assert.match(res.error, /the post is live/);
  const row = () => db.prepare("SELECT status, at_uri, meta_json FROM bluesky_posts WHERE href = '/setting-goals/'").first();
  const root = [...pds.records.values()].find((r) => r.record.text && !r.record.reply);
  assert.deepEqual([(await row()).status, (await row()).at_uri], ["posting", root.uri]);

  await db.prepare("UPDATE bluesky_posts SET updated_at = 1").run();
  assert.deepEqual((await recoverStuckPosts(env)).recovered, ["/setting-goals/"]);
  assert.equal((await row()).status, "posted");
  assert.equal(JSON.parse((await row()).meta_json).threadUris.length, 2);
  assert.equal([...pds.records.values()].filter((r) => r.record.text && !r.record.reply).length, 1);
});

test("checkBluesky stores counts, records new responses, and emails each pending one once", async () => {
  const mail = fakeMailer();
  const { db, env } = makeEnv({ MAILER: mail.binding });
  await addSettingsTable(db);
  await seedBlueskyBaseline(env, ORIGIN);
  await publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", resolveHandleFn: null });
  const uri = (await db.prepare("SELECT at_uri FROM bluesky_posts WHERE href = '/setting-goals/'").first()).at_uri;
  const share = "at://did:plc:pyiweakbkw2vqgku25f5fy5u/app.bsky.feed.post/3kshare";
  const post = (u, handle, text, extra = {}) => ({
    uri: u,
    author: { did: u.split("/")[2], handle },
    record: { text, createdAt: "2026-12-03T10:05:00Z" },
    ...extra,
  });
  let down = false;
  let searchDown = false;
  const fetchFn = async (url) => {
    if (down) throw new Error("network down");
    const u = new URL(url);
    const target = u.searchParams.get("uri");
    if (u.pathname.endsWith("getPosts")) {
      return Response.json({ posts: [post(uri, "aifoc.us", "lead", { likeCount: 4, repostCount: 2, replyCount: 1 })] });
    }
    if (u.pathname.endsWith("getPostThread")) {
      const reply = target === share
        ? post("at://did:plc:carol/app.bsky.feed.post/2", "carol.example", "on the share")
        : post("at://did:plc:bob/app.bsky.feed.post/1", "bob.example", "on the essay");
      return Response.json({ thread: { post: post(target, "x", "root"), replies: [{ post: reply, replies: [] }] } });
    }
    if (u.pathname.endsWith("searchPosts")) {
      // The public host refuses this method.
      if (searchDown || u.hostname === "public.api.bsky.app") return new Response("Forbidden", { status: 403 });
      return Response.json({ posts: [post(share, "paul.kinlan.me", `new ${ORIGIN}/setting-goals/`, { replyCount: 1 })] });
    }
    return Response.json({ posts: [], links: [] });
  };

  // A failed email leaves the responses to be sent on the next run.
  mail.status = 502;
  const first = await checkBluesky(env, { origin: ORIGIN, fetchFn, now: 1000 });
  assert.equal(first.ok, true);
  assert.deepEqual(first.scanned, ["/setting-goals/"]);
  assert.equal(first.emailed, 0);
  mail.status = 200;
  const second = await checkBluesky(env, { origin: ORIGIN, fetchFn, now: 2000 });
  assert.equal(second.emailed, 2);
  assert.match(mail.sent[0].subject, /2 Bluesky replies need review/);
  assert.match(mail.sent[0].text, /on the essay/);
  assert.match(mail.sent[0].text, /on the share/);
  assert.equal((await checkBluesky(env, { origin: ORIGIN, fetchFn, now: 3000 })).emailed, 0);
  assert.equal(mail.sent.length, 1);

  const [stat] = await listStats(env);
  assert.equal(stat.likes, 4);
  assert.equal(stat.reposts, 2);

  // Without search the page still counts as read, so it is not read every run.
  searchDown = true;
  await db.prepare("UPDATE bluesky_stats SET scanned_responses = 0").run();
  await checkBluesky(env, { origin: ORIGIN, fetchFn, now: 3500 });
  assert.equal((await db.prepare("SELECT scanned_responses AS n FROM bluesky_stats").first()).n, 1);

  // An outage reports an error and keeps the last counts.
  down = true;
  const outage = await checkBluesky(env, { origin: ORIGIN, fetchFn, now: 4000 });
  assert.equal(outage.ok, false);
  assert.equal((await listStats(env))[0].likes, 4);

  const preview = await onPublicCheck({ request: new Request("https://abc.aifocus.pages.dev/api/bluesky/check", { method: "POST" }), env });
  assert.equal(preview.status, 403);
  assert.equal((await onStatsGet({ request: adminReq("/api/admin/bluesky/stats"), env })).status, 403);

  const realFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (url) => (paths.push(new URL(url).pathname), new Response("{}"));
  try {
    let work;
    await cronWorker.scheduled({}, { SITE_ORIGIN: ORIGIN }, { waitUntil: (p) => (work = p) });
    await work;
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(paths.sort(), ["/api/activitypub/deliver", "/api/bluesky/autopost", "/api/bluesky/check"]);
});


test("safely disposable PDS calls dispose their stub on success and error paths (gh#199)", async () => {
  const { pds, env } = makeEnv();
  let disposed = 0;
  pds.stub.dispose = () => {
    disposed += 1;
  };
  const trackedBinding = (overrides = {}) => ({
    getByName: () => ({
      ...pds.stub,
      ...overrides,
      dispose: () => {
        disposed += 1;
      },
    }),
  });

  // resolveQuoteRef: getRecordInfo is awaited to a plain result.
  await pds.stub.commitOps(ORIGIN, [
    {
      action: "create",
      collection: "app.bsky.feed.post",
      rkey: "3kq1990000001",
      record: { $type: "app.bsky.feed.post", text: "quoted", createdAt: "2026-12-01T00:00:00.000Z" },
    },
  ]);
  disposed = 0;
  const quote = await resolveQuoteRef("at://did:web:aifoc.us/app.bsky.feed.post/3kq1990000001", { env, origin: ORIGIN });
  assert.equal(quote.uri, "at://did:web:aifoc.us/app.bsky.feed.post/3kq1990000001");
  assert.equal(disposed, 1);

  disposed = 0;
  const quoteErrEnv = { ...env, ATPROTO_PDS: trackedBinding({ getRecordInfo: async () => { throw new Error("rpc quote down"); } }) };
  await assert.rejects(
    () => resolveQuoteRef("at://did:web:aifoc.us/app.bsky.feed.post/3kq1990000001", { env: quoteErrEnv, origin: ORIGIN }),
    /rpc quote down/,
  );
  assert.equal(disposed, 1);

  const item = {
    href: "/setting-goals/",
    kind: "essay",
    title: "setting goals",
    date: "2026-12-01T10:00:00Z",
    summary: "Short summary of setting goals with agents.",
  };

  // syncStandardDocument: ensurePublication, getRecordInfo and commitOps are awaited.
  disposed = 0;
  const one = await syncStandardDocument(env, { origin: ORIGIN, item, force: true });
  assert.equal(one.ok, true);
  assert.equal(disposed, 1);

  disposed = 0;
  const oneErrEnv = { ...env, ATPROTO_PDS: trackedBinding({ ensurePublication: async () => { throw new Error("rpc pub down"); } }) };
  await assert.rejects(() => syncStandardDocument(oneErrEnv, { origin: ORIGIN, item, force: true }), /rpc pub down/);
  assert.equal(disposed, 1);

  // syncAllStandardDocuments: every stub call plus requestCrawl is awaited.
  disposed = 0;
  const all = await syncAllStandardDocuments(env, { origin: ORIGIN, force: true });
  assert.equal(all.ok, true);
  assert.equal(disposed, 1);

  disposed = 0;
  const allErrEnv = { ...env, ATPROTO_PDS: trackedBinding({ getRecordInfo: async () => { throw new Error("rpc list down"); } }) };
  await assert.rejects(() => syncAllStandardDocuments(allErrEnv, { origin: ORIGIN, force: true }), /rpc list down/);
  assert.equal(disposed, 1);

  // getBlueskyStatus: getIdentity is awaited, and the stub is disposed even when it throws.
  disposed = 0;
  const status = await getBlueskyStatus(env, ORIGIN);
  assert.equal(status.configured, true);
  assert.equal(disposed, 1);

  disposed = 0;
  const statusErrEnv = { ...env, ATPROTO_PDS: trackedBinding({ getIdentity: async () => { throw new Error("rpc ident down"); } }) };
  const statusErr = await getBlueskyStatus(statusErrEnv, ORIGIN);
  assert.equal(statusErr.selfHosted.available, false);
  assert.match(statusErr.selfHosted.error, /rpc ident down/);
  assert.equal(disposed, 1);
});


function trackedPdsBinding(pds) {
  const trackers = [];
  const calls = [];
  const binding = {
    getByName: () => {
      const tracker = { called: false, disposed: 0 };
      trackers.push(tracker);
      calls.push(tracker);
      const wrapped = { ...pds.stub };
      for (const name of [
        "getIdentity",
        "ensurePublication",
        "getRecordInfo",
        "commitOps",
        "putBlob",
        "requestCrawl",
        "getProfile",
        "updateProfile",
        "fetch",
      ]) {
        const orig = pds.stub[name].bind(pds.stub);
        wrapped[name] = (...args) => {
          tracker.called = true;
          return orig(...args);
        };
      }
      wrapped.dispose = () => {
        tracker.disposed += 1;
      };
      return wrapped;
    },
  };
  return { binding, trackers };
}

test("flow-owned PDS session stubs dispose after publish, delete and recovery (gh#199)", async () => {
  const { db, pds, env: baseEnv } = makeEnv();
  const { binding, trackers } = trackedPdsBinding(pds);
  const env = { ...baseEnv, ATPROTO_PDS: binding };

  await seedBlueskyBaseline(env, ORIGIN);
  const pub = await publishEssay(env, { origin: ORIGIN, href: "/setting-goals/", resolveHandleFn: null });
  assert.equal(pub.ok, true);
  const custom = await publishCustomPost(env, { origin: ORIGIN, text: "Flow-owned PDS stub", resolveHandleFn: null });
  assert.equal(custom.ok, true);
  const del = await deletePublishedPost(env, { origin: ORIGIN, href: "/setting-goals/" });
  assert.equal(del.ok, true);

  await db.prepare("UPDATE bluesky_posts SET status = 'posting', updated_at = 1, at_uri = NULL WHERE href = '/slice-for-agents/'").run();
  const recovered = await recoverStuckPosts(env);
  assert.deepEqual(recovered.released, ["/slice-for-agents/"]);

  assert.ok(trackers.length > 0);
  for (const t of trackers) assert.equal(t.disposed, 1, "an allocated session PDS stub was not disposed");

  // A failed getIdentity during session open must still release the stub it allocated.
  let failedDisposed = 0;
  const errEnv = {
    ...baseEnv,
    ATPROTO_PDS: {
      getByName: () => ({
        getIdentity: async () => {
          throw new Error("identity rpc down");
        },
        dispose: () => {
          failedDisposed += 1;
        },
      }),
    },
  };
  await assert.rejects(() => openSelfHostedSession(errEnv), /identity rpc down/);
  assert.equal(failedDisposed, 1);
});

test("admin PDS routes dispose their stub and binding checks do not allocate unused stubs (gh#199)", async () => {
  resetAccessCache();
  const { sign, fetchImpl } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const { pds, env: baseEnv } = makeEnv();
    const { binding, trackers } = trackedPdsBinding(pds);
    const env = { ...baseEnv, ATPROTO_PDS: binding, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
    const jwt = await sign({ aud: AUD, iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, email: "paul@aifoc.us" });
    const auth = { "Cf-Access-Jwt-Assertion": jwt };
    const pending = (start) => trackers.slice(start);
    const assertAllDisposed = (start, label) => {
      const allocated = pending(start);
      assert.ok(allocated.length > 0, `${label}: expected a PDS stub to be allocated`);
      for (const t of allocated) assert.equal(t.disposed, 1, `${label}: an allocated PDS stub was not disposed`);
    };

    // Routes that do not need a PDS stub must not allocate one.
    let start = trackers.length;
    const didSave = await onDomainDid({
      request: adminReq("/api/admin/atproto/did", { method: "POST", body: { did: "did:web:aifoc.us" }, headers: auth }),
      env,
    });
    assert.equal(didSave.status, 200);
    assert.equal(pending(start).length, 0, "requireAdmin allocated an unused PDS stub");

    start = trackers.length;
    const pdsIdx = await onPdsIndex({ request: adminReq("/api/admin/pds", { headers: auth }), env });
    assert.equal(pdsIdx.status, 200);
    assertAllDisposed(start, "pds index");

    start = trackers.length;
    const profRes = await onPdsProfile({
      request: adminReq("/api/admin/pds/profile", { method: "POST", body: { displayName: "AI Focus" }, headers: auth }),
      env,
    });
    assert.equal(profRes.status, 200);
    assertAllDisposed(start, "pds profile");

    start = trackers.length;
    const badImg = await onPdsProfileImage({
      request: adminReq("/api/admin/pds/profile-image", { method: "POST", rawBody: FAKE_PNG, contentType: "image/png", headers: auth }),
      env,
    });
    assert.equal(badImg.status, 400);
    assertAllDisposed(start, "pds profile-image early return");

    start = trackers.length;
    const crawlRes = await onPdsCrawl({
      request: adminReq("/api/admin/pds/crawl", { method: "POST", body: { relay: "https://bsky.network" }, headers: auth }),
      env,
    });
    assert.equal(crawlRes.status, 200);
    assertAllDisposed(start, "pds crawl");

    start = trackers.length;
    const syncRes = await onBlueskySyncDocs({
      request: adminReq("/api/admin/bluesky/sync-docs", { method: "POST", body: {}, headers: auth }),
      env,
    });
    assert.equal(syncRes.status, 200);
    assertAllDisposed(start, "sync-docs");
  } finally {
    globalThis.fetch = realFetch;
    resetAccessCache();
  }
});


test("public passthrough routes dispose the PDS stub after consumption, cancel or fetch failure (gh#199)", async () => {
  const makeStream = () => {
    let disposed = 0;
    let controller;
    let cancelled = false;
    const stub = {
      dispose: () => {
        disposed += 1;
      },
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              controller = c;
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    };
    return {
      env: { ATPROTO_PDS: { getByName: () => stub } },
      disposed: () => disposed,
      cancelled: () => cancelled,
      enqueue: (text) => controller.enqueue(new TextEncoder().encode(text)),
      close: () => controller.close(),
    };
  };

  for (const [name, route] of [
    ["did.json", onDidJson],
    ["site.standard.publication", onStandardPub],
    ["atproto-did", onAtprotoDid],
  ]) {
    const s = makeStream();
    const res = await route({ request: new Request(`${ORIGIN}/.well-known/${name}`), env: s.env });
    assert.equal(res.status, 200, `${name}: response status`);
    assert.equal(s.disposed(), 0, `${name}: disposed before the body was consumed`);
    s.enqueue("hello ");
    s.enqueue("world");
    s.close();
    assert.equal(await res.text(), "hello world", `${name}: body passthrough`);
    assert.equal(s.disposed(), 1, `${name}: disposed after the body drained`);

    const c = makeStream();
    const cancelledRes = await route({ request: new Request(`${ORIGIN}/.well-known/${name}`), env: c.env });
    await cancelledRes.body.cancel("client went away");
    assert.equal(c.disposed(), 1, `${name}: cancelled body must release the stub`);
    assert.equal(c.cancelled(), true, `${name}: upstream body cancelled`);
  }

  let failedDisposed = 0;
  const failedEnv = {
    ATPROTO_PDS: {
      getByName: () => ({
        dispose: () => {
          failedDisposed += 1;
        },
        fetch: async () => {
          throw new Error("pds fetch down");
        },
      }),
    },
  };
  await assert.rejects(() => onDidJson({ request: new Request(`${ORIGIN}/.well-known/did.json`), env: failedEnv }), /pds fetch down/);
  assert.equal(failedDisposed, 1, "a rejected fetch must dispose the stub");

  // With a configured domain DID override the route never needs a PDS stub.
  const { env: overrideEnv } = makeEnv();
  await setDomainDid(overrideEnv, "did:plc:abcdefghijklmnopqrstuvwx");
  let minted = 0;
  const overrideBindingEnv = {
    ...overrideEnv,
    ATPROTO_PDS: {
      getByName: () => {
        minted += 1;
        return { dispose() {} };
      },
    },
  };
  const overrideRes = await onAtprotoDid({ request: new Request(`${ORIGIN}/.well-known/atproto-did`), env: overrideBindingEnv });
  assert.equal(await overrideRes.text(), "did:plc:abcdefghijklmnopqrstuvwx");
  assert.equal(minted, 0, "the override path must not allocate a PDS stub");
});

test("PDS stub cleanup prefers Symbol.dispose and keeps the named dispose fallback (gh#199)", async () => {
  const { env: baseEnv } = makeEnv();
  const identity = { did: "did:web:aifoc.us", handle: "aifoc.us", pdsUrl: ORIGIN };

  let symbolDisposed = 0;
  let namedDisposed = 0;
  const realShapeStub = {
    async getIdentity() {
      return identity;
    },
    [Symbol.dispose]() {
      symbolDisposed += 1;
    },
    dispose() {
      namedDisposed += 1;
    },
  };
  const realEnv = { ...baseEnv, ATPROTO_PDS: { getByName: () => realShapeStub } };
  const status = await getBlueskyStatus(realEnv, ORIGIN);
  assert.equal(status.configured, true);
  assert.equal(symbolDisposed, 1, "the documented Symbol.dispose hook must release a real RPC stub");
  assert.equal(namedDisposed, 0, "the named fallback must not run when Symbol.dispose exists");

  let namedOnlyDisposed = 0;
  const namedOnlyStub = {
    async getIdentity() {
      return identity;
    },
    dispose() {
      namedOnlyDisposed += 1;
    },
  };
  const namedEnv = { ...baseEnv, ATPROTO_PDS: { getByName: () => namedOnlyStub } };
  const namedStatus = await getBlueskyStatus(namedEnv, ORIGIN);
  assert.equal(namedStatus.configured, true);
  assert.equal(namedOnlyDisposed, 1, "plain test doubles implementing only dispose() still release");
});

test("authMode and the quote resolver detect the PDS binding without allocating an RPC stub (gh#189)", async () => {
  const touches = [];
  const unusedStub = { fetch: async () => { throw new Error("PDS stub must not be allocated for a binding check"); } };
  const binding = {
    getByName: (name) => {
      touches.push(`getByName:${name}`);
      return unusedStub;
    },
    idFromName: (name) => {
      touches.push(`idFromName:${name}`);
      return {};
    },
    get: () => {
      touches.push("get");
      return unusedStub;
    },
  };

  assert.equal(await authMode({ ATPROTO_PDS: binding }), SELF_HOSTED);
  assert.deepEqual(touches, [], "authMode must inspect the binding shape, not allocate a stub");

  assert.equal(await authMode({}), "");
  assert.equal(await authMode({ ATPROTO_PDS: { idFromName: () => ({}) } }), "");
  assert.equal(hasPdsBinding({ ATPROTO_PDS: binding }), true);
  assert.equal(hasPdsBinding({}), false);
});
