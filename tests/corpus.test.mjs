import test from "node:test";
import assert from "node:assert/strict";
import { resetAccessCache } from "../functions/_lib/access.js";
import {
  extractArticleFromHtml,
  isHighValueArticle,
  isValidCorpusKey,
  parseSitemapXml,
  sanitizeCorpusKey,
} from "../functions/_lib/fabric/corpus-parsers.js";
import { executeInboxTool } from "../functions/_lib/fabric/grounding.js";
import {
  onRequestDelete as corpusDelete,
  onRequestGet as corpusGet,
  onRequestPost as corpusPost,
} from "../functions/api/admin/corpus/index.js";
import { handleCorpusSync } from "../functions/api/admin/corpus/sync.js";
import { AUD, TEAM, makeSigner } from "./helpers/reader-fixtures.mjs";

function createFakeR2() {
  const store = new Map();
  return {
    store,
    async put(key, value, options = {}) {
      let bytes;
      if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      else bytes = new TextEncoder().encode(String(value ?? ""));
      store.set(key, {
        bytes,
        size: bytes.byteLength,
        uploaded: new Date().toISOString(),
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
      });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.size,
        uploaded: entry.uploaded,
        async text() {
          return new TextDecoder().decode(entry.bytes);
        },
      };
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "", limit = 100 } = {}) {
      const objects = [];
      for (const [key, entry] of store.entries()) {
        if (prefix && !key.startsWith(prefix)) continue;
        objects.push({ key, size: entry.size, uploaded: entry.uploaded });
        if (objects.length >= limit) break;
      }
      return { objects, truncated: false };
    },
  };
}

test("corpus key sanitization rejects traversal, dotfiles, secrets, and disallowed extensions", () => {
  assert.equal(sanitizeCorpusKey("docs", "My Reference Note.MD"), "docs/my-reference-note.md");
  assert.equal(sanitizeCorpusKey("docs", "notes"), "docs/notes.md");
  assert.equal(sanitizeCorpusKey("docs", "../etc/passwd.md"), null);
  assert.equal(sanitizeCorpusKey("docs", ".env.md"), null);
  assert.equal(sanitizeCorpusKey("docs", "api.secret.txt"), null);
  assert.equal(sanitizeCorpusKey("docs", "shell.exe"), null);
  assert.equal(sanitizeCorpusKey("private", "note.md"), null);

  assert.equal(isValidCorpusKey("docs/hello.md"), true);
  assert.equal(isValidCorpusKey("bluesky/2026-12.md"), true);
  assert.equal(isValidCorpusKey("docs/../secret.md"), false);
  assert.equal(isValidCorpusKey("docs/.hidden.md"), false);
  assert.equal(isValidCorpusKey("other/file.md"), false);
});

