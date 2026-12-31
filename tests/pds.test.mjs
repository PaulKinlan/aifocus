// Unit and integration tests for the self-hosted did:web ATProto micro-PDS
// (workers/pds/src/{atproto-cbor,atproto-mst,pds-do}.js).
// Runs the Worker Durable Object in Node with a `cloudflare:workers` shim,
// node:sqlite backing SqlStorage + transactionSync, WebSocketPair mock, and
// inductive Sync v1.1 verification on every firehose #commit frame.

import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

import {
  Cid,
  decodeCar,
  decodeDagCborExact,
  decodeTwoCborItems,
  encodeCar,
  encodeDagCbor,
  generateP256SigningKey,
  signLowSP256,
  verifyCarBlocks,
} from "../workers/pds/src/atproto-cbor.js";
import {
  buildCommitDiffBlocks,
  buildMst,
  getMstProofBlocks,
  verifyCommitInductive,
} from "../workers/pds/src/atproto-mst.js";

const ORIGIN = "https://aifoc.us";

class MockSocket {
  constructor(role) {
    this.role = role;
    this.peer = null;
    this.readyState = 1;
    this.received = [];
    this.closeInfo = null;
    this.attachment = null;
    this.onServerClose = null;
    this.waiters = [];
  }
  send(data) {
    if (this.readyState !== 1) throw new Error("WebSocket is closed");
    const payload =
      typeof data === "string"
        ? data
        : Uint8Array.from(data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    this.peer.#deliver(payload);
  }
  #deliver(payload) {
    this.received.push(payload);
    const pending = this.waiters;
    this.waiters = [];
    for (const resolve of pending) resolve();
  }
  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closeInfo = { code, reason, by: this.role };
    if (this.peer && this.peer.readyState !== 3) {
      this.peer.closeInfo = { code, reason, by: this.role };
      if (this.role === "client" && this.peer.onServerClose) this.peer.onServerClose(code, reason);
      else this.peer.readyState = 3;
    }
  }
  serializeAttachment(v) {
    this.attachment = structuredClone(v);
  }
  deserializeAttachment() {
    return this.attachment;
  }
  async waitFor(count, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (this.received.length < count && this.readyState !== 3) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${count} WebSocket frames (got ${this.received.length})`);
      await new Promise((r) => {
        this.waiters.push(r);
        setTimeout(r, 20);
      });
    }
    return this.received;
  }
}

class MockWebSocketPair {
  constructor() {
    const client = new MockSocket("client");
    const server = new MockSocket("server");
    client.peer = server;
    server.peer = client;
    this[0] = client;
    this[1] = server;
  }
}

let shimsInstalled = false;
function installWorkerShims() {
  if (shimsInstalled) return;
  shimsInstalled = true;
  const DO_SHIM = "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "cloudflare:workers") {
        return { url: `data:text/javascript,${encodeURIComponent(DO_SHIM)}`, format: "module", shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  const RealResponse = globalThis.Response;
  class WorkerResponse extends RealResponse {
    constructor(body, init = {}) {
      if (init && init.status === 101) {
        super(null, { ...init, status: 200 });
        Object.defineProperty(this, "status", { value: 101 });
        this.webSocket = init.webSocket;
      } else {
        super(body, init);
      }
    }
  }
  globalThis.Response = WorkerResponse;
  globalThis.WebSocketPair = MockWebSocketPair;
}

class MemorySqlStorage {
  constructor() {
    this.db = new DatabaseSync(":memory:");
  }
  exec(query, ...bindings) {
    const params = bindings.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b));
    const stmt = this.db.prepare(query);
    let rows = [];
    let rowsWritten = 0;
    if (/^\s*(select|with|pragma)\b/i.test(query) || /\breturning\b/i.test(query)) {
      rows = stmt.all(...params);
    } else {
      rowsWritten = Number(stmt.run(...params).changes || 0);
    }
    rows = rows.map((r) => {
      const obj = {};
      for (const [k, v] of Object.entries(r)) {
        obj[k] = v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v;
      }
      return obj;
    });
    return {
      rowsRead: rows.length,
      rowsWritten,
      toArray: () => rows,
      one: () => {
        if (rows.length !== 1) throw new Error(`Expected 1 row, got ${rows.length}`);
        return rows[0];
      },
      [Symbol.iterator]: () => rows[Symbol.iterator](),
    };
  }
}

function makeCtx(sql = new MemorySqlStorage()) {
  const sockets = new Set();
  const ctx = {
    obj: null,
    storage: {
      sql,
      transactionSync(fn) {
        sql.db.exec("BEGIN");
        try {
          const out = fn();
          sql.db.exec("COMMIT");
          return out;
        } catch (err) {
          sql.db.exec("ROLLBACK");
          throw err;
        }
      },
    },
    async blockConcurrencyWhile(fn) {
      return fn();
    },
    acceptWebSocket(ws) {
      sockets.add(ws);
      ws.onServerClose = (code, reason) => {
        sockets.delete(ws);
        ctx.obj?.webSocketClose(ws, code, reason, true);
        ws.readyState = 3;
      };
    },
    getWebSockets() {
      return [...sockets].filter((ws) => ws.readyState === 1);
    },
  };
  return ctx;
}

let pdsMod = null;
async function makePds(env = {}, sql = new MemorySqlStorage()) {
  installWorkerShims();
  pdsMod ??= await import("../workers/pds/src/pds-do.js");
  const ctx = makeCtx(sql);
  const pds = new pdsMod.AtprotoPds(ctx, { SITE_ORIGIN: ORIGIN, ...env });
  ctx.obj = pds;
  await Promise.resolve();
  return { pds, ctx, sql, mod: pdsMod };
}

test("CBOR, CAR, and MST inductive commit diff verification", async () => {
  const recA = encodeDagCbor({ $type: "app.bsky.feed.post", text: "first post" });
  const cidA = await Cid.fromDagCbor(recA);
  const recB = encodeDagCbor({ $type: "app.bsky.feed.post", text: "second post" });
  const cidB = await Cid.fromDagCbor(recB);

  const prevEntries = new Map([["app.bsky.feed.post/3k2a", cidA]]);
  const nextEntries = new Map([
    ["app.bsky.feed.post/3k2a", cidA],
    ["app.bsky.feed.post/3k2b", cidB],
  ]);
  const prevTree = await buildMst(prevEntries);
  const nextTree = await buildMst(nextEntries);
  const keys = await generateP256SigningKey();

  const previousUnsignedCommit = {
    did: "did:web:aifoc.us",
    version: 3,
    data: prevTree.rootCid,
    rev: "3k2a000000000",
    prev: null,
  };
  const previousSig = await signLowSP256(keys.privateJwk, encodeDagCbor(previousUnsignedCommit));
  const previousCommitCid = await Cid.fromDagCbor(encodeDagCbor({ ...previousUnsignedCommit, sig: previousSig }));
  const unsignedCommit = {
    did: "did:web:aifoc.us",
    version: 3,
    data: nextTree.rootCid,
    rev: "3k2b000000000",
    prev: previousCommitCid,
  };
  const sig = await signLowSP256(keys.privateJwk, encodeDagCbor(unsignedCommit));
  const commitBytes = encodeDagCbor({ ...unsignedCommit, sig });
  const commitCid = await Cid.fromDagCbor(commitBytes);

  const recordBlocks = new Map([
    [cidA.toString(), recA],
    [cidB.toString(), recB],
  ]);
  const ops = [{ action: "create", path: "app.bsky.feed.post/3k2b", cid: cidB, prev: null }];
  const slice = await buildCommitDiffBlocks({
    prevEntries,
    nextEntries,
    prevTree,
    nextTree,
    commitBytes,
    commitCid,
    ops,
    recordBlocks,
  });

  const proof = getMstProofBlocks(nextTree.rootCid, nextTree.blocks, "app.bsky.feed.post/3k2b");
  assert.ok(proof.size >= 1);

  const verified = await verifyCommitInductive({
    commitBytes,
    blocks: slice,
    expectedDid: "did:web:aifoc.us",
    publicKeyMultibase: keys.publicKeyMultibase,
    prevDataCid: prevTree.rootCid,
    prevCommitCid: previousCommitCid,
    ops,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.commit.prev?.toString(), previousCommitCid.toString());
  await assert.rejects(
    verifyCommitInductive({
      commitBytes,
      blocks: slice,
      expectedDid: "did:web:aifoc.us",
      publicKeyMultibase: keys.publicKeyMultibase,
      prevDataCid: prevTree.rootCid,
      prevCommitCid: null,
      ops,
    }),
    /commit\.prev does not match the expected previous commit/,
  );

  const car = encodeCar([commitCid], slice);
  const decoded = decodeCar(car);
  assert.equal(decoded.roots[0].toString(), commitCid.toString());
  assert.equal(await verifyCarBlocks(decoded.blocks), true);
});

test("AtprotoPds bootstraps did:web:aifoc.us, serves well-known & XRPC reads, and manages blobs", async () => {
  const { pds } = await makePds();
  const ident = await pds.getIdentity(ORIGIN);
  assert.equal(ident.did, "did:web:aifoc.us");
  assert.equal(ident.handle, "aifoc.us");
  assert.equal(ident.postsCount, 0);
  assert.equal(ident.recordsCount, 1);

  const didRes = await pds.fetch(new Request(`${ORIGIN}/.well-known/did.json`));
  assert.equal(didRes.status, 200);
  const didDoc = await didRes.json();
  assert.equal(didDoc.id, "did:web:aifoc.us");
  assert.deepEqual(didDoc.alsoKnownAs, ["at://aifoc.us"]);
  assert.equal(didDoc.service[0].serviceEndpoint, ORIGIN);

  const txtRes = await pds.fetch(new Request(`${ORIGIN}/.well-known/atproto-did`));
  assert.equal(await txtRes.text(), "did:web:aifoc.us");

  const health = await (await pds.fetch(new Request(`${ORIGIN}/xrpc/_health`))).json();
  assert.equal(health.version, "aifocus-micro-pds/1");

  const handleRes = await (await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.identity.resolveHandle?handle=aifoc.us`))).json();
  assert.equal(handleRes.did, "did:web:aifoc.us");

  const profileRec = await (
    await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.repo.getRecord?repo=did:web:aifoc.us&collection=app.bsky.actor.profile&rkey=self`))
  ).json();
  assert.equal(profileRec.value.displayName, "AI Focus");

  // Put and retrieve blob with strict sandbox CSP header.
  const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const blobRef = await pds.putBlob(ORIGIN, "image/png", imgBytes);
  assert.equal(blobRef.$type, "blob");
  assert.equal(blobRef.size, 8);

  const blobRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.getBlob?did=did:web:aifoc.us&cid=${blobRef.ref.$link}`));
  assert.equal(blobRes.status, 200);
  assert.equal(blobRes.headers.get("content-type"), "image/png");
  assert.equal(blobRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.deepEqual(new Uint8Array(await blobRes.arrayBuffer()), imgBytes);

  const listed = await (await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.listBlobs?did=did:web:aifoc.us`))).json();
  assert.deepEqual(listed.cids, [blobRef.ref.$link]);
});

test("AtprotoPds commitOps create/update/delete, XRPC sync endpoints, and profile updates", async () => {
  const { pds } = await makePds({ SKIP_RELAY_CRAWL: "1" });
  const c1 = await pds.commitOps(ORIGIN, [
    {
      action: "create",
      collection: "app.bsky.feed.post",
      rkey: "3k7aa00000001",
      record: { $type: "app.bsky.feed.post", text: "Hello ATProto from aifoc.us", createdAt: "2026-12-05T10:00:00.000Z" },
    },
  ]);
  assert.equal(c1.results.length, 1);
  assert.equal(c1.results[0].uri, "at://did:web:aifoc.us/app.bsky.feed.post/3k7aa00000001");

  const list = await (await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.repo.listRecords?repo=aifoc.us&collection=app.bsky.feed.post`))).json();
  assert.equal(list.records.length, 1);
  assert.equal(list.records[0].value.text, "Hello ATProto from aifoc.us");

  const syncRec = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.getRecord?did=did:web:aifoc.us&collection=app.bsky.feed.post&rkey=3k7aa00000001`));
  assert.equal(syncRec.headers.get("content-type"), "application/vnd.ipld.car");
  const decodedSync = decodeCar(new Uint8Array(await syncRec.arrayBuffer()));
  assert.equal(await verifyCarBlocks(decodedSync.blocks), true);

  const fullRepoRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.getRepo?did=did:web:aifoc.us`));
  const fullRepo = decodeCar(new Uint8Array(await fullRepoRes.arrayBuffer()));
  assert.equal(fullRepo.roots[0].toString(), c1.commitCid);
  assert.equal(await verifyCarBlocks(fullRepo.blocks), true);

  // Update & delete record.
  await pds.commitOps(ORIGIN, [
    {
      action: "update",
      collection: "app.bsky.feed.post",
      rkey: "3k7aa00000001",
      record: { $type: "app.bsky.feed.post", text: "Edited post", createdAt: "2026-12-05T10:00:00.000Z" },
    },
  ]);
  const edited = await (await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.repo.getRecord?repo=did:web:aifoc.us&collection=app.bsky.feed.post&rkey=3k7aa00000001`))).json();
  assert.equal(edited.value.text, "Edited post");

  await pds.commitOps(ORIGIN, [{ action: "delete", collection: "app.bsky.feed.post", rkey: "3k7aa00000001" }]);
  const deletedRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.repo.getRecord?repo=did:web:aifoc.us&collection=app.bsky.feed.post&rkey=3k7aa00000001`));
  assert.equal(deletedRes.status, 404);

  // Profile update validation and avatar upload.
  await assert.rejects(() => pds.updateProfile(ORIGIN, { displayName: "x".repeat(65) }), /displayName is limited to 64/);
  await assert.rejects(() => pds.updateProfile(ORIGIN, { avatar: { mimeType: "image/gif", bytes: new Uint8Array([1, 2]) } }), /image\/jpeg or image\/png/);

  const upd = await pds.updateProfile(ORIGIN, {
    displayName: "AI Focus Blog",
    avatar: { mimeType: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
  });
  assert.equal(upd.profile.displayName, "AI Focus Blog");
  assert.equal(upd.profile.avatar.$type, "blob");

  // Relay crawl telemetry.
  const crawlCalls = [];
  const crawlOk = await pds.requestCrawl(ORIGIN, "https://bsky.network", async (url, init) => {
    crawlCalls.push({ url, body: JSON.parse(init.body) });
    return new Response("", { status: 200 });
  });
  // Because SKIP_RELAY_CRAWL was set in env above, verify it skipped gracefully without hitting fetch:
  assert.equal(crawlOk.status, "skipped");
  assert.equal(crawlCalls.length, 0);
});

