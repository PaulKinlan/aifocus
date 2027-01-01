import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildFabricManifest } from "../tools/fabric-build.mjs";
import {
  applyChanges,
  isPathInScope,
  isSafeGithubPrPath,
  isSafeRepoPath,
  isWritableRepoFile,
  unifiedDiff,
} from "../functions/_lib/fabric/source.js";
import {
  corsHeaders,
  hmacSha256Hex,
  isPublicWebhookUrl,
  plain,
} from "../functions/_lib/fabric/security.js";
import { openGithubPr } from "../functions/_lib/fabric/github.js";
import {
  fabricHrefForPath,
  handleFabricRequest,
  parseFabricRoute,
} from "../functions/_lib/fabric/router.js";
import {
  DEFAULT_INBOX_MAX_TOKENS,
  DEFAULT_INBOX_MODEL,
  DEFAULT_INBOX_REASONING_EFFORT,
  FALLBACK_INBOX_MODEL,
  generateGroundedReply,
  handleInboxGet,
  handleInboxPost,
  parseReplyTo,
  verifyWebhookChallenge,
} from "../functions/_lib/fabric/inbox.js";
import {
  buildStaticSystemPrompt,
  executeInboxTool,
  extractAiText,
  INBOX_TOOLS,
  parseToolCallsFromMessage,
  sanitizeSearchQuery,
  stripDsmlMarkup,
  stripReplyToLines,
} from "../functions/_lib/fabric/grounding.js";
import {
  formatBlueskyPosts,
  parseRssFeed,
  parseXArchiveJs,
  stageLocalDocs,
} from "../tools/corpus-sync.mjs";
import { onRequest } from "../functions/_middleware.js";
import { onRequestGet as adminQueueGet } from "../functions/api/admin/fabric/queue.js";
import { onRequestGet as adminPatchGet } from "../functions/api/admin/fabric/patch.js";
import { onRequestPost as adminPrPost } from "../functions/api/admin/fabric/pr.js";
import { onRequestPost as adminReplyPost } from "../functions/api/admin/fabric/reply.js";
import {
  fetchFabricPatch,
  fetchFabricQueue,
  forwardToAgentWebhook,
  mutateFabricPr,
  replyToFabricThread,
} from "../functions/_lib/fabric/admin.js";
import { handleFabricAdminMcp } from "../functions/_lib/fabric/admin-mcp.js";
import { resetAccessCache, verifyAccess } from "../functions/_lib/access.js";
import { AUD, makeSigner, TEAM } from "./helpers/reader-fixtures.mjs";
import { renderCodeBrowserHtml } from "../functions/_lib/fabric/pages.js";

function createFakeDb() {
  const prs = [];
  const threads = new Map();
  const messages = [];
  const rateEvents = [];
  const adminActions = [];
  let nextPrId = 1;
  let nextMsgId = 1;

  const execStmt = (sql, params) => {
    const s = sql.replace(/\s+/g, " ").trim();
    if (s.startsWith("SELECT value FROM settings WHERE key = 'ip_salt'")) {
      return { first: { value: "test-salt" }, results: [{ value: "test-salt" }], changes: 0 };
    }
    if (s.startsWith("INSERT OR IGNORE INTO settings")) {
      return { changes: 0, results: [] };
    }
    if (s.startsWith("SELECT COUNT(*) AS n FROM fabric_rate_events")) {
      const [bucket, key, cutoff] = params;
      const n = rateEvents.filter(
        (e) => e.bucket === bucket && e.ip_hash === key && e.created_at > cutoff,
      ).length;
      return { first: { n }, results: [{ n }], changes: 0 };
    }
    if (s.startsWith("INSERT INTO fabric_rate_events")) {
      if (s.includes("SELECT ?1, ?2, ?3")) {
        const [bucket, ipHash, now, cutoff, limit] = params;
        const count = rateEvents.filter(
          (e) => e.bucket === bucket && e.ip_hash === ipHash && e.created_at > cutoff,
        ).length;
        if (count < limit) {
          rateEvents.push({ bucket, ip_hash: ipHash, created_at: now });
          return { changes: 1, results: [] };
        }
        return { changes: 0, results: [] };
      }
      const [bucket, ipHash, now] = params;
      rateEvents.push({ bucket, ip_hash: ipHash, created_at: now });
      return { changes: 1, results: [] };
    }
    if (s.startsWith("DELETE FROM fabric_rate_events")) {
      const [bucket, cutoff] = params;
      for (let i = rateEvents.length - 1; i >= 0; i--) {
        if (rateEvents[i].bucket === bucket && rateEvents[i].created_at <= cutoff) {
          rateEvents.splice(i, 1);
        }
      }
      return { changes: 0, results: [] };
    }
    if (s.startsWith("SELECT COUNT(*) AS n FROM fabric_pull_requests WHERE status = 'open'")) {
      const n = prs.filter((p) => p.status === "open").length;
      return { first: { n }, results: [{ n }], changes: 0 };
    }
    if (s.startsWith("SELECT COUNT(*) AS n FROM fabric_pull_requests WHERE created_at > ?")) {
      const n = prs.filter((p) => p.created_at > params[0]).length;
      return { first: { n }, results: [{ n }], changes: 0 };
    }
    if (s.startsWith("INSERT INTO fabric_pull_requests")) {
      const [public_id, code, scope, base_version, note, changes_json, patch_text, screen, author_name, author_user_id, author_agent_id, author_agent_name, ip_hash, created_at, updated_at, reply_to_webhook, reply_to_secret] = params;
      const row = {
        id: nextPrId++,
        public_id,
        code,
        scope,
        base_version,
        note,
        changes_json,
        patch_text,
        status: "open",
        github_pr_url: null,
        github_branch: null,
        screen,
        author_name,
        author_user_id,
        author_agent_id,
        author_agent_name,
        ip_hash,
        created_at,
        updated_at,
        reply_to_webhook,
        reply_to_secret,
        reviewed_by: null,
        reviewed_at: null,
        listed: 0,
        answer: null,
      };
      prs.push(row);
      return { last_row_id: row.id, changes: 1, results: [] };
    }
    if (s.startsWith("SELECT * FROM fabric_pull_requests WHERE code = ? AND scope = ?")) {
      const row = prs.find((p) => p.code === params[0] && p.scope === params[1]) || null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }
    if (s.includes("fabric_pull_requests WHERE public_id = ? AND scope = ? AND listed = 1")) {
      const row = prs.find((p) => p.public_id === params[0] && p.scope === params[1] && p.listed) || null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }
    if (s.includes("fabric_pull_requests WHERE id = ? AND public_id IS NULL AND scope = ? AND listed = 1")) {
      const row = prs.find((p) => p.id === params[0] && !p.public_id && p.scope === params[1] && p.listed) || null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }
    if (s.includes("fabric_pull_requests WHERE id = ? AND scope = ? AND listed = 1")) {
      const row = prs.find((p) => p.id === params[0] && p.scope === params[1] && p.listed) || null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }
    if (s.startsWith("SELECT * FROM fabric_pull_requests WHERE id = ?")) {
      const row = prs.find((p) => p.id === params[0]) || null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }
    if (s.startsWith("SELECT id, patch_text FROM fabric_pull_requests WHERE id = ?")) {
      const row = prs.find((p) => p.id === params[0]) || null;
      return { first: row ? { id: row.id, patch_text: row.patch_text } : null, results: [], changes: 0 };
    }
    if (s.startsWith("UPDATE fabric_pull_requests SET status = 'merged'")) {
      const [github_branch, answer, updated_at, reviewed_by, reviewed_at, id] = params;
      const row = prs.find((p) => p.id === id);
      if (row) Object.assign(row, { status: "merged", github_branch, answer, updated_at, reviewed_by, reviewed_at });
      return { changes: row ? 1 : 0, results: [] };
    }
    if (s.startsWith("UPDATE fabric_pull_requests SET answer = ?")) {
      const [answer, updated_at, reviewed_by, reviewed_at, id] = params;
      const row = prs.find((p) => p.id === id);
      if (row) Object.assign(row, { answer, updated_at, reviewed_by, reviewed_at });
      return { changes: row ? 1 : 0, results: [] };
    }
    if (s.startsWith("UPDATE fabric_pull_requests SET status = ?")) {
      const [status, answer, updated_at, reviewed_by, reviewed_at, id] = params;
      const row = prs.find((p) => p.id === id);
      if (row) Object.assign(row, { status, answer, updated_at, reviewed_by, reviewed_at });
      return { changes: row ? 1 : 0, results: [] };
    }
    if (s.startsWith("UPDATE fabric_pull_requests SET listed = ?")) {
      const [listed, updated_at, id] = params;
      const row = prs.find((p) => p.id === id);
      if (row) Object.assign(row, { listed, updated_at });
      return { changes: row ? 1 : 0, results: [] };
    }
    if (s.includes("FROM fabric_pull_requests WHERE listed = 1 AND scope = ?")) {
      const results = prs.filter((p) => p.listed && p.scope === params[0]).reverse();
      return { results, changes: 0 };
    }
    if (s.startsWith("SELECT status, COUNT(*) AS n FROM fabric_pull_requests GROUP BY status")) {
      const counts = new Map();
      for (const p of prs) counts.set(p.status, (counts.get(p.status) || 0) + 1);
      const results = [...counts.entries()].map(([status, n]) => ({ status, n }));
      return { first: results[0] || null, results, changes: 0 };
    }
    if (s.includes("FROM fabric_pull_requests ORDER BY")) {
      const results = [...prs]
        .sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || b.id - a.id)
        .map((p) => ({
          id: p.id,
          code: p.code,
          scope: p.scope,
          base_version: p.base_version,
          note: p.note,
          changes_json: p.changes_json,
          has_changes: p.changes_json && p.changes_json !== "[]" ? 1 : 0,
          patch_preview: (p.patch_text || "").slice(0, 16000),
          patch_length: (p.patch_text || "").length,
          status: p.status,
          github_pr_url: p.github_pr_url,
          github_branch: p.github_branch,
          screen: p.screen,
          author_name: p.author_name,
          answer: p.answer,
          listed: p.listed,
          has_reply_to: p.reply_to_webhook && p.reply_to_secret ? 1 : 0,
          created_at: p.created_at,
          updated_at: p.updated_at,
          reviewed_by: p.reviewed_by,
          reviewed_at: p.reviewed_at,
        }));
      return { results, changes: 0 };
    }
    if (s.startsWith("SELECT * FROM fabric_inbox_threads WHERE id = ? AND scope = ?")) {
      const row = threads.get(params[0]);
      const match = row && row.scope === params[1] ? row : null;
      return { first: match, results: match ? [match] : [], changes: 0 };
    }
    if (s.startsWith("SELECT * FROM fabric_inbox_threads WHERE id = ?")) {
      const row = threads.get(params[0]) || null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }
    if (s.startsWith("SELECT id, scope, reply_to_webhook")) {
      const results = [...threads.values()]
        .sort((a, b) => b.updated_at - a.updated_at)
        .map((t) => ({
          id: t.id,
          scope: t.scope,
          reply_to_webhook: t.reply_to_webhook,
          reply_to_verified: t.reply_to_verified,
          created_at: t.created_at,
          updated_at: t.updated_at,
        }));
      return { results, changes: 0 };
    }
    if (s.startsWith("SELECT COUNT(*) AS n FROM fabric_inbox_threads WHERE created_at > ?")) {
      const n = [...threads.values()].filter((t) => t.created_at > params[0]).length;
      return { first: { n }, results: [{ n }], changes: 0 };
    }
    if (s.startsWith("INSERT INTO fabric_inbox_threads")) {
      const [id, scope, reply_to_webhook, reply_to_verified, reply_to_secret, created_at, updated_at] = params;
      threads.set(id, { id, scope, reply_to_webhook, reply_to_verified, reply_to_secret, created_at, updated_at });
      return { changes: 1, results: [] };
    }
    if (s.startsWith("UPDATE fabric_inbox_threads SET reply_to_webhook = ?")) {
      const [reply_to_webhook, reply_to_verified, reply_to_secret, updated_at, id] = params;
      const t = threads.get(id);
      if (t) Object.assign(t, { reply_to_webhook, reply_to_verified, reply_to_secret, updated_at });
      return { changes: t ? 1 : 0, results: [] };
    }
    if (s.startsWith("UPDATE fabric_inbox_threads SET updated_at = ?")) {
      const [updated_at, id] = params;
      const t = threads.get(id);
      if (t) t.updated_at = updated_at;
      return { changes: t ? 1 : 0, results: [] };
    }
    if (s.startsWith("INSERT INTO fabric_inbox_messages")) {
      const roleMatch = /VALUES \(\?, '([^']+)', \?, \?\)/.exec(s);
      const role = roleMatch ? roleMatch[1] : "visitor";
      const [thread_id, body, created_at] = params;
      const msg = { id: nextMsgId++, thread_id, role, body, created_at };
      messages.push(msg);
      return { last_row_id: msg.id, changes: 1, results: [] };
    }
    if (s.startsWith("SELECT MAX(id) AS last_id FROM fabric_inbox_messages WHERE thread_id = ?")) {
      const list = messages.filter((m) => m.thread_id === params[0]);
      const last_id = list.length ? Math.max(...list.map((m) => m.id)) : 0;
      return { first: { last_id }, results: [{ last_id }], changes: 0 };
    }
    if (s.includes("FROM fabric_inbox_messages WHERE thread_id = ?")) {
      const results = messages.filter((m) => m.thread_id === params[0]);
      return { results, changes: 0 };
    }
    if (s.includes("FROM fabric_inbox_messages WHERE thread_id IN")) {
      const idSet = new Set(params);
      const results = messages.filter((m) => idSet.has(m.thread_id));
      return { results, changes: 0 };
    }
    if (s.startsWith("INSERT INTO admin_actions")) {
      adminActions.push({ sql: s, params });
      return { changes: 1, results: [] };
    }
    throw new Error(`Unexpected SQL in fake DB: ${s}`);
  };

  const makeStmt = (sql, params = []) => ({
    sql,
    params,
    bind: (...bound) => makeStmt(sql, bound),
    first: async () => execStmt(sql, params).first ?? null,
    all: async () => ({ results: execStmt(sql, params).results ?? [] }),
    run: async () => {
      const r = execStmt(sql, params);
      return { meta: { changes: r.changes ?? 0, last_row_id: r.last_row_id ?? 0 } };
    },
  });

  return {
    prepare: (sql) => makeStmt(sql),
    batch: async (stmts) =>
      stmts.map((st) => {
        const r = execStmt(st.sql, st.params);
        return { results: r.results ?? [], meta: { changes: r.changes ?? 0, last_row_id: r.last_row_id ?? 0 } };
      }),
    _data: { prs, threads, messages, rateEvents, adminActions },
  };
}

