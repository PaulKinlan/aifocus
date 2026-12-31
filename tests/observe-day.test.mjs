// tools/observe/day.js runs inside the Cloudflare connector, so it is run here
// with a stand-in for the connector's `cloudflare` object.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../tools/observe/day.js", import.meta.url), "utf8");

// `http` answers a zone query, `account` an account query, `events` an
// aifocus_events query, `d1` a D1 query.
async function run({ http = () => [], account = () => [], events = () => [], d1 = () => [], logs = [] } = {}) {
  const calls = [];
  const cloudflare = {
    async request({ method, path, body }) {
      calls.push({ method, path, body });
      if (path === "/graphql") {
        const rows = body.query.includes("zones(") ? http(body.query) : account(body.query);
        return { data: { viewer: { zones: [{ rows: body.query.includes("zones(") ? rows : [] }], accounts: [{ rows: body.query.includes("zones(") ? [] : rows }] } } };
      }
      if (path.endsWith("/analytics_engine/sql")) return { data: events(body) };
      if (path.endsWith("/telemetry/query")) return { result: { events: { events: logs } } };
      return { result: [{ results: d1(body.sql) }] };
    },
  };
  const result = await vm.runInNewContext(source, { cloudflare, accountId: "acc" })();
  return { calls, result: JSON.parse(JSON.stringify(result)) };
}

const hit = (path, status, count = 1, method = "GET") => ({
  count,
  dimensions: { clientRequestHTTPHost: "aifoc.us", clientRequestPath: path, edgeResponseStatus: status, clientRequestHTTPMethodName: method },
});

test("a quiet day has nothing to look at, and every query only reads", async () => {
  const { calls, result } = await run();
  assert.deepEqual([result.look, result.problems], [[], []]);
  for (const { path, body } of calls) {
    if (path === "/graphql") assert.doesNotMatch(body.query, /mutation/);
    else if (!path.endsWith("/telemetry/query")) assert.match((body.sql ?? body).trim(), /^SELECT /);
  }
});

test("a server error is listed with how often it happened before", async () => {
  const { result } = await run({
    http: (query) => (query.includes("edgeResponseStatus_geq: 500") ? [hit("/ask/", 500, 2), hit("/xrpc/com.example.none", 501, 90)] : []),
  });
  assert.deepEqual(result.look, ["server error: 2x 500 GET aifoc.us/ask/ (14 in the 7 days before)"]);
});

test("broken links leave out scanners and count pages from before a deploy once", async () => {
  const { result } = await run({
    http: (query) =>
      query.includes("clientRefererHost")
        ? [hit("/contact", 404), hit("/.git/config", 404), hit("/config.json", 404), hit("/api/config", 404),
          hit(`/js/main.${"a".repeat(64)}.js`, 404), hit(`/css/main.min.${"b".repeat(64)}.css`, 404, 2)]
        : [],
  });
  assert.deepEqual(result.look, [
    "old page: 3x a page from before a deploy asked for a style or script that is gone",
    "broken link: 1x /contact, with a page on the site as the referrer",
  ]);
});

test("one failing source is reported and does not lose the rest", async () => {
  const { result } = await run({
    d1: () => { throw new Error("no such table"); },
  });
  assert.equal(result.problems.length, 8);
  assert.equal(result.inbox, undefined);
  assert.deepEqual(result.look, []);
});

