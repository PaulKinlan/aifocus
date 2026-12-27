import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAgentLaunchers, buildAgentPrompt } from "../assets/js/fabric-widget.js";

test("buildAgentPrompt builds discuss prompt with Markdown negotiation and inbox URL", () => {
  const prompt = buildAgentPrompt({
    pageUrl: "https://aifoc.us/extensible-web-apps/",
    fabricUrl: "https://aifoc.us/_fabric",
    sourcePath: "content/posts/extensible-web-apps.md",
    intent: "discuss",
  });
  assert.match(prompt, /Accept: text\/markdown/);
  assert.match(prompt, /POST to https:\/\/aifoc\.us\/_fabric\/inbox/);
  assert.match(prompt, /Reply-To:/);
  assert.match(prompt, /https:\/\/aifoc\.us\/extensible-web-apps\//);
});

test("buildAgentPrompt builds comment prompt without requiring an account", () => {
  const prompt = buildAgentPrompt({
    pageUrl: "https://aifoc.us/stats/",
    fabricUrl: "https://aifoc.us/stats/_fabric",
    intent: "comment",
  });
  assert.match(prompt, /comment or feedback/i);
  assert.match(prompt, /POST https:\/\/aifoc\.us\/stats\/_fabric\/inbox/);
  assert.match(prompt, /No account is needed/);
});

test("buildAgentPrompt builds edit prompt using exact sourcePath when provided", () => {
  const withSource = buildAgentPrompt({
    pageUrl: "https://aifoc.us/extensible-web-apps/",
    fabricUrl: "https://aifoc.us/_fabric",
    sourcePath: "content/posts/extensible-web-apps.md",
    intent: "edit",
  });
  assert.match(withSource, /\/_fabric\/source\/live\/content\/posts\/extensible-web-apps\.md/);
  assert.match(withSource, /POST https:\/\/aifoc\.us\/_fabric\/pull-requests/);
  assert.match(withSource, /statusUrl/);

  const withoutSource = buildAgentPrompt({
    pageUrl: "https://aifoc.us/stats/",
    fabricUrl: "https://aifoc.us/stats/_fabric",
    intent: "edit",
  });
  assert.match(withoutSource, /https:\/\/aifoc\.us\/stats\/_fabric\/source\/live/);
});

test("buildAgentLaunchers returns encoded HTTPS deep links and desktop protocol templates", () => {
  const prompt = "Read https://aifoc.us/ & discuss";
  const launchers = buildAgentLaunchers(prompt);
  const byId = Object.fromEntries(launchers.map((item) => [item.id, item]));
  const enc = encodeURIComponent(prompt);
  assert.equal(byId.antigravity.url, "https://antigravity.google/");
  assert.equal(byId.antigravity.protocol, "antigravity://open?prompt={q}");
  assert.equal(byId.claude.url, `https://claude.ai/new?q=${enc}`);
  assert.equal(byId.claude.protocol, "claude://claude.ai/new?q={q}");
  assert.equal(byId["claude-code"].url, `https://claude.ai/code?prompt=${enc}`);
  assert.equal(byId["claude-code"].protocol, "claude-cli://open?q={q}");
  assert.equal(byId.chatgpt.url, `https://chatgpt.com/?q=${enc}`);
  assert.equal(byId.chatgpt.protocol, "codex://new?prompt={q}");
  assert.equal(byId.perplexity.url, `https://www.perplexity.ai/search?q=${enc}`);
  assert.equal(byId.grok.url, `https://grok.com/?q=${enc}`);
  assert.equal(byId.cursor.url, `https://cursor.com/link/prompt?text=${enc}`);
  for (const item of launchers) {
    assert.match(item.url, /^https:\/\//);
  }
});

test("buildAgentPrompt includes account ID and one-time claim code when signed in", () => {
  const prompt = buildAgentPrompt({
    pageUrl: "https://aifoc.us/extensible-web-apps/",
    fabricUrl: "https://aifoc.us/_fabric",
    intent: "discuss",
    account: { id: "user-123", displayName: "Paul Kinlan" },
    claimCode: "AIF-0123456789ABCDEF",
  });
  assert.match(prompt, /Signed in as Paul Kinlan \(user id user-123\)\./);
  assert.match(prompt, /AIF-0123456789ABCDEF/);
  assert.match(prompt, /\/_fabric\/agents\/claim/);
  assert.match(prompt, /Authorization: Bearer/);
});

test("fabric-widget links to the canonical Fabric protocol", () => {
  const src = readFileSync(new URL("../assets/js/fabric-widget.js", import.meta.url), "utf8");
  assert.match(src, /https:\/\/fabric\.stevekrouse\.com\/protocol/);
  assert.match(src, /Fabric protocol/);
});
