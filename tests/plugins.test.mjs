import test from "node:test";
import assert from "node:assert/strict";
import { compose, withPageLink } from "../functions/_lib/plugins.js";

test("compose runs the first plugin outermost, and next(changed) reaches only the rest", async () => {
  const seen = [];
  const note = (name) => async (request, context, next) => {
    seen.push(`${name} ${new URL(request.url).pathname}`);
    const response = await next();
    seen.push(`${name} back`);
    return response;
  };
  const rename = () => (request, context, next) => next(new Request("https://aifoc.us/b"));
  const handle = compose([note("one"), rename(), note("two"), (request, { word }) => new Response(word)]);
  const response = await handle(new Request("https://aifoc.us/a"), { word: "hi" });
  assert.equal(await response.text(), "hi");
  assert.deepEqual(seen, ["one /a", "two /b", "two back", "one back"]);
});

test("a plugin can answer without the rest", async () => {
  const handle = compose([() => new Response("mine"), () => assert.fail("reached the site")]);
  assert.equal(await (await handle(new Request("https://aifoc.us/"), {})).text(), "mine");
});

test("withPageLink marks pages and their Markdown once, and leaves other files alone", () => {
  const html = new Response("x", { headers: { "Content-Type": "text/html" } });
  const linked = withPageLink(html, "/_fabric", "fabric");
  assert.equal(linked.headers.get("Link"), '</_fabric>; rel="fabric"');
  assert.equal(withPageLink(linked, "/_fabric", "fabric"), linked);
  const markdown = new Response("x", { headers: { "x-markdown-tokens": "1" } });
  assert.equal(withPageLink(markdown, "/_fabric", "fabric").headers.get("Link"), '</_fabric>; rel="fabric"');
  const css = new Response("x", { headers: { "Content-Type": "text/css" } });
  assert.equal(withPageLink(css, "/_fabric", "fabric"), css);
});
