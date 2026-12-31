import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RESERVED_ROOTS,
  isValidContentPath,
  onRequest,
} from "../functions/_middleware.js";
import { executeInboxTool } from "../functions/_lib/fabric/grounding.js";
import { isPublishedPage, loadPostText } from "../functions/_lib/reader.js";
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
const DRAFT_PATH = "content/drafts/my-idea.md";
const DRAFT_HASH = "d".repeat(64);
const DRAFT_BODY = "\nDraft paragraph with teh typo.\n";
const DRAFT_SOURCE = `---\ntitle: "my idea"\nunlisted: true\n---\n${DRAFT_BODY}`;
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
    [`/_fabric-src/${DRAFT_HASH}.txt`]: DRAFT_SOURCE,
    "/drafts/my-idea/index.md": `# my idea\n\n---\n\nSource: ${DRAFT_PATH} (https://aifoc.us/_fabric/source/live/${DRAFT_PATH})\n`,
    "/drafts/my-idea/": `<html><body><article><div class="e-content"><p>Draft paragraph with teh typo.</p></div></article></body></html>`,
    "/index.json": JSON.stringify({ articles: [] }),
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

test("drafts are reserved, unlisted, noindex, no-store, and blocked from public inbox grounding", async () => {
  assert.equal(RESERVED_ROOTS.has("drafts"), true);
  assert.equal(isValidContentPath("/drafts/"), false);
  assert.equal(isValidContentPath("/drafts"), false);
  assert.equal(isValidContentPath("/drafts/my-idea/"), true);
  assert.equal(isValidContentPath("/drafts/my-idea"), true);
  assert.equal(isValidContentPath("/drafts/nested/path/"), false);
  assert.equal(isValidContentPath("/drafts/_index/"), false);

  const headersFile = fs.readFileSync(path.join(ROOT, "static/_headers"), "utf8");
  assert.match(headersFile, /\/drafts\/\*\n\s+X-Robots-Tag:\s*noindex, nofollow\n\s+Cache-Control:\s*no-store/);
  const robots = fs.readFileSync(path.join(ROOT, "static/robots.txt"), "utf8");
  assert.match(robots, /^Disallow:\s*\/drafts\/$/m);

  const assets = makeDraftAssets();
  const env = { ASSETS: assets };

  // Accept: text/markdown serves draft Markdown with noindex + no-store
  const mdRes = await onRequest({
    env,
    next: async () => new Response("<html>draft</html>"),
    request: new Request("https://aifoc.us/drafts/my-idea/", {
      headers: { Accept: "text/markdown" },
    }),
  });
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(mdRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(mdRes.headers.get("Cache-Control"), "no-store");

  // HTML page advertises Link: </drafts/my-idea/api/suggest>; rel="suggest"
  const htmlRes = await onRequest({
    env,
    next: async () => new Response("<html>draft</html>", { headers: { "Content-Type": "text/html" } }),
    request: new Request("https://aifoc.us/drafts/my-idea/"),
  });
  assert.match(htmlRes.headers.get("Link") || "", /<\/drafts\/my-idea\/api\/suggest>; rel="suggest"/);

  // Reader helpers accept built drafts and reject missing drafts
  assert.equal(await isPublishedPage(env, "https://aifoc.us", "/drafts/my-idea/"), true);
  assert.equal(await isPublishedPage(env, "https://aifoc.us", "/drafts/missing/"), false);
  assert.match((await loadPostText(env, "https://aifoc.us", "/drafts/my-idea/")) || "", /Draft paragraph/);
  assert.equal(await loadPostText(env, "https://aifoc.us", "/drafts/missing/"), null);

  // Public Fabric inbox bot refuses to read unlisted drafts
  const toolOut = await executeInboxTool(
    "read_page",
    { path: "/drafts/my-idea/" },
    { env, origin: "https://aifoc.us", manifest: MANIFEST },
  );
  assert.match(toolOut.error || "", /Invalid or disallowed site path/);
});

test("drafts support /drafts/<slug>/api/suggest and author in-page /api/editor", async (t) => {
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
    request: new Request("https://aifoc.us/drafts/my-idea/api/suggest"),
  });
  assert.equal(suggestGet.status, 200);
  assert.equal(suggestGet.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const info = await suggestGet.json();
  assert.equal(info.source, DRAFT_PATH);

  const suggestPost = await onRequest({
    env,
    next: async () => new Response("no", { status: 404 }),
    request: new Request("https://aifoc.us/drafts/my-idea/api/suggest", {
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
    request: new Request("https://aifoc.us/api/editor?page=/drafts/my-idea/", {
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
        page: "/drafts/my-idea/",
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

test("/api/admin/drafts enforces Access + same-origin, lists unlisted/repo drafts, and opens PRs for create/stage/publish", async () => {
  resetAccessCache();
  const { sign, fetchImpl: jwksFetch } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = jwksFetch;
  try {
    const postDraftPath = "content/posts/old-draft.md";
    const postDraftHash = "e".repeat(64);
    const postDraftSrc = "---\ntitle: \"old draft\"\ndescription: \"WIP\"\ndate: 2026-12-01\ndraft: true\n---\n\nBody.\n";
    const pubPostPath = "content/posts/published.md";
    const pubPostHash = "f".repeat(64);
    const pubPostSrc = "---\ntitle: \"published\"\ndate: 2026-12-02\ndraft: false\n---\n\nLive.\n";

    const manifest = {
      version: "abc1234",
      commit: "c".repeat(40),
      scopes: {},
      files: {
        [DRAFT_PATH]: DRAFT_HASH,
        [postDraftPath]: postDraftHash,
        [pubPostPath]: pubPostHash,
      },
    };
    const assetsMap = {
      "/_fabric-manifest.json": JSON.stringify(manifest),
      [`/_fabric-src/${DRAFT_HASH}.txt`]: DRAFT_SOURCE,
      [`/_fabric-src/${postDraftHash}.txt`]: postDraftSrc,
      [`/_fabric-src/${pubPostHash}.txt`]: pubPostSrc,
      "/drafts/my-idea/index.md": "# my idea",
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

    // GET lists unlisted + draft: true repo posts (and excludes draft: false)
    const listRes = await adminDraftsGet({
      request: new Request("https://aifoc.us/api/admin/drafts", { headers: auth }),
      env,
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.unlisted.length, 1);
    assert.equal(listData.unlisted[0].pathUrl, "/drafts/my-idea/");
    assert.equal(listData.unlisted[0].built, true);
    assert.equal(listData.repoDrafts.length, 1);
    assert.equal(listData.repoDrafts[0].path, postDraftPath);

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

    // Create new unlisted draft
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
    assert.equal(created.targetPath, "content/drafts/fresh-draft.md");
    assert.equal(created.shareUrl, "https://aifoc.us/drafts/fresh-draft/");
    assert.equal(created.githubPrUrl, "https://github.com/PaulKinlan/aifocus/pull/1001");
    const createTree = ghCalls.find((c) => c.path.endsWith("/git/trees")).body.tree;
    assert.equal(createTree[0].path, "content/drafts/fresh-draft.md");
    assert.match(createTree[0].content, /unlisted: true/);
    assert.match(createTree[0].content, /draft: false/);

    // Stage content/posts/old-draft.md -> content/drafts/old-draft.md
    ghCalls.length = 0;
    const stageRes = await handleDraftsPost({
      request: new Request("https://aifoc.us/api/admin/drafts", {
        method: "POST",
        headers: { ...auth, Origin: "https://aifoc.us", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stage", path: postDraftPath }),
      }),
      env,
      fetchImpl: mockGh,
    });
    assert.equal(stageRes.status, 201);
    const staged = await stageRes.json();
    assert.equal(staged.targetPath, "content/drafts/old-draft.md");
    const stageTree = ghCalls.find((c) => c.path.endsWith("/git/trees")).body.tree;
    assert.equal(stageTree.find((t) => t.path === postDraftPath).sha, null);
    const stagedBody = stageTree.find((t) => t.path === "content/drafts/old-draft.md").content;
    assert.match(stagedBody, /draft: false/);
    assert.match(stagedBody, /unlisted: true/);

    // Publish content/drafts/my-idea.md -> content/posts/my-idea.md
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
    const pubTree = ghCalls.find((c) => c.path.endsWith("/git/trees")).body.tree;
    assert.equal(pubTree.find((t) => t.path === DRAFT_PATH).sha, null);
    const pubBody = pubTree.find((t) => t.path === "content/posts/my-idea.md").content;
    assert.match(pubBody, /draft: false/);
    assert.doesNotMatch(pubBody, /unlisted:/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
