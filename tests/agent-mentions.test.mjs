// Tests for inline comment @mentions (site agent @aifocus + user paired agents),
// auto-waking @aifocus on moderation approval, and GET /_fabric/agents/mentions.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createD1 } from "./helpers/d1.mjs";
import { normalizeAgentHandle, parseAgentMentions } from "../functions/_lib/fabric/comments.js";
import { createAgentTokenForUser, handleAgentMentions } from "../functions/_lib/fabric/agents.js";
import { onRequestGet as getState } from "../functions/api/reader/state.js";
import { onRequestPost as postAnnotation } from "../functions/api/reader/annotations.js";
import { onRequestPost as postModerate } from "../functions/api/admin/moderate.js";
import { SESSION_COOKIE, createSession, upsertIdentity } from "../functions/_lib/auth.js";
import { resetAccessCache } from "../functions/_lib/access.js";
import { AUD, makeSigner, TEAM } from "./helpers/reader-fixtures.mjs";

const MIGRATIONS = [
  "0001_reader.sql",
  "0003_auth.sql",
  "0005_reaction_ip.sql",
  "0006_write_events.sql",
  "0009_admin_actions.sql",
  "0010_read_events.sql",
  "0011_comment_replies.sql",
  "0018_fabric.sql",
  "0019_fabric_webhook_secret.sql",
  "0020_fabric_pr_followup.sql",
  "0021_fabric_agents_and_guids.sql",
  "0022_fabric_comment_bridge.sql",
].map((f) => fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)));

const ORIGIN = "https://aifoc.us";
const POST = "/setting-goals/";
const POST_HTML = `<html><body><article class="h-entry"><h1>setting goals</h1>
<div class="e-content"><p>A lot of Web Development has changed almost overnight.</p></div></article></body></html>`;

function makeEnv({ webhookCalls = [], certsFetch = null } = {}) {
  const originalFetch = globalThis.fetch;
  const fetchSpy = async (url, init) => {
    const s = String(url);
    if (certsFetch && s.includes("/cdn-cgi/access/certs")) {
      return certsFetch(url, init);
    }
    if (s.startsWith("https://relay.example/")) {
      webhookCalls.push({ url: s, body: JSON.parse(init.body) });
      return new Response("ok", { status: 200 });
    }
    return originalFetch(url, init);
  };
  return {
    env: {
      READER_DB: createD1(MIGRATIONS),
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      FABRIC_AGENT_TOKEN: "tok-test-secret",
      FABRIC_AGENT_WEBHOOK_URL: "https://relay.example/hook",
      SITE_ORIGIN: ORIGIN,
      ASSETS: {
        fetch: async (req) => {
          const path = new URL(req.url).pathname;
          if (path === "/index.json") {
            return new Response(JSON.stringify({ articles: [{ url: `${ORIGIN}${POST}`, title: "setting goals" }] }));
          }
          if (path === POST) return new Response(POST_HTML);
          return new Response("not found", { status: 404 });
        },
      },
      AI: { run: async () => ({ response: { safe: true } }) },
    },
    fetchSpy,
  };
}

