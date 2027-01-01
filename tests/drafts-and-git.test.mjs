import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import {
  RESERVED_ROOTS,
  isValidContentPath,
  onRequest,
} from "../functions/_middleware.js";
import {
  executeInboxTool,
  loadReferencedMarkdown,
} from "../functions/_lib/fabric/grounding.js";
import { isPublishedPage, loadPostText } from "../functions/_lib/reader.js";
import { buildFabricDrafts } from "../tools/fabric-build.mjs";
import { onRequestGet as editorGet, onRequestPost as editorPost } from "../functions/api/editor.js";
import {
  handleDraftsPost,
  onRequestGet as adminDraftsGet,
} from "../functions/api/admin/drafts.js";
import { resetAccessCache } from "../functions/_lib/access.js";
import { SESSION_COOKIE, createSession, upsertIdentity } from "../functions/_lib/auth.js";
import { createD1 } from "./helpers/d1.mjs";
import { AUD, TEAM, makeSigner } from "./helpers/reader-fixtures.mjs";
import {
  handleGitRequest,
  parseBasicPassword,
  verifyPushPassword,
} from "../workers/git/src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DRAFT_PATH = "content/posts/my-idea.md";
const DRAFT_HASH = "d".repeat(64);
const DRAFT_BODY = "\nDraft paragraph with teh typo.\n";
const DRAFT_SOURCE = `---\ntitle: "my idea"\nslug: "my-idea"\ndraft: true\n---\n${DRAFT_BODY}`;
const MANIFEST = {
  version: "abc1234",
  commit: "c".repeat(40),
  scopes: { "/": { label: "aifoc.us", description: "Site", matchPrefixes: [""] } },
  files: { [DRAFT_PATH]: DRAFT_HASH },
  datasets: {},
  tools: [],
};

