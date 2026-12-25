import test from "node:test";
import assert from "node:assert/strict";
import { buildAgentPrompt } from "../assets/js/fabric-widget.js";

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