function createFakeAssets(manifest, filesContent, extras = {}) {
  return {
    fetch: async (req) => {
      const pathname = new URL(req.url).pathname;
      if (pathname === "/_fabric-manifest.json") {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (pathname.startsWith("/_fabric-src/") && pathname.endsWith(".txt")) {
        const hash = pathname.slice("/_fabric-src/".length, -".txt".length);
        for (const [p, h] of Object.entries(manifest.files)) {
          if (h === hash && Object.hasOwn(filesContent, p)) {
            return new Response(filesContent[p], {
              status: 200,
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            });
          }
        }
        return new Response("Not found", { status: 404 });
      }
      if (Object.hasOwn(extras, pathname)) {
        return new Response(extras[pathname], {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  };
}

const SAMPLE_FILES = {
  "README.md": "# aifocus\nLine two\nLine three\n",
  "data/stats.json": JSON.stringify({ updated: "2026-12-23" }),
  "tools/stats/build.py": "print('stats')\n",
  "data/browserchanges/topics.json": JSON.stringify({ topics: [] }),
  "static/token-calculator.html": "<!doctype html><title>Token Calc</title><p>Hello</p>",
};

const SAMPLE_MANIFEST = {
  version: "abc1234",
  commit: "abc1234567890",
  builtAt: "2026-12-25T00:00:00Z",
  scopes: {
    "/": { label: "aifoc.us", description: "Whole site", matchPrefixes: [""] },
    "/stats": { label: "Stats", description: "Stats app", matchPrefixes: ["data/stats", "tools/stats/"] },
    "/browser-changes": { label: "Browser changes", description: "Browser tracker", matchPrefixes: ["data/browserchanges/"] },
  },
  tools: [
    { name: "Token Calc", path: "static/token-calculator.html", url: "/token-calculator.html", size: 52 },
  ],
  datasets: {
    stats: {
      path: "data/stats.json",
      hash: "2".repeat(64),
      size: 24,
      contentType: "application/json; charset=utf-8",
      scope: "/stats",
      description: "Compiled stats.",
    },
    articles: {
      assetPath: "/index.json",
      contentType: "application/json; charset=utf-8",
      scope: "/",
      description: "Essay index.",
    },
  },
  files: {
    "README.md": "1".repeat(64),
    "data/stats.json": "2".repeat(64),
    "tools/stats/build.py": "3".repeat(64),
    "data/browserchanges/topics.json": "4".repeat(64),
    "static/token-calculator.html": "5".repeat(64),
  },
};

test("buildFabricManifest creates manifest and .txt blobs with zero .html files in _fabric-src", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fabric-build-test-"));
  const rootDir = path.join(tmp, "repo");
  const pubDir = path.join(tmp, "public");
  fs.mkdirSync(path.join(rootDir, "static"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "data"), { recursive: true });
  fs.writeFileSync(path.join(rootDir, "README.md"), "# Test repo\n");
  fs.writeFileSync(path.join(rootDir, "static", "demo.html"), "<title>My Demo</title><p>Hi</p>");
  fs.writeFileSync(path.join(rootDir, "data", "stats.json"), '{"ok":true}');
  fs.writeFileSync(path.join(rootDir, ".env"), "SECRET=nope");

  try {
    const manifest = buildFabricManifest(rootDir, pubDir);
    assert.ok(manifest.version);
    assert.ok(Object.hasOwn(manifest.files, "README.md"));
    assert.ok(Object.hasOwn(manifest.files, "static/demo.html"));
    assert.equal(Object.hasOwn(manifest.files, ".env"), false);
    assert.equal(manifest.tools.length, 1);
    assert.equal(manifest.tools[0].name, "My Demo");
    assert.equal(manifest.tools[0].url, "/demo.html");
    assert.ok(fs.existsSync(path.join(pubDir, "_fabric-manifest.json")));

    const srcEntries = fs.readdirSync(path.join(pubDir, "_fabric-src"));
    assert.ok(srcEntries.length >= 3);
    assert.ok(srcEntries.every((name) => name.endsWith(".txt")));
    assert.equal(srcEntries.some((name) => name.endsWith(".html")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("route parsing and HTML Link discovery header", async () => {
  assert.deepEqual(parseFabricRoute("/_fabric"), { scope: "/", subpath: "" });
  assert.deepEqual(parseFabricRoute("/_fabric/source/live/README.md"), {
    scope: "/",
    subpath: "source/live/README.md",
  });
  assert.deepEqual(parseFabricRoute("/stats/_fabric/code"), {
    scope: "/stats",
    subpath: "code",
  });
  assert.deepEqual(parseFabricRoute("/browser-changes/_fabric/inbox"), {
    scope: "/browser-changes",
    subpath: "inbox",
  });
  assert.equal(parseFabricRoute("/stats/"), null);
  assert.equal(fabricHrefForPath("/stats/2026-12-23/"), "/stats/_fabric");
  assert.equal(fabricHrefForPath("/browser-changes/"), "/browser-changes/_fabric");
  assert.equal(fabricHrefForPath("/extensible-web-apps/"), "/_fabric");

  const res = await onRequest({
    request: new Request("https://aifoc.us/stats/"),
    env: {},
    next: async () =>
      new Response("<html>Stats</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
  });
  assert.equal(res.headers.get("Link"), '</stats/_fabric>; rel="fabric"');

  const mdRes = await onRequest({
    request: new Request("https://aifoc.us/extensible-web-apps/", {
      headers: { Accept: "text/markdown" },
    }),
    env: {
      ASSETS: {
        fetch: async () =>
          new Response("# extensible web apps\n", {
            status: 200,
            headers: { "Content-Type": "text/markdown" },
          }),
      },
    },
    next: async () => new Response("<html></html>", { status: 200 }),
  });
  assert.equal(mdRes.status, 200);
  assert.equal(
    mdRes.headers.get("Link"),
    '</_fabric>; rel="fabric", </extensible-web-apps/api/suggest>; rel="suggest"',
  );
});

test("discovery, source scoping, datasets, and conditional CORS", async () => {
  const env = {
    ASSETS: createFakeAssets(SAMPLE_MANIFEST, SAMPLE_FILES, {
      "/index.json": JSON.stringify({
        articles: [
          {
            title: "extensible web apps",
            url: "https://aifoc.us/extensible-web-apps/",
            date: "2026-11-08",
          },
        ],
      }),
    }),
  };

  // Text discovery
  const txtRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric"),
    env,
  });
  assert.equal(txtRes.status, 200);
  assert.match(txtRes.headers.get("Content-Type"), /^text\/plain/);
  assert.equal(txtRes.headers.get("Access-Control-Allow-Origin"), "*");
  const helpText = await txtRes.text();
  assert.match(helpText, /Protocol: https:\/\/fabric\.stevekrouse\.com\/protocol/);
  assert.match(helpText, /Source manifest:/);
  assert.match(helpText, /Live content and essays:/);
  assert.match(helpText, /https:\/\/aifoc\.us\/extensible-web-apps\//);
  assert.match(helpText, /content\/posts\//);
  assert.match(helpText, /\/_fabric\/inbox/);
  assert.doesNotMatch(helpText, /"path": "index\.js"/);

  // Markdown discovery on /_fabric and /_fabric/fork
  const mdFabricRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric", {
      headers: { Accept: "text/markdown" },
    }),
    env,
  });
  assert.equal(mdFabricRes.status, 200);
  assert.match(mdFabricRes.headers.get("Content-Type"), /^text\/markdown/);
  assert.ok(mdFabricRes.headers.get("x-markdown-tokens"));
  assert.equal(mdFabricRes.headers.get("Access-Control-Allow-Origin"), "*");

  const mdForkRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/fork", {
      headers: { Accept: "text/markdown" },
    }),
    env,
  });
  assert.equal(mdForkRes.status, 200);
  assert.match(mdForkRes.headers.get("Content-Type"), /^text\/markdown/);
  assert.ok(mdForkRes.headers.get("x-markdown-tokens"));

  // JSON discovery (unauthenticated -> CORS *)
  const jsonRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric", {
      headers: { Accept: "application/json" },
    }),
    env,
  });
  const meta = await jsonRes.json();
  assert.equal(meta.version, "abc1234");
  assert.equal(meta.protocol, "https://fabric.stevekrouse.com/protocol");
  assert.equal(meta.mcp, "/_fabric/admin/mcp");
  assert.equal(meta.tools.length, 1);
  assert.equal(meta.content.essays, "/posts/");
  assert.equal(meta.content.essaysIndex, "/index.json");
  assert.equal(meta.content.recentEssays.length, 1);
  assert.equal(meta.content.recentEssays[0].url, "https://aifoc.us/extensible-web-apps/");
  assert.equal(jsonRes.headers.get("Access-Control-Allow-Origin"), "*");

  // Authenticated request omits CORS *
  const authRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric", {
      headers: { Accept: "application/json", Cookie: "aifocus_session=secret" },
    }),
    env,
  });
  assert.equal(authRes.headers.get("Access-Control-Allow-Origin"), null);

  // Scoped source listing excludes files outside scope
  const statsFilesRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/stats/_fabric/source/live"),
    env,
  });
  const statsFiles = await statsFilesRes.json();
  assert.ok(Object.hasOwn(statsFiles, "data/stats.json"));
  assert.ok(Object.hasOwn(statsFiles, "tools/stats/build.py"));
  assert.equal(Object.hasOwn(statsFiles, "README.md"), false);

  // Fetching file outside scope returns 404
  const outsideRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/stats/_fabric/source/live/README.md"),
    env,
  });
  assert.equal(outsideRes.status, 404);

  // Dataset endpoint
  const dataRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/stats/_fabric/data/live/stats"),
    env,
  });
  assert.equal(dataRes.status, 200);
  assert.equal((await dataRes.json()).updated, "2026-12-23");

  // HTML CORS guard
  assert.deepEqual(
    corsHeaders(new Request("https://aifoc.us/_fabric/code"), { isHtml: true }),
    {},
  );
});

