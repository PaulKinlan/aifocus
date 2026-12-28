// Content negotiation shared by the middleware and the Fabric endpoints.
import test from "node:test";
import assert from "node:assert/strict";
import { negotiate } from "../functions/_lib/accept.js";
import { prefersMarkdown } from "../functions/_middleware.js";

const ask = (accept, offered) => negotiate(new Request("https://aifoc.us/", { headers: accept ? { Accept: accept } : {} }), offered);
const ALL = ["json", "html", "markdown", "text"];

test("middleware: Markdown only when named and ranked above HTML", () => {
  assert.equal(prefersMarkdown("text/markdown"), true);
  assert.equal(prefersMarkdown("text/markdown, text/html;q=0.9"), true);
  assert.equal(prefersMarkdown("text/markdown;q=0"), false);
  assert.equal(prefersMarkdown("text/markdown;q=0, text/html"), false);
  assert.equal(prefersMarkdown("text/markdown;q=0.5, text/html;q=0.9"), false);
  assert.equal(prefersMarkdown("*/*"), false);
  assert.equal(prefersMarkdown(null), false);
});

test("negotiate picks the highest quality and skips refused types", () => {
  assert.equal(ask("text/html, application/json;q=0", ALL), "html");
  assert.equal(ask("application/json;q=0", ALL), null);
  assert.equal(ask("text/markdown;q=0.5, text/html;q=0.9", ALL), "html");
  assert.equal(ask("application/json;q=0.2, text/plain", ALL), "text");
  assert.equal(ask("text/markdown; charset=utf-8; Q=0.4, text/plain;q=0.3", ALL), "markdown");
});

test("negotiate only considers what the endpoint offers", () => {
  assert.equal(ask("text/html, application/json;q=0.5", ["json", "text"]), "json");
  assert.equal(ask("text/html", ["json", "text"]), null);
});

test("ties: JSON first, then the order the client listed", () => {
  assert.equal(ask("text/html, application/json", ALL), "json");
  assert.equal(ask("text/markdown, text/html, */*", ALL), "markdown");
  assert.equal(ask("text/html, text/markdown", ALL), "html");
  assert.equal(ask("", ALL), null);
  assert.equal(ask("*/*", ALL), null);
});