function makeDraftAssets() {
  const map = {
    "/_fabric-manifest.json": JSON.stringify(MANIFEST),
    "/_fabric-drafts.json": JSON.stringify(["/my-idea/"]),
    [`/_fabric-src/${DRAFT_HASH}.txt`]: DRAFT_SOURCE,
    "/my-idea/index.md": `# my idea\n\n---\n\nSource: ${DRAFT_PATH} (https://aifoc.us/_fabric/source/live/${DRAFT_PATH})\n`,
    "/my-idea/": `<html><body><article><div class="e-content"><p>Draft paragraph with teh typo.</p></div></article></body></html>`,
    "/published-post/index.md": `# published post\n\nLive.\n`,
    "/published-post/": `<html><body><article><div class="e-content"><p>Live.</p></div></article></body></html>`,
    "/index.json": JSON.stringify({ articles: [{ url: "https://aifoc.us/published-post/" }] }),
    "/labs/index.json": JSON.stringify({ labs: [] }),
  };
  return {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (Object.hasOwn(map, p)) {
        return new Response(map[p], {
          status: 200,
          headers: {
            "Content-Type": p.endsWith(".json")
              ? "application/json"
              : p.endsWith(".md")
                ? "text/markdown"
                : "text/html",
          },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  };
}

test("buildFabricDrafts scans CRLF/LF draft: true posts and matches built index.md", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aifocus-drafts-"));
  try {
    const postsDir = path.join(tmp, "content", "posts");
    const pubDir = path.join(tmp, "public");
    fs.mkdirSync(postsDir, { recursive: true });
    fs.mkdirSync(path.join(pubDir, "my-custom-slug"), { recursive: true });
    fs.mkdirSync(path.join(pubDir, "live-post"), { recursive: true });

    fs.writeFileSync(
      path.join(postsDir, "crlf-draft.md"),
      "---\r\ntitle: \"CRLF Draft\"\r\nslug: \"my-custom-slug\"\r\ndraft: true\r\n---\r\nBody\r\n",
    );
    fs.writeFileSync(
      path.join(postsDir, "unbuilt-draft.md"),
      "---\ntitle: \"Unbuilt\"\ndraft: true\n---\nBody\n",
    );
    fs.writeFileSync(
      path.join(postsDir, "live-post.md"),
      "---\ntitle: \"Live\"\ndraft: false\n---\nBody\n",
    );
    fs.writeFileSync(
      path.join(pubDir, "my-custom-slug", "index.md"),
      "# CRLF Draft\n\n---\n\nSource: content/posts/crlf-draft.md (https://aifoc.us/_fabric/source/live/content/posts/crlf-draft.md)\n",
    );
    fs.writeFileSync(
      path.join(pubDir, "live-post", "index.md"),
      "# Live\n\n---\n\nSource: content/posts/live-post.md (https://aifoc.us/_fabric/source/live/content/posts/live-post.md)\n",
    );

    const drafts = buildFabricDrafts(tmp, pubDir);
    assert.deepEqual(drafts, ["/my-custom-slug/"]);
    const disk = JSON.parse(fs.readFileSync(path.join(pubDir, "_fabric-drafts.json"), "utf8"));
    assert.deepEqual(disk, ["/my-custom-slug/"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("drafts are built unlisted with noindex, no-store, and blocked from public inbox grounding", async () => {
  assert.equal(RESERVED_ROOTS.has("drafts"), false);
  assert.equal(isValidContentPath("/my-idea/"), true);

  const assets = makeDraftAssets();
  const env = { ASSETS: assets };

  // Accept: text/markdown serves draft Markdown with noindex + no-store
  const mdRes = await onRequest({
    env,
    next: async () => new Response("<html>draft</html>"),
    request: new Request("https://aifoc.us/my-idea/", {
      headers: { Accept: "text/markdown" },
    }),
  });
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(mdRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(mdRes.headers.get("Cache-Control"), "no-store");

  // Direct /my-idea/index.md also gets noindex + no-store
  const directMdRes = await onRequest({
    env,
    next: async () =>
      new Response("# my idea", { status: 200, headers: { "Content-Type": "text/markdown" } }),
    request: new Request("https://aifoc.us/my-idea/index.md"),
  });
  assert.equal(directMdRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(directMdRes.headers.get("Cache-Control"), "no-store");

  // HTML draft page gets noindex + no-store + Link: rel="suggest"
  const htmlRes = await onRequest({
    env,
    next: async () => new Response("<html>draft</html>", { headers: { "Content-Type": "text/html" } }),
    request: new Request("https://aifoc.us/my-idea/"),
  });
  assert.equal(htmlRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(htmlRes.headers.get("Cache-Control"), "no-store");
  assert.match(htmlRes.headers.get("Link") || "", /<\/my-idea\/api\/suggest>; rel="suggest"/);

  // Published HTML page does NOT get X-Robots-Tag or Cache-Control: no-store
  const pubHtmlRes = await onRequest({
    env,
    next: async () =>
      new Response("<html>live</html>", { headers: { "Content-Type": "text/html" } }),
    request: new Request("https://aifoc.us/published-post/"),
  });
  assert.equal(pubHtmlRes.headers.get("X-Robots-Tag"), null);
  assert.equal(pubHtmlRes.headers.get("Cache-Control"), null);

  // Reader helpers accept built drafts and reject missing paths
  assert.equal(await isPublishedPage(env, "https://aifoc.us", "/my-idea/"), true);
  assert.equal(await isPublishedPage(env, "https://aifoc.us", "/missing/"), false);
  assert.match((await loadPostText(env, "https://aifoc.us", "/my-idea/")) || "", /Draft paragraph/);
  assert.equal(await loadPostText(env, "https://aifoc.us", "/missing/"), null);

  // Public Fabric inbox bot refuses to read unlisted drafts
  const toolOut = await executeInboxTool(
    "read_page",
    { path: "/my-idea/" },
    { env, origin: "https://aifoc.us", manifest: MANIFEST },
  );
  assert.match(toolOut.error || "", /Invalid or disallowed site path/);
  const refs = await loadReferencedMarkdown(env, "https://aifoc.us", ["/my-idea/", "/published-post/"]);
  assert.deepEqual(
    refs.map((r) => r.path),
    ["/published-post/"],
  );
});

test("hugo -D build publishes /fabric/ unlisted while omitting it from public listings", () => {
  const pubDir = path.join(ROOT, "public");
  if (!fs.existsSync(path.join(pubDir, "_fabric-drafts.json"))) {
    // Allow running this single test before a build exists.
    return;
  }
  const drafts = JSON.parse(fs.readFileSync(path.join(pubDir, "_fabric-drafts.json"), "utf8"));
  assert.ok(drafts.includes("/fabric/"), "_fabric-drafts.json includes /fabric/");

  const fabricHtml = fs.readFileSync(path.join(pubDir, "fabric", "index.html"), "utf8");
  assert.match(fabricHtml, /name=robots content="noindex, nofollow"|name="robots" content="noindex, nofollow"/);
  assert.match(fabricHtml, /Unlisted draft/);
  assert.match(fabricHtml, /not yet public/);
  assert.match(fabricHtml, /not intended for sharing/);
  const bannerIdx = fabricHtml.indexOf("draft-banner");
  const contentIdx = fabricHtml.indexOf("e-content");
  assert.ok(bannerIdx !== -1 && contentIdx !== -1 && bannerIdx < contentIdx, "draft banner renders above article body");
  assert.match(fabricHtml, /id=reader|id="reader"/);
  assert.doesNotMatch(fabricHtml, /site\.standard\.document/);
  assert.doesNotMatch(fabricHtml, /subscribe-strip/);

  const fabricMd = fs.readFileSync(path.join(pubDir, "fabric", "index.md"), "utf8");
  assert.match(fabricMd, /Unlisted draft/);
  assert.match(fabricMd, /not yet public/);
  assert.match(fabricMd, /not intended for sharing/);
  assert.match(fabricMd, /^Source: content\/posts\/fabric\.md \(/m);

  for (const rel of [
    "sitemap.xml",
    "index.json",
    "index.xml",
    "latest-post.txt",
    "posts/index.html",
    "authors/paulkinlan/index.html",
  ]) {
    const file = path.join(pubDir, rel);
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, "utf8");
    assert.ok(!content.includes("/fabric/"), `${rel} must not list draft /fabric/`);
  }
});

test("drafts support /<slug>/api/suggest and author in-page /api/editor", async (t) => {
  const db = createD1([
    "migrations/0001_reader.sql",
    "migrations/0003_auth.sql",
    "migrations/0009_admin_actions.sql",
    "migrations/0018_fabric.sql",
    "migrations/0019_fabric_webhook_secret.sql",
    "migrations/0020_fabric_pr_followup.sql",
    "migrations/0021_fabric_agents_and_guids.sql",
    "migrations/0022_fabric_comment_bridge.sql",
  ]);
  const env = {
    READER_DB: db,
    SITE_AUTHOR_IDENTITIES: "github:1",
    GITHUB_PR_TOKEN: "token",
    ASSETS: makeDraftAssets(),
  };

  // Suggest GET + POST
  const suggestGet = await onRequest({
    env,
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/my-idea/api/suggest"),
  });
  assert.equal(suggestGet.status, 200);
  const info = await suggestGet.json();
  assert.equal(info.source, DRAFT_PATH);

  const suggestPost = await onRequest({
    env,
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/my-idea/api/suggest", {
      method: "POST",
      headers: { "CF-Connecting-IP": "1.2.3.4", "Content-Type": "application/json" },
      body: JSON.stringify({ old: "teh typo", new: "the typo", note: "typo" }),
    }),
  });
  assert.equal(suggestPost.status, 201);

  // Author editor GET + POST
  const user = await upsertIdentity(db, {
    provider: "github",
    providerId: "1",
    handle: "paul",
    displayName: "Paul",
  });
  const session = await createSession(db, user.id ?? user);
  const cookie = typeof session === "string" ? session : session.token;

  const getRes = await editorGet({
    env,
    request: new Request("https://aifoc.us/api/editor?page=/my-idea/", {
      headers: { Cookie: `${SESSION_COOKIE}=${cookie}` },
    }),
  });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).source, DRAFT_PATH);

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      sha: "e".repeat(40),
      tree: { sha: "f".repeat(40) },
      html_url: "https://github.com/PaulKinlan/aifocus/pull/999",
    }),
  );
  const postRes = await editorPost({
    env,
    request: new Request("https://aifoc.us/api/editor", {
      method: "POST",
      headers: {
        Origin: "https://aifoc.us",
        Cookie: `${SESSION_COOKIE}=${cookie}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        page: "/my-idea/",
        edits: [{ start: DRAFT_BODY.indexOf("teh typo"), old: "teh typo", new: "the typo" }],
        note: "Fix draft typo",
      }),
    }),
  });
  assert.equal(postRes.status, 201);
  assert.equal((await postRes.json()).githubPrUrl, "https://github.com/PaulKinlan/aifocus/pull/999");
});

test("workers/git serves public clones, protects pushes, auto-creates repo, and revokes tokens", async () => {
  assert.equal(parseBasicPassword(`Basic ${btoa("admin:secret-pass")}`), "secret-pass");
  assert.equal(parseBasicPassword("Bearer nope"), null);
  assert.equal(await verifyPushPassword("secret-pass", "secret-pass"), true);
  assert.equal(await verifyPushPassword("wrong", "secret-pass"), false);

  // Missing ARTIFACTS binding fails closed
  const noBind = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
    {},
  );
  assert.equal(noBind.status, 503);

  const events = [];
  let exists = false;
  const fakeRepo = {
    async info() {
      return { remote: "https://artifacts.example/aifocus" };
    },
    async createToken(scope, ttl) {
      events.push(["token", scope, ttl]);
      return { id: `tok-${scope}`, plaintext: `plain-${scope}?expires=123` };
    },
    async revokeToken(id) {
      events.push(["revoke", id]);
    },
  };
  const env = {
    REPO_NAME: "aifocus",
    GIT_PUSH_PASSWORD: "correct-horse-battery-staple",
    ARTIFACTS: {
      async get(name) {
        if (!exists) {
          const err = new Error("missing");
          err.code = "NOT_FOUND";
          throw err;
        }
        assert.equal(name, "aifocus");
        return fakeRepo;
      },
      async create(name, opts) {
        events.push(["create", name, opts.setDefaultBranch]);
        exists = true;
      },
    },
  };

  const fetched = [];
  const fetchImpl = async (url, init) => {
    fetched.push({ url, method: init.method, auth: init.headers.get("Authorization") });
    return new Response("git-ok", {
      status: 200,
      headers: { "Content-Type": "application/x-git-upload-pack-advertisement" },
    });
  };

  // Public clone info/refs creates repo, uses read token, revokes token
  const readRefs = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
    env,
    { fetchImpl },
  );
  assert.equal(readRefs.status, 200);
  assert.equal(readRefs.headers.get("Cache-Control"), "no-store");
  assert.equal(await readRefs.text(), "git-ok");
  assert.deepEqual(events[0], ["create", "aifocus", "main"]);
  assert.deepEqual(events[1], ["token", "read", 300]);
  assert.deepEqual(events[2], ["revoke", "tok-read"]);
  assert.equal(fetched[0].auth, `Basic ${btoa("x:plain-read")}`);

  // Public git-upload-pack streams body and revokes read token after stream ends
  const waitUntilPromises = [];
  const ctx = { waitUntil: (p) => waitUntilPromises.push(p) };
  const uploadPack = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-upload-pack", {
      method: "POST",
      body: "pack",
    }),
    env,
    { fetchImpl, ctx },
  );
  assert.equal(uploadPack.status, 200);
  assert.equal(await uploadPack.text(), "git-ok");
  await Promise.all(waitUntilPromises);
  assert.equal(events.filter(([kind, id]) => kind === "revoke" && id === "tok-read").length, 2);

  // Disallowed git paths
  assert.equal(
    (await handleGitRequest(new Request("https://aifoc.us/_fabric/git/HEAD"), env, { fetchImpl })).status,
    404,
  );
  assert.equal(
    (await handleGitRequest(new Request("https://aifoc.us/_fabric/git/info/refs?service=evil"), env, { fetchImpl })).status,
    404,
  );

  // Push requires configured password and matching Basic auth
  const noSecret = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-receive-pack", { method: "POST" }),
    { ...env, GIT_PUSH_PASSWORD: "" },
    { fetchImpl },
  );
  assert.equal(noSecret.status, 503);

  const unauthPush = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-receive-pack", { method: "POST" }),
    env,
    { fetchImpl },
  );
  assert.equal(unauthPush.status, 401);
  assert.match(unauthPush.headers.get("WWW-Authenticate") || "", /^Basic /);

  const badPush = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/info/refs?service=git-receive-pack", {
      headers: { Authorization: `Basic ${btoa("admin:wrong")}` },
    }),
    env,
    { fetchImpl },
  );
  assert.equal(badPush.status, 401);

  const okPush = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-receive-pack", {
      method: "POST",
      headers: { Authorization: `Basic ${btoa("admin:correct-horse-battery-staple")}` },
      body: "pushdata",
    }),
    env,
    { fetchImpl },
  );
  assert.equal(okPush.status, 200);
  assert.equal(fetched.at(-1).auth, `Basic ${btoa("x:plain-write")}`);
});

test("workers/git disposes the Artifacts repo stub on every exit path, after streamed bodies drain (gh#198)", async () => {
  const makeRepo = () => {
    const events = [];
    const repo = {
      async info() {
        return { remote: "https://artifacts.example/aifocus" };
      },
      async createToken(scope, ttl) {
        events.push(["token", scope, ttl]);
        return { id: `tok-${scope}`, plaintext: `plain-${scope}?expires=1` };
      },
      async revokeToken(id) {
        events.push(["revoke", id]);
      },
      dispose() {
        events.push(["dispose"]);
      },
    };
    return { repo, events };
  };
  const envFor = (repo) => ({
    REPO_NAME: "aifocus",
    GIT_PUSH_PASSWORD: "push-pass",
    ARTIFACTS: {
      async get(name) {
        assert.equal(name, "aifocus");
        return repo;
      },
    },
  });
  const fetchImpl = async () =>
    new Response("git-ok", {
      status: 200,
      headers: { "Content-Type": "application/x-git-upload-pack-result" },
    });

  // Non-streaming read: token revoked, then the stub disposed before the
  // handler resolves.
  const refs = makeRepo();
  const refsRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
    envFor(refs.repo),
    { fetchImpl },
  );
  assert.equal(refsRes.status, 200);
  assert.equal(await refsRes.text(), "git-ok");
  assert.deepEqual(refs.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(refs.events.at(-1), ["dispose"]);

  // Non-streaming write: same lifecycle after an authenticated push.
  const push = makeRepo();
  const pushRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-receive-pack", {
      method: "POST",
      headers: { Authorization: `Basic ${btoa("admin:push-pass")}` },
      body: "pushdata",
    }),
    envFor(push.repo),
    { fetchImpl },
  );
  assert.equal(pushRes.status, 200);
  assert.equal(await pushRes.text(), "git-ok");
  assert.deepEqual(push.events.at(-2), ["revoke", "tok-write"]);
  assert.deepEqual(push.events.at(-1), ["dispose"]);

  // Streaming clone: nothing is revoked or disposed when the handler returns
  // — the packfile is still in flight — and revoke+dispose run only once the
  // response body has been drained.
  const stream = makeRepo();
  const waitUntilPromises = [];
  const ctx = { waitUntil: (p) => waitUntilPromises.push(p) };
  const uploadRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-upload-pack", {
      method: "POST",
      body: "pack",
    }),
    envFor(stream.repo),
    { fetchImpl, ctx },
  );
  assert.equal(uploadRes.status, 200);
  assert.deepEqual(
    stream.events.filter(([kind]) => kind === "dispose" || kind === "revoke"),
    [],
  );
  assert.equal(await uploadRes.text(), "git-ok");
  await Promise.all(waitUntilPromises);
  assert.deepEqual(stream.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(stream.events.at(-1), ["dispose"]);

  // A handler error before any token exists still disposes the stub.
  const brokenInfo = makeRepo();
  brokenInfo.repo.info = async () => {
    throw new Error("info failed");
  };
  await assert.rejects(
    handleGitRequest(
      new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
      envFor(brokenInfo.repo),
      { fetchImpl },
    ),
    /info failed/,
  );
  assert.deepEqual(brokenInfo.events, [["dispose"]]);

  // An upstream fetch failure after the token exists revokes and disposes.
  const brokenFetch = makeRepo();
  await assert.rejects(
    handleGitRequest(
      new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
      envFor(brokenFetch.repo),
      {
        fetchImpl: async () => {
          throw new Error("upstream down");
        },
      },
    ),
    /upstream down/,
  );
  assert.deepEqual(brokenFetch.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(brokenFetch.events.at(-1), ["dispose"]);

  // A stream that errors mid-pack still revokes and disposes through the
  // deferred cleanup instead of leaving the stub alive.
  const midStreamError = makeRepo();
  const waitUntil2 = [];
  const failingRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-upload-pack", {
      method: "POST",
      body: "pack",
    }),
    envFor(midStreamError.repo),
    {
      ctx: { waitUntil: (p) => waitUntil2.push(p) },
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("pack truncated"));
            },
          }),
          { status: 200, headers: { "Content-Type": "application/x-git-upload-pack-result" } },
        ),
    },
  );
  assert.equal(failingRes.status, 200);
  await Promise.allSettled(waitUntil2);
  assert.deepEqual(midStreamError.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(midStreamError.events.at(-1), ["dispose"]);
});

test("workers/git still disposes the stub when token revocation throws synchronously (PR #200 review)", async () => {
  const makeRepo = () => {
    const events = [];
    const repo = {
      async info() {
        return { remote: "https://artifacts.example/aifocus" };
      },
      async createToken(scope, ttl) {
        events.push(["token", scope, ttl]);
        return { id: `tok-${scope}`, plaintext: `plain-${scope}?expires=1` };
      },
      // Deliberately non-async: throws synchronously instead of rejecting.
      revokeToken(id) {
        events.push(["revoke", id]);
        throw new Error("sync revoke boom");
      },
      dispose() {
        events.push(["dispose"]);
      },
    };
    return { repo, events };
  };
  const envFor = (repo) => ({
    REPO_NAME: "aifocus",
    GIT_PUSH_PASSWORD: "push-pass",
    ARTIFACTS: {
      async get() {
        return repo;
      },
    },
  });

  // A successful request whose revoke throws synchronously must still return
  // the proxied response and dispose the stub — not surface a revoke error.
  const happy = makeRepo();
  const happyRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
    envFor(happy.repo),
    {
      fetchImpl: async () =>
        new Response("git-ok", {
          status: 200,
          headers: { "Content-Type": "application/x-git-upload-pack-result" },
        }),
    },
  );
  assert.equal(happyRes.status, 200);
  assert.equal(await happyRes.text(), "git-ok");
  assert.deepEqual(happy.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(happy.events.at(-1), ["dispose"]);

  // A handler error must keep its original reason (not the revoke error) and
  // still dispose the stub.
  const broken = makeRepo();
  await assert.rejects(
    handleGitRequest(
      new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
      envFor(broken.repo),
      {
        fetchImpl: async () => {
          throw new Error("upstream down");
        },
      },
    ),
    /upstream down/,
  );
  assert.deepEqual(broken.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(broken.events.at(-1), ["dispose"]);

  // The deferred streaming cleanup disposes even when revoke throws.
  const stream = makeRepo();
  const waitUntil = [];
  const streamRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-upload-pack", {
      method: "POST",
      body: "pack",
    }),
    envFor(stream.repo),
    {
      ctx: { waitUntil: (p) => waitUntil.push(p) },
      fetchImpl: async () =>
        new Response("git-ok", {
          status: 200,
          headers: { "Content-Type": "application/x-git-upload-pack-result" },
        }),
    },
  );
  assert.equal(streamRes.status, 200);
  assert.equal(await streamRes.text(), "git-ok");
  await Promise.allSettled(waitUntil);
  assert.deepEqual(stream.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(stream.events.at(-1), ["dispose"]);
});

test("workers/git releases the stub through Symbol.dispose, the native stub disposer (gh#198 round 2)", async () => {
  // Real Workers RPC stubs only implement Symbol.dispose() — a named
  // dispose() would be forwarded to the receiver as an ordinary RPC call.
  // This mock models that shape: NO named dispose.
  const makeRepo = () => {
    const events = [];
    const repo = {
      async info() {
        return { remote: "https://artifacts.example/aifocus" };
      },
      async createToken(scope, ttl) {
        events.push(["token", scope, ttl]);
        return { id: `tok-${scope}`, plaintext: `plain-${scope}?expires=1` };
      },
      async revokeToken(id) {
        events.push(["revoke", id]);
      },
      [Symbol.dispose]() {
        events.push(["symbol-dispose"]);
      },
    };
    return { repo, events };
  };
  const envFor = (repo) => ({
    REPO_NAME: "aifocus",
    GIT_PUSH_PASSWORD: "push-pass",
    ARTIFACTS: {
      async get() {
        return repo;
      },
    },
  });
  const okFetch = async () =>
    new Response("git-ok", {
      status: 200,
      headers: { "Content-Type": "application/x-git-upload-pack-result" },
    });

  // Buffered read.
  const refs = makeRepo();
  const refsRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
    envFor(refs.repo),
    { fetchImpl: okFetch },
  );
  assert.equal(refsRes.status, 200);
  assert.equal(await refsRes.text(), "git-ok");
  assert.deepEqual(refs.events.at(-1), ["symbol-dispose"]);

  // Buffered write.
  const push = makeRepo();
  const pushRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-receive-pack", {
      method: "POST",
      headers: { Authorization: `Basic ${btoa("admin:push-pass")}` },
      body: "pushdata",
    }),
    envFor(push.repo),
    { fetchImpl: okFetch },
  );
  assert.equal(pushRes.status, 200);
  assert.equal(await pushRes.text(), "git-ok");
  assert.deepEqual(push.events.at(-1), ["symbol-dispose"]);

  // Streaming clone: released only after the body drains.
  const stream = makeRepo();
  const waitUntil = [];
  const streamRes = await handleGitRequest(
    new Request("https://aifoc.us/_fabric/git/git-upload-pack", {
      method: "POST",
      body: "pack",
    }),
    envFor(stream.repo),
    { fetchImpl: okFetch, ctx: { waitUntil: (p) => waitUntil.push(p) } },
  );
  assert.equal(streamRes.status, 200);
  assert.deepEqual(
    stream.events.filter(([kind]) => kind === "symbol-dispose" || kind === "revoke"),
    [],
  );
  assert.equal(await streamRes.text(), "git-ok");
  await Promise.all(waitUntil);
  assert.deepEqual(stream.events.at(-2), ["revoke", "tok-read"]);
  assert.deepEqual(stream.events.at(-1), ["symbol-dispose"]);

  // info() error.
  const brokenInfo = makeRepo();
  brokenInfo.repo.info = async () => {
    throw new Error("info failed");
  };
  await assert.rejects(
    handleGitRequest(
      new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
      envFor(brokenInfo.repo),
      { fetchImpl: okFetch },
    ),
    /info failed/,
  );
  assert.deepEqual(brokenInfo.events, [["symbol-dispose"]]);

  // Upstream fetch error.
  const brokenFetch = makeRepo();
  await assert.rejects(
    handleGitRequest(
      new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
      envFor(brokenFetch.repo),
      {
        fetchImpl: async () => {
          throw new Error("upstream down");
        },
      },
    ),
    /upstream down/,
  );
  assert.deepEqual(brokenFetch.events.at(-1), ["symbol-dispose"]);
});

test("/_fabric advertises git when FABRIC_GIT is bound and proxies /_fabric/git/*", async () => {
  const assets = makeDraftAssets();
  const unboundDiscovery = await onRequest({
    env: { ASSETS: assets },
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/_fabric", {
      headers: { Accept: "application/json" },
    }),
  });
  assert.equal("git" in (await unboundDiscovery.json()), false);

  const boundEnv = {
    ASSETS: assets,
    FABRIC_GIT: {
      async fetch(req) {
        return new Response(`proxied:${new URL(req.url).pathname}`, {
          status: 200,
          headers: { "Content-Type": "application/x-git-upload-pack-advertisement" },
        });
      },
    },
  };
  const boundDiscovery = await onRequest({
    env: boundEnv,
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/_fabric", {
      headers: { Accept: "application/json" },
    }),
  });
  assert.equal((await boundDiscovery.json()).git, "/_fabric/git");

  const proxyRes = await onRequest({
    env: boundEnv,
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/_fabric/git/info/refs?service=git-upload-pack"),
  });
  assert.equal(proxyRes.status, 200);
  assert.equal(proxyRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(proxyRes.headers.get("Cache-Control"), "no-store");
  assert.equal(await proxyRes.text(), "proxied:/_fabric/git/info/refs");

  // Disallowed method/path rejected before hitting binding
  const badProxy = await onRequest({
    env: boundEnv,
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/_fabric/git/config"),
  });
  assert.equal(badProxy.status, 404);
});

test("/api/admin/drafts enforces Access + same-origin, lists draft: true posts, and opens PRs for create/publish in place", async () => {
  resetAccessCache();
  const { sign, fetchImpl: jwksFetch } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = jwksFetch;
  try {
    const pubPostPath = "content/posts/published.md";
    const pubPostHash = "f".repeat(64);
    const pubPostSrc = "---\ntitle: \"published\"\ndate: 2026-12-02\ndraft: false\n---\n\nLive.\n";

    const manifest = {
      version: "abc1234",
      commit: "c".repeat(40),
      scopes: {},
      files: {
        [DRAFT_PATH]: DRAFT_HASH,
        [pubPostPath]: pubPostHash,
      },
    };
    const assetsMap = {
      "/_fabric-manifest.json": JSON.stringify(manifest),
      "/_fabric-drafts.json": JSON.stringify(["/my-idea/"]),
      [`/_fabric-src/${DRAFT_HASH}.txt`]: DRAFT_SOURCE,
      [`/_fabric-src/${pubPostHash}.txt`]: pubPostSrc,
      "/my-idea/index.md": "# my idea",
    };
    const db = createD1([
      "migrations/0001_reader.sql",
      "migrations/0009_admin_actions.sql",
      "migrations/0018_fabric.sql",
      "migrations/0019_fabric_webhook_secret.sql",
      "migrations/0020_fabric_pr_followup.sql",
    ]);
    const env = {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      READER_DB: db,
      GITHUB_PR_TOKEN: "gh-tok",
      ASSETS: {
        async fetch(req) {
          const p = new URL(req.url).pathname;
          return Object.hasOwn(assetsMap, p)
            ? new Response(assetsMap[p], { status: 200 })
            : new Response("no", { status: 404 });
        },
      },
    };
    const token = await sign({
      aud: AUD,
      iss: `https://${TEAM}`,
      exp: Math.floor(Date.now() / 1000) + 600,
      email: "paul@aifoc.us",
    });
    const auth = { "Cf-Access-Jwt-Assertion": token };

    // Unauthenticated denied
    assert.equal(
      (await adminDraftsGet({ request: new Request("https://aifoc.us/api/admin/drafts"), env })).status,
      403,
    );
    assert.equal(
      (
        await handleDraftsPost({
          request: new Request("https://aifoc.us/api/admin/drafts", {
            method: "POST",
            headers: { ...auth, Origin: "https://evil.example", "Content-Type": "application/json" },
            body: JSON.stringify({ action: "create", title: "Nope" }),
          }),
          env,
        })
      ).status,
      403,
    );

    // GET lists draft: true posts (and excludes draft: false)
    const listRes = await adminDraftsGet({
      request: new Request("https://aifoc.us/api/admin/drafts", { headers: auth }),
      env,
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.drafts.length, 1);
    assert.equal(listData.drafts[0].path, DRAFT_PATH);
    assert.equal(listData.drafts[0].pathUrl, "/my-idea/");
    assert.equal(listData.drafts[0].built, true);

    const ghCalls = [];
    const mockGh = async (url, init = {}) => {
      ghCalls.push({
        path: new URL(url).pathname,
        body: init.body ? JSON.parse(init.body) : null,
      });
      return Response.json({
        sha: "a".repeat(40),
        tree: { sha: "b".repeat(40) },
        html_url: "https://github.com/PaulKinlan/aifocus/pull/1001",
      });
    };

    // Create new draft: true post inside content/posts/
    const createRes = await handleDraftsPost({
      request: new Request("https://aifoc.us/api/admin/drafts", {
        method: "POST",
        headers: { ...auth, Origin: "https://aifoc.us", "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          title: "Fresh Draft",
          description: "Quick summary",
          body: "Opening sentence.",
        }),
      }),
      env,
      fetchImpl: mockGh,
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.targetPath, "content/posts/fresh-draft.md");
    assert.equal(created.shareUrl, "https://aifoc.us/fresh-draft/");
    assert.equal(created.githubPrUrl, "https://github.com/PaulKinlan/aifocus/pull/1001");
    const createTree = ghCalls.find((c) => c.path.endsWith("/git/trees")).body.tree;
    assert.equal(createTree[0].path, "content/posts/fresh-draft.md");
    assert.match(createTree[0].content, /draft: true/);
    assert.doesNotMatch(createTree[0].content, /unlisted:/);

    // Publish content/posts/my-idea.md in place (draft: true -> draft: false)
    ghCalls.length = 0;
    const pubRes = await handleDraftsPost({
      request: new Request("https://aifoc.us/api/admin/drafts", {
        method: "POST",
        headers: { ...auth, Origin: "https://aifoc.us", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "publish", path: DRAFT_PATH }),
      }),
      env,
      fetchImpl: mockGh,
    });
    assert.equal(pubRes.status, 201);
    const pubData = await pubRes.json();
    assert.equal(pubData.targetPath, DRAFT_PATH);
    assert.equal(pubData.shareUrl, "https://aifoc.us/my-idea/");
    const pubTree = ghCalls.find((c) => c.path.endsWith("/git/trees")).body.tree;
    assert.equal(pubTree.length, 1);
    assert.equal(pubTree[0].path, DRAFT_PATH);
    assert.match(pubTree[0].content, /draft: false/);
    assert.doesNotMatch(pubTree[0].content, /draft: true/);

    // When env.ARTIFACTS is bound (no GITHUB_PR_TOKEN), create/publish commit straight to Artifacts.
    const artEnv = { ...env, GITHUB_PR_TOKEN: undefined };
    const headSha = "1".repeat(40);
    const revokedTokens = [];
    // gh#189: every Artifacts handle must be disposed on every exit path.
    // Real stubs implement Symbol.dispose (the documented disposer), so the
    // fixture uses the same API.
    let disposedCount = 0;
    const disposer = { [Symbol.dispose]() { disposedCount += 1; } };
    artEnv.ARTIFACTS = {
      async get() {
        return {
          ...disposer,
          async info() { return { remote: "https://artifacts.local/git/aifocus/aifocus.git" }; },
          async log() { return [{ hash: headSha }]; },
          async readFile({ path: relPath }) {
            return relPath === DRAFT_PATH ? new Blob([DRAFT_SOURCE]) : null;
          },
          async readTree() { return []; },
          async createToken() { return { id: "t-draft", plaintext: "secret?expires=1" }; },
          async revokeToken(id) { revokedTokens.push(id); return true; },
        };
      },
    };
    const artRes = await handleDraftsPost({
      request: new Request("https://aifoc.us/api/admin/drafts", {
        method: "POST",
        headers: { ...auth, Origin: "https://aifoc.us", "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          title: "Direct Artifact Draft",
          body: "Committed without a GitHub token.",
        }),
      }),
      env: artEnv,
      fetchImpl: async (url) => {
        assert.match(String(url), /\/git-receive-pack$/);
        return new Response("000eunpack ok\n0017ok refs/heads/main\n0000", { status: 200 });
      },
    });
    assert.equal(artRes.status, 201);
    const artData = await artRes.json();
    assert.match(artData.commit || "", /^[0-9a-f]{40}$/);
    assert.equal(artData.branch, "main");
    assert.equal(artData.githubPrUrl, null);
    assert.deepEqual(revokedTokens, ["t-draft"]);
    // gh#189: the create action opens three handles (the handler's, the one in
    // createAndOpenPr, and the one inside commitPrToArtifacts); all disposed.
    assert.equal(disposedCount, 3);

    // GET ?path=... rejects invalid paths and prefers live env.ARTIFACTS HEAD
    const badPathRes = await adminDraftsGet({
      request: new Request("https://aifoc.us/api/admin/drafts?path=../secret.md", { headers: auth }),
      env: artEnv,
    });
    assert.equal(badPathRes.status, 400);

    const liveDraftSrc = "---\ntitle: \"live my idea\"\nslug: \"my-idea\"\ndescription: \"Live desc\"\ndate: 2026-12-30\ndraft: true\nauthors: [\"paulkinlan\"]\ntags: [\"ai\"]\n---\n\nLive body text.\n";
    artEnv.ARTIFACTS = {
      async get() {
        return {
          ...disposer,
          async info() { return { remote: "https://artifacts.local/git/aifocus/aifocus.git" }; },
          async log() { return [{ hash: headSha }]; },
          async readFile({ path: relPath }) {
            return relPath === DRAFT_PATH ? new Blob([liveDraftSrc]) : null;
          },
          async readTree() { return []; },
          async createToken() { return { id: "t-save", plaintext: "secret?expires=1" }; },
          async revokeToken(id) { revokedTokens.push(id); return true; },
        };
      },
    };
    const singleRes = await adminDraftsGet({
      request: new Request(`https://aifoc.us/api/admin/drafts?path=${encodeURIComponent(DRAFT_PATH)}`, { headers: auth }),
      env: artEnv,
    });
    assert.equal(singleRes.status, 200);
    const singleData = await singleRes.json();
    assert.equal(singleData.frontmatter.title, "live my idea");
    assert.equal(singleData.frontmatter.description, "Live desc");
    assert.equal(singleData.frontmatter.draft, true);
    assert.equal(singleData.body, "Live body text.\n");
    // gh#189: the bad-path GET (one handle) and this GET (one handle) each
    // disposed their stub on top of the three create-action disposals.
    assert.equal(disposedCount, 5);

    // POST action: "save" updates title/description/body while preserving authors & tags
    const saveRes = await handleDraftsPost({
      request: new Request("https://aifoc.us/api/admin/drafts", {
        method: "POST",
        headers: { ...auth, Origin: "https://aifoc.us", "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          path: DRAFT_PATH,
          title: "Updated Title",
          description: "Updated desc",
          body: "## Heading\n\nUpdated paragraph.",
          publish: true,
        }),
      }),
      env: artEnv,
      fetchImpl: async () => new Response("000eunpack ok\n0017ok refs/heads/main\n0000", { status: 200 }),
    });
    assert.equal(saveRes.status, 201);
    const saveData = await saveRes.json();
    assert.equal(saveData.published, true);
    assert.match(saveData.commit || "", /^[0-9a-f]{40}$/);
    assert.match(saveData.source, /title: "Updated Title"/);
    assert.match(saveData.source, /description: "Updated desc"/);
    assert.match(saveData.source, /draft: false/);
    assert.match(saveData.source, /authors: \["paulkinlan"\]/);
    assert.match(saveData.source, /tags: \["ai"\]/);
    assert.match(saveData.source, /## Heading\n\nUpdated paragraph\./);
    // gh#189: save opens three handles again (handler, createAndOpenPr,
    // commitPrToArtifacts); all disposed on top of the earlier five.
    assert.equal(disposedCount, 8);

    // gh#189 (review round): a failed open must not leak the stub it minted.
    // With repo.log() throwing, openArtifactsRepo disposes the stub before
    // returning null, and readLivePostSource's own failed open does the same:
    // two minted, two released, zero leaked. This mock only implements the
    // named dispose(), pinning the fallback for plain objects.
    let failedOpenDisposals = 0;
    artEnv.ARTIFACTS = {
      async get() {
        return {
          dispose() { failedOpenDisposals += 1; },
          async log() { throw new Error("log backend unavailable"); },
        };
      },
    };
    const failedRes = await adminDraftsGet({
      request: new Request(`https://aifoc.us/api/admin/drafts?path=${encodeURIComponent(DRAFT_PATH)}`, { headers: auth }),
      env: artEnv,
    });
    // The handler still serves the manifest snapshot while the live stubs are
    // failing, and both failed-open stubs are released.
    assert.equal(failedRes.status, 200);
    const failedData = await failedRes.json();
    assert.equal(failedData.path, DRAFT_PATH);
    assert.equal(failedOpenDisposals, 2);
    // The earlier handles are untouched by the failed opens.
    assert.equal(disposedCount, 8);
  } finally {
    globalThis.fetch = realFetch;
  }
});
