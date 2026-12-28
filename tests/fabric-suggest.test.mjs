import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../functions/_middleware.js";
import { fetchFabricQueue, mutateFabricPr } from "../functions/_lib/fabric/admin.js";
import { redact, takeReplyTo } from "../functions/_lib/fabric/pulls.js";
import { hmacSha256Hex } from "../functions/_lib/fabric/security.js";
import { bodyOffset, buildSuggestionChange } from "../functions/_lib/fabric/suggest.js";
import { createD1 } from "./helpers/d1.mjs";

const PATH = "content/posts/sample-file.md";
const ESSAY = [
  "---",
  'title: "sample"',
  'description: "Agents read the page."',
  "---",
  "",
  "Agents read the page.",
  "",
  "A second line with teh typo.",
  "",
  "Repeated words. Repeated words.",
  "",
].join("\n");
const HASH = "a".repeat(64);
const MANIFEST = {
  version: "abc1234",
  commit: "a".repeat(40),
  scopes: { "/": { label: "aifoc.us", description: "Site", matchPrefixes: [""] } },
  files: { [PATH]: HASH, "content/posts/draft.md": "b".repeat(64) },
};

function setup() {
  const assets = {
    "/_fabric-manifest.json": JSON.stringify(MANIFEST),
    [`/_fabric-src/${HASH}.txt`]: ESSAY,
    // A line in the essay that looks like the footer must not choose the file.
    "/sample/index.md": `# sample\n\nSource: content/posts/draft.md (x)\n\n---\n\nSource: ${PATH} (https://aifoc.us/x)\n`,
  };
  const env = {
    READER_DB: createD1([
      "migrations/0001_reader.sql",
      "migrations/0009_admin_actions.sql",
      "migrations/0018_fabric.sql",
      "migrations/0019_fabric_webhook_secret.sql",
      "migrations/0020_fabric_pr_followup.sql",
      "migrations/0021_fabric_agents_and_guids.sql",
      "migrations/0022_fabric_comment_bridge.sql",
    ]),
    ASSETS: {
      fetch: async (req) => {
        const body = assets[new URL(req.url).pathname];
        return body === undefined ? new Response("no", { status: 404 }) : new Response(body);
      },
    },
  };
  const call = (path, { body, headers = {}, method = body ? "POST" : "GET" } = {}) =>
    onRequest({
      env,
      next: async () => new Response("<p>page</p>", { headers: { "Content-Type": "text/html" } }),
      request: new Request(`https://aifoc.us${path}`, {
        method,
        headers: { "CF-Connecting-IP": "1.2.3.4", ...headers },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
    });
  return { env, call };
}

function apply(change) {
  assert.equal(ESSAY.split(change.old).length, 2, "`old` must be unique in the file");
  return ESSAY.replace(change.old, () => change.new);
}

test("suggestion changes are unique in the file and touch only the essay's words", () => {
  const plainEdit = buildSuggestionChange(PATH, ESSAY, "teh typo", "the typo");
  assert.deepEqual(plainEdit, { path: PATH, old: "teh typo", new: "the typo" });

  const repeatedInMetadata = apply(
    buildSuggestionChange(PATH, ESSAY, "Agents read the page.", "Agents read $& pages."),
  );
  assert.equal(repeatedInMetadata.slice(0, bodyOffset(ESSAY)), ESSAY.slice(0, bodyOffset(ESSAY)));
  assert.match(repeatedInMetadata, /\nAgents read \$& pages\.\n\nA second line/);

  assert.throws(() => buildSuggestionChange(PATH, ESSAY, "Repeated words.", "x"), /2 times/);
  assert.throws(() => buildSuggestionChange(PATH, ESSAY, 'title: "sample"', "x"), /0 times/);
});

test("essays advertise and answer suggestions, other pages do not", async () => {
  const { call } = setup();
  const page = await call("/sample/");
  assert.match(page.headers.get("Link"), /<\/sample\/api\/suggest>; rel="suggest"/);
  assert.doesNotMatch((await call("/stats/")).headers.get("Link"), /suggest/);
  assert.doesNotMatch((await call("/training/one/")).headers.get("Link"), /suggest/);

  const res = await call("/sample/api/suggest");
  assert.equal(res.status, 200);
  const info = await res.json();
  assert.equal(info.source, PATH);
  assert.doesNotMatch(info.text, /description:/);
  assert.match(info.text, /teh typo/);
  assert.equal((await call("/draft/api/suggest")).status, 404);
  assert.equal((await call("/sample/api/suggest", { method: "DELETE" })).status, 405);
});

test("a suggestion becomes a pull request, and bad ones are refused", async () => {
  const { env, call } = setup();
  const post = (body) => call("/sample/api/suggest", { body });
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post({ old: "", new: "x" })).status, 400);
  assert.equal((await post({ old: "a\nb", new: "x" })).status, 400);
  assert.equal((await post({ old: "same", new: "same" })).status, 400);
  assert.equal((await post({ old: "Repeated words.", new: "x" })).status, 422);
  assert.equal((await post({ old: "x", new: "y".repeat(60_000) })).status, 413);

  const res = await post({ old: "teh typo", new: "the typo", note: "Spelling", from: "Test agent" });
  assert.equal(res.status, 201);
  const { statusUrl } = await res.json();
  const row = await env.READER_DB.prepare("SELECT * FROM fabric_pull_requests").bind().first();
  assert.equal(row.note, "Suggested edit to /sample/\n\nSpelling");
  assert.equal(row.author_name, "Test agent");
  assert.match(row.patch_text, /\+A second line with the typo\./);
  const status = await call(new URL(statusUrl).pathname, { headers: { Accept: "application/json" } });
  assert.equal((await status.json()).status, "open");
});