test("AtprotoPds firehose subscribeRepos, inductive verification, live broadcast, and DO restart persistence", async () => {
  const { pds, sql } = await makePds();
  const ident = await pds.getIdentity(ORIGIN);

  // Non-WebSocket request returns 426.
  const nonWs = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos`));
  assert.equal(nonWs.status, 426);

  // Request with cursor=0 replays #account, #identity, and #commit frames from bootstrap.
  const wsRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos?cursor=0`, { headers: { Upgrade: "websocket" } }));
  assert.equal(wsRes.status, 101);
  const client = wsRes.webSocket;
  const replay = await client.waitFor(3);
  assert.equal(replay.length, 3);

  // Decode commit frames and verify inductively across commits.
  let prevData = null;
  let prevCommit = null;
  for (const frameBytes of replay) {
    const [hdr, body] = decodeTwoCborItems(frameBytes);
    assert.equal(hdr.op, 1);
    if (hdr.t === "#commit") {
      const car = decodeCar(body.blocks);
      const commitBytes = car.blocks.get(body.commit.toString());
      const v = await verifyCommitInductive({
        commitBytes,
        blocks: car.blocks,
        expectedDid: ident.did,
        publicKeyMultibase: ident.publicKeyMultibase,
        prevDataCid: prevData,
        prevCommitCid: prevCommit,
        ops: body.ops,
      });
      assert.equal(v.ok, true);
      assert.equal(v.commit.prev?.toString() ?? null, prevCommit?.toString() ?? null);
      prevData = v.commit.data;
      prevCommit = v.commitCid;
    }
  }

  // Live broadcast delivers new commit frame while connected.
  const commit = await pds.commitOps(ORIGIN, [
    {
      action: "create",
      collection: "app.bsky.feed.post",
      rkey: "3k7bb00000002",
      record: { $type: "app.bsky.feed.post", text: "Live firehose post", createdAt: "2026-12-05T10:05:00.000Z" },
    },
  ]);
  await client.waitFor(4);
  const [liveHdr, liveBody] = decodeTwoCborItems(client.received[3]);
  assert.equal(liveHdr.t, "#commit");
  assert.equal(liveBody.rev, commit.rev);
  const liveCar = decodeCar(liveBody.blocks);
  const liveVerify = await verifyCommitInductive({
    commitBytes: liveCar.blocks.get(liveBody.commit.toString()),
    blocks: liveCar.blocks,
    expectedDid: ident.did,
    publicKeyMultibase: ident.publicKeyMultibase,
    prevDataCid: prevData,
    prevCommitCid: prevCommit,
    ops: liveBody.ops,
  });
  assert.equal(liveVerify.ok, true);
  assert.equal(liveVerify.commit.prev?.toString(), prevCommit.toString());
  client.close();

  // Future cursor receives #info/error frame and closes cleanly.
  const futRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos?cursor=999999`, { headers: { Upgrade: "websocket" } }));
  const futWs = futRes.webSocket;
  await futWs.waitFor(1);
  const [errHdr, errBody] = decodeTwoCborItems(futWs.received[0]);
  assert.equal(errHdr.op, -1);
  assert.equal(errBody.error, "FutureCursor");

  // Reinstantiate DO over the same SQLite storage (simulates eviction/cold start).
  const { pds: restarted } = await makePds({}, sql);
  const ident2 = await restarted.getIdentity(ORIGIN);
  assert.equal(ident2.did, ident.did);
  assert.equal(ident2.publicKeyMultibase, ident.publicKeyMultibase);
  assert.equal(ident2.rev, commit.rev);
  assert.equal(ident2.postsCount, 1);

  const postRec = await (
    await restarted.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.repo.getRecord?repo=did:web:aifoc.us&collection=app.bsky.feed.post&rkey=3k7bb00000002`))
  ).json();
  assert.equal(postRec.value.text, "Live firehose post");

  // A cold-started DO still links its next signed commit to the persisted head.
  const afterRestart = await restarted.commitOps(ORIGIN, [
    {
      action: "update",
      collection: "app.bsky.feed.post",
      rkey: "3k7bb00000002",
      record: { $type: "app.bsky.feed.post", text: "Updated after restart", createdAt: "2026-12-05T10:05:00.000Z" },
    },
  ]);
  const checkoutRes = await restarted.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.getCheckout?did=did:web:aifoc.us`));
  const checkout = decodeCar(new Uint8Array(await checkoutRes.arrayBuffer()));
  assert.equal(checkout.roots[0].toString(), afterRestart.commitCid);
  const restartedCommit = decodeDagCborExact(checkout.blocks.get(afterRestart.commitCid));
  assert.equal(restartedCommit.prev?.toString(), commit.commitCid);

  // requestCrawl live HTTP error telemetry without SKIP_RELAY_CRAWL.
  const crawlErr = await restarted.requestCrawl(ORIGIN, "https://relay.example.test", async () =>
    new Response(JSON.stringify({ error: "RateLimited", message: "slow down" }), { status: 429, headers: { "content-type": "application/json" } }),
  );
  assert.equal(crawlErr.ok, false);
  assert.equal(crawlErr.status, "HTTP 429");
  assert.match(crawlErr.error, /RateLimited/);
});

test("AtprotoPds Standard.site publication record and /.well-known/site.standard.publication", async () => {
  const { pds } = await makePds();
  const pub1 = await pds.ensurePublication(ORIGIN);
  assert.equal(pub1.created, true);
  assert.match(pub1.uri, /^at:\/\/did:web:aifoc\.us\/site\.standard\.publication\/[2-7a-z]{13}$/);
  assert.equal(pub1.record.$type, "site.standard.publication");
  assert.equal(pub1.record.url, ORIGIN);
  assert.equal(pub1.record.name, "AI Focus");
  assert.equal(pub1.record.preferences.showInDiscover, true);

  // Idempotent when nothing changed.
  const revBefore = (await pds.getIdentity(ORIGIN)).rev;
  const pub2 = await pds.ensurePublication(ORIGIN);
  assert.equal((await pds.getIdentity(ORIGIN)).rev, revBefore, "no new commit (#132)");
  assert.equal(pub2.created, false);
  assert.equal(pub2.uri, pub1.uri);
  assert.equal(pub2.cid, pub1.cid);

  // Setting a profile avatar automatically propagates to publication icon on ensurePublication.
  await pds.updateProfile(ORIGIN, {
    avatar: { mimeType: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]) },
  });
  const pubWithIcon = await pds.ensurePublication(ORIGIN);
  assert.equal(pubWithIcon.record.icon?.$type, "blob");

  const ident = await pds.getIdentity(ORIGIN);
  assert.equal(ident.publicationUri, pub1.uri);

  const wk = await pds.fetch(new Request(`${ORIGIN}/.well-known/site.standard.publication`));
  assert.equal(wk.status, 200);
  assert.match(wk.headers.get("content-type"), /^text\/plain/);
  assert.equal(wk.headers.get("access-control-allow-origin"), "*");
  assert.equal(await wk.text(), pub1.uri);
});

test("AtprotoPds: concurrent publication and profile updates do not overwrite each other (#137)", async () => {
  const { pds, sql } = await makePds();
  await pds.ensureInitialized(ORIGIN);
  const pubs = await Promise.all([pds.ensurePublication(ORIGIN), pds.ensurePublication(ORIGIN)]);
  assert.equal(pubs[0].uri, pubs[1].uri);

  await Promise.all([
    pds.updateProfile(ORIGIN, { displayName: "New name" }),
    pds.updateProfile(ORIGIN, { description: "New description" }),
  ]);
  const profile = await pds.getProfile(ORIGIN);
  assert.deepEqual([profile.displayName, profile.description], ["New name", "New description"]);

  // A record whose key was never saved is adopted, not duplicated.
  sql.exec("DELETE FROM meta WHERE key = 'standard_pub_rkey'");
  assert.equal((await pds.ensurePublication(ORIGIN)).uri, pubs[0].uri);
  assert.equal((await pds.getIdentity(ORIGIN)).publicationUri, pubs[0].uri);

  // A refused update leaves no image behind.
  const image = { mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]) };
  await assert.rejects(pds.updateProfile(ORIGIN, { avatar: image, banner: { mimeType: "text/html", bytes: image.bytes } }));
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM blobs").one().n, 0);
});

test("subscribeRepos lifecycle failures warn so a reconnect loop shows in the daily report", async () => {
  const { pds } = await makePds();
  const warns = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warns.push(args.map(String).join(" "));
  try {
    // Future cursor: refused with FutureCursor, and the close names the loop.
    const futRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos?cursor=999999`, { headers: { Upgrade: "websocket" } }));
    const futWs = futRes.webSocket;
    await futWs.waitFor(1);
    assert.equal(futWs.closeInfo?.code, 1008);
    assert.ok(warns.some((w) => /FutureCursor/.test(w)), warns.join(" | "));

    // Socket error on a live subscription: closed 1011 with a warn.
    const wsRes = await pds.fetch(new Request(`${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos`, { headers: { Upgrade: "websocket" } }));
    const client = wsRes.webSocket;
    warns.length = 0;
    pds.webSocketError(client.peer);
    assert.equal(client.closeInfo?.code, 1011);
    assert.ok(warns.some((w) => /socket error/i.test(w)), warns.join(" | "));
    client.close();
  } finally {
    console.warn = originalWarn;
  }
});
