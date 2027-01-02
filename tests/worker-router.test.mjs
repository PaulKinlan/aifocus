import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REGISTERED_FUNCTION_FILES, dispatchRoute, matchRoute } from "../src/routes.js";
import { applyStaticHeaders, matchHeaderPattern, parseHeadersFile } from "../src/static-headers.js";
import { createWorkerHandler } from "../src/worker-core.js";
import { isWritableRepoFile } from "../functions/_lib/fabric/source.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkFunctionFiles(dir, relBase = "functions") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.posix.join(relBase, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "_lib") continue;
      out.push(...walkFunctionFiles(full, rel));
    } else if (entry.name.endsWith(".js") && entry.name !== "_middleware.js") {
      out.push(rel);
    }
  }
  return out.sort();
}

test("src/routes.js registers every Pages Function file under functions/", () => {
  const diskFiles = walkFunctionFiles(path.join(ROOT, "functions"));
  assert.deepEqual(REGISTERED_FUNCTION_FILES, diskFiles);

  // Spot-check exact, dynamic [param], and catch-all [[path]] matches.
  assert.equal(matchRoute("/api/auth/me")?.file, "functions/api/auth/me.js");
  assert.equal(matchRoute("/api/auth/me/")?.file, "functions/api/auth/me.js");
  assert.equal(matchRoute("/api/admin/bluesky/")?.file, "functions/api/admin/bluesky/index.js");
  assert.equal(matchRoute("/.well-known/webfinger")?.file, "functions/.well-known/webfinger.js");

  const start = matchRoute("/api/auth/start/github");
  assert.equal(start?.file, "functions/api/auth/start/[provider].js");
  assert.deepEqual(start?.params, { provider: "github" });

  const og = matchRoute("/og/model-half-life.png");
  assert.equal(og?.file, "functions/og/[[path]].js");
  assert.deepEqual(og?.params, { path: ["model-half-life.png"] });

  const ap = matchRoute("/ap/actor");
  assert.equal(ap?.file, "functions/ap/[[path]].js");
  assert.deepEqual(ap?.params, { path: ["actor"] });

  const apRoot = matchRoute("/ap");
  assert.equal(apRoot?.file, "functions/ap/[[path]].js");
  assert.deepEqual(apRoot?.params, { path: [] });

  assert.equal(matchRoute("/posts/"), null);
});