test("/api/admin/corpus enforces Access + same-origin, supports JSON/multipart upload, list, delete, and R2 search fallback", async () => {
  resetAccessCache();
  const { sign, fetchImpl: jwksFetch } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = jwksFetch;
  try {
    const bucket = createFakeR2();
    const env = {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      CORPUS_BUCKET: bucket,
      CORPUS_AI_SEARCH_INSTANCE: "aifocus-corpus",
    };
    const token = await sign({
      aud: AUD,
      iss: `https://${TEAM}`,
      exp: Math.floor(Date.now() / 1000) + 600,
      email: "paul@aifoc.us",
    });
    const auth = { "Cf-Access-Jwt-Assertion": token };

    // Fails closed without Access
    assert.equal(
      (await corpusGet({ request: new Request("https://aifoc.us/api/admin/corpus"), env })).status,
      403,
    );

    // Same-origin required on POST
    assert.equal(
      (
        await corpusPost({
          request: new Request("https://aifoc.us/api/admin/corpus", {
            method: "POST",
            headers: {
              ...auth,
              Origin: "https://evil.example",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ source: "docs", title: "Bad", content: "nope" }),
          }),
          env,
        })
      ).status,
      403,
    );

    // Rejects secret filename
    assert.equal(
      (
        await corpusPost({
          request: new Request("https://aifoc.us/api/admin/corpus", {
            method: "POST",
            headers: {
              ...auth,
              Origin: "https://aifoc.us",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ source: "docs", filename: "my.secret.md", content: "nope" }),
          }),
          env,
        })
      ).status,
      400,
    );

    // JSON note upload
    const noteRes = await corpusPost({
      request: new Request("https://aifoc.us/api/admin/corpus", {
        method: "POST",
        headers: {
          ...auth,
          Origin: "https://aifoc.us",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          source: "docs",
          title: "Voicebox Architecture",
          content: "CORPUS_R2_FALLBACK_SENTINEL sandbox-probe/1 and MessagePort brokers.",
        }),
      }),
      env,
    });
    assert.equal(noteRes.status, 201);
    const noteData = await noteRes.json();
    assert.equal(noteData.key, "docs/voicebox-architecture.md");

    // Multipart file upload
    const fd = new FormData();
    fd.append("source", "docs");
    fd.append("file", new File(["Plain reference text."], "Ref Notes.txt", { type: "text/plain" }));
    const mpRes = await corpusPost({
      request: new Request("https://aifoc.us/api/admin/corpus", {
        method: "POST",
        headers: { ...auth, Origin: "https://aifoc.us" },
        body: fd,
      }),
      env,
    });
    assert.equal(mpRes.status, 201);
    const mpData = await mpRes.json();
    assert.equal(mpData.key, "docs/ref-notes.txt");

    // List objects
    const listRes = await corpusGet({
      request: new Request("https://aifoc.us/api/admin/corpus", { headers: auth }),
      env,
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.bucketBound, true);
    assert.equal(listData.total, 2);
    assert.equal(listData.countsBySource.docs, 2);

    // Instant R2 keyword fallback when AI Search returns 0 chunks
    const toolRes = await executeInboxTool(
      "search_corpus",
      { query: "Voicebox sandbox-probe", source: "docs" },
      { env },
    );
    assert.equal(toolRes.configured, true);
    assert.equal(toolRes.fallback, "r2_recent");
    assert.equal(toolRes.results.length, 1);
    assert.match(toolRes.results[0].text, /CORPUS_R2_FALLBACK_SENTINEL/);

    // Delete object
    const delRes = await corpusDelete({
      request: new Request("https://aifoc.us/api/admin/corpus", {
        method: "DELETE",
        headers: {
          ...auth,
          Origin: "https://aifoc.us",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: "docs/ref-notes.txt" }),
      }),
      env,
    });
    assert.equal(delRes.status, 200);
    assert.equal(bucket.store.has("docs/ref-notes.txt"), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("/api/admin/corpus/sync pulls paul.kinlan.me, bluesky, public URLs (SSRF-guarded), and x-digest", async () => {
  resetAccessCache();
  const { sign, fetchImpl: jwksFetch } = await makeSigner();
  const realFetch = globalThis.fetch;
  globalThis.fetch = jwksFetch;
  try {
    const bucket = createFakeR2();
    const env = {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      CORPUS_BUCKET: bucket,
    };
    const token = await sign({
      aud: AUD,
      iss: `https://${TEAM}`,
      exp: Math.floor(Date.now() / 1000) + 600,
      email: "paul@aifoc.us",
    });
    const headers = {
      "Cf-Access-Jwt-Assertion": token,
      Origin: "https://aifoc.us",
      "Content-Type": "application/json",
    };

    // paul.kinlan.me RSS fallback
    const pkmRes = await handleCorpusSync({
      request: new Request("https://aifoc.us/api/admin/corpus/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({ source: "paul-kinlan-me", limit: 5 }),
      }),
      env,
      fetchImpl: async (url) => {
        if (String(url).endsWith("index.json")) return new Response("not found", { status: 404 });
        return new Response(
          `<rss><channel><item><title>SLICE the Web</title><link>https://paul.kinlan.me/slice-the-web/</link><pubDate>Mon, 01 Dec 2026 00:00:00 GMT</pubDate><description>Sandboxed web apps.</description></item></channel></rss>`,
          { status: 200, headers: { "Content-Type": "application/rss+xml" } },
        );
      },
    });
    assert.equal(pkmRes.status, 200);
    const pkmData = await pkmRes.json();
    assert.equal(pkmData.synced, 1);
    assert.equal(bucket.store.has("paul-kinlan-me/slice-the-web.md"), true);

    // Bluesky feed
    const bskyRes = await handleCorpusSync({
      request: new Request("https://aifoc.us/api/admin/corpus/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({ source: "bluesky", handle: "paul.kinlan.me", maxPages: 1 }),
      }),
      env,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            feed: [
              {
                post: {
                  uri: "at://did:plc:me/app.bsky.feed.post/xyz",
                  author: { handle: "paul.kinlan.me" },
                  record: { text: "Testing corpus sync", createdAt: "2026-12-20T09:00:00Z" },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });
    assert.equal(bskyRes.status, 200);
    assert.equal(bucket.store.has("bluesky/2026-12.md"), true);

    // URL pull SSRF check
    const badUrlRes = await handleCorpusSync({
      request: new Request("https://aifoc.us/api/admin/corpus/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({ source: "url", url: "http://127.0.0.1/secret" }),
      }),
      env,
    });
    assert.equal(badUrlRes.status, 400);

    // URL pull valid HTTPS HTML
    const urlRes = await handleCorpusSync({
      request: new Request("https://aifoc.us/api/admin/corpus/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({ source: "url", url: "https://example.org/spec" }),
      }),
      env,
      fetchImpl: async () =>
        new Response("<html><head><title>Example Spec</title></head><body><p>Spec body.</p></body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
    });
    assert.equal(urlRes.status, 201);
    const urlData = await urlRes.json();
    assert.match(urlData.key, /^docs\/example-org-spec\.md$/);

    // X monthly digest upload
    const xRes = await handleCorpusSync({
      request: new Request("https://aifoc.us/api/admin/corpus/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({
          source: "x-digest",
          handle: "PaulKinlan",
          month: "2026-12",
          markdown: "# X posts — @PaulKinlan (2026-12)\n\nHello X.",
        }),
      }),
      env,
    });
    assert.equal(xRes.status, 201);
    assert.equal(bucket.store.has("x/2026-12.md"), true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("parseSitemapXml filters out pre-2009 and taxonomy URLs; extractArticleFromHtml extracts article text", () => {
  const xml = `<urlset>
    <url><loc>https://paul.kinlan.me/</loc><lastmod>2026-08-01T10:00:00+00:00</lastmod></url>
    <url><loc>https://paul.kinlan.me/tags/web/</loc><lastmod>2026-08-01T10:00:00+00:00</lastmod></url>
    <url><loc>https://paul.kinlan.me/old-2008-post/</loc><lastmod>2008-12-31T00:00:00+00:00</lastmod></url>
    <url><loc>https://paul.kinlan.me/launching-frienddeck/</loc><lastmod>2009-01-17T00:00:00+00:00</lastmod></url>
    <url><loc>https://paul.kinlan.me/cool-uris-dont-change-hosting-does/</loc><lastmod>2026-08-01T10:00:00+00:00</lastmod></url>
  </urlset>`;
  const entries = parseSitemapXml(xml, { since: "2009-01-01", host: "paul.kinlan.me" });
  assert.deepEqual(entries, [
    { url: "https://paul.kinlan.me/cool-uris-dont-change-hosting-does/", date: "2026-08-01" },
    { url: "https://paul.kinlan.me/launching-frienddeck/", date: "2009-01-17" },
  ]);

  const parsed = extractArticleFromHtml(
    "<html><head><title>My Essay - Tales of a Developer Advocate</title></head><body><nav>Menu noise</nav><article><p>Real body text.</p></article><footer>Footer noise</footer></body></html>",
  );
  assert.equal(parsed.title, "My Essay");
  assert.equal(parsed.body, "Real body text.");
});

test("isHighValueArticle filters test stubs, short captions, thin links, and TODO stubs while keeping essays", () => {
  const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
  assert.deepEqual(
    isHighValueArticle({ slug: "notification-test", body: "Query String Parameters" }).keep,
    false,
  );
  assert.deepEqual(
    isHighValueArticle({ slug: "testing-file-share-target", body: words(27) }).keep,
    false,
  );
  assert.deepEqual(
    isHighValueArticle({ slug: "sunset-over-tokyo", body: words(16) }).keep,
    false,
  );
  assert.deepEqual(
    isHighValueArticle({ slug: "2025-03-21-rainbow-shadow", body: `Link: Rainbow ${words(60)}` }).keep,
    false,
  );
  assert.deepEqual(
    isHighValueArticle({ slug: "2020-web", body: `TODO: update this ${words(60)}` }).keep,
    false,
  );
  assert.equal(
    isHighValueArticle({ slug: "performance-and-resiliencestress-testing-third-parties", body: words(278) }).keep,
    true,
  );
  assert.equal(
    isHighValueArticle({ slug: "2025-06-06-ai-focus", body: `Link: AI Focus ${words(270)}` }).keep,
    true,
  );
});
