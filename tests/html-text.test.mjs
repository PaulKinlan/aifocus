// Shared HTML helpers (functions/_lib/html.js) and the callers that turn remote
// HTML into text.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { decodeEntities, escapeHtml } from "../functions/_lib/html.js";
import { htmlToText } from "../functions/_lib/reader.js";
import { extractArticleFromHtml, parseRssFeed, stripHtmlToText } from "../functions/_lib/fabric/corpus-parsers.js";
import { parseMailIndex } from "../tools/browser-changes/lib.mjs";

const root = new URL("..", import.meta.url);

test("escapeHtml covers text and both attribute quotes, and is defined once", () => {
  assert.equal(escapeHtml(`<a href="x" title='y'>&`), "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;");
  assert.equal(escapeHtml(null), "");
  const definitions = globSync("functions/**/*.js", { cwd: root })
    .filter((file) => /function escapeHtml\(/.test(readFileSync(new URL(file, root), "utf8")));
  assert.deepEqual(definitions, ["functions/_lib/html.js"]);
});

test("invalid numeric references become U+FFFD instead of throwing", () => {
  for (const ref of ["&#x110000;", "&#99999999;", "&#xD800;", "&#0;", `&#${"9".repeat(400)};`]) {
    assert.equal(decodeEntities(ref), "\ufffd", ref);
    assert.equal(htmlToText(`<p>${ref}</p>`), "\ufffd", ref);
  }
  assert.equal(htmlToText("<p>&#x1F600; &#8212;</p>"), "😀 —");
  const index = '<h2 class="heading">Monday, 7 December 2026</h2><li><a id="msg1" href="0001.html">Hi &#x110000;</a> <span class="messages-list-author">A</span>';
  assert.equal(parseMailIndex(index, "https://lists.example/").at(0)?.subject, "Hi \ufffd");
});

test("references are decoded one level", () => {
  assert.equal(decodeEntities("&amp;lt; &amp;#39; &unknown;"), "&lt; &#39; &unknown;");
});

test("markup shown as text survives tag stripping", () => {
  assert.equal(
    stripHtmlToText("<p>Use &lt;script&gt;alert(1)&lt;/script&gt; in HTML</p>"),
    "Use <script>alert(1)</script> in HTML",
  );
  assert.equal(stripHtmlToText("<p>Escaped &lt;div&gt;tag&lt;/div&gt; here</p>"), "Escaped <div>tag</div> here");
  assert.equal(stripHtmlToText("<script>x()</script><p>a &amp;lt; b</p>"), "a &lt; b");
  assert.equal(
    extractArticleFromHtml("<title>T</title><article><p>Code: &lt;b&gt; done</p></article>").body,
    "Code: <b> done",
  );
});

test("feeds: escaped and CDATA bodies both keep code examples", () => {
  const feed = (body) => `<item><title>T</title><link>https://x.test/?a=1&amp;b=2</link><description>${body}</description></item>`;
  const escaped = parseRssFeed(feed("&lt;p&gt;Use &amp;lt;dialog&amp;gt; now&lt;/p&gt;"))[0];
  assert.equal(escaped.body, "Use <dialog> now");
  assert.equal(escaped.url, "https://x.test/?a=1&b=2");
  assert.equal(parseRssFeed(feed("<![CDATA[<p>Use &lt;dialog&gt; now</p>]]>"))[0].body, "Use <dialog> now");
});