test("wrangler.toml configures Workers with Static Assets, crons, bindings, and blocks Fabric writes", () => {
  const workerCfg = fs
    .readFileSync(path.join(ROOT, "wrangler.toml"), "utf8")
    .replace(/^\s*#.*$/gm, "");

  for (const name of [
    "ASSETS",
    "AI",
    "BROWSER",
    "OG_CARDS",
    "CORPUS_BUCKET",
    "READER_DB",
    "TELEMETRY",
    "MAILER",
    "FABRIC_GIT",
    "ARTIFACTS",
    "ATPROTO_PDS",
  ]) {
    assert.match(workerCfg, new RegExp(`^(?:binding|name)\\s*=\\s*"${name}"`, "m"), `missing binding ${name}`);
  }
  for (const key of [
    "SITE_ORIGIN",
    "AI_SEARCH_PUBLIC_URL",
    "CORPUS_AI_SEARCH_INSTANCE",
    "CORPUS_AI_SEARCH_PUBLIC_URL",
    "ACCESS_TEAM_DOMAIN",
    "ACCESS_AUD",
    "FABRIC_ACCESS_AUD",
    "GITHUB_CLIENT_ID",
    "SITE_AUTHOR_IDENTITIES",
    "ACTIVITYPUB_USERNAME",
  ]) {
    assert.match(workerCfg, new RegExp(`^${key}\\s*=`, "m"), `missing var ${key}`);
  }
  assert.match(workerCfg, /^main\s*=\s*"src\/worker\.js"$/m);
  assert.match(workerCfg, /^run_worker_first\s*=\s*true$/m);
  assert.match(workerCfg, /^workers_dev\s*=\s*false$/m);
  assert.match(workerCfg, /pattern\s*=\s*"aifoc\.us".*custom_domain\s*=\s*true/);
  assert.match(workerCfg, /^crons\s*=\s*\["\*\/15 \* \* \* \*"\]$/m);
  assert.match(workerCfg, /^compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"[^\]]*\]/m);

  assert.equal(isWritableRepoFile("wrangler.toml"), false);
  assert.equal(isWritableRepoFile("src/worker.js"), false);
  assert.equal(isWritableRepoFile("src/routes.js"), false);
});

test("parseHeadersFile and applyStaticHeaders match Cloudflare Pages static/_headers behavior", () => {
  const raw = fs.readFileSync(path.join(ROOT, "static/_headers"), "utf8");
  const rules = parseHeadersFile(raw);
  assert.ok(rules.length >= 6);
  assert.equal(matchHeaderPattern("/*/og-card.html", "/model-half-life/og-card.html"), true);
  assert.equal(matchHeaderPattern("/admin/*", "/admin/drafts/"), true);
  assert.equal(matchHeaderPattern("/admin/*", "/posts/"), false);

  const postsRes = applyStaticHeaders(
    "/posts/",
    new Response("<html>posts</html>", { headers: { "Content-Type": "text/html" } }),
    rules,
  );
  assert.match(postsRes.headers.get("Strict-Transport-Security") || "", /max-age=63072000/);
  assert.equal(postsRes.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(postsRes.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(postsRes.headers.get("Reporting-Endpoints"), 'default="/api/reports"');
  assert.match(postsRes.headers.get("Content-Security-Policy") || "", /default-src 'self'/);
  assert.equal(postsRes.headers.get("Permissions-Policy"), "camera=(), microphone=(), geolocation=(), payment=(), usb=()");

  // Idempotency: response with HSTS already set is untouched (no duplicate CSP).
  const again = applyStaticHeaders("/posts/", postsRes, rules);
  assert.equal(again, postsRes);

  // /admin/* gets noindex, no-store, and BOTH baseline + narrowed CSP appended.
  const adminRes = applyStaticHeaders("/admin/drafts/", new Response("<html>admin</html>"), rules);
  assert.equal(adminRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(adminRes.headers.get("Cache-Control"), "no-store");
  assert.match(adminRes.headers.get("Content-Security-Policy") || "", /script-src 'self';/);

  // Cache overrides replace any default Cache-Control.
  const assetRes = applyStaticHeaders(
    "/assets/site.abc123.js",
    new Response("js", { headers: { "Cache-Control": "public, max-age=0" } }),
    rules,
  );
  assert.equal(assetRes.headers.get("Cache-Control"), "public, max-age=31536000, immutable");

  const imgRes = applyStaticHeaders("/images/card.jpeg", new Response("img"), rules);
  assert.equal(imgRes.headers.get("Cache-Control"), "public, max-age=86400, stale-while-revalidate=604800");

  const ogRes = applyStaticHeaders("/model-half-life/og-card.html", new Response("html"), rules);
  assert.equal(ogRes.headers.get("X-Robots-Tag"), "noindex, nofollow");

  const labRes = applyStaticHeaders(
    "/labs/delegated-authority/permission-replay-debugger/",
    new Response("html"),
    rules,
  );
  assert.match(labRes.headers.get("Permissions-Policy") || "", /permission-replay-debugger\.kinlan-test\.workers\.dev/);
});

test("createWorkerHandler runs middleware, static headers, drafts, Fabric, APIs, and 405s", async () => {
  const rules = parseHeadersFile(fs.readFileSync(path.join(ROOT, "static/_headers"), "utf8"));
  const worker = createWorkerHandler(rules);

  const manifest = {
    version: "abc1234",
    commit: "c".repeat(40),
    scopes: { "/": { label: "aifoc.us", description: "Site", matchPrefixes: [""] } },
    files: { "content/posts/fabric.md": "a".repeat(64) },
    datasets: {},
    tools: [],
  };
  const assetsMap = {
    "/latest-post.txt": "/published-essay/",
    "/posts/": "<html>posts</html>",
    "/fabric/": "<html><p class=\"draft-banner\">Unlisted draft</p></html>",
    "/fabric/index.md": "# add a nice fabric to our apps\n\n---\n\nSource: content/posts/fabric.md (https://aifoc.us/_fabric/source/live/content/posts/fabric.md)\n",
    "/_fabric-drafts.json": JSON.stringify(["/fabric/"]),
    "/_fabric-manifest.json": JSON.stringify(manifest),
    "/index.json": JSON.stringify({ articles: [{ title: "Published", url: "https://aifoc.us/published-essay/" }] }),
  };
  const env = {
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        if (!Object.hasOwn(assetsMap, p)) return new Response("Not found", { status: 404 });
        return new Response(assetsMap[p], {
          status: 200,
          headers: {
            "Content-Type": p.endsWith(".json")
              ? "application/json"
              : p.endsWith(".md")
                ? "text/markdown"
                : "text/html",
          },
        });
      },
    },
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };

  // Root redirects to latest essay
  const rootRes = await worker.fetch(new Request("https://aifoc.us/"), env, ctx);
  assert.equal(rootRes.status, 302);
  assert.equal(rootRes.headers.get("Location"), "https://aifoc.us/published-essay/");

  // Static page gets _headers security set + Vary: Accept
  const postsRes = await worker.fetch(new Request("https://aifoc.us/posts/"), env, ctx);
  assert.equal(postsRes.status, 200);
  assert.equal(postsRes.headers.get("Vary"), "Accept");
  assert.match(postsRes.headers.get("Strict-Transport-Security") || "", /max-age=63072000/);
  assert.match(postsRes.headers.get("Content-Security-Policy") || "", /default-src 'self'/);
  assert.equal(postsRes.headers.get("X-Robots-Tag"), null);

  // Draft HTML gets noindex, no-store, CSP, and Link: rel="suggest"
  const draftRes = await worker.fetch(new Request("https://aifoc.us/fabric/"), env, ctx);
  assert.equal(draftRes.status, 200);
  assert.equal(draftRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(draftRes.headers.get("Cache-Control"), "no-store");
  assert.match(draftRes.headers.get("Content-Security-Policy") || "", /default-src 'self'/);
  assert.match(draftRes.headers.get("Link") || "", /<\/fabric\/api\/suggest>; rel="suggest"/);

  // Draft Markdown negotiation
  const mdRes = await worker.fetch(
    new Request("https://aifoc.us/fabric/", { headers: { Accept: "text/markdown" } }),
    env,
    ctx,
  );
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(mdRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(mdRes.headers.get("Cache-Control"), "no-store");
  assert.ok(mdRes.headers.has("x-markdown-tokens"));

  // Fabric discovery endpoint
  const fabRes = await worker.fetch(
    new Request("https://aifoc.us/_fabric", { headers: { Accept: "application/json" } }),
    env,
    ctx,
  );
  assert.equal(fabRes.status, 200);
  const fabJson = await fabRes.json();
  assert.equal(fabJson.version, "abc1234");

  // Exact API route (/api/auth/me)
  const meRes = await worker.fetch(new Request("https://aifoc.us/api/auth/me"), env, ctx);
  assert.equal(meRes.status, 200);
  const meJson = await meRes.json();
  assert.equal(meJson.user, null);

  // Dynamic [provider] route (/api/auth/start/unknown)
  const startRes = await worker.fetch(new Request("https://aifoc.us/api/auth/start/unknown"), env, ctx);
  assert.equal(startRes.status, 302);
  assert.match(startRes.headers.get("Location") || "", /signin=/);

  // Method not allowed (POST /api/search -> 405 with Allow header)
  const badMethod = await worker.fetch(
    new Request("https://aifoc.us/api/search", { method: "POST" }),
    env,
    ctx,
  );
  assert.equal(badMethod.status, 405);
  assert.match(badMethod.headers.get("Allow") || "", /GET/);

  // Catch-all [[path]] route (/og/...)
  const ogRouteRes = await dispatchRoute(
    { onRequestGet: async ({ params }) => Response.json(params) },
    { request: new Request("https://aifoc.us/og/model-half-life.png"), params: { path: ["model-half-life.png"] } },
  );
  assert.deepEqual(await ogRouteRes.json(), { path: ["model-half-life.png"] });
});

test("a scheduled job that throws logs a failed run, and the other jobs still log theirs", async (t) => {
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(JSON.parse(line)));
  t.mock.method(console, "error", () => {});
  let work;
  // No job can use this environment: reading any binding fails.
  const env = new Proxy({}, {
    get(_, key) {
      if (key === "SITE_ORIGIN" || key === "AUTOPOST_TOKEN") return undefined;
      throw new Error("binding unavailable");
    },
  });
  await createWorkerHandler([]).scheduled({}, env, { waitUntil: (p) => (work = p) });
  await work;
  const runs = lines.filter((l) => l.at === "aifocus-scheduled");
  assert.deepEqual(runs.map((r) => r.job).sort(), ["activitypub-deliver", "bluesky-autopost", "bluesky-check"]);
  for (const run of runs) assert.ok(run.status >= 500, `${run.job} ${run.status}`);
  assert.ok(runs.some((r) => r.body.includes("binding unavailable")));
});
