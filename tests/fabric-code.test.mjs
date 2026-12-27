import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentLaunchers,
  buildDatasetAgentPrompt,
  buildDatasetCurlCommands,
  buildFileAgentPrompt,
  buildFileCurlCommands,
  inferLivePageUrl,
} from "../static/js/fabric-code.js";

test("inferLivePageUrl resolves posts, bundle posts, and static HTML tools", () => {
  assert.equal(
    inferLivePageUrl("https://aifoc.us", "content/posts/building-a-browser-at-runtime.md"),
    "https://aifoc.us/building-a-browser-at-runtime/",
  );
  assert.equal(
    inferLivePageUrl("https://aifoc.us/", "content/posts/my-essay/index.md"),
    "https://aifoc.us/my-essay/",
  );
  assert.equal(
    inferLivePageUrl("https://aifoc.us", "content/posts/_index.md"),
    "",
  );
  assert.equal(
    inferLivePageUrl("https://aifoc.us", "static/token-calculator.html"),
    "https://aifoc.us/token-calculator.html",
  );
  assert.equal(
    inferLivePageUrl("https://aifoc.us", "functions/_lib/auth.js"),
    "",
  );
});

test("buildFileAgentPrompt includes live URL, source URL, pull-requests schema, and optional claim code", () => {
  const anon = buildFileAgentPrompt({
    origin: "https://aifoc.us",
    prefix: "",
    repoPath: "content/posts/building-a-browser-at-runtime.md",
    version: "abc1234",
  });
  assert.match(anon, /https:\/\/aifoc\.us\/building-a-browser-at-runtime\//);
  assert.match(anon, /Accept: text\/markdown/);
  assert.match(anon, /https:\/\/aifoc\.us\/_fabric\/source\/live\/content\/posts\/building-a-browser-at-runtime\.md/);
  assert.match(anon, /POST https:\/\/aifoc\.us\/_fabric\/pull-requests/);
  assert.match(anon, /"base":"abc1234"/);
  assert.match(anon, /No account is needed/);

  const authed = buildFileAgentPrompt({
    origin: "https://aifoc.us",
    prefix: "",
    repoPath: "content/posts/building-a-browser-at-runtime.md",
    version: "abc1234",
    account: { id: "u123", displayName: "Paul Kinlan" },
    claimCode: "AIF-1234ABCD",
  });
  assert.match(authed, /Signed in as Paul Kinlan \(user id u123\)/);
  assert.match(authed, /AIF-1234ABCD/);
  assert.match(authed, /\/_fabric\/agents\/claim/);
  assert.match(authed, /Authorization: Bearer <token>/);
});

test("buildFileCurlCommands generates safe single-quoted curl commands", () => {
  const cmds = buildFileCurlCommands({
    origin: "https://aifoc.us",
    prefix: "",
    repoPath: "content/posts/building-a-browser-at-runtime.md",
    version: "abc1234",
    claimCode: "AIF-XYZ",
  });
  const byLabel = Object.fromEntries(cmds.map((c) => [c.label, c.command]));
  assert.match(byLabel["Read raw source"], /curl -sS 'https:\/\/aifoc\.us\/_fabric\/source\/live\/content\/posts\/building-a-browser-at-runtime\.md'/);
  assert.match(byLabel["Read rendered Markdown"], /-H 'Accept: text\/markdown' 'https:\/\/aifoc\.us\/building-a-browser-at-runtime\/'/);
  assert.match(byLabel["Exchange one-time claim code for Bearer token"], /\/_fabric\/agents\/claim/);
  assert.match(byLabel["Exchange one-time claim code for Bearer token"], /AIF-XYZ/);
  assert.match(byLabel["Propose an edit (Pull Request)"], /-H 'Authorization: Bearer <token>'/);
  assert.match(byLabel["Propose an edit (Pull Request)"], /\/_fabric\/pull-requests/);
  assert.match(byLabel["Message Fabric inbox about this file"], /\/_fabric\/inbox/);

  // Single quotes in path are shell-escaped safely
  const quoted = buildFileCurlCommands({
    origin: "https://aifoc.us",
    repoPath: "content/posts/it's-fine.md",
  });
  assert.match(quoted[0].command, /it'\\''s-fine\.md/);
  assert.match(quoted[2].command, /it'\\''s-fine\.md/);
});

test("buildDatasetAgentPrompt and buildDatasetCurlCommands cover dataset fetch and inbox", () => {
  const prompt = buildDatasetAgentPrompt({
    origin: "https://aifoc.us",
    prefix: "/stats",
    datasetName: "stats.json",
  });
  assert.match(prompt, /https:\/\/aifoc\.us\/stats\/_fabric\/data\/live\/stats\.json/);
  assert.match(prompt, /POST https:\/\/aifoc\.us\/stats\/_fabric\/inbox/);

  const cmds = buildDatasetCurlCommands({
    origin: "https://aifoc.us",
    prefix: "/stats",
    datasetName: "stats.json",
  });
  assert.equal(cmds.length, 2);
  assert.match(cmds[0].command, /https:\/\/aifoc\.us\/stats\/_fabric\/data\/live\/stats\.json/);
  assert.match(cmds[1].command, /https:\/\/aifoc\.us\/stats\/_fabric\/inbox/);
});

test("buildAgentLaunchers returns encoded HTTPS links and desktop protocols", () => {
  const launchers = buildAgentLaunchers("hello world");
  const byId = Object.fromEntries(launchers.map((l) => [l.id, l]));
  assert.equal(byId.antigravity.protocol, "antigravity://open?prompt={q}");
  assert.equal(byId.claude.protocol, "claude://claude.ai/new?q={q}");
  assert.equal(byId["claude-code"].protocol, "claude-cli://open?q={q}");
  assert.equal(byId.chatgpt.protocol, "codex://new?prompt={q}");
  assert.match(byId.cursor.url, /^https:\/\/cursor\.com\/link\/prompt\?text=hello%20world$/);
  for (const item of launchers) {
    assert.match(item.url, /^https:\/\//);
  }
});
