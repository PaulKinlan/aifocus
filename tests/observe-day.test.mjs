// tools/observe/day.js runs inside the Cloudflare connector, so it is run here
// with a stand-in for the connector's `cloudflare` object.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../tools/observe/day.js", import.meta.url), "utf8");

// `http` answers a zone query, `account` an account query, `events` an
// aifocus_events query, `d1` a D1 query.
async function run({ http = () => [], account = () => [], events = () => [], d1 = () => [], logs = wholeDay } = {}) {
  const calls = [];
  const cloudflare = {
    async request({ method, path, body }) {
      calls.push({ method, path, body });
      if (path === "/graphql") {
        const rows = body.query.includes("zones(") ? http(body.query) : account(body.query);
        return { data: { viewer: { zones: [{ rows: body.query.includes("zones(") ? rows : [] }], accounts: [{ rows: body.query.includes("zones(") ? [] : rows }] } } };
      }
      if (path.endsWith("/analytics_engine/sql")) return { data: events(body) };
      if (path.endsWith("/telemetry/query")) {
        if (!logs) throw new Error("no access");
        return { result: { events: { events: logs } } };
      }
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
  assert.equal(result.problems.length, 7);
  assert.equal(result.inbox, undefined);
  assert.deepEqual(result.look, []);
});

test("only unsafe pull requests and screening errors need a look, not safe verdicts", async () => {
  const agents = ["safe", "unsafe:S1", "error"].map((outcome) => ({
    client: "curl", name: "pull request", outcome, detail: "", count: 1,
  }));
  const { result } = await run({
    events: (sql) => sql.includes("index1 = 'agent'") ? agents : [],
  });
  assert.deepEqual(result.agents, agents);
  assert.deepEqual(result.look, [
    'agent: pull request by curl ended as "unsafe:S1"',
    'agent: pull request by curl ended as "error"',
  ]);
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

// One Workers Logs line, as scheduled() in src/worker-core.js writes it.
const jobRun = (job, status = 200) => ({ $metadata: { service: "aifocus" }, source: { at: "aifocus-scheduled", job, status, body: "{}" } });
const wholeDay = ["bluesky-autopost", "bluesky-check", "activitypub-deliver"].flatMap((job) => Array(96).fill(jobRun(job)));

test("scheduled jobs are counted from the Worker's logs", async () => {
  const missed = wholeDay.filter((r, i) => r.source.job !== "activitypub-deliver" || i % 2);
  assert.deepEqual((await run({ logs: missed })).result.look, ["scheduled job: activitypub-deliver succeeded 48 times, expected 96"]);
  assert.deepEqual((await run({ logs: [] })).result.look.length, 3);
});

test("logs that could not be read say nothing about scheduled jobs", async () => {
  const { result } = await run({ logs: null });
  assert.deepEqual(result.look, []);
  assert.match(result.problems[0], /^worker logs: /);
});

test("more log lines than one query returns is reported, and jobs are then not counted", async () => {
  const { result } = await run({ logs: [...wholeDay.slice(0, 200), ...Array(1800).fill({ $metadata: { service: "aifocus-pds", level: "info", message: "x" } })] });
  assert.match(result.problems[0], /^worker logs: more than 2000 lines/);
  assert.deepEqual(result.look, []);
});

test("Worker errors are grouped, without the caller's address, and www timeouts are left out", async () => {
  const event = {
    $metadata: { service: "aifocus-mailer", level: "error", message: "send failed" },
    $workers: { event: { request: { headers: { "cf-connecting-ip": "192.0.2.1" } } } },
  };
  const { result } = await run({
    logs: [
      ...wholeDay,
      event,
      event,
      jobRun("bluesky-check", 500),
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
    'worker log: 1 aifocus {"at":"aifocus-scheduled","job":"bluesky-check","status":500,"body":"{}"}',
    'worker log: 1 aifocus-pds {"src":"pds","event":"fetch-error","path":"/xrpc/x"}',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /192\.0\.2\.1/);
});

test("an error the site's code logged is listed once, and one only the Worker logged is kept", async () => {
  const log = (service, message) => ({ $metadata: { service, level: "error", message } });
  const long = "og rate limit error: failing closed (requires 0007_search_log.sql)";
  const { result } = await run({
    logs: [...wholeDay, log("aifocus", "ask failed: timeout"), log("aifocus", "Worker exceeded CPU time limit."), log("aifocus", `${long} second`), log("aifocus-pds", "ask failed: timeout")],
    events: (sql) => (sql.includes("IN ('log', 'event')") ? [{ kind: "log", route: "/api/ask", name: "ask failed", outcome: "error", detail: "ask failed: timeout", count: "1" }, { kind: "log", route: "/og", name: "og rate limit error", outcome: "error", detail: `${long} first`, count: "1" }] : []),
  });
  assert.deepEqual(result.look, [
    "error: 1x /api/ask ask failed: timeout (new)",
    "error: 1x /og og rate limit error: failing closed (requires 0007_search_log.sql) first (new)",
    "worker log: 1 aifocus Worker exceeded CPU time limit.",
    "worker log: 1 aifocus og rate limit error: failing closed (requires 0007_search_log.sql) second",
    "worker log: 1 aifocus-pds ask failed: timeout",
  ]);
});

test("speed without any rows is unknown, not 0 ms, and is a problem when pages were loaded", async () => {
  assert.deepEqual((await run()).result.speed, { loads: 0, lcpMs: null, inpMs: null, cls: null });
  const { result } = await run({
    account: (query) => (query.includes("rumPageloadEventsAdaptiveGroups") ? [{ count: 3, dimensions: { requestPath: "/", refererHost: "" }, sum: { visits: 1 } }] : []),
  });
  assert.match(result.problems.join(), /^vitals: no rows/);
});

const inferenceRow = (hour, modelId, errorCode, count) => ({ count, dimensions: { datetimeHour: hour, modelId, errorCode } });
const agentRow = (timestamp, name, outcome) => ({ client: "curl", name, outcome, detail: "", ms: 0, timestamp, count: "1" });
const routeRow = (hr, route, method, count, name = "") => ({ hr, route, method, count: String(count), name });
const hookRow = (hr, outcome, count) => ({ hr, outcome, count: String(count) });

// Rows for the three aifocus_events queries the attribution reads: `agents`
// (index1 = 'agent'), `routes` (index1 = 'request', per hour) and `hooks`
// (index1 = 'event', name "og hook"). A source may throw instead.
const sources = ({ agents = [], routes = [], hooks = [], fail = [] } = {}) => (sql) => {
  if (sql.includes("index1 = 'agent'")) {
    if (fail.includes("events agents")) throw new Error("no such dataset");
    return agents;
  }
  if (sql.includes("index1 = 'event'") && sql.includes("'og hook'")) {
    if (fail.includes("events og hooks")) throw new Error("no such dataset");
    return hooks;
  }
  if (sql.includes("index1 = 'request'") && sql.includes("toStartOfHour")) {
    if (fail.includes("events model routes")) throw new Error("no such dataset");
    return routes;
  }
  return [];
};

// gh#181: Workers AI is counted per account, and the dataset has no column for
// the Worker or site that made the call, so the report attributes an error to
// this site with its own rows for the hours the error was counted in.
test("an account-wide model error in an hour when nothing on this site called a model says so", async () => {
  const { result, calls } = await run({
    account: (query) =>
      query.includes("datetimeHour")
        ? [inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 8007, 1), inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 0, 27)]
        : [],
    // Site traffic in other hours does not count, whatever its route.
    events: sources({
      agents: [agentRow("2026-12-30 20:10:00", "inbox message", "main model")],
      routes: [routeRow("2026-12-30 18:00:00", "/og/x.png", "GET", 4), routeRow("2026-12-30 18:00:00", "/_fabric/inbox", "POST", 1)],
      hooks: [hookRow("2026-12-30 14:00:00", "stored", 1)],
    }),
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
    events: sources({
      agents: [
        agentRow("2026-12-30 15:02:00", "inbox message", "main model"),
        agentRow("2026-12-30 16:05:00", "inbox follow-up", "fallback model"),
        agentRow("2026-12-30 16:30:00", "pull request", "safe"),
        agentRow("2026-12-30 17:00:00", "inbox message", "no answer"),
      ],
      routes: [
        routeRow("2026-12-30 16:00:00", "/api/ask", "POST", 1),
        routeRow("2026-12-30 16:00:00", "/api/reader/annotations", "POST", 2),
        routeRow("2026-12-30 18:00:00", "/api/ask", "POST", 9),
        routeRow("2026-12-30 16:00:00", "/api/search", "GET", 5),
        routeRow("2026-12-30 15:00:00", "/_fabric/inbox", "POST", 1),
        routeRow("2026-12-30 15:00:00", "/og/latency.png", "GET", 10),
      ],
      // Each OG hook generation writes an event row with its outcome (gh#181 review).
      hooks: [hookRow("2026-12-30 15:00:00", "stored", 3), hookRow("2026-12-30 15:00:00", "error", 1)],
    }),
  });
  assert.deepEqual(result.look, [
    'agent: inbox follow-up by curl ended as "fallback model"',
    'agent: inbox message by curl ended as "no answer"',
    "model: 5x error 8006 from @cf/deepseek-ai/deepseek-v4.1-flash-1214 (3 in the 7 days before; this site in those hours: 2 inbox replies (1 fell back), 1 screened pull request, 1 ask, 2 reader notes, 4 og hooks (1 failed))",
  ]);
});

// gh#181 review: a screened pull request calls Llama Guard, so a Llama Guard
// error in an hour with only that activity is this site's, not another site's.
test("a screening model error in an hour with only a screened pull request is this site's, and a failed screening is named", async () => {
  const account = (query) =>
    query.includes("datetimeHour")
      ? [inferenceRow("2026-12-30T15:00:00Z", "@cf/meta/llama-guard-3-8b", 7703, 2), inferenceRow("2026-12-30T16:00:00Z", "@cf/meta/llama-guard-3-8b", 7703, 1)]
      : [];
  assert.deepEqual((await run({
    account,
    events: sources({ agents: [agentRow("2026-12-30 15:20:00", "pull request", "safe")] }),
  })).result.look, [
    "model: 3x error 7703 from @cf/meta/llama-guard-3-8b (new; this site in those hours: 1 screened pull request)",
  ]);
  assert.deepEqual((await run({
    account,
    events: sources({ agents: [agentRow("2026-12-30 15:20:00", "pull request", "safe"), agentRow("2026-12-30 16:20:00", "pull request", "error")] }),
  })).result.look, [
    'agent: pull request by curl ended as "error"',
    "model: 3x error 7703 from @cf/meta/llama-guard-3-8b (new; this site in those hours: 2 screened pull requests (1 failed))",
  ]);
});

// gh#181 review: an OG card reaches the model only when its hook is not stored,
// and an inbox or pull request post without its agent row may or may not have
// called the model. Neither proves the error was another site's, so the line
// is qualified rather than definitive.
test("requests that only sometimes reach a model qualify the attribution instead of settling it", async () => {
  const account = (query) => (query.includes("datetimeHour") ? [inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 8007, 1)] : []);
  assert.deepEqual((await run({
    account,
    events: sources({ routes: [routeRow("2026-12-30 19:00:00", "/og/x.png", "GET", 5), routeRow("2026-12-30 19:00:00", "/_fabric/inbox", "POST", 2), routeRow("2026-12-30 19:00:00", "/_fabric/pull-requests", "POST", 1)] }),
  })).result.look, [
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; no recorded model call on this site in those hours (2 inbox posts without an agent row, 1 pull request post without an agent row, 5 og card requests without a hook record))",
  ]);
  // Cards served from storage (X-Og-Card "stored") never reach the model; rows
  // from before the value was recorded carry no name and stay possible.
  assert.deepEqual((await run({
    account,
    events: sources({ routes: [routeRow("2026-12-30 19:00:00", "/og/x.png", "GET", 5, "stored"), routeRow("2026-12-30 19:00:00", "/og/y.png", "GET", 1, "fallback: rate limited")] }),
  })).result.look, [
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; no recorded model call on this site in those hours (1 og card request without a hook record))",
  ]);
  // A pull request whose row says no note was screened reaches no model either.
  assert.deepEqual((await run({
    account,
    events: sources({ agents: [{ ...agentRow("2026-12-30 19:10:00", "pull request", "safe"), detail: JSON.stringify({ scope: "/", id: 3, screened: false }) }] }),
  })).result.look, [
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; no recorded model call on this site in those hours (1 pull request post without a screening))",
  ]);
  // The same posts with their agent rows, and cards with a hook record, are recorded calls.
  assert.deepEqual((await run({
    account,
    events: sources({
      agents: [agentRow("2026-12-30 19:05:00", "inbox message", "daily limit reached")],
      routes: [routeRow("2026-12-30 19:00:00", "/og/x.png", "GET", 3), routeRow("2026-12-30 19:00:00", "/_fabric/inbox", "POST", 2)],
      hooks: [hookRow("2026-12-30 19:00:00", "stored", 3)],
    }),
  })).result.look, [
    'agent: inbox message by curl ended as "daily limit reached"',
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; this site in those hours: 3 og hooks)",
  ]);
});

// gh#181 review: a failed source is reported as such, not read as "no rows".
test("a failed attribution source makes the line incomplete instead of another site's", async () => {
  const { result } = await run({
    account: (query) => (query.includes("datetimeHour") ? [inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 8007, 1)] : []),
    events: sources({ fail: ["events og hooks"] }),
  });
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /^events og hooks: no such dataset$/);
  assert.deepEqual(result.look, [
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; attribution incomplete, events og hooks failed: no recorded model call on this site in those hours)",
  ]);
  assert.deepEqual((await run({
    account: (query) => (query.includes("datetimeHour") ? [inferenceRow("2026-12-30T19:00:00Z", "@cf/black-forest-labs/flux-1-schnell", 8007, 1)] : []),
    events: sources({ fail: ["events agents"], routes: [routeRow("2026-12-30 19:00:00", "/api/ask", "POST", 1)] }),
  })).result.look, [
    "model: 1x error 8007 from @cf/black-forest-labs/flux-1-schnell (new; this site in those hours: 1 ask; incomplete: events agents failed)",
  ]);
});
