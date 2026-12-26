import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { applyEdits, fitDraft } from "../assets/js/essay-editor.js";
import { matchBlocks, splitBlocks } from "../assets/js/essay-blocks.js";
import { applyChanges } from "../functions/_lib/fabric/source.js";
import { editsToChanges } from "../functions/_lib/fabric/editor.js";
import { bodyOffset } from "../functions/_lib/fabric/suggest.js";
import { onRequestGet, onRequestPost } from "../functions/api/editor.js";
import { SESSION_COOKIE, createSession, upsertIdentity } from "../functions/_lib/auth.js";
import { createD1 } from "./helpers/d1.mjs";

const PATH = "content/posts/sample.md";
const BODY = [
  "",
  "First words, with [a link](https://example.com/a(b)) and `<b>code</b>`.",
  "",
  "- one",
  "",
  "- two",
  "",
  "```js",
  "a();",
  "",
  "b();",
  "```",
  "",
  "Same words.",
  "",
  "Same words.",
  "",
].join("\n");
const SOURCE = `---\ntitle: "Same words."\n---\n${BODY}`;
const MANIFEST = { version: "abc", commit: "c".repeat(40), files: { [PATH]: "a".repeat(64) }, scopes: {} };

const editAt = (text, old, next, from = 0) => ({ start: text.indexOf(old, from), old, new: next });
const applied = async (source, changes) =>
  (await applyChanges(changes, async () => source, MANIFEST)).touched[0].after;

test("rendered blocks map to their Markdown", () => {
  assert.equal(splitBlocks(BODY).length, 6, "a blank line in a code block doesn't split it");
  const texts = ["First words, with a link and <b>code</b>.", "one\ntwo", "Not in the essay", "Same words.", "Same words."];
  const found = matchBlocks(texts, BODY).map((m) => m && BODY.slice(m.start, m.end));
  assert.equal(found[0], splitBlocks(BODY).map((b) => BODY.slice(b.start, b.end))[0]);
  assert.deepEqual(found.slice(1), ["- one\n\n- two", null, "Same words.", "Same words."]);
  const [, , , a, b] = matchBlocks(texts, BODY);
  assert.notEqual(a.start, b.start);
});

test("edits become changes that give exactly the edited essay", async () => {
  const last = BODY.lastIndexOf("Same words.");
  const cases = [
    [editAt(BODY, "First words", "Opening words")],
    [editAt(BODY, "Same words.", "New $& words.\n\nAnd another.", last)],
    [editAt(BODY, "Same words.", "A"), editAt(BODY, "Same words.", "B", last), editAt(BODY, "- one", "- 1")],
    [editAt(BODY, "Same words.", "", last)],
    [{ start: 0, old: BODY, new: BODY.replace("- two", "- two\n\n- three") }],
    [{ start: 0, old: BODY, new: `${BODY}\nThe end.\n` }],
    [{ start: 0, old: BODY, new: `Before.\n${BODY}` }],
  ];
  for (const edits of cases) {
    const after = await applied(SOURCE, editsToChanges(PATH, SOURCE, edits));
    assert.equal(after, SOURCE.slice(0, bodyOffset(SOURCE)) + applyEdits(BODY, edits));
  }
});

test("random edits to every published essay round-trip", async () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (const name of fs.readdirSync("content/posts").filter((f) => f.endsWith(".md") && f !== "_index.md")) {
    const source = fs.readFileSync(`content/posts/${name}`, "utf8");
    const body = source.slice(bodyOffset(source));
    const blocks = splitBlocks(body);
    const edits = blocks
      .filter(() => random(4) === 0)
      .map(({ start, end }) => ({ start, old: body.slice(start, end), new: `${body.slice(start, end)} x${random(9)}` }));
    if (!edits.length) continue;
    const after = await applied(source, editsToChanges(PATH, source, edits));
    assert.equal(after, source.slice(0, bodyOffset(source)) + applyEdits(body, edits), name);
  }
});

