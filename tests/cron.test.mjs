import test from "node:test";
import assert from "node:assert/strict";

import { runBlueskyCheck } from "../workers/cron/src/index.js";

const ENV = { SITE_ORIGIN: "https://aifoc.us" };
const URL = "https://aifoc.us/api/bluesky/check";

async function captureCall(t, fn) {
  const logs = [];
  t.mock.method(console, "log", (line) => logs.push(JSON.parse(line)));
  const result = await fn();
  return { result, logs };
}

test("aifocus-cron retries transient edge responses with exponential backoff", async (t) => {
  const calls = [];
  const delays = [];
  const responses = [
    new Response("error code: 502\n", { status: 502 }),
    new Response("error code: 503\n", { status: 503 }),
    Response.json({ ok: true, checked: 12 }),
  ];
  const { result, logs } = await captureCall(t, () =>
    runBlueskyCheck(
      ENV,
      async (url, init) => {
        calls.push({ url, init });
        return responses.shift();
      },
      { sleep: async (ms) => delays.push(ms) },
    ),
  );

  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.url === URL && call.init.method === "POST"));
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body), { ok: true, checked: 12 });
  assert.deepEqual(logs.map((entry) => [entry.job, entry.status, entry.attempt]), [
    ["bluesky-check", 502, 1],
    ["bluesky-check", 503, 2],
    ["bluesky-check", 200, 3],
  ]);
});

test("aifocus-cron stops after three transient edge attempts and returns the last response", async (t) => {
  let calls = 0;
  const delays = [];
  const { result, logs } = await captureCall(t, () =>
    runBlueskyCheck(
      ENV,
      async () => new Response(`edge failure ${++calls}`, { status: 502 }),
      { sleep: async (ms) => delays.push(ms) },
    ),
  );

  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(result.status, 502);
  assert.equal(result.body, "edge failure 3");
  assert.equal(logs.length, 3);
  assert.deepEqual(logs.map((entry) => entry.attempt), [1, 2, 3]);
});

test("aifocus-cron does not retry a scheduled handler's JSON error", async (t) => {
  let calls = 0;
  const delays = [];
  const { result } = await captureCall(t, () =>
    runBlueskyCheck(
      ENV,
      async () => {
        calls += 1;
        return Response.json({ ok: false, errors: ["getPosts failed (HTTP 502)"] }, { status: 502 });
      },
      { sleep: async (ms) => delays.push(ms) },
    ),
  );

  // The handler has already claimed this run. Retrying immediately would only
  // produce {"skipped":"ran-recently"} and hide the original failure.
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
  assert.equal(result.status, 502);
  assert.deepEqual(JSON.parse(result.body), { ok: false, errors: ["getPosts failed (HTTP 502)"] });
});

test("aifocus-cron retries a rejected fetch and preserves authentication", async (t) => {
  let calls = 0;
  const delays = [];
  const headers = [];
  const { result } = await captureCall(t, () =>
    runBlueskyCheck(
      { ...ENV, AUTOPOST_TOKEN: "s3cret" },
      async (_url, init) => {
        calls += 1;
        headers.push(init.headers);
        if (calls < 3) throw new Error("connection reset");
        return Response.json({ ok: true });
      },
      { sleep: async (ms) => delays.push(ms) },
    ),
  );

  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 2000]);
  assert.ok(headers.every((header) => header.Authorization === "Bearer s3cret"));
  assert.equal(result.status, 200);
});

test("aifocus-cron reports an edge failure followed by ran-recently as incomplete", async (t) => {
  const responses = [
    new Response("error code: 502\n", { status: 502 }),
    Response.json({ ok: true, skipped: "ran-recently" }),
  ];
  let calls = 0;
  const { result, logs } = await captureCall(t, () =>
    runBlueskyCheck(
      ENV,
      async () => {
        calls += 1;
        return responses.shift();
      },
      { sleep: async () => {} },
    ),
  );

  assert.equal(calls, 2);
  assert.equal(result.status, 502);
  assert.equal(result.incomplete, true);
  // The line carries the retry's own status, the edge status it stands in for,
  // and the original edge body, so a 200 body is never filed as a 502.
  assert.deepEqual(logs.map((entry) => [entry.status, entry.attempt, entry.incomplete]), [
    [502, 1, undefined],
    [200, 2, true],
  ]);
  assert.equal(logs[1].edgeStatus, 502);
  assert.equal(logs[1].reason, "edge-failure-then-ran-recently");
  assert.match(logs[1].body, /ran-recently/);
  assert.match(logs[1].edgeBody, /error code: 502/);
});

test("aifocus-cron logs a line when every attempt throws", async (t) => {
  let calls = 0;
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(JSON.parse(line)));
  await assert.rejects(
    () => runBlueskyCheck(ENV, async () => {
      calls += 1;
      throw new Error("connection reset");
    }, { sleep: async () => {} }),
    /connection reset/,
  );

  assert.equal(calls, 3);
  // scheduled() discards the rejection, so the thrown error must be logged once.
  assert.equal(lines.length, 1);
  assert.equal(lines[0].status, 502);
  assert.equal(lines[0].attempt, 3);
  assert.match(lines[0].error, /connection reset/);
});

test("aifocus-cron keeps a first-attempt ran-recently skip as success", async (t) => {
  let calls = 0;
  const { result, logs } = await captureCall(t, () =>
    runBlueskyCheck(
      ENV,
      async () => {
        calls += 1;
        return Response.json({ ok: true, skipped: "ran-recently" });
      },
      { sleep: async () => {} },
    ),
  );

  assert.equal(calls, 1);
  assert.equal(result.status, 200);
  assert.equal(result.incomplete, undefined);
  assert.equal(logs.length, 1);
});

test("aifocus-cron does not retry a non-transient HTTP response", async (t) => {
  let calls = 0;
  const delays = [];
  const { result } = await captureCall(t, () =>
    runBlueskyCheck(
      ENV,
      async () => {
        calls += 1;
        return new Response("Forbidden", { status: 403 });
      },
      { sleep: async (ms) => delays.push(ms) },
    ),
  );

  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
  assert.equal(result.status, 403);
});
