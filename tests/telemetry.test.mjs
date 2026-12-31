import test from "node:test";
import assert from "node:assert/strict";
import { captureConsole, clientOf, redact, routeOf, telemetry } from "../functions/_lib/telemetry.js";
import { onRequest as otherMethods, onRequestPost } from "../functions/api/reports.js";
import { handleFabricAdminMcp } from "../functions/_lib/fabric/admin-mcp.js";
import { reportCalls, sendReport } from "../assets/js/page-reports.js";

const COLUMNS = ["kind", "host", "route", "method", "client", "name", "outcome", "detail"];
function dataset() {
  const rows = [];
  const writeDataPoint = ({ indexes, blobs, doubles: [status, ms, count] }) => {
    assert.deepEqual(indexes, [blobs[0]]);
    rows.push({ ...Object.fromEntries(COLUMNS.map((name, i) => [name, blobs[i]])), status, ms, count });
  };
  return { rows, env: { TELEMETRY: { writeDataPoint } } };
}

const ID = "6a923c22-a2c2-48c5-944c-3dddf6a46eae";
const run = (env, path, next, headers = {}) => {
  const request = new Request(`https://aifoc.us${path}`, { headers });
  return telemetry()(request, { env, url: new URL(request.url) }, next);
};

test("routes group by endpoint and never carry an id that opens a private page", () => {
  assert.equal(routeOf(`/_fabric/inbox/${ID}`), "/_fabric/inbox/:id");
  assert.equal(routeOf(`/_fabric/pull-requests/status/${ID}`), "/_fabric/pull-requests/status/:id");
  assert.equal(routeOf("/_fabric/source/live/content/posts/a.md"), "/_fabric/source/live/:path");
  assert.equal(routeOf("/_fabric/source/5d11428"), "/_fabric/source/:version");
  assert.equal(routeOf("/_fabric/pull-requests/12"), "/_fabric/pull-requests/:n");
  assert.equal(routeOf("/how-might-a-modern-lighthouse-work-with-llms/"), "/how-might-a-modern-lighthouse-work-with-llms/");
});

test("redact removes queries, credentials and addresses, and keeps the diagnosis", () => {
  const text = redact(
    `D1_ERROR: no such column: listed, HTTP 502 from https://a.example/cb?code=abc&x=1 token=zzz9 Bearer qqq8 ghp_abcdef1234 me@example.com ${ID}`,
  );
  assert.match(text, /D1_ERROR: no such column: listed, HTTP 502 from https:\/\/a\.example\/cb\?…/);
  for (const secret of ["abc&", "zzz9", "qqq8", "abcdef1234", "example.com", ID]) assert.ok(!text.includes(secret), `${secret} in ${text}`);
});

test("clients are named by the agent inside a browser user agent", () => {
  assert.equal(clientOf("Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot"), "ChatGPT-User");
  assert.equal(clientOf("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36"), "browser");
  assert.equal(clientOf("curl/8.23.0"), "curl");
  assert.equal(clientOf(null), "none");
});

test("the plugin records dynamic requests, Markdown pages and failures, and leaves the rest to Cloudflare", async () => {
  const { rows, env } = dataset();
  const ok = async () => new Response("ok");
  await run(env, "/some-essay/", ok);
  await run(env, "/js/site.js", ok);
  await run(env, "/api/reports", ok);
  assert.equal(rows.length, 0);

  await run(env, "/api/search?q=private", ok, { "User-Agent": "curl/8" });
  await run(env, "/stats/_fabric/inbox", ok);
  await run(env, "/some-essay/", async () => new Response("#", { headers: { "x-markdown-tokens": "1" } }));
  await run(env, "/some-essay/", async () => new Response("", { status: 503 }));
  assert.deepEqual(
    rows.map((r) => [r.route, r.name, r.status]),
    [["/api/search", "", 200], ["/stats/_fabric/inbox", "", 200], ["/some-essay/", "markdown", 200], ["/some-essay/", "", 503]],
  );
  assert.equal(rows[0].client, "curl");
});

// gh#181: the daily report attributes account-wide model errors by what this
// site did in an hour. Most OG card requests are served from storage and never
// reach the model, so the request row carries the card's X-Og-Card value to
// tell them from the renders that might have.
test("an OG card request records how the card was served", async () => {
  const { rows, env } = dataset();
  const card = (value) => async () => new Response("png", { headers: { "X-Og-Card": value } });
  await run(env, "/og/latency.png", card("stored"));
  await run(env, "/og/latency.png", async () => new Response(null, { status: 302, headers: { "X-Og-Card": "fallback: rate limited" } }));
  await run(env, "/og/other.png", async () => new Response("png"));
  assert.deepEqual(
    rows.map((r) => [r.route, r.name, r.status]),
    [["/og/latency.png", "stored", 200], ["/og/latency.png", "fallback: rate limited", 302], ["/og/other.png", "", 200]],
  );
});