function makeReq(path, { method = "GET", body, session, bearer, accessJwt, ip = "203.0.113.10" } = {}) {
  const headers = new Headers({
    Origin: ORIGIN,
    "CF-Connecting-IP": ip,
  });
  if (session) headers.set("Cookie", `${SESSION_COOKIE}=${session}`);
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  if (accessJwt) headers.set("Cf-Access-Jwt-Assertion", accessJwt);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

test("normalizeAgentHandle and parseAgentMentions handle site aliases, user agents, and ignore emails", () => {
  assert.equal(normalizeAgentHandle("Claude Code"), "claude-code");
  assert.equal(normalizeAgentHandle("  My_Agent!!  "), "my_agent");

  const parsed = parseAgentMentions(
    "Email paul@aifoc.us or ping @aifocus and @paul-agent plus @claude-code and @unknown-bot.",
    { userAgents: [{ id: "ag-1", name: "Claude Code" }] },
  );
  assert.equal(parsed.mentionedSiteAgent, true);
  assert.equal(parsed.mentionedUserAgents.length, 1);
  assert.equal(parsed.mentionedUserAgents[0].handle, "claude-code");
  assert.equal(parsed.mentions.length, 2);
  assert.deepEqual(
    parsed.mentions.map((m) => [m.kind, m.handle]),
    [
      ["site_agent", "aifocus"],
      ["user_agent", "claude-code"],
    ],
  );

  const emailOnly = parseAgentMentions("Reach me at paul@aifoc.us anytime.");
  assert.equal(emailOnly.mentionedSiteAgent, false);
  assert.equal(emailOnly.mentions.length, 0);
});

test("reader state exposes @aifocus and signed-in user's active paired agents", async () => {
  const { env } = makeEnv();
  const user = await upsertIdentity(env.READER_DB, {
    provider: "github",
    providerId: "42",
    handle: "ada",
    name: "Ada",
  });
  const session = await createSession(env.READER_DB, user.id);
  await createAgentTokenForUser(env.READER_DB, user.id, "Claude Code", ["inbox", "comments"]);
  const revoked = await createAgentTokenForUser(env.READER_DB, user.id, "Old Bot", ["comments"]);
  env.READER_DB.raw.prepare("UPDATE fabric_agents SET revoked_at = ? WHERE id = ?").run(Date.now(), revoked.agentId);

  const anonState = await (await getState({ request: makeReq(`/api/reader/state?post=${encodeURIComponent(POST)}`), env })).json();
  assert.equal(anonState.agents.site.handle, "aifocus");
  assert.deepEqual(anonState.agents.mine, []);

  const userState = await (await getState({ request: makeReq(`/api/reader/state?post=${encodeURIComponent(POST)}`, { session }), env })).json();
  assert.equal(userState.agents.site.handle, "aifocus");
  assert.equal(userState.agents.mine.length, 1);
  assert.equal(userState.agents.mine[0].handle, "claude-code");
});

test("annotations parse @mentions, wake @aifocus on approval, and /_fabric/agents/mentions returns matching items", async () => {
  resetAccessCache();
  const { sign, fetchImpl: certsFetch } = await makeSigner();
  const accessJwt = await sign({
    aud: AUD,
    iss: `https://${TEAM}`,
    exp: Math.floor(Date.now() / 1000) + 600,
    email: "paul@aifoc.us",
  });
  const webhookCalls = [];
  const { env, fetchSpy } = makeEnv({ webhookCalls, certsFetch });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchSpy;
  try {
    const user = await upsertIdentity(env.READER_DB, {
      provider: "github",
      providerId: "77",
      handle: "grace",
      name: "Grace",
    });
    const session = await createSession(env.READER_DB, user.id);
    const createdAgent = await createAgentTokenForUser(env.READER_DB, user.id, "Claude Code", ["inbox", "comments"]);

    // Unauthorized request to /_fabric/agents/mentions fails closed
    const unauth = await handleAgentMentions({ request: makeReq("/_fabric/agents/mentions"), env });
    assert.equal(unauth.status, 401);

    // Non-trusted reader posts inline note mentioning both @aifocus and @claude-code
    const res1 = await postAnnotation({
      request: makeReq("/api/reader/annotations", {
        method: "POST",
        session,
        body: {
          post: POST,
          type: "note",
          quote: { exact: "Web Development has changed" },
          body: "Hey @aifocus and @claude-code, compare this claim with recent specs.",
        },
      }),
      env,
    });
    assert.equal(res1.status, 201, await res1.clone().text());
    const data1 = await res1.json();
    assert.equal(data1.annotation.status, "pending");
    assert.equal(data1.mentions.length, 2);
    assert.equal(webhookCalls.length, 0, "pending comment does not wake site agent before approval");

    // Plain pending comment without @aifocus
    const res2 = await postAnnotation({
      request: makeReq("/api/reader/annotations", {
        method: "POST",
        session,
        body: { post: POST, type: "comment", body: "Great essay, thanks!" },
      }),
      env,
    });
    assert.equal(res2.status, 201);
    const data2 = await res2.json();

    // User's paired agent can poll GET /_fabric/agents/mentions immediately
    const mentionsRes = await handleAgentMentions({
      request: makeReq(`/_fabric/agents/mentions?post=${encodeURIComponent(POST)}`, { bearer: createdAgent.token }),
      env,
    });
    assert.equal(mentionsRes.status, 200);
    const mentionsBody = await mentionsRes.json();
    assert.equal(mentionsBody.agent.handle, "claude-code");
    assert.equal(mentionsBody.mentions.length, 1);
    assert.equal(mentionsBody.mentions[0].commentId, data1.annotation.id);

    // Approving plain comment does NOT wake @aifocus
    const modPlain = await postModerate({
      request: makeReq("/api/admin/moderate", {
        method: "POST",
        accessJwt,
        body: { ids: [data2.annotation.id], status: "approved" },
      }),
      env,
    });
    assert.equal(modPlain.status, 200);
    assert.equal(webhookCalls.length, 0);

    // Approving comment mentioning @aifocus DOES auto-wake site agent with mentions payload
    const modMention = await postModerate({
      request: makeReq("/api/admin/moderate", {
        method: "POST",
        accessJwt,
        body: { ids: [data1.annotation.id], status: "approved" },
      }),
      env,
    });
    assert.equal(modMention.status, 200);
    const modBody = await modMention.json();
    assert.equal(modBody.agentWoken, 1);
    assert.equal(webhookCalls.length, 1);
    assert.equal(webhookCalls[0].body.mentionedSiteAgent, true);
    assert.equal(webhookCalls[0].body.mentions[0].handle, "aifocus");
  } finally {
    globalThis.fetch = prevFetch;
  }
});