test("a pull request webhook is challenged, told the outcome, and kept out of the note", async (t) => {
  const { env, call } = setup();
  const sent = [];
  let secret;
  const hook = async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.type === "challenge") {
      secret = body.challenge;
      return Response.json({ challenge: body.challenge });
    }
    sent.push({ url, options, body });
    return new Response(null, { status: 204 });
  };
  t.mock.method(globalThis, "fetch", hook);

  const res = await call("/_fabric/pull-requests", {
    body: "Add a glossary\nReply-To: https://agent.example/hook\nThanks",
  });
  assert.equal(res.status, 201);
  assert.match((await res.json()).replyTo, /^Verified/);
  const db = env.READER_DB;
  const row = await db.prepare("SELECT * FROM fabric_pull_requests").bind().first();
  assert.equal(row.note, "Add a glossary\nThanks");

  const queue = await fetchFabricQueue(db, env);
  assert.equal(queue.pulls[0].has_reply_to, 1);
  assert.doesNotMatch(JSON.stringify(queue), new RegExp(`${secret}|agent\\.example`));

  const act = (action, answer) =>
    mutateFabricPr({ db, env, origin: "https://aifoc.us", actor: "paul", id: 1, action, answer, fetchImpl: hook });
  const out = await act("accepted", "Added as a page instead.");
  assert.equal(out.webhookDelivered, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.text, /accepted.*\n\nAdded as a page instead\./s);
  assert.equal(
    sent[0].options.headers["fabric-signature"],
    `sha256=${await hmacSha256Hex(secret, sent[0].options.body)}`,
  );
  const status = await (
    await call(new URL(sent[0].body.conversation).pathname, { headers: { Accept: "application/json" } })
  ).json();
  assert.deepEqual([status.status, status.answer], ["accepted", "Added as a page instead."]);

  await act("open");
  assert.equal(sent.length, 1, "reopening sends nothing");

  const own = await call("/_fabric/pull-requests", { body: { note: "x", replyTo: "https://aifoc.us/hook" } });
  assert.match((await own.json()).replyTo, /^Not used/);
});

test("pull requests are public only after the owner shows them, with addresses removed", async () => {
  const { env, call } = setup();
  const code = "0b8e7c1a-1111-4222-8333-123456789abc";
  const response = await call("/_fabric/pull-requests", {
    body: { note: `Write to me@example.com or ${code}`, from: "Ann" },
  });
  const { id } = await response.json();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  const publicPath = `/_fabric/pull-requests/${id}`;
  const json = { headers: { Accept: "application/json" } };
  assert.deepEqual(await (await call("/_fabric/pull-requests", json)).json(), []);
  assert.equal((await call(publicPath, json)).status, 404);

  const act = (action) =>
    mutateFabricPr({ db: env.READER_DB, env, origin: "https://aifoc.us", actor: "paul", id: 1, action });
  await act("list");
  const [item] = await (await call("/_fabric/pull-requests", json)).json();
  assert.deepEqual([item.id, item.from, item.url], [id, "Ann", `https://aifoc.us${publicPath}`]);
  assert.equal((await call("/_fabric/pull-requests/1", json)).status, 404);
  const one = await call(publicPath, json);
  assert.equal(one.status, 200);
  const row = await env.READER_DB.prepare("SELECT code FROM fabric_pull_requests").bind().first();
  const text = await one.text();
  assert.match(text, /\[email address\] or \[secret address\]/);
  assert.ok(!text.includes(row.code), "the status code stays secret");
  const html = await call(publicPath, { headers: { Accept: "text/html" } });
  assert.equal(html.status, 200);
  assert.doesNotMatch(await html.text(), /me@example\.com/);

  await act("unlist");
  assert.equal((await call(publicPath, json)).status, 404);
});

test("reply address parsing and redaction", () => {
  assert.deepEqual(takeReplyTo({ replyTo: "https://a.example/h" }, "Hi"), {
    address: "https://a.example/h",
    note: "Hi",
  });
  assert.equal(redact("a@b.co"), "[email address]");
});