test("applyChanges handles exact-once, multi-edit, full write, delete, and unified diff", async () => {
  assert.equal(isSafeRepoPath("README.md"), true);
  assert.equal(isSafeRepoPath("../secret.txt"), false);
  assert.equal(isSafeRepoPath(".env"), false);
  assert.equal(isSafeRepoPath(".git/config"), false);

  const reader = async (p) => SAMPLE_FILES[p] ?? null;
  const applied = await applyChanges(
    [
      { path: "README.md", old: "Line two", new: "Line 2" },
      { path: "README.md", old: "Line three", new: "Line 3" },
      { path: "docs/new.md", new: "Hello\n" },
    ],
    reader,
    SAMPLE_MANIFEST,
  );
  assert.equal(applied.touched.length, 2);
  assert.match(applied.patchText, /--- a\/README\.md/);
  assert.match(applied.patchText, /\+Line 2/);
  assert.match(applied.patchText, /--- \/dev\/null/);
  assert.match(applied.patchText, /\+\+\+ b\/docs\/new\.md/);

  // 0 matches -> 422
  await assert.rejects(
    () => applyChanges([{ path: "README.md", old: "missing", new: "x" }], reader, SAMPLE_MANIFEST),
    (err) => err.status === 422,
  );

  // 2 matches -> 422
  await assert.rejects(
    () =>
      applyChanges(
        [{ path: "README.md", old: "Line", new: "Row" }],
        reader,
        SAMPLE_MANIFEST,
      ),
    (err) => err.status === 422,
  );

  const delDiff = unifiedDiff("README.md", "old\n", null);
  assert.match(delDiff, /\+\+\+ \/dev\/null/);
});

// gh#181: the daily report tells this site's model calls from another site's by
// the `agent` rows, so a pull request's row says whether Llama Guard screened it
// (a note was proposed); without a note no model is called.
test("a pull request's agent row records whether its note was screened", async () => {
  const rows = [];
  const env = {
    READER_DB: createFakeDb(),
    ASSETS: createFakeAssets(SAMPLE_MANIFEST, SAMPLE_FILES),
    TELEMETRY: { writeDataPoint: (row) => rows.push(row) },
  };
  const submit = (body) =>
    handleFabricRequest({
      request: new Request("https://aifoc.us/_fabric/pull-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify(body),
      }),
      env,
    });
  const change = { path: "README.md", old: "Line two", new: "Line TWO" };
  assert.equal((await submit({ note: "Fix the capitalisation", base: "abc1234", changes: [change] })).status, 201);
  // No AI binding here, so the screening itself fails closed; the row still says it ran.
  assert.deepEqual(
    rows.filter((row) => row.indexes[0] === "agent").map((row) => ({ name: row.blobs[5], outcome: row.blobs[6], detail: JSON.parse(row.blobs[7]) })),
    [{ name: "pull request", outcome: "error", detail: { scope: "/", id: 1, signedIn: false, hasPatch: true, screened: true } }],
  );
  rows.length = 0;
  assert.equal((await submit({ base: "abc1234", changes: [change] })).status, 201);
  assert.deepEqual(
    rows.filter((row) => row.indexes[0] === "agent").map((row) => ({ name: row.blobs[5], outcome: row.blobs[6], detail: JSON.parse(row.blobs[7]) })),
    [{ name: "pull request", outcome: "safe", detail: { scope: "/", id: 2, signedIn: false, hasPatch: true, screened: false } }],
  );
});

test("PR submission, capability statusUrl JSON vs hardened HTML, and bidi escaping", async () => {
  const db = createFakeDb();
  const env = {
    READER_DB: db,
    ASSETS: createFakeAssets(SAMPLE_MANIFEST, SAMPLE_FILES),
  };

  // Fail closed without READER_DB
  const noDbRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/pull-requests", {
      method: "POST",
      body: JSON.stringify({ note: "no db" }),
    }),
    env: { ASSETS: env.ASSETS },
  });
  assert.equal(noDbRes.status, 503);

  // Submit PR with bidi char in note
  const note = "Update README \u202eSPOOF\nMore details here.";
  const postRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/pull-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
      body: JSON.stringify({
        note,
        base: "abc1234",
        changes: [{ path: "README.md", old: "Line two", new: "Line TWO" }],
      }),
    }),
    env,
  });
  assert.equal(postRes.status, 201);
  const created = await postRes.json();
  assert.match(created.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.match(created.statusUrl, /\/_fabric\/pull-requests\/status\/[0-9a-f-]{36}$/);
  assert.ok(!created.statusUrl.endsWith(created.id), "public_id must be distinct from capability code");

  // Non-UUID returns 404
  const badRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/pull-requests/status/not-a-uuid"),
    env,
  });
  assert.equal(badRes.status, 404);

  // JSON status polling
  const jsonStatus = await handleFabricRequest({
    request: new Request(created.statusUrl, { headers: { Accept: "application/json" } }),
    env,
  });
  assert.equal(jsonStatus.status, 200);
  assert.equal(jsonStatus.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(jsonStatus.headers.get("Cache-Control"), "no-store");
  assert.equal(jsonStatus.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await jsonStatus.json(), {
    id: 1,
    status: "open",
    version: null,
    answer: null,
    url: null,
    githubPrUrl: null,
  });

  // Markdown status view
  const mdStatus = await handleFabricRequest({
    request: new Request(created.statusUrl, {
      headers: { Accept: "text/markdown" },
    }),
    env,
  });
  assert.equal(mdStatus.status, 200);
  assert.match(mdStatus.headers.get("Content-Type"), /^text\/markdown/);
  assert.ok(mdStatus.headers.get("x-markdown-tokens"));
  assert.equal(mdStatus.headers.get("Referrer-Policy"), "no-referrer");
  const mdStatusBody = await mdStatus.text();
  assert.match(mdStatusBody, /# Fabric PR #1:/);
  assert.match(mdStatusBody, /```diff/);
  assert.match(mdStatusBody, /\+Line TWO/);

  // Browser HTML status view: strict CSP, no scripts, no CORS, bidi escaped, no owner link
  const htmlStatus = await handleFabricRequest({
    request: new Request(created.statusUrl, {
      headers: { Accept: "text/html,application/xhtml+xml" },
    }),
    env,
  });
  assert.equal(htmlStatus.status, 200);
  assert.equal(htmlStatus.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(htmlStatus.headers.get("Cache-Control"), "no-store");
  assert.equal(htmlStatus.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(htmlStatus.headers.get("Access-Control-Allow-Origin"), null);
  assert.match(htmlStatus.headers.get("Content-Security-Policy"), /default-src 'none'/);
  assert.match(htmlStatus.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  const html = await htmlStatus.text();
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /Review in \/admin\//);
  assert.match(html, /\\u\{202e\}/);
  assert.match(html, /Line TWO/);
  assert.equal(plain("a\u200bb"), "a\\u{200b}b");
});

test("inbox SSRF guard, webhook challenge, ETag/304 polling, and rate limit", async () => {
  // SSRF checks
  assert.equal(isPublicWebhookUrl("https://chaos-relay.com/hook"), true);
  assert.equal(isPublicWebhookUrl("http://chaos-relay.com/hook"), false);
  assert.equal(isPublicWebhookUrl("https://localhost/hook"), false);
  assert.equal(isPublicWebhookUrl("https://127.0.0.1/hook"), false);
  assert.equal(isPublicWebhookUrl("https://169.254.169.254/latest/meta-data"), false);
  assert.equal(isPublicWebhookUrl("https://[::1]/hook"), false);
  assert.equal(isPublicWebhookUrl("https://user:pass@example.com/hook"), false);
  assert.equal(isPublicWebhookUrl("https://example.com:8443/hook"), false);

  assert.equal(
    parseReplyTo("Hello\nReply-To: https://chaos-relay.com/hook\nThanks"),
    "https://chaos-relay.com/hook",
  );

  // Challenge verification
  const okCheck = await verifyWebhookChallenge(
    "https://chaos-relay.com/hook",
    "https://aifoc.us",
    {
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        assert.equal(body.type, "challenge");
        return new Response(JSON.stringify({ challenge: body.challenge }), { status: 200 });
      },
    },
  );
  assert.equal(okCheck.verified, true);

  const db = createFakeDb();
  const env = { READER_DB: db };
  const postRes = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "CF-Connecting-IP": "5.6.7.8" },
      body: "Question about /stats/\nReply-To: https://chaos-relay.com/hook",
    }),
    env,
    scope: "/",
    manifest: SAMPLE_MANIFEST,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      return new Response(JSON.stringify({ challenge: body.challenge }), { status: 200 });
    },
  });
  assert.equal(postRes.status, 200);
  const location = postRes.headers.get("Location");
  const etag = postRes.headers.get("ETag");
  assert.match(location, /^\/_fabric\/inbox\/[0-9a-f-]{36}$/);
  assert.ok(etag);
  const replyText = await postRes.text();
  assert.match(replyText, /Webhook verified\./);

  const threadId = location.split("/").at(-1);
  const notMod = await handleInboxGet({
    request: new Request(`https://aifoc.us${location}`, {
      headers: { "If-None-Match": etag },
    }),
    env,
    scope: "/",
    threadId,
  });
  assert.equal(notMod.status, 304);

  const threadJson = await handleInboxGet({
    request: new Request(`https://aifoc.us${location}`, {
      headers: { Accept: "application/json" },
    }),
    env,
    scope: "/",
    threadId,
  });
  assert.equal(threadJson.status, 200);
  const parsed = await threadJson.json();
  assert.equal(parsed.webhookVerified, true);
  assert.equal(parsed.messages.length, 2);
});

