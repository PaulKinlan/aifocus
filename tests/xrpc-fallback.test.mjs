// The /xrpc/* Pages Function forwards every request — including WebSocket
// upgrades for com.atproto.sync.subscribeRepos — into the PDS Durable Object.
// When the Durable Object fails instead of answering (a restart or eviction,
// the "Durable Object instance is no longer active" reconnect race), a rejected
// stub.fetch used to escape the Function unhandled: Cloudflare recorded the
// run as an internalError with no HTTP response, no 5xx row, and no telemetry
// row, while the relay reconnecting into the same failure multiplied it.
// These tests pin the clean-refusal fallback and the middleware safety net.

import test from "node:test";
import assert from "node:assert/strict";

import { onRequest as onXrpcRoute } from "../functions/xrpc/[[path]].js";
import { onRequest as onMiddleware } from "../functions/_middleware.js";

const ORIGIN = "https://aifoc.us";
const SUBSCRIBE = `${ORIGIN}/xrpc/com.atproto.sync.subscribeRepos`;
const WS = { headers: { Upgrade: "websocket" } };

const dyingPds = () => ({
  getByName: () => ({
    fetch: async () => {
      // Runtime error text can quote the failing request, query string and
      // caller address included; a record row must keep none of it.
      throw new Error(
        "Durable Object instance is no longer active. fetch to https://aifoc.us/xrpc/com.atproto.sync.subscribeRepos?token=samplevalue from relay@example.org failed",
      );
    },
  }),
});

const captureTelemetry = () => {
  const points = [];
  return { points, binding: { writeDataPoint: (p) => points.push(p) } };
};

test("xrpc WebSocket upgrade survives a rejected PDS fetch and refuses cleanly with 503", async () => {
  const res = await onXrpcRoute({ request: new Request(SUBSCRIBE, WS), env: { ATPROTO_PDS: dyingPds() } });
  assert.equal(res.status, 503);
  assert.ok(Number(res.headers.get("retry-after")) >= 1, "carries a retry-after hint");
  assert.equal(res.webSocket, undefined, "never pretends the upgrade succeeded");
  assert.match(await res.text(), /^$/);
});

test("xrpc plain request survives a rejected PDS fetch with an XRPC error body and baseline headers", async () => {
  const res = await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/_health`), env: { ATPROTO_PDS: dyingPds() } });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, "TemporarilyUnavailable");
  assert.match(body.message, /retry/i);
  assert.ok(res.headers.get("strict-transport-security"), "applySecurityHeaders still applies");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("xrpc fallback records exactly one telemetry row for a WebSocket upgrade, whose requests the telemetry plugin never sees", async () => {
  const t = captureTelemetry();
  const env = { ATPROTO_PDS: dyingPds(), TELEMETRY: t.binding };
  const res = await onXrpcRoute({ request: new Request(SUBSCRIBE, WS), env });
  assert.equal(res.status, 503);
  assert.equal(t.points.length, 1);
  const blobs = t.points[0].blobs;
  assert.equal(blobs[0], "request");
  assert.equal(blobs[2], "/xrpc/com.atproto.sync.subscribeRepos");
  assert.equal(blobs[3], "GET");
  assert.equal(t.points[0].doubles[0], 503);
  // The detail is redacted, not clipped: no query value, no address.
  const detail = blobs[7];
  assert.ok(!detail.includes("samplevalue"), "query value survived in the record row");
  assert.ok(!detail.includes("relay@example.org"), "address survived in the record row");
  assert.match(detail, /\?…/);
  assert.match(detail, /…@…/);
});

test("xrpc fallback records no telemetry row for a plain request, which the middleware plugin already records", async () => {
  const t = captureTelemetry();
  const env = { ATPROTO_PDS: dyingPds(), TELEMETRY: t.binding };
  await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/_health`), env });
  assert.equal(t.points.length, 0);
});