test("agent failures and new page errors need a look, extension reports do not", async () => {
  const { result } = await run({
    events: (sql) => {
      if (sql.includes("index1 = 'agent'")) {
        return [
          { client: "curl", name: "inbox message", outcome: "main model", detail: "", count: "1" },
          { client: "curl", name: "inbox message", outcome: "no answer", detail: "", count: "1" },
        ];
      }
      if (sql.includes("index1 = 'browser'") && sql.includes("blob8")) {
        return [
          { route: "/ask/", name: "js-error x is not a function", outcome: "page", detail: "", count: "3" },
          { route: "/ask/", name: "csp-violation script-src-elem", outcome: "extension", detail: "", count: "9" },
          // gh#172: the edge-injected admin beacon block, expected on /admin/*.
          { route: "/admin/fabric/", name: "csp-violation script-src-elem", outcome: "edge", detail: "", count: "6" },
        ];
      }
      return [];
    },
  });
  assert.deepEqual(result.look, [
    "browser: 3x js-error x is not a function on /ask/ (new)",
    'agent: inbox message by curl ended as "no answer"',
  ]);
  assert.deepEqual(result.extensionReports, ["9 csp-violation script-src-elem"]);
  assert.deepEqual(result.edgeReports, ["6 csp-violation script-src-elem"]);
});

test("missed scheduled jobs are reported only after a whole day of recording", async () => {
  const rows = (hoursAgo) => (sql) =>
    sql.includes("index1 = 'request'")
      ? ["/api/bluesky/autopost", "/api/bluesky/check"].map((route) => ({
        route, status: 200, count: "96", p95: 10, client: "aifocus-cron", name: "", first: Date.now() / 1000 - hoursAgo * 3600,
      }))
      : [];
  assert.deepEqual((await run({ events: rows(5) })).result.look, []);
  assert.deepEqual((await run({ events: rows(23.9) })).result.look, [
    "scheduled job: /api/activitypub/deliver succeeded 0 times, expected 96",
  ]);
});

test("Worker errors are grouped, without the caller's address, and www timeouts are left out", async () => {
  const event = {
    $metadata: { service: "aifocus-mailer", level: "error", message: "send failed" },
    $workers: { event: { request: { headers: { "cf-connecting-ip": "192.0.2.1" } } } },
  };
  const { result } = await run({
    logs: [
      event,
      event,
      { $metadata: { service: "aifocus-cron" }, source: { at: "aifocus-cron", job: "bluesky-check", status: 500 } },
      { $metadata: { service: "aifocus-cron" }, source: { at: "aifocus-cron", job: "bluesky-autopost", status: 200 } },
      { $metadata: { service: "aifocus-pds" }, source: { src: "pds", event: "fetch-error", path: "/xrpc/x" } },
    ],
    http: (query) => {
      const row = hit("/", 522, 6);
      row.dimensions.clientRequestHTTPHost = "www.aifoc.us";
      return query.includes("edgeResponseStatus_geq: 500") ? [row] : [];
    },
  });
  assert.deepEqual(result.look, [
    "worker log: 2 aifocus-mailer send failed",
    'worker log: 1 aifocus-cron {"at":"aifocus-cron","job":"bluesky-check","status":500}',
    'worker log: 1 aifocus-pds {"src":"pds","event":"fetch-error","path":"/xrpc/x"}',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /192\.0\.2\.1/);
});

const inferenceRow = (hour, modelId, errorCode, count) => ({ count, dimensions: { datetimeHour: hour, modelId, errorCode } });

// gh#181: Workers AI is counted per account, and the dataset has no column for
// the Worker or site that made the call, so the report attributes an error to
// this site with its own rows for the hours the error was counted in.
test("an account-wide model error in an hour when nothing on this site called a model says so", async () => {
  const { result, calls } = await run({
    account: (query) =>
      query.includes("datetimeHour")
        ? [inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 8007, 1), inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 0, 27)]
        : [],
    events: (sql) => {
      // Site traffic in other hours does not count, whatever its route, and an
      // OG card request in the hour does not count either: cards are mostly
      // served from storage, and the hook rows in D1 are the record of a call.
      if (sql.includes("index1 = 'agent'")) {
        return [{ client: "curl", name: "inbox message", outcome: "main model", detail: "", ms: 0, timestamp: "2026-12-30 20:10:00", count: "1" }];
      }
      if (sql.includes("index1 = 'request'") && sql.includes("toStartOfHour")) {
        return [{ hr: "2026-12-30 19:00:00", route: "/og/x.png", method: "GET", count: "4" }];
      }
      return [];
    },
  });
  assert.deepEqual(result.look, [
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; nothing on this site in those hours called a model)",
  ]);
  // The erroring hour came from the hourly dimension, which only the inference query selects.
  const inference = calls.find(({ path, body }) => path === "/graphql" && body.query.includes("aiInferenceAdaptiveGroups") && body.query.includes("datetimeHour"));
  assert.ok(inference, "the inference query selects datetimeHour");
  assert.deepEqual(result.inference, [
    { count: 27, modelId: "@cf/black-forest-labs/flux-1-schnell", errorCode: 0, totalNeurons: 0, totalInputTokens: 0, totalOutputTokens: 0 },
    { count: 1, modelId: "@cf/black-forest-labs/flux-1-schnell", errorCode: 8007, totalNeurons: 0, totalInputTokens: 0, totalOutputTokens: 0, hours: ["2026-12-30T19:00:00Z"] },
  ]);
});