test("an exception is recorded with where it was thrown, and still reaches the caller", async () => {
  const { rows, env } = dataset();
  await assert.rejects(run(env, "/api/ask", async () => { throw new TypeError("boom"); }), /boom/);
  const row = rows.find((r) => r.outcome === "exception");
  assert.equal(row.name, "TypeError");
  assert.match(row.detail, /TypeError: boom at .*telemetry\.test\.mjs/);
});

test("telemetry never breaks a request: no binding, or a binding that throws", async () => {
  assert.equal((await run({}, "/api/ask", async () => new Response("ok"))).status, 200);
  const env = { TELEMETRY: { writeDataPoint() { throw new Error("limit"); } } };
  assert.equal((await run(env, "/api/ask", async () => new Response("ok"))).status, 200);
});

// captureConsole patches a console once for the life of the process, and the
// plugin tests above already gave it the real one, so this uses a new import.
test("caught errors and structured events that are logged are recorded too", async () => {
  const { captureConsole: capture } = await import("../functions/_lib/telemetry.js?fresh");
  const { rows, env } = dataset();
  const seen = [];
  const fake = { error: (...a) => seen.push(a), warn: (...a) => seen.push(a), log: (...a) => seen.push(a) };
  capture(env, fake);
  capture(env, fake);
  fake.error("search failed", new Error("AI Search HTTP 500"));
  fake.log(JSON.stringify({ at: "activitypub", event: "inbox-rejected", error: "bad signature" }));
  fake.log("plain text");
  assert.equal(seen.length, 3, "the original console still gets every line, once");
  assert.deepEqual(
    rows.map((r) => [r.kind, r.name, r.outcome, r.detail]),
    [
      ["log", "search failed Error", "error", "search failed Error: AI Search HTTP 500"],
      ["event", "activitypub", "inbox-rejected", '{"error":"bad signature"}'],
    ],
  );
  assert.equal(typeof captureConsole, "function");
});