test("bad and outdated edits are refused", () => {
  const refuse = (edits, message) => assert.throws(() => editsToChanges(PATH, SOURCE, edits), message);
  refuse([], /1 to/);
  refuse([{ start: -5, old: "x", new: "y" }], /needs/);
  refuse([{ start: 0, old: "other", new: "y" }], /has changed/);
  refuse([editAt(BODY, "- one", "- one")], /Nothing/);
  refuse([editAt(BODY, "First words", "x"), editAt(BODY, "words, with", "y")], /overlap/);
});

test("a draft follows text that moved, and reports text that went away", () => {
  const { kept, lost } = fitDraft(`New intro.\n${BODY}`, [
    editAt(BODY, "First words", "x"),
    { start: 0, old: "Gone", new: "y" },
  ]);
  assert.deepEqual(kept, [{ start: `New intro.\n${BODY}`.indexOf("First words"), old: "First words", new: "x" }]);
  assert.equal(lost.length, 1);
});

test("only the author can open and save, and saving opens one GitHub pull request", async (t) => {
  const db = createD1([
    "migrations/0001_reader.sql",
    "migrations/0003_auth.sql",
    "migrations/0009_admin_actions.sql",
    "migrations/0018_fabric.sql",
    "migrations/0019_fabric_webhook_secret.sql",
    "migrations/0020_fabric_pr_followup.sql",
  ]);
  const files = {
    "/_fabric-manifest.json": JSON.stringify(MANIFEST),
    [`/_fabric-src/${"a".repeat(64)}.txt`]: SOURCE,
    "/sample/index.md": `x\nSource: ${PATH} (https://aifoc.us/x)\n`,
  };
  const env = {
    READER_DB: db,
    SITE_AUTHOR_IDENTITIES: "github:1",
    GITHUB_PR_TOKEN: "token",
    ASSETS: {
      fetch: async (req) => {
        const body = files[new URL(req.url).pathname];
        return body === undefined ? new Response("", { status: 404 }) : new Response(body);
      },
    },
  };
  const session = async (id) => {
    const user = await upsertIdentity(db, { provider: "github", providerId: id, handle: `u${id}`, displayName: `U${id}` });
    const made = await createSession(db, user.id ?? user);
    return typeof made === "string" ? made : made.token;
  };
  const paul = await session("1");
  const other = await session("2");
  const get = (cookie) =>
    onRequestGet({ env, request: new Request("https://aifoc.us/api/editor?page=/sample/", { headers: cookie ? { Cookie: `${SESSION_COOKIE}=${cookie}` } : {} }) });
  const post = (cookie, body, origin = "https://aifoc.us") =>
    onRequestPost({
      env,
      request: new Request("https://aifoc.us/api/editor", {
        method: "POST",
        headers: { Origin: origin, Cookie: `${SESSION_COOKIE}=${cookie}` },
        body: JSON.stringify(body),
      }),
    });

  assert.equal((await get()).status, 403);
  assert.equal((await get(other)).status, 403);
  const opened = await get(paul);
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).text, BODY);

  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    calls.push({ path: new URL(url).pathname, body: options.body ? JSON.parse(options.body) : null });
    return Response.json({ sha: "d".repeat(40), tree: { sha: "e".repeat(40) }, html_url: "https://github.com/x/y/pull/9" });
  });
  const save = { page: "/sample/", edits: [editAt(BODY, "First words", "Opening words")], note: "Clearer" };
  assert.equal((await post(other, save)).status, 403);
  assert.equal((await post(paul, save, "https://evil.example")).status, 403);
  assert.equal((await post(paul, { ...save, page: "/draft/" })).status, 404);
  assert.equal(calls.length, 0);

  const res = await post(paul, save);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).githubPrUrl, "https://github.com/x/y/pull/9");
  const tree = calls.find((c) => c.path.endsWith("/git/trees")).body.tree;
  assert.deepEqual(tree.map((entry) => entry.path), [PATH]);
  assert.equal(tree[0].content, SOURCE.replace("First words", "Opening words"));
  assert.equal(calls.filter((c) => c.path.endsWith("/pulls")).length, 1);
});