test("a model error in an hour when this site called a model is attributed with the site's own rows, and counted against the 7 days before", async () => {
  const { result } = await run({
    account: (query) => {
      if (!query.includes("aiInferenceAdaptiveGroups")) return [];
      // The 7 days before: queried without datetimeHour, and a datetime_lt before the report's window.
      if (!query.includes("datetimeHour")) return [inferenceRow(null, "@cf/deepseek-ai/deepseek-v4.1-flash-1214", 8006, 3)];
      return [
        inferenceRow("2026-12-30T15:00:00Z", "@cf/deepseek-ai/deepseek-v4.1-flash-1214", 8006, 3),
        inferenceRow("2026-12-30T16:00:00Z", "@cf/deepseek-ai/deepseek-v4.1-flash-1214", 8006, 2),
        inferenceRow("2026-12-30T15:00:00Z", "@cf/deepseek-ai/deepseek-v4.1-flash-1214", 0, 13),
      ];
    },
    d1: (sql) => (sql.includes("og_hooks") ? [{ hr: "2026-12-30 15", n: 4 }] : []),
    events: (sql) => {
      if (sql.includes("index1 = 'agent'")) {
        return [
          { client: "curl", name: "inbox message", outcome: "main model", detail: "", ms: 0, timestamp: "2026-12-30 15:02:00", count: "1" },
          { client: "curl", name: "inbox follow-up", outcome: "fallback model", detail: "", ms: 0, timestamp: "2026-12-30 16:05:00", count: "1" },
          { client: "curl", name: "pull request", outcome: "safe", detail: "", ms: 0, timestamp: "2026-12-30 16:30:00", count: "1" },
          { client: "curl", name: "inbox message", outcome: "no answer", detail: "", ms: 0, timestamp: "2026-12-30 17:00:00", count: "1" },
        ];
      }
      if (sql.includes("index1 = 'request'") && sql.includes("toStartOfHour")) {
        return [
          { hr: "2026-12-30 16:00:00", route: "/api/ask", method: "POST", count: "1" },
          { hr: "2026-12-30 16:00:00", route: "/api/reader/annotations", method: "POST", count: "2" },
          { hr: "2026-12-30 18:00:00", route: "/api/ask", method: "POST", count: "9" },
          { hr: "2026-12-30 16:00:00", route: "/api/search", method: "GET", count: "5" },
        ];
      }
      return [];
    },
  });
  assert.deepEqual(result.look, [
    'agent: inbox follow-up by curl ended as "fallback model"',
    'agent: pull request by curl ended as "safe"',
    'agent: inbox message by curl ended as "no answer"',
    "model: 5x error 8006 from @cf/deepseek-ai/deepseek-v4.1-flash-1214 (3 in the 7 days before; this site in those hours: 2 inbox replies (1 fell back), 1 asks, 2 reader notes, 4 og hooks)",
  ]);
});