const post = (env, body, type = "application/reports+json") =>
  onRequestPost({
    env,
    request: new Request("https://aifoc.us/api/reports", {
      method: "POST",
      headers: { "Content-Type": type, "User-Agent": "Mozilla/5.0 Chrome/159" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  });

test("browser reports: Reporting API, report-uri and crash bodies become rows", async () => {
  const { rows, env } = dataset();
  const url = "https://aifoc.us/an-essay/?utm=private";
  const res = await post(env, [
    { type: "csp-violation", url, body: { effectiveDirective: "script-src-elem", blockedURL: "https://cdn.example/x.js?k=1", sourceFile: "https://aifoc.us/an-essay/", lineNumber: 3 } },
    { type: "crash", url, body: { reason: "oom" } },
    { type: "csp-violation", url, body: { effectiveDirective: "script-src", blockedURL: "inline", sourceFile: "chrome-extension://abc/x.js" } },
  ]);
  assert.equal(res.status, 204);
  assert.ok(res.headers.get("Content-Security-Policy"));
  await post(env, { "csp-report": { "document-uri": url, "violated-directive": "img-src https:", "blocked-uri": "http://img.example/a.png" } }, "application/csp-report");
  assert.deepEqual(
    rows.map((r) => [r.route, r.name, r.outcome, r.detail]),
    [
      ["/an-essay/", "csp-violation script-src-elem", "page", "https://cdn.example/x.js at /an-essay/:3"],
      ["/an-essay/", "crash oom", "page", ""],
      ["/an-essay/", "csp-violation script-src", "extension", "inline at chrome-extension::0"],
      ["/an-essay/", "csp-violation img-src", "page", "http://img.example/a.png"],
    ],
  );
});

// gh#172: Cloudflare Pages injects the Web Analytics beacon into every HTML
// page at the edge, /admin/* included, and the admin policy blocks third-party
// scripts on purpose. Each admin view therefore reports one blocked
// static.cloudflareinsights.com/beacon.min.js; that block is the hosting
// platform's intended outcome, not a page problem.
test("browser reports: the edge-injected admin beacon block is recorded as the platform's, not a page problem", async () => {
  const { rows, env } = dataset();
  const beacon = (path, blocked = "https://static.cloudflareinsights.com/beacon.min.js") => ({
    type: "csp-violation",
    url: `https://aifoc.us${path}`,
    body: { effectiveDirective: "script-src-elem", blockedURL: blocked },
  });
  await post(env, [
    beacon("/admin/fabric/"),
    beacon("/admin/fabric/", "https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092"),
    // Outside /admin/* the /* policy allows the beacon host, so a block there
    // is a real policy problem; so is any other blocked script on an admin page.
    beacon("/an-essay/"),
    beacon("/admin/fabric/", "https://cdn.example/injected.js"),
  ]);
  // Browsers without report-to send the legacy report-uri shape, with the
  // policy term script-src instead of script-src-elem.
  await post(env, {
    "csp-report": {
      "document-uri": "https://aifoc.us/admin/accounts/",
      "effective-directive": "script-src",
      "blocked-uri": "https://static.cloudflareinsights.com/beacon.min.js",
    },
  }, "application/csp-report");
  assert.deepEqual(
    rows.map((r) => [r.route, r.name, r.outcome, r.detail]),
    [
      ["/admin/fabric/", "csp-violation script-src-elem", "edge", "https://static.cloudflareinsights.com/beacon.min.js"],
      ["/admin/fabric/", "csp-violation script-src-elem", "edge", "https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092"],
      ["/an-essay/", "csp-violation script-src-elem", "page", "https://static.cloudflareinsights.com/beacon.min.js"],
      ["/admin/fabric/", "csp-violation script-src-elem", "page", "https://cdn.example/injected.js"],
      ["/admin/accounts/", "csp-violation script-src", "edge", "https://static.cloudflareinsights.com/beacon.min.js"],
    ],
  );
});

test("browser reports: other sites, unknown types and bad bodies write nothing", async () => {
  const { rows, env } = dataset();
  await post(env, [
    { type: "crash", url: "https://other.example/", body: { reason: "oom" } },
    { type: "constructor", url: "https://aifoc.us/", body: {} },
    { type: "crash", url: "https://aifoc.us/", body: null },
    { type: "crash", url: "nonsense", body: {} },
    null,
  ]);
  assert.equal((await post(env, "{")).status, 400);
  assert.equal((await post(env, "null")).status, 204);
  assert.equal((await post(env, "x".repeat(70_000))).status, 413);
  assert.equal(otherMethods().status, 405);
  assert.equal(rows.length, 0);
});

test("browser reports: a request and a minute are both limited", async () => {
  const { rows, env } = dataset();
  const report = { type: "crash", url: "https://aifoc.us/", body: { reason: "oom" } };
  await post(env, Array(50).fill(report));
  assert.equal(rows.length, 20);
  let last;
  for (let i = 0; i < 20; i += 1) last = await post(env, Array(20).fill(report));
  assert.equal(last.status, 429);
  assert.ok(rows.length <= 320, `${rows.length} rows`);
});

// gh#171: the site's stylesheets declare no data: font (the built-output pin
// in tests/security-headers.test.mjs guards that), so a font-src report for a
// data: URL is a font the visitor's browser injected - an extension, a reader
// app or a user script - not the site's. Browsers cut data: URLs down to the
// scheme in reports: the Reporting API sends "data:", report-uri sends
// "data" (Chrome and Firefox both). Neither carries an -extension: marker, so
// these 42 reports in 24h landed as page problems.
test("font-src reports for data: fonts are the browser's, not the site's (gh#171)", async () => {
  // The limit test above used up this minute's reports, so this uses a new import.
  const { onRequestPost } = await import("../functions/api/reports.js?fresh");
  const { rows, env } = dataset();
  const post = (body, type = "application/reports+json") =>
    onRequestPost({
      env,
      request: new Request("https://aifoc.us/api/reports", {
        method: "POST",
        headers: { "Content-Type": type, "User-Agent": "Mozilla/5.0 Chrome/159" },
        body: JSON.stringify(body),
      }),
    });
  const url = "https://aifoc.us/the-browser-is-the-sandbox/";
  const res = await post([
    // Chrome's Reporting API shape: the blocked URL is the bare scheme.
    { type: "csp-violation", url, body: { effectiveDirective: "font-src-elem", blockedURL: "data:", sourceFile: url, lineNumber: 65 } },
    // A full data: font URL still names only the scheme in the detail.
    { type: "csp-violation", url, body: { effectiveDirective: "font-src", blockedURL: "data:font/woff2;base64,d09GMgAB" } },
    // Controls: a remote font blocked by font-src is still the page's problem,
    // and a data: URL under another directive is not a font.
    { type: "csp-violation", url, body: { effectiveDirective: "font-src", blockedURL: "https://fonts.example/x.woff2" } },
    { type: "csp-violation", url, body: { effectiveDirective: "img-src", blockedURL: "data:" } },
  ]);
  assert.equal(res.status, 204);
  // The legacy report-uri shape arrives alone: blocked-uri "data", no
  // source-file (reproduced in Chrome; the production sample
  // "data at /prompt-is-the-program/:65" is the same shape with a source-file).
  const old = await post(
    { "csp-report": { "document-uri": url, "effective-directive": "font-src", "blocked-uri": "data", "source-file": url, "line-number": 65 } },
    "application/csp-report",
  );
  assert.equal(old.status, 204);
  assert.deepEqual(
    rows.map((r) => [r.name, r.outcome, r.detail]),
    [
      ["csp-violation font-src-elem", "extension", "data: at /the-browser-is-the-sandbox/:65"],
      ["csp-violation font-src", "extension", "data:"],
      ["csp-violation font-src", "page", "https://fonts.example/x.woff2"],
      ["csp-violation img-src", "page", "data:"],
      ["csp-violation font-src", "extension", "data at /the-browser-is-the-sandbox/:65"],
    ],
  );
});

test("an agent's tool call to the owner endpoint is not recorded before sign-in", async () => {
  const { rows, env } = dataset();
  const request = new Request("https://aifoc.us/_fabric/admin/mcp", { method: "POST", body: "{}" });
  await handleFabricAdminMcp({ request, env });
  assert.equal(rows.length, 0);
});

test("WebMCP calls report the tool, result and time, never the arguments", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "Blob", class { constructor([text]) { this.text = text; } });
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: (url, blob) => sent.push([url, ...JSON.parse(blob.text)]) });
  globalThis.location = { origin: "https://aifoc.us", pathname: "/an-essay/" };
  t.after(() => { delete navigator.sendBeacon; delete globalThis.location; });

  const text = (value) => async () => ({ content: [{ type: "text", text: value }] });
  await reportCalls({ name: "search_articles", execute: text("{}") }).execute({ query: "private words" });
  await reportCalls({ name: "contact_paul", execute: text("User declined to send the email.") }).execute({});
  await assert.rejects(reportCalls({ name: "read_article", execute: async () => { throw new Error("no"); } }).execute({}));
  assert.deepEqual(sent.map(([, r]) => [r.body.tool, r.body.outcome]), [["search_articles", "ok"], ["contact_paul", "declined"], ["read_article", "error"]]);
  assert.ok(!JSON.stringify(sent).includes("private words"));

  sendReport("js-error", { message: "loop" });
  sendReport("js-error", { message: "loop" });
  assert.equal(sent.length, 4, "a repeated error is sent once");
});