test("xrpc 101 passthrough is untouched and a healthy PDS still answers plain requests", async () => {
  // A 101 cannot be constructed in Node, so the healthy upgrade is a stub with
  // the two fields the route checks (status 101 or webSocket) before returning
  // the response as-is.
  const wsMock = { status: 101, webSocket: "ws-mock", headers: new Headers() };
  const stub = {
    fetch: async (request) => {
      if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") return wsMock;
      return Response.json({ ok: true });
    },
  };
  const env = { ATPROTO_PDS: { getByName: () => stub } };

  const wsRes = await onXrpcRoute({ request: new Request(SUBSCRIBE, WS), env });
  assert.equal(wsRes, wsMock, "the upgrade response passes through raw");

  const plain = await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/_health`), env });
  assert.equal(plain.status, 200);
  assert.equal((await plain.json()).ok, true);
});

test("middleware WebSocket bypass survives a thrown next() with a clean 503", async () => {
  const points = [];
  const res = await onMiddleware({
    request: new Request(SUBSCRIBE, WS),
    next: async () => {
      throw new Error("Durable Object instance is no longer active.");
    },
    env: { TELEMETRY: { writeDataPoint: (p) => points.push(p) } },
  });
  assert.equal(res.status, 503);
  assert.ok(Number(res.headers.get("retry-after")) >= 1);
  // The failure is recorded, not swallowed: upgrades never reach the telemetry
  // plugin, so this is the only trace of the run.
  assert.equal(points.length, 1);
  assert.equal(points[0].blobs[0], "log");
  assert.equal(points[0].blobs[6], "exception");
  assert.match(points[0].blobs[7], /no longer active/);
});

test("middleware WebSocket bypass still returns a healthy upgrade response untouched", async () => {
  const passthrough = new Response(null, { status: 200 });
  const res = await onMiddleware({
    request: new Request(SUBSCRIBE, WS),
    next: async () => passthrough,
    env: {},
  });
  assert.equal(res, passthrough);
});


test("xrpc disposes the PDS stub only after a streamed response drains or is cancelled (gh#199)", async () => {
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
        { headers: { "content-type": "application/json" } },
      ),
  };
  const env = { ATPROTO_PDS: { getByName: () => stub } };

  const res = await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/com.atproto.repo.listRecords`), env });
  assert.equal(res.status, 200);
  assert.equal(disposed, 0, "dispose must wait until the response body is consumed");
  controller.enqueue(new TextEncoder().encode('{"ok":'));
  controller.enqueue(new TextEncoder().encode("true}"));
  controller.close();
  assert.equal(await res.text(), '{"ok":true}');
  assert.equal(disposed, 1);

  disposed = 0;
  cancelled = false;
  controller = undefined;
  const cancelledRes = await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/com.atproto.repo.listRecords`), env });
  await cancelledRes.body.cancel("client went away");
  assert.equal(disposed, 1, "a cancelled response must still release the stub");
  assert.equal(cancelled, true);

  disposed = 0;
  const failing = {
    ATPROTO_PDS: {
      getByName: () => ({
        dispose: () => {
          disposed += 1;
        },
        fetch: async () => {
          throw new Error("Durable Object instance is no longer active.");
        },
      }),
    },
  };
  const failed = await onXrpcRoute({ request: new Request(`${ORIGIN}/xrpc/_health`), env: failing });
  assert.equal(failed.status, 503);
  assert.equal(disposed, 1, "a rejected stub fetch must still dispose the stub");
});

test("xrpc keeps the PDS stub alive for a WebSocket upgrade and disposes it on close (gh#199)", async () => {
  let disposed = 0;
  const listeners = {};
  const wsMock = {
    status: 101,
    webSocket: {
      addEventListener: (name, fn) => {
        listeners[name] = fn;
      },
    },
    headers: new Headers(),
  };
  const stub = {
    dispose: () => {
      disposed += 1;
    },
    fetch: async () => wsMock,
  };
  const env = { ATPROTO_PDS: { getByName: () => stub } };
  const res = await onXrpcRoute({ request: new Request(SUBSCRIBE, WS), env });
  assert.equal(res, wsMock);
  assert.equal(disposed, 0, "the stub must stay alive while the WebSocket is open");
  listeners.close();
  assert.equal(disposed, 1);
});