test("admin fabric endpoints fail closed without Access JWT", async () => {
  const env = { READER_DB: createFakeDb() };
  assert.equal(
    (await adminQueueGet({ request: new Request("https://aifoc.us/api/admin/fabric/queue"), env })).status,
    403,
  );
  assert.equal(
    (await adminPatchGet({ request: new Request("https://aifoc.us/api/admin/fabric/patch?id=1"), env })).status,
    403,
  );
  assert.equal(
    (
      await adminPrPost({
        request: new Request("https://aifoc.us/api/admin/fabric/pr", {
          method: "POST",
          headers: { Origin: "https://aifoc.us", "Content-Type": "application/json" },
          body: JSON.stringify({ id: 1, action: "closed" }),
        }),
        env,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await adminReplyPost({
        request: new Request("https://aifoc.us/api/admin/fabric/reply", {
          method: "POST",
          headers: { Origin: "https://aifoc.us", "Content-Type": "application/json" },
          body: JSON.stringify({ threadId: crypto.randomUUID(), body: "hi" }),
        }),
        env,
      })
    ).status,
    403,
  );
});

test("bearer-token /_fabric/admin/* enforces auth, no CORS, audits actions, and forwards webhooks", async () => {
  const db = createFakeDb();
  const assets = createFakeAssets(SAMPLE_MANIFEST, SAMPLE_FILES);
  const token = "test-fabric-agent-token-0123456789abcdef";

  // 503 when FABRIC_AGENT_TOKEN is unset
  const unsetRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/queue"),
    env: { READER_DB: db, ASSETS: assets },
  });
  assert.equal(unsetRes.status, 503);
  assert.equal(unsetRes.headers.get("Access-Control-Allow-Origin"), null);

  const env = {
    READER_DB: db,
    ASSETS: assets,
    FABRIC_AGENT_TOKEN: token,
    GITHUB_PR_TOKEN: "gh-dummy",
  };

  // 401 on missing or wrong bearer token
  const missingAuth = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/queue"),
    env,
  });
  assert.equal(missingAuth.status, 401);

  const wrongAuth = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/queue", {
      headers: { Authorization: "Bearer wrong-token" },
    }),
    env,
  });
  assert.equal(wrongAuth.status, 401);

  // Seed one PR and one inbox thread
  await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/pull-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      body: JSON.stringify({
        note: "Fix typo",
        base: "abc1234",
        changes: [{ path: "README.md", old: "Line two", new: "Line 2" }],
      }),
    }),
    env,
  });

  const forwarded = [];
  const inboxRes = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "CF-Connecting-IP": "9.9.9.9" },
      body: "Hello from test\nReply-To: https://chaos-relay.com/hook",
    }),
    env: { ...env, FABRIC_AGENT_WEBHOOK_URL: "https://chaos-relay.com/relay" },
    scope: "/",
    manifest: SAMPLE_MANIFEST,
    fetchImpl: async (url, opts) => {
      if (url === "https://chaos-relay.com/hook") {
        const b = JSON.parse(opts.body);
        return new Response(JSON.stringify({ challenge: b.challenge }), { status: 200 });
      }
      forwarded.push({ url, source: opts.headers["X-Webhook-Source"], body: JSON.parse(opts.body) });
      return new Response('{"ok":true}', { status: 200 });
    },
  });
  assert.equal(inboxRes.status, 200);
  const threadId = inboxRes.headers.get("Location").split("/").at(-1);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].source, "aifoc.us-fabric");
  assert.equal(forwarded[0].body.type, "fabric_inbox");
  assert.equal(forwarded[0].body.threadId, threadId);

  // SSRF guard blocks private relay URLs
  assert.equal(
    await forwardToAgentWebhook(
      { FABRIC_AGENT_WEBHOOK_URL: "http://127.0.0.1/hook" },
      { type: "fabric_pr" },
    ),
    false,
  );

  // GET /_fabric/admin/queue with valid token
  const qRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/queue", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    env,
  });
  assert.equal(qRes.status, 200);
  assert.equal(qRes.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(qRes.headers.get("Cache-Control"), "no-store");
  assert.equal(qRes.headers.get("Referrer-Policy"), "no-referrer");
  const q = await qRes.json();
  assert.equal(q.actor, "agent:fabric");
  assert.equal(q.githubConfigured, true);
  assert.equal(q.pulls.length, 1);
  assert.equal(q.threads.length, 1);

  // GET /_fabric/admin/patch
  const patchRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/patch?id=1", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    env,
  });
  assert.equal(patchRes.status, 200);
  assert.match(await patchRes.text(), /\+Line 2/);

  // POST /_fabric/admin/pr (close)
  const prRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/pr", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: 1, action: "closed" }),
    }),
    env,
  });
  assert.equal(prRes.status, 200);
  assert.equal((await prRes.json()).status, "closed");

  // POST /_fabric/admin/reply
  const replyRes = await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/admin/reply", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ threadId, body: "Thanks for writing in.", role: "agent" }),
    }),
    env,
  });
  assert.equal(replyRes.status, 200);
  const replyData = await replyRes.json();
  assert.equal(replyData.ok, true);
  assert.equal(replyData.role, "agent");
  assert.equal(db._data.adminActions.length, 2);

  // The agent token can never post as the owner, by default or on request.
  for (const extra of [{}, { role: "owner" }]) {
    const res = await handleFabricRequest({
      request: new Request("https://aifoc.us/_fabric/admin/reply", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ threadId, body: "Another reply.", ...extra }),
      }),
      env,
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).role, "agent");
  }
});