test("reports from scripts that a browser add-on injected are not counted as the site's", async () => {
  // Its own query string gives this test its own copy of the per-minute limit.
  const { onRequestPost: post } = await import("../functions/api/reports.js?fresh=addon");
  const outcome = async (payload) => {
    const { rows, env } = dataset();
    const res = await post({ env, request: new Request("https://aifoc.us/api/reports", { method: "POST", body: JSON.stringify(payload) }) });
    assert.equal(res.status, 204);
    assert.equal(rows.length, 1);
    return rows[0].outcome;
  };
  const url = "https://aifoc.us/a/";
  const csp = (body) => [{ type: "csp-violation", url, body: { effectiveDirective: "script-src-elem", blockedURL: "inline", ...body } }];
  const error = (stack) => [{ type: "js-error", url, body: { message: "x", stack } }];

  for (const sourceFile of ["moz-extension", "moz-extension://abc/x.js", "chrome-extension://abc/x.js", "safari-web-extension", "sandbox eval code"]) {
    assert.equal(await outcome(csp({ sourceFile })), "extension", sourceFile);
  }
  assert.equal(await outcome(csp({ blockedURL: "chrome-extension" })), "extension");
  assert.equal(await outcome(csp({ blockedURL: "ms-browser-extension" })), "extension");
  assert.equal(await outcome(error("Error: x\n    at f (chrome-extension://abc/x.js:1:2)")), "extension");
  assert.equal(
    await outcome({ "csp-report": { "document-uri": url, "effective-directive": "script-src-elem", "blocked-uri": "inline", "source-file": "moz-extension" } }),
    "extension",
  );

  // The site's own reports stay page problems, also when a URL or name ends in "-extension".
  for (const body of [
    { sourceFile: url },
    { blockedURL: "https://cdn.example/widget-extension" },
    { blockedURL: "https://cdn.example/widget-extension.js" },
    { sourceFile: "https://aifoc.us/my-extension/" },
    { sourceFile: "moz-extensions" },
    { blockedURL: "chrome-extension.example" },
  ]) assert.equal(await outcome(csp(body)), "page", JSON.stringify(body));
  assert.equal(await outcome(error("Error: x\n    at my-extension")), "page");
});