test("code browser HTML emits #fabric-status and versioned script, and fabric-code.js reuses #fabric-status", async () => {
  const res = renderCodeBrowserHtml({
    origin: "https://aifoc.us",
    scope: "/",
    manifest: {
      version: "abc1234",
      scopes: { "/": { label: "aifoc.us (whole site)" } },
    },
  });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="fabric-status"/);
  assert.match(html, /class="fabric-banner".*Human view of an agent interface/);
  assert.match(html, /href="\/_fabric"/);
  assert.match(html, /href="\/_fabric\/source\/live"/);
  assert.match(html, /href="\/_fabric\/data\/live"/);
  assert.match(html, /https:\/\/fabric\.stevekrouse\.com\/protocol/);
  assert.match(html, /\.fabric-list button\[aria-current="true"\] \{ background: var\(--link\); color: #fff; font-weight: 600; \}/);
  assert.match(html, /<script type="module" src="\/js\/fabric-code\.js\?v=abc1234"><\/script>/);

  const clientSrc = fs.readFileSync(
    path.resolve("static/js/fabric-code.js"),
    "utf8",
  );
  assert.match(clientSrc, /app\.querySelector\("#fabric-status"\)/);
  assert.doesNotMatch(clientSrc, /app\.append\(statusLine,\s*tabsBar/);
  assert.match(clientSrc, /if \(!statusLine\.isConnected\) app\.append\(statusLine\);/);
  assert.doesNotMatch(clientSrc, /\.slice\(0,\s*300\)/);
  assert.match(clientSrc, /let fileFilter = "";/);
  assert.match(clientSrc, /syncSidebarScroll/);
  assert.match(clientSrc, /getBoundingClientRect\(\)/);
  assert.match(clientSrc, /loadFile\(currentPath, \{ updateUrl: false, forceCenter: true \}\)/);
  assert.match(clientSrc, /const btn = ev\.currentTarget;/);
  assert.doesNotMatch(clientSrc, /\/admin\/#fabric/);
  assert.match(clientSrc, /Messages are saved for Paul to review\./);

  const inboxSrc = fs.readFileSync(
    path.resolve("functions/_lib/fabric/inbox.js"),
    "utf8",
  );
  assert.doesNotMatch(inboxSrc, /stored for Paul to review in \/admin\/#fabric/);
  assert.match(inboxSrc, /saved for Paul to review\./);
});

test("security: blocks sensitive write paths and restricts automated GitHub PR paths", async () => {
  const blocked = [
    ".github/workflows/ci.yml",
    "package.json",
    "package-lock.json",
    "wrangler.toml",
    "static/_headers",
    "tools/fabric-build.mjs",
    "tools/csp-hashes.mjs",
    "functions/_lib/access.js",
    "functions/api/admin/queue.js",
    "migrations/0020_bad.sql",
    "workers/mailer/index.js",
  ];
  for (const p of blocked) {
    assert.equal(isWritableRepoFile(p), false, `expected blocked: ${p}`);
    await assert.rejects(
      () =>
        applyChanges(
          [{ path: p, new: "x" }],
          async () => "",
          { files: {} },
        ),
      (err) => err.status === 400,
    );
  }

  assert.equal(isSafeGithubPrPath("content/posts/hello.md"), true);
  assert.equal(isSafeGithubPrPath("README.md"), true);
  assert.equal(isSafeGithubPrPath("functions/_lib/reader.js"), false);
  assert.equal(isSafeGithubPrPath("assets/js/admin-fabric.js"), false);

  const ghRes = await openGithubPr(
    { GITHUB_PR_TOKEN: "tok" },
    {
      id: 99,
      note: "bad",
      scope: "/",
      base_version: "abc",
      changes_json: JSON.stringify([{ path: "functions/_lib/reader.js", new: "bad" }]),
    },
    { version: "abc", files: {} },
    async () => "",
    { fetchImpl: () => { throw new Error("must not call GitHub"); } },
  );
  assert.equal(ghRes.ok, false);
  assert.equal(ghRes.status, 403);
});

test("openGithubPr branches from the deployed commit, so newer commits on main are not reverted", async () => {
  const commit = "a".repeat(40);
  const pr = {
    id: 7,
    note: "fix typo",
    scope: "/",
    base_version: "abc",
    changes_json: JSON.stringify([{ path: "content/posts/a.md", old: "typo", new: "fixed" }]),
  };
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const path = new URL(url).pathname.replace("/repos/PaulKinlan/aifocus", "");
    calls.push({ path, body: opts.body ? JSON.parse(opts.body) : null });
    const data = path.startsWith("/git/commits/") ? { tree: { sha: "deployed-tree" } } : { sha: "new", html_url: "https://github.com/x" };
    return new Response(JSON.stringify(data), { status: 200 });
  };
  const files = { "content/posts/a.md": "hash" };
  const res = await openGithubPr({ GITHUB_PR_TOKEN: "tok" }, pr, { version: "abc", commit, files }, async () => "a typo\n", { fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(calls[0].path, `/git/commits/${commit}`);
  assert.equal(calls.some((c) => c.path.includes("heads/main")), false);
  assert.equal(calls.find((c) => c.path === "/git/trees").body.base_tree, "deployed-tree");
  assert.deepEqual(calls.find((c) => c.path === "/git/commits").body.parents, [commit]);
  assert.equal(calls.find((c) => c.path === "/pulls").body.base, "main");

  // Without a recorded commit there is no safe base, so nothing is sent to GitHub.
  const noCommit = await openGithubPr({ GITHUB_PR_TOKEN: "tok" }, pr, { version: "abc", files }, async () => "a typo\n", {
    fetchImpl: () => { throw new Error("must not call GitHub"); },
  });
  assert.equal(noCommit.status, 503);
});

test("security: agent bearer token cannot invoke github_pr or merged", async () => {
  const db = createFakeDb();
  const manifest = { version: "abc1234", files: {}, tools: [], datasets: {}, scopes: {} };
  const token = "secret-agent-token-xyz";
  const env = {
    READER_DB: db,
    ASSETS: createFakeAssets(manifest, {}),
    FABRIC_AGENT_TOKEN: token,
    GITHUB_PR_TOKEN: "ghp_test",
  };
  await db.prepare(
    `INSERT INTO fabric_pull_requests (code, scope, base_version, note, changes_json, patch_text, screen, author_name, ip_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind("11111111-1111-1111-1111-111111111111", "/", "abc1234", "note", "[]", "", "safe", null, "ip1", Date.now(), Date.now()).run();

  for (const forbiddenAction of ["github_pr", "merge_git", "merged"]) {
    const res = await handleFabricRequest({
      request: new Request("https://aifoc.us/_fabric/admin/pr", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: 1, action: forbiddenAction }),
      }),
      env,
    });
    assert.equal(res.status, 403, `expected 403 for ${forbiddenAction}`);
  }
});

test("agent MCP tools accept only an Access service token and keep the agent's limits", async () => {
  resetAccessCache();
  const { sign, fetchImpl } = await makeSigner();
  const db = createFakeDb();
  const env = {
    READER_DB: db,
    ASSETS: createFakeAssets(SAMPLE_MANIFEST, SAMPLE_FILES),
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    FABRIC_ACCESS_AUD: "agent-aud",
    GITHUB_PR_TOKEN: "ghp_test",
  };
  const claims = { aud: ["agent-aud"], iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, common_name: "abc.access", sub: "" };
  const agent = await sign(claims);
  const post = async (token, body, { headers = {}, e = env } = {}) => {
    const request = new Request("https://aifoc.us/_fabric/admin/mcp", {
      method: "POST",
      headers: { ...(token ? { "Cf-Access-Jwt-Assertion": token } : {}), ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    });
    return handleFabricAdminMcp({ request, env: e, fetchImpl });
  };
  const ping = { method: "ping" };

  assert.equal((await post(agent, ping)).status, 200);
  const notification = await handleFabricAdminMcp({
    request: new Request("https://aifoc.us/_fabric/admin/mcp", {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": agent },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    }),
    env,
    fetchImpl,
  });
  assert.equal(notification.status, 202);
  assert.ok(notification.headers.get("Strict-Transport-Security"), "security headers on the empty reply (#127)");
  assert.equal((await post(null, ping)).status, 403);
  assert.equal((await post(null, ping, { headers: { Authorization: "Bearer x" } })).status, 403);
  assert.equal((await post(await sign({ ...claims, aud: [AUD] }), ping)).status, 403, "a token for /admin/");
  assert.equal((await post(await sign({ ...claims, common_name: undefined, email: "p@example.com" }), ping)).status, 403);
  assert.equal((await post(await sign({ ...claims, exp: 1 }), ping)).status, 403);
  assert.equal((await post(agent, ping, { headers: { Origin: "https://aifoc.us" } })).status, 403);
  assert.equal((await post(agent, ping, { e: { ...env, FABRIC_ACCESS_AUD: undefined } })).status, 404);
  // The agent's token does not sign it in to /admin/.
  const adminRequest = new Request("https://aifoc.us/api/admin/queue", { headers: { "Cf-Access-Jwt-Assertion": agent } });
  assert.equal(await verifyAccess(adminRequest, env, { fetchImpl }), null);
  // The router sends the path here, not to the bearer-token API.
  const routed = await handleFabricRequest({ request: new Request("https://aifoc.us/_fabric/admin/mcp", { method: "POST" }), env });
  assert.equal(routed.status, 403);

  await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/pull-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      body: JSON.stringify({ note: "Fix typo", base: "abc1234", changes: [{ path: "README.md", old: "Line two", new: "Line 2" }] }),
    }),
    env,
  });
  const inbox = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", { method: "POST", headers: { "CF-Connecting-IP": "9.9.9.9" }, body: "Hello" }),
    env,
    scope: "/",
    manifest: SAMPLE_MANIFEST,
  });
  const conversation = inbox.headers.get("Location").split("/").at(-1);

  const call = async (name, args = {}) => {
    const { result } = await (await post(agent, { method: "tools/call", params: { name, arguments: args } })).json();
    return { error: Boolean(result.isError), data: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
  };
  assert.equal((await call("read_inbox")).data.conversations[0].messages[0].body, "Hello");
  const listed = (await call("list_prs")).data.pulls;
  assert.equal(listed.length, 1);
  assert.equal("code" in listed[0], false, "the sender's private status code stays private");
  assert.match((await call("read_pr", { id: 1 })).data.patch, /\+Line 2/);
  assert.equal((await call("read_pr", { id: 9 })).error, true);
  assert.equal((await call("reply", { conversation, body: "Thanks", role: "owner" })).data.role, "agent");
  for (const status of ["merged", "accepted", "github_pr", "list"]) {
    assert.equal((await call("set_pr_status", { id: 1, status })).error, true, status);
  }
  assert.equal((await call("set_pr_status", { id: 1, status: "closed" })).data.status, "closed");
  assert.equal(db._data.adminActions.length, 2);
});

test("security: outbound webhook self-origin block, response cap, failed host cap, and HMAC signing", async () => {
  assert.equal(
    isPublicWebhookUrl("https://aifoc.us/hook", { forbiddenHosts: ["aifoc.us", "aifocus.pages.dev"] }),
    false,
  );
  assert.equal(
    isPublicWebhookUrl("https://sub.aifocus.pages.dev/hook", { forbiddenHosts: ["aifoc.us", "aifocus.pages.dev"] }),
    false,
  );
  assert.equal(
    isPublicWebhookUrl("https://example.org/hook", { forbiddenHosts: ["aifoc.us", "aifocus.pages.dev"] }),
    true,
  );

  // Oversized challenge response (> 4 KB)
  const bigChallenge = await verifyWebhookChallenge(
    "https://example.org/hook",
    "https://aifoc.us",
    {
      fetchImpl: async () =>
        new Response("a".repeat(5000), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    },
  );
  assert.equal(bigChallenge.verified, false);
  assert.equal(bigChallenge.reason, "response_too_large");

  // 5 failed challenges block further outbound attempts for that host
  const db = createFakeDb();
  const manifest = { version: "v1", files: {}, tools: [], datasets: {}, scopes: {} };
  const env = { READER_DB: db };
  let fetchCalls = 0;
  const failingFetch = async () => {
    fetchCalls++;
    return new Response("no", { status: 500 });
  };
  for (let i = 0; i < 6; i++) {
    const res = await handleInboxPost({
      request: new Request("https://aifoc.us/_fabric/inbox", {
        method: "POST",
        headers: { "CF-Connecting-IP": `203.0.113.${i + 10}` },
        body: "Hello\nReply-To: https://bad-host.example/hook",
      }),
      env,
      scope: "/",
      manifest,
      fetchImpl: failingFetch,
    });
    assert.equal(res.status, 200);
  }
  assert.equal(fetchCalls, 5);
  for (const t of db._data.threads.values()) {
    assert.equal(t.reply_to_webhook, null);
    assert.equal(t.reply_to_verified, 0);
  }

  // Verified webhook gets HMAC-SHA256 fabric-signature header on reply
  let receivedChallenge = "";
  let sentBody = "";
  let sentSig = "";
  const okRes = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.5" },
      body: "Hi\nReply-To: https://good-host.example/hook",
    }),
    env,
    scope: "/",
    manifest,
    fetchImpl: async (_url, opts) => {
      const payload = JSON.parse(opts.body);
      receivedChallenge = payload.challenge;
      return new Response(JSON.stringify({ challenge: payload.challenge }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const loc = okRes.headers.get("Location");
  const threadId = loc.split("/").at(-1);
  const replyOut = await replyToFabricThread({
    db,
    origin: "https://aifoc.us",
    actor: "paul@example.com",
    threadId,
    body: "Signed reply",
    role: "owner",
    fetchImpl: async (_url, opts) => {
      sentBody = opts.body;
      sentSig = opts.headers["fabric-signature"];
      return new Response("ok", { status: 200 });
    },
  });
  assert.equal(replyOut.webhookDelivered, true);
  assert.equal(sentSig, `sha256=${await hmacSha256Hex(receivedChallenge, sentBody)}`);

  // Queue never exposes reply_to_secret or raw changes_json
  const queue = await fetchFabricQueue(db, env);
  assert.equal("reply_to_secret" in queue.threads[0], false);
});

test("webhook guard: a trailing dot does not hide a blocked host (#121)", () => {
  const forbiddenHosts = ["aifoc.us", "aifocus.pages.dev"];
  for (const host of ["localhost.", "foo.internal.", "aifoc.us.", "x.aifocus.pages.dev.", "localhost.."]) {
    assert.equal(isPublicWebhookUrl(`https://${host}/hook`, { forbiddenHosts }), false, host);
  }
  assert.equal(isPublicWebhookUrl("https://example.com./hook", { forbiddenHosts }), true);
});

test("security: inbox enforces per-thread message cap and global AI daily cap", async () => {
  const db = createFakeDb();
  const manifest = { version: "v1", files: {}, tools: [], datasets: {}, scopes: {} };
  let aiCalls = 0;
  const env = {
    READER_DB: db,
    AI: {
      run: async () => {
        aiCalls++;
        return { response: "AI answer" };
      },
    },
  };

  // Exhaust global AI budget (100/day)
  for (let i = 0; i < 100; i++) {
    db._data.rateEvents.push({
      bucket: "inbox_ai_global",
      ip_hash: "global",
      created_at: Date.now(),
    });
  }
  const firstRes = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.20" },
      body: "Question after AI budget exhausted",
    }),
    env,
    scope: "/",
    manifest,
  });
  assert.equal(firstRes.status, 200);
  assert.equal(aiCalls, 0);
  assert.match(await firstRes.text(), /saved for Paul to review/);

  const threadId = firstRes.headers.get("Location").split("/").at(-1);
  // Fill thread to 40 messages
  while (db._data.messages.filter((m) => m.thread_id === threadId).length < 40) {
    db._data.messages.push({
      id: db._data.messages.length + 1000,
      thread_id: threadId,
      role: "visitor",
      body: "m",
      created_at: Date.now(),
    });
  }
  const cappedRes = await handleInboxPost({
    request: new Request(`https://aifoc.us/_fabric/inbox/${threadId}`, {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.21" },
      body: "One too many",
    }),
    env,
    scope: "/",
    manifest,
    threadId,
  });
  assert.equal(cappedRes.status, 429);
});

test("security: scoped PR rejects out-of-scope paths and fabric-build excludes secrets", async () => {
  const manifest = {
    version: "v1",
    files: { "content/posts/a.md": "a".repeat(64) },
    tools: [],
    datasets: {},
    scopes: {
      "/stats": { label: "stats", description: "stats", matchPrefixes: ["data/stats", "layouts/stats/"] },
    },
  };
  assert.equal(isPathInScope(manifest, "/stats", "data/stats.json"), true);
  assert.equal(isPathInScope(manifest, "/stats", "content/posts/a.md"), false);

  const db = createFakeDb();
  const res = await handleFabricRequest({
    request: new Request("https://aifoc.us/stats/_fabric/pull-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.55" },
      body: JSON.stringify({
        note: "out of scope edit",
        base: "v1",
        changes: [{ path: "content/posts/a.md", new: "nope" }],
      }),
    }),
    env: { READER_DB: db, ASSETS: createFakeAssets(manifest, {}) },
  });
  assert.equal(res.status, 403);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fabric-sec-"));
  const pub = path.join(tmp, "public");
  try {
    fs.writeFileSync(path.join(tmp, "README.md"), "# hi\n");
    fs.writeFileSync(path.join(tmp, ".npmrc"), "//registry.npmjs.org/:_authToken=secret\n");
    fs.writeFileSync(path.join(tmp, "server.pem"), "PEM\n");
    fs.writeFileSync(path.join(tmp, "private.key"), "KEY\n");
    fs.mkdirSync(path.join(tmp, ".wrangler"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".wrangler", "state.json"), "{}\n");
    const built = buildFabricManifest(tmp, pub);
    assert.ok(built.files["README.md"]);
    assert.equal(built.files[".npmrc"], undefined);
    assert.equal(built.files["server.pem"], undefined);
    assert.equal(built.files["private.key"], undefined);
    assert.equal(built.files[".wrangler/state.json"], undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("unifiedDiff output applies with git for any mix of line endings and final newlines", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fabric-diff-"));
  try {
    // Small fixed-seed generator, so a failure can be reproduced.
    let seed = 7;
    const rand = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const randomText = () => {
      const eol = rand(4) === 0 ? "\r\n" : "\n";
      const lines = Array.from({ length: rand(14) }, () => `line ${rand(6)}`);
      return lines.join(eol) + (lines.length && rand(2) ? eol : "");
    };
    const cases = [
      ["a\nb\nc", "a\nB\nc"],
      ["a\nb", "a\nb\nc"],
      ["a\nb", "a\nb\n"],
      ["a\nb\n", "a\nb"],
      ["a\r\nb\r\n", "a\r\nB\r\n"],
      [null, "x"],
      ["x", null],
      [null, ""],
      ["", null],
      ["", "x"],
    ];
    for (let i = 0; i < 80; i++) cases.push([randomText(), randomText()]);

    const patches = [];
    cases.forEach(([before, after], i) => {
      if (before !== null) fs.writeFileSync(path.join(dir, `f${i}.txt`), before);
      patches.push(unifiedDiff(`f${i}.txt`, before, after));
    });
    // One combined patch, as applyChanges() builds it.
    fs.writeFileSync(path.join(dir, "all.patch"), patches.filter(Boolean).join("\n"));
    execFileSync("git", ["apply", "--whitespace=nowarn", "all.patch"], { cwd: dir });
    cases.forEach(([before, after], i) => {
      const file = path.join(dir, `f${i}.txt`);
      const got = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      assert.equal(got, after, `case ${i}: ${JSON.stringify([before, after])}`);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createEnv() {
  return {
    READER_DB: createFakeDb(),
    ASSETS: createFakeAssets(SAMPLE_MANIFEST, SAMPLE_FILES),
  };
}

test("submissions respond before the agent webhook answers, and its events are signed", async () => {
  const token = "agent-token";
  const env = {
    ...createEnv(),
    FABRIC_AGENT_TOKEN: token,
    FABRIC_AGENT_WEBHOOK_URL: "https://relay.example.com/hook",
  };
  const realFetch = globalThis.fetch;
  const sent = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  globalThis.fetch = async (url, opts) => {
    if (String(url) !== "https://relay.example.com/hook") return realFetch(url, opts);
    sent.push(opts);
    await gate;
    return new Response("ok");
  };
  try {
    for (const [route, type] of [["pull-requests", "fabric_pr"], ["inbox", "fabric_inbox"]]) {
      const background = [];
      const res = await handleFabricRequest({
        request: new Request(`https://aifoc.us/_fabric/${route}`, {
          method: "POST",
          headers: { "Content-Type": "text/plain", "CF-Connecting-IP": "9.9.9.1" },
          body: "Please fix a typo",
        }),
        env,
        waitUntil: (work) => background.push(work),
      });
      assert.ok(res.ok, route);
      assert.equal(background.length, 1);
      release();
      await Promise.all(background);
      const { headers, body } = sent.at(-1);
      const event = JSON.parse(body);
      assert.equal(event.type, type);
      assert.ok(event.eventId && Number.isFinite(Date.parse(event.sentAt)));
      assert.equal(headers["fabric-signature"], `sha256=${await hmacSha256Hex(token, body)}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the admin queue shows invisible characters, and the .patch download stays exact", async () => {
  const env = createEnv();
  const db = env.READER_DB;
  const hidden = "a\u202eb\u061cc\u00add\u{e0101}e";
  await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/pull-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.2" },
      body: JSON.stringify({ note: hidden, changes: [{ path: "content/new.md", new: hidden }] }),
    }),
    env,
  });
  await handleFabricRequest({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "CF-Connecting-IP": "9.9.9.2" },
      body: hidden,
    }),
    env,
  });
  const shown = "a\\u{202e}b\\u{61c}c\\u{ad}d\\u{e0101}e";
  const queue = await fetchFabricQueue(db, env);
  assert.equal(queue.pulls[0].note, shown);
  assert.ok(queue.pulls[0].patch_preview.includes(shown));
  assert.equal(queue.threads[0].messages[0].body, shown);
  assert.ok((await fetchFabricPatch(db, 1)).patch_text.includes(hidden));
});

test("wrangler enables global_fetch_strictly_public and webhook challenge errors redact query tokens", async () => {
  const wranglerToml = fs.readFileSync(path.join(process.cwd(), "wrangler.toml"), "utf8");
  assert.match(
    wranglerToml,
    /^\s*compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"[^\]]*\]/m,
  );

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    const res = await verifyWebhookChallenge(
      "https://chaos-relay.com/webhook/chan-1?token=secret-tok-123",
      "https://aifoc.us",
      {
        fetchImpl: async () => {
          throw new TypeError("fetch failed for https://chaos-relay.com/webhook/chan-1?token=secret-tok-123");
        },
      },
    );
    assert.deepEqual(res, { verified: false, reason: "request_failed" });
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /chaos-relay\.com/);
  assert.doesNotMatch(warnings[0], /secret-tok-123/);
  assert.match(warnings[0], /\?\[redacted\]/);

  let seenRedirect = null;
  const redirectRes = await verifyWebhookChallenge(
    "https://chaos-relay.com/webhook/chan-1",
    "https://aifoc.us",
    {
      fetchImpl: async (_url, opts) => {
        seenRedirect = opts.redirect;
        return new Response(null, { status: 302, headers: { Location: "https://evil.example/hook" } });
      },
    },
  );
  assert.equal(seenRedirect, "manual");
  assert.deepEqual(redirectRes, { verified: false, reason: "http_302" });
});

test("buildFabricManifest emits _fabric-grounding.json with docs, essays, labs, and skips secret/dot files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fabric-grounding-"));
  const pub = path.join(root, "public");
  try {
    fs.mkdirSync(path.join(root, "docs", "fabric-grounding"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "docs", "fabric-grounding", "01-overview.md"),
      "<!-- internal note -->\n# Overview\nPublic Fabric grounding note.",
    );
    fs.writeFileSync(
      path.join(root, "docs", "fabric-grounding", ".hidden.md"),
      "should be skipped",
    );
    fs.writeFileSync(
      path.join(root, "docs", "fabric-grounding", "api.secret.md"),
      "should be skipped",
    );
    fs.mkdirSync(path.join(pub, "labs"), { recursive: true });
    fs.writeFileSync(
      path.join(pub, "index.json"),
      JSON.stringify({
        articles: [
          {
            title: "Building a browser",
            url: "https://aifoc.us/building-a-browser-at-runtime/",
            date: "2026-12-11",
            summary: "<p>Runtime synthesis &amp; environments.</p>",
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(pub, "labs", "index.json"),
      JSON.stringify({
        labs: [
          {
            title: "Browser Environment Broker",
            url: "https://aifoc.us/labs/delegated-authority/browser-environment-broker/",
            track: "delegated-authority",
            description: "Reference broker lab.",
          },
        ],
      }),
    );
    fs.mkdirSync(path.join(root, "content", "stats"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "content", "stats", "_index.md"),
      "---\ntitle: \"stats\"\n---\n",
    );
    fs.writeFileSync(
      path.join(root, "content", "stats", "2026-12-23.md"),
      "---\ntitle: \"claude code commit surge\"\ndescription: \"Commits up 13%, tokens up 73%.\"\nrun_date: \"2026-12-23\"\n---\nBody.",
    );
    fs.mkdirSync(path.join(root, "content", "browser-changes"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "content", "browser-changes", "_index.md"),
      "---\ntitle: \"browser changes\"\n---\n",
    );
    fs.writeFileSync(
      path.join(root, "content", "browser-changes", "2026-w51.md"),
      "---\ntitle: \"mozilla backs webmcp\"\ndescription: \"WebMCP moves to window.toolManager.\"\nweek: \"2026-w51\"\ndate: 2026-12-21T07:00:00Z\n---\nBody.",
    );
    fs.mkdirSync(path.join(root, "static"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "static", "tool.html"),
      "<title>Demo Tool</title>",
    );

    buildFabricManifest(root, pub);
    const grounding = JSON.parse(
      fs.readFileSync(path.join(pub, "_fabric-grounding.json"), "utf8"),
    );
    assert.equal(grounding.docs.length, 1);
    assert.equal(grounding.docs[0].name, "01-overview.md");
    assert.doesNotMatch(grounding.docs[0].content, /internal note/);
    assert.match(grounding.docs[0].content, /Public Fabric grounding note/);
    assert.equal(grounding.essays.length, 1);
    assert.equal(grounding.essays[0].summary, "Runtime synthesis & environments.");
    assert.equal(grounding.labs.length, 1);
    assert.equal(grounding.labs[0].track, "delegated-authority");
    assert.equal(grounding.statsReports.length, 1);
    assert.equal(grounding.statsReports[0].date, "2026-12-23");
    assert.equal(grounding.statsReports[0].url, "https://aifoc.us/stats/2026-12-23/");
    assert.equal(grounding.browserChanges.length, 1);
    assert.equal(grounding.browserChanges[0].week, "2026-w51");
    assert.equal(grounding.browserChanges[0].url, "https://aifoc.us/browser-changes/2026-w51/");
    assert.equal(grounding.tools.length, 1);

    const staticPromptA = buildStaticSystemPrompt({
      systemPrompt: "BASE",
      pack: grounding,
      manifest: { version: grounding.version },
      corpusConfigured: true,
    });
    const staticPromptB = buildStaticSystemPrompt({
      systemPrompt: "BASE",
      pack: grounding,
      manifest: { version: grounding.version },
      corpusConfigured: true,
    });
    assert.equal(staticPromptA, staticPromptB);
    assert.match(staticPromptA, /## Stats Reports Catalog \(\/stats\/\)/);
    assert.match(staticPromptA, /2026-12-23 \| claude code commit surge \| https:\/\/aifoc\.us\/stats\/2026-12-23\//);
    assert.match(staticPromptA, /## Browser Changes Weekly Catalog \(\/browser-changes\/\)/);
    assert.match(staticPromptA, /2026-w51 \| mozilla backs webmcp \| https:\/\/aifoc\.us\/browser-changes\/2026-w51\//);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("inbox strips Reply-To secrets, isolates threads, grounds via split retrieval, and uses DeepSeek with fallback", async () => {
  assert.equal(
    stripReplyToLines("Reply-To: https://chaos-relay.com/webhook/abc?token=secret-999\n\nHello Paul"),
    "Hello Paul",
  );
  assert.equal(
    sanitizeSearchQuery(
      "Reply-To: https://chaos-relay.com/webhook/abc?token=secret-999\nEmail me at foo@bar.com with aif_agent_xyz123 about https://aifoc.us/in-browser-ai-router/?q=1",
      [{ role: "agent", body: "POISONED_PRIOR_AGENT_REPLY" }],
    ).includes("secret-999"),
    false,
  );
  assert.equal(
    sanitizeSearchQuery("why?", [
      { role: "visitor", body: "Port Authority MessagePort routing" },
      { role: "agent", body: "POISONED_PRIOR_AGENT_REPLY" },
    ]),
    "Port Authority MessagePort routing why?",
  );
  assert.equal(
    extractAiText({
      choices: [
        {
          message: {
            content: "<think>internal thought</think>\nFinal grounded answer.",
            reasoning_content: "should be ignored",
          },
        },
      ],
    }),
    "Final grounded answer.",
  );

  // Verify DeepSeek primary call uses static KV-cache prefix, bumped max_tokens,
  // reasoning_effort, and executes parallel read-only tool calls across rounds.
  const aiCalls = [];
  const corpusQueries = [];
  const assets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === "/_fabric-grounding.json") {
        return new Response(
          JSON.stringify({
            version: "testver",
            scopes: {},
            datasets: { stats: { description: "Web stats" } },
            tools: [{ name: "Port Authority Flow", url: "/port-authority-flow.html" }],
            essays: [
              {
                title: "in-browser LLM router",
                url: "https://aifoc.us/in-browser-ai-router/",
                date: "2026-12-03",
                summary: "Brokered MessagePort LLM router.",
              },
            ],
            labs: [],
            docs: [
              {
                name: "01-site.md",
                path: "docs/fabric-grounding/01-site.md",
                content: "GROUNDING_DOC_SENTINEL: Cloudflare Pages + D1 + R2.",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (p === "/in-browser-ai-router/index.md") {
        return new Response("# In-browser AI Router\nMARKDOWN_PAGE_SENTINEL", { status: 200 });
      }
      if (p === "/_fabric-src/hash-inbox.txt") {
        return new Response("SOURCE_FILE_SENTINEL", { status: 200 });
      }
      if (p === "/_fabric-src/hash-stats.txt") {
        return new Response('{"visits":42}', { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    },
  };

  const manifestWithSrc = {
    ...SAMPLE_MANIFEST,
    files: { "functions/_lib/fabric/inbox.js": "hash-inbox" },
    datasets: {
      stats: {
        path: "data/stats.json",
        hash: "hash-stats",
        contentType: "application/json",
        description: "Web stats",
      },
    },
  };
  const envDeepSeek = {
    ASSETS: assets,
    AI_SEARCH_PUBLIC_URL: "https://search.example.test",
    CORPUS_AI_SEARCH_PUBLIC_URL: "https://corpus.example.test",
    AI: {
      async run(model, input) {
        aiCalls.push({ model, input: structuredClone(input) });
        if (aiCalls.length === 1) {
          return {
            choices: [
              {
                message: {
                  content: "",
                  reasoning_content: "need to read sources",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "read_page",
                        arguments: JSON.stringify({ path: "https://aifoc.us/in-browser-ai-router/" }),
                      },
                    },
                    {
                      id: "call_2",
                      type: "function",
                      function: {
                        name: "search_corpus",
                        arguments: JSON.stringify({
                          query: "agent brokers ?token=secret-777",
                          source: "bluesky",
                        }),
                      },
                    },
                    {
                      id: "call_3",
                      type: "function",
                      function: {
                        name: "read_source_file",
                        arguments: JSON.stringify({ path: "functions/_lib/fabric/inbox.js" }),
                      },
                    },
                    {
                      id: "call_4",
                      type: "function",
                      function: {
                        name: "read_dataset",
                        arguments: JSON.stringify({ name: "stats" }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        return {
          choices: [
            {
              message: {
                content: "<think>checking</think>Grounded DeepSeek reply.",
                reasoning_content: "hidden reasoning",
              },
            },
          ],
        };
      },
    },
  };

  const reply = await generateGroundedReply({
    env: envDeepSeek,
    origin: "https://aifoc.us",
    scope: "/",
    manifest: manifestWithSrc,
    history: [
      { role: "visitor", body: "Earlier question in this thread" },
      { role: "agent", body: "Earlier agent reply" },
    ],
    message: "Compare the router and recent bluesky posts.",
    fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      corpusQueries.push({ url: String(url), body });
      return new Response(
        JSON.stringify({
          chunks: [
            {
              item: { key: "bluesky/2026-12.md" },
              score: 0.91,
              text: "BLUESKY_CORPUS_SENTINEL",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  assert.equal(reply, "Grounded DeepSeek reply.");
  assert.equal(aiCalls.length, 2);
  assert.equal(aiCalls[0].model, DEFAULT_INBOX_MODEL);
  assert.equal(aiCalls[0].input.max_tokens, DEFAULT_INBOX_MAX_TOKENS);
  assert.equal(aiCalls[0].input.reasoning_effort, DEFAULT_INBOX_REASONING_EFFORT);
  assert.deepEqual(aiCalls[0].input.tools, INBOX_TOOLS);
  assert.equal(aiCalls[0].input.tool_choice, "auto");

  // System prompt & tools must remain byte-identical across tool rounds
  assert.equal(aiCalls[0].input.messages[0].content, aiCalls[1].input.messages[0].content);
  assert.match(aiCalls[0].input.messages[0].content, /GROUNDING_DOC_SENTINEL/);
  assert.doesNotMatch(aiCalls[0].input.messages[0].content, /Earlier question in this thread/);

  // Tool results appended cleanly as role: "tool"
  const round2ToolMsgs = aiCalls[1].input.messages.filter((m) => m.role === "tool");
  assert.equal(round2ToolMsgs.length, 4);
  const combinedToolOutput = round2ToolMsgs.map((m) => m.content).join("\n");
  assert.match(combinedToolOutput, /MARKDOWN_PAGE_SENTINEL/);
  assert.match(combinedToolOutput, /BLUESKY_CORPUS_SENTINEL/);
  assert.match(combinedToolOutput, /SOURCE_FILE_SENTINEL/);
  assert.equal(JSON.parse(round2ToolMsgs[3].content).preview, '{"visits":42}');
  assert.equal(corpusQueries.length, 1);
  assert.match(corpusQueries[0].url, /^https:\/\/corpus\.example\.test\/search$/);
  assert.doesNotMatch(corpusQueries[0].body.messages[0].content, /secret-777/);
  assert.deepEqual(corpusQueries[0].body.ai_search_options.retrieval.filters, { folder: "bluesky/" });

  // Tool security guards
  const badPage = await executeInboxTool(
    "read_page",
    { path: "/admin/fabric/" },
    { env: envDeepSeek, origin: "https://aifoc.us", manifest: manifestWithSrc },
  );
  assert.match(badPage.error, /disallowed/i);
  const badSrc = await executeInboxTool(
    "read_source_file",
    { path: ".env" },
    { env: envDeepSeek, origin: "https://aifoc.us", manifest: manifestWithSrc },
  );
  assert.match(badSrc.error, /allowlist/i);
  const unconfiguredCorpus = await executeInboxTool(
    "search_corpus",
    { query: "agents" },
    { env: { ASSETS: assets }, origin: "https://aifoc.us", manifest: manifestWithSrc },
  );
  assert.equal(unconfiguredCorpus.configured, false);

  // Verify fallback to Llama 3.3 when DeepSeek fails (dynamic context on user msg, static system prefix)
  const fallbackModels = [];
  const fallbackInputs = [];
  const fallbackReply = await generateGroundedReply({
    env: {
      ASSETS: assets,
      AI: {
        async run(model, input) {
          fallbackModels.push(model);
          fallbackInputs.push(input);
          if (model === DEFAULT_INBOX_MODEL) throw new Error("model unavailable");
          return { response: "Llama fallback reply." };
        },
      },
    },
    origin: "https://aifoc.us",
    scope: "/",
    manifest: SAMPLE_MANIFEST,
    history: [],
    message: "Tell me about https://aifoc.us/in-browser-ai-router/",
  });
  assert.deepEqual(fallbackModels, [DEFAULT_INBOX_MODEL, FALLBACK_INBOX_MODEL]);
  assert.equal(fallbackReply, "Llama fallback reply.");
  assert.match(fallbackInputs[1].messages.at(-1).content, /MARKDOWN_PAGE_SENTINEL/);
  assert.equal(fallbackInputs[0].messages[0].content, fallbackInputs[1].messages[0].content);

  // Verify handleInboxPost strips Reply-To secret, keeps byte-identical static system prefix across threads, and isolates threads
  const db = createFakeDb();
  const forwarded = [];
  const threadMessages = [];
  const envPost = {
    READER_DB: db,
    ASSETS: assets,
    FABRIC_AGENT_WEBHOOK_URL: "https://owner-relay.example/hook",
    AI: {
      async run(model, input) {
        threadMessages.push(structuredClone(input.messages));
        return { choices: [{ message: { content: "ok" } }] };
      },
    },
  };
  const postA = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "CF-Connecting-IP": "1.2.3.4" },
      body: "Reply-To: https://chaos-relay.com/webhook/abc?token=secret-999\n\nTHREAD_A_PRIVATE_SENTINEL",
    }),
    env: envPost,
    scope: "/",
    manifest: SAMPLE_MANIFEST,
    fetchImpl: async (url, opts) => {
      const payload = JSON.parse(opts.body);
      if (payload.type === "challenge") {
        return new Response(JSON.stringify({ challenge: payload.challenge }), { status: 200 });
      }
      forwarded.push(payload);
      return new Response("ok", { status: 200 });
    },
  });
  assert.equal(postA.status, 200);
  assert.match(await postA.text(), /Webhook verified\./);
  const threadAId = postA.headers.get("Location").split("/").at(-1);
  const threadAGet = await handleInboxGet({
    request: new Request(`https://aifoc.us/_fabric/inbox/${threadAId}`, {
      headers: { Accept: "application/json" },
    }),
    env: envPost,
    scope: "/",
    threadId: threadAId,
  });
  const threadAData = await threadAGet.json();
  assert.equal(threadAData.webhookVerified, true);
  assert.equal(threadAData.messages[0].body, "THREAD_A_PRIVATE_SENTINEL");
  assert.doesNotMatch(threadAData.messages[0].body, /secret-999/);
  assert.equal(forwarded.length, 1);
  assert.doesNotMatch(JSON.stringify(forwarded[0]), /secret-999/);

  const postB = await handleInboxPost({
    request: new Request("https://aifoc.us/_fabric/inbox", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "CF-Connecting-IP": "1.2.3.4" },
      body: "Fresh thread B question",
    }),
    env: envPost,
    scope: "/",
    manifest: SAMPLE_MANIFEST,
    fetchImpl: async () => new Response("ok", { status: 200 }),
  });
  assert.equal(postB.status, 200);
  assert.doesNotMatch(JSON.stringify(threadMessages[1]), /THREAD_A_PRIVATE_SENTINEL/);
  // Prefix cache invariant: identical system prompt across two totally different threads
  assert.equal(threadMessages[0][0].content, threadMessages[1][0].content);
});

test("corpus-sync parsers handle RSS, Bluesky, X archive, and skip secret/dot files", () => {
  const rss = parseRssFeed(
    `<rss><channel><item><title>Hello &amp; Web</title><link>https://paul.kinlan.me/hello/</link><pubDate>Mon, 01 Dec 2026 00:00:00 GMT</pubDate><description><![CDATA[<p>Body <b>text</b>.</p>]]></description></item></channel></rss>`,
  );
  assert.equal(rss.length, 1);
  assert.equal(rss[0].title, "Hello & Web");
  assert.equal(rss[0].body, "Body text .");

  const bsky = formatBlueskyPosts(
    [
      {
        post: {
          uri: "at://did:plc:me/app.bsky.feed.post/abc123",
          author: { handle: "paul.kinlan.me" },
          record: { text: "Original post", createdAt: "2026-12-05T10:00:00Z" },
        },
      },
      {
        reason: { $type: "app.bsky.feed.defs#reasonRepost" },
        post: {
          uri: "at://did:plc:other/app.bsky.feed.post/repost1",
          author: { handle: "other.example" },
          record: { text: "Reposted", createdAt: "2026-12-06T10:00:00Z" },
        },
      },
      {
        post: {
          uri: "at://did:plc:me/app.bsky.feed.post/reply1",
          author: { handle: "paul.kinlan.me" },
          record: {
            text: "Reply to someone else",
            createdAt: "2026-12-07T10:00:00Z",
            reply: { parent: { uri: "at://did:plc:other/app.bsky.feed.post/p1" } },
          },
        },
      },
    ],
    "paul.kinlan.me",
  );
  assert.equal(bsky.size, 1);
  const bskyMd = bsky.get("bluesky/2026-12.md");
  assert.match(bskyMd, /Original post/);
  assert.match(bskyMd, /https:\/\/bsky\.app\/profile\/paul\.kinlan\.me\/post\/abc123/);
  assert.doesNotMatch(bskyMd, /Reposted|Reply to someone else/);

  const xMap = parseXArchiveJs(
    `window.YTD.tweets.part0 = [{"tweet":{"id_str":"999","created_at":"Tue Dec 08 12:00:00 +0000 2026","full_text":"Shipping web stuff"}},{"tweet":{"id_str":"1000","created_at":"Tue Dec 08 13:00:00 +0000 2026","full_text":"RT @someone: noise"}}]`,
    "PaulKinlan",
  );
  const xMd = xMap.get("x/2026-12.md");
  assert.match(xMd, /Shipping web stuff/);
  assert.match(xMd, /https:\/\/x\.com\/PaulKinlan\/status\/999/);
  assert.doesNotMatch(xMd, /noise/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-docs-"));
  const src = path.join(tmp, "src");
  const out = path.join(tmp, "out");
  try {
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "notes.md"), "public doc");
    fs.writeFileSync(path.join(src, ".hidden.md"), "skip");
    fs.writeFileSync(path.join(src, "my.secret.txt"), "skip");
    const staged = stageLocalDocs(src, out);
    assert.deepEqual(staged, ["docs/notes.md"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseToolCallsFromMessage executes DeepSeek DSML tool markup and strips it from visitor text", async () => {
  const dsml = `<｜DSML｜ calls>
<｜DSML｜ invoke name="search_corpus">
<｜DSML｜ parameter name="query" string="true">describe what you want</｜DSML｜ parameter>
<｜DSML｜ parameter name="limit" string="false">5</｜DSML｜ parameter>
</｜DSML｜ invoke>
<｜DSML｜ invoke name="read_page">
<｜DSML｜ parameter name="url" string="true">https://aifoc.us/wat-the-heck/</｜DSML｜ parameter>
</｜DSML｜ invoke>
</｜DSML｜ calls>`;

  const calls = parseToolCallsFromMessage({ content: dsml }, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].function.name, "search_corpus");
  assert.deepEqual(JSON.parse(calls[0].function.arguments), {
    query: "describe what you want",
    limit: 5,
  });
  assert.equal(calls[1].function.name, "read_page");
  assert.deepEqual(JSON.parse(calls[1].function.arguments), {
    url: "https://aifoc.us/wat-the-heck/",
  });
  assert.equal(stripDsmlMarkup(dsml), "");
  assert.equal(extractAiText({ choices: [{ message: { content: dsml } }] }), "");

  let round = 0;
  const reply = await generateGroundedReply({
    env: {
      ASSETS: {
        async fetch(req) {
          const p = new URL(req.url).pathname;
          if (p === "/wat-the-heck/index.md") {
            return new Response("# wat the heck\nWAT_SENTINEL", { status: 200 });
          }
          return new Response("not found", { status: 404 });
        },
      },
      CORPUS_BUCKET: {
        async list() {
          return { objects: [{ key: "paul-kinlan-me/describing-sites.md", uploaded: new Date().toISOString() }] };
        },
        async get() {
          return {
            async text() {
              return "DESCRIBING_SITES_SENTINEL describe what you want and generate the site";
            },
          };
        },
      },
      AI: {
        async run(model, input) {
          round += 1;
          if (round === 1) return { choices: [{ message: { content: dsml } }] };
          const toolOut = input.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n");
          assert.match(toolOut, /WAT_SENTINEL/);
          assert.match(toolOut, /DESCRIBING_SITES_SENTINEL/);
          return { choices: [{ message: { content: "Clean grounded DSML-recovered reply." } }] };
        },
      },
    },
    origin: "https://aifoc.us",
    scope: "/",
    manifest: SAMPLE_MANIFEST,
    history: [{ role: "agent", body: dsml }],
    message: "Connect describing sites and wat the heck.",
  });

  assert.equal(reply, "Clean grounded DSML-recovered reply.");
});

test("a scoped fork page lists only that scope's datasets, and every link works", async () => {
  const manifest = {
    ...SAMPLE_MANIFEST,
    datasets: {
      stats: { path: "data/stats.json", scope: "/stats", description: "S" },
      topics: { path: "data/topics.json", scope: "/browser-changes", description: "T" },
    },
  };
  const page = (scope, accept) => handleFabricRequest({
    request: new Request(`https://aifoc.us${scope}/_fabric/fork`, { headers: { Accept: accept } }),
    env: { ASSETS: createFakeAssets(manifest, SAMPLE_FILES) },
  }).then((res) => res.text());
  const html = await page("/stats", "text/html");
  assert.deepEqual([...html.matchAll(/href="([^"]*\/data\/live\/[^"]+)"/g)].map((m) => m[1]), ["/stats/_fabric/data/live/stats"]);
  const markdown = await page("/stats", "text/markdown");
  assert.match(markdown, /- stats: https:\/\/aifoc\.us\/stats\/_fabric\/data\/live\/stats/);
  assert.doesNotMatch(markdown, /topics/);
  assert.match(await page("/stats", "text/markdown;q=0.5, text/html;q=0.9"), /^<!doctype html>/);

  // /_fabric/fork points at self-hosted Cloudflare Artifacts Git when ARTIFACTS is bound,
  // and falls back to GitHub otherwise.
  const forkWith = async (env, accept) =>
    handleFabricRequest({
      request: new Request("https://aifoc.us/_fabric/fork", { headers: { Accept: accept } }),
      env,
    }).then((res) => res.text());
  const noGitEnv = { ASSETS: createFakeAssets(manifest, SAMPLE_FILES) };
  const gitEnv = { ...noGitEnv, ARTIFACTS: {} };

  assert.match(await forkWith(gitEnv, "text/html"), /git clone https:\/\/aifoc\.us\/_fabric\/git aifocus/);
  assert.match(await forkWith(gitEnv, "text/html"), /Cloudflare Artifacts/);
  assert.match(await forkWith(gitEnv, "text/markdown"), /git clone https:\/\/aifoc\.us\/_fabric\/git aifocus/);
  assert.match(await forkWith(gitEnv, "text/markdown"), /synced mirror at https:\/\/github\.com\/PaulKinlan\/aifocus\.git/);

  assert.match(await forkWith(noGitEnv, "text/html"), /git clone https:\/\/github\.com\/PaulKinlan\/aifocus\.git/);
  assert.doesNotMatch(await forkWith(noGitEnv, "text/html"), /Cloudflare Artifacts/);
  assert.match(await forkWith(noGitEnv, "text/markdown"), /git clone https:\/\/github\.com\/PaulKinlan\/aifocus\.git/);
});

test("PR review comments keep PR open, append history, enforce human-only auth, and notify Reply-To webhook", async () => {
  const db = createFakeDb();
  const env = { READER_DB: db };
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO fabric_pull_requests (public_id, code, scope, base_version, note, changes_json, patch_text, screen, author_name, author_user_id, author_agent_id, author_agent_name, ip_hash, created_at, updated_at, reply_to_webhook, reply_to_secret)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      "pub-pr-1",
      "code-pr-1",
      "/",
      "abc1234",
      "Fix wording in post",
      JSON.stringify([{ path: "content/posts/hello.md", old: "old", new: "new" }]),
      "--- a/content/posts/hello.md\n+++ b/content/posts/hello.md\n@@ -1 +1 @@\n-old\n+new",
      "safe",
      "Visitor",
      null,
      null,
      null,
      "hash1",
      now,
      now,
      "https://chaos-relay.com/pr-hook",
      "secret-pr-1",
    )
    .run();

  await db
    .prepare(
      `INSERT INTO fabric_pull_requests (public_id, code, scope, base_version, note, changes_json, patch_text, screen, author_name, author_user_id, author_agent_id, author_agent_name, ip_hash, created_at, updated_at, reply_to_webhook, reply_to_secret)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      "pub-pr-2",
      "code-pr-2",
      "/",
      "abc1234",
      "Touch protected worker",
      JSON.stringify([{ path: "src/worker.js", old: "a", new: "b" }]),
      "--- a/src/worker.js\n+++ b/src/worker.js\n@@ -1 +1 @@\n-a\n+b",
      "safe",
      "Visitor",
      null,
      null,
      null,
      "hash2",
      now,
      now,
      "https://chaos-relay.com/unverified",
      null,
    )
    .run();

  const q = await fetchFabricQueue(db, env);
  const pr1 = q.pulls.find((p) => p.id === 1);
  const pr2 = q.pulls.find((p) => p.id === 2);
  assert.deepEqual(pr1.changed_paths, ["content/posts/hello.md"]);
  assert.equal(pr1.can_auto_commit, true);
  assert.equal(pr1.has_reply_to, 1);
  assert.equal("changes_json" in pr1, false);
  assert.deepEqual(pr2.changed_paths, ["src/worker.js"]);
  assert.equal(pr2.can_auto_commit, false);
  assert.equal(pr2.has_reply_to, 0);

  // Empty comment rejected
  const empty = await mutateFabricPr({
    db,
    env,
    origin: "https://aifoc.us",
    actor: "paul@aifoc.us",
    id: 1,
    action: "comment",
    answer: "   ",
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.status, 400);

  // Agents cannot send owner review comments
  const agentBlocked = await mutateFabricPr({
    db,
    env,
    origin: "https://aifoc.us",
    actor: "agent:fabric",
    id: 1,
    action: "comment",
    answer: "Looks good",
    byAgent: true,
  });
  assert.equal(agentBlocked.ok, false);
  assert.equal(agentBlocked.status, 403);

  const delivered = [];
  const fakeFetch = async (url, opts) => {
    delivered.push({ url, sig: opts.headers["fabric-signature"], body: JSON.parse(opts.body) });
    return new Response('{"ok":true}', { status: 200 });
  };

  // First comment leaves PR open and delivers signed webhook
  const c1 = await mutateFabricPr({
    db,
    env,
    origin: "https://aifoc.us",
    actor: "paul@aifoc.us",
    id: 1,
    action: "comment",
    answer: "Could you tighten the intro?",
    fetchImpl: fakeFetch,
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.status, "open");
  assert.equal(c1.answer, "Could you tighten the intro?");
  assert.equal(c1.webhookDelivered, true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].url, "https://chaos-relay.com/pr-hook");
  assert.match(delivered[0].sig, /^sha256=[0-9a-f]{64}$/);
  assert.match(delivered[0].body.text, /Review comment on pull request #1:/);
  assert.match(delivered[0].body.text, /Could you tighten the intro\?/);

  // Second comment appends instead of overwriting
  const c2 = await mutateFabricPr({
    db,
    env,
    origin: "https://aifoc.us",
    actor: "paul@aifoc.us",
    id: 1,
    action: "comment",
    answer: "Also double-check the link.",
    fetchImpl: fakeFetch,
  });
  assert.equal(c2.ok, true);
  assert.equal(c2.status, "open");
  assert.equal(c2.answer, "Could you tighten the intro?\n\n---\n\nAlso double-check the link.");
  assert.ok(db._data.adminActions.some((a) => a.params.includes("fabric_pr_comment") && a.params.includes("fabric_pr:1")));

  // Closing with a final note appends to previous comments
  const closed = await mutateFabricPr({
    db,
    env,
    origin: "https://aifoc.us",
    actor: "paul@aifoc.us",
    id: 1,
    action: "closed",
    answer: "Merged manually instead.",
    fetchImpl: fakeFetch,
  });
  assert.equal(closed.ok, true);
  assert.equal(closed.status, "closed");
  const updatedRow = await db.prepare("SELECT * FROM fabric_pull_requests WHERE id = ?").bind(1).first();
  assert.equal(
    updatedRow.answer,
    "Could you tighten the intro?\n\n---\n\nAlso double-check the link.\n\n---\n\nMerged manually instead.",
  );
  assert.equal(delivered.length, 3);
  assert.match(delivered[2].body.text, /Pull request #1 was closed without being merged\./);
});
