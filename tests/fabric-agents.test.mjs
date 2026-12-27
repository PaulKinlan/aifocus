import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createD1 } from "./helpers/d1.mjs";
import { SESSION_COOKIE, createSession, upsertIdentity } from "../functions/_lib/auth.js";
import { fetchFabricQueue } from "../functions/_lib/fabric/admin.js";
import { handleFabricRequest } from "../functions/_lib/fabric/router.js";
import { onRequestPost as postAnnotation } from "../functions/api/reader/annotations.js";
import {
  onRequestGet as getAccountAgents,
  onRequestPost as postAccountAgents,
} from "../functions/api/account-agents.js";

const MIGRATIONS = [
  "0001_reader.sql",
  "0003_auth.sql",
  "0006_write_events.sql",
  "0009_admin_actions.sql",
  "0011_comment_replies.sql",
  "0018_fabric.sql",
  "0019_fabric_webhook_secret.sql",
  "0020_fabric_pr_followup.sql",
  "0021_fabric_agents_and_guids.sql",
  "0022_fabric_comment_bridge.sql",
].map((f) => fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)));

const ORIGIN = "https://aifoc.us";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeManifest() {
  return {
    version: "abc1234",
    generatedAt: "2026-12-26T00:00:00Z",
    scopes: {
      "/": { label: "aifoc.us", description: "Essays and tools." },
    },
    files: {
      "content/posts/example.md": { hash: "deadbeef", size: 12 },
    },
    datasets: {},
    tools: [],
  };
}

function makeEnv(extra = {}) {
  const db = createD1(MIGRATIONS);
  return {
    READER_DB: db,
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname;
        if (p === "/_fabric-manifest.json") {
          return new Response(JSON.stringify(makeManifest()), {
            headers: { "Content-Type": "application/json" },
          });
        }
        if (p === "/index.json") {
          return new Response(JSON.stringify({ articles: [{ url: "/example-post/" }] }), {
            headers: { "Content-Type": "application/json" },
          });
        }
        if (p === "/example-post/index.html" || p === "/example-post/") {
          return new Response('<html><body><article><div class="e-content"><p>Hello world from a test essay.</p></div></article></body></html>', {
            headers: { "Content-Type": "text/html" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    },
    AI: { run: async () => ({ response: { safe: true } }) },
    ...extra,
  };
}

test("cds-for-agents pairing, GUID public IDs, verified PR/inbox attribution, and revoke", async () => {
  const env = makeEnv();
  const db = env.READER_DB;

  // Create a signed-in reader account (GitHub OAuth identity).
  const user = await upsertIdentity(db, {
    provider: "github",
    providerId: "99999",
    handle: "stevekrouse",
    name: "Steve Krouse",
    avatarUrl: null,
    profileUrl: "https://github.com/stevekrouse",
  });
  await db.prepare("UPDATE users SET trusted = 1 WHERE id = ?").bind(user.id).run();
  const sess = await createSession(db, user.id);
  const cookie = `${SESSION_COOKIE}=${sess}`;

  // 1. Agent registers a claim.
  const regRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
      body: JSON.stringify({ name: "steves-agent" }),
    }),
    env,
  });
  assert.equal(regRes.status, 201);
  const reg = await regRes.json();
  assert.match(reg.agentId, UUID_RE);
  assert.equal(reg.verifyUrl, `${ORIGIN}/account/?claim=${reg.agentId}`);

  // 2. Confirm before human approval fails closed.
  const earlyRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
      body: JSON.stringify({ agentId: reg.agentId, code: "CONF-000000" }),
    }),
    env,
  });
  assert.equal(earlyRes.status, 403);

  // 3. Human sees pending claim on /api/account-agents and approves it.
  const pendingRes = await getAccountAgents({
    request: new Request(`${ORIGIN}/api/account-agents?claim=${reg.agentId}`, {
      headers: { Cookie: cookie },
    }),
    env,
  });
  assert.equal(pendingRes.status, 200);
  const pending = await pendingRes.json();
  assert.equal(pending.claim.agentName, "steves-agent");

  const approveRes = await postAccountAgents({
    request: new Request(`${ORIGIN}/api/account-agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ action: "approve", claimId: reg.agentId }),
    }),
    env,
  });
  assert.equal(approveRes.status, 200);
  const approved = await approveRes.json();
  assert.match(approved.code, /^CONF-[0-9A-F]{6}$/);

  // 4. Agent confirms with CONF-XXXXXX and receives aif_agent_ token.
  const confirmRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.1" },
      body: JSON.stringify({ agentId: reg.agentId, code: approved.code }),
    }),
    env,
  });
  assert.equal(confirmRes.status, 200);
  const confirmed = await confirmRes.json();
  assert.match(confirmed.token, /^aif_agent_[0-9a-f]{64}$/);
  assert.equal(confirmed.account.handle, "stevekrouse");
  assert.equal(confirmed.account.trusted, true);

  // 5. whoami succeeds.
  const whoamiRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/whoami`, {
      headers: { Authorization: `Bearer ${confirmed.token}` },
    }),
    env,
  });
  assert.equal(whoamiRes.status, 200);
  assert.equal((await whoamiRes.json()).agentName, "steves-agent");

  // 6. Verified PR submission returns UUID public_id distinct from statusUrl capability code.
  const prRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/pull-requests`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${confirmed.token}`,
        "CF-Connecting-IP": "198.51.100.1",
      },
      body: JSON.stringify({ note: "Verified suggestion from Steve's agent" }),
    }),
    env,
  });
  assert.equal(prRes.status, 201);
  const pr = await prRes.json();
  assert.match(pr.id, UUID_RE);
  assert.equal(pr.verified, true);
  assert.ok(!pr.statusUrl.endsWith(pr.id), "public_id must be distinct from capability status code");

  // 7. Verified inbox message.
  const inboxRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/inbox`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Authorization: `Bearer ${confirmed.token}`,
        "CF-Connecting-IP": "198.51.100.1",
      },
      body: "Hello from Steve's paired agent",
    }),
    env,
  });
  assert.equal(inboxRes.status, 200);

  // 8. Admin queue attaches verifiedAuthor on both PR and inbox thread.
  const queue = await fetchFabricQueue(db, env);
  assert.equal(queue.pulls[0].public_id, pr.id);
  assert.equal(queue.pulls[0].verifiedAuthor.displayName, "Steve Krouse");
  assert.equal(queue.pulls[0].verifiedAuthor.handle, "stevekrouse");
  assert.equal(queue.pulls[0].verifiedAuthor.trusted, true);
  assert.equal(queue.pulls[0].verifiedAuthor.agentName, "steves-agent");
  assert.equal(queue.threads[0].verifiedAuthor.agentName, "steves-agent");

  // 9. Revoking immediately invalidates the token.
  const revokeRes = await postAccountAgents({
    request: new Request(`${ORIGIN}/api/account-agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ action: "revoke", agentId: confirmed.agentId }),
    }),
    env,
  });
  assert.equal(revokeRes.status, 200);
  const afterRevoke = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/whoami`, {
      headers: { Authorization: `Bearer ${confirmed.token}` },
    }),
    env,
  });
  assert.equal(afterRevoke.status, 401);
});

test("FABRIC_REQUIRE_ACCOUNT_FOR_PR=1 rejects anonymous PRs with pairing instructions", async () => {
  const env = makeEnv({ FABRIC_REQUIRE_ACCOUNT_FOR_PR: "1" });
  const res = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/pull-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.2" },
      body: JSON.stringify({ note: "Anonymous edit" }),
    }),
    env,
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.agentRegisterUrl, `${ORIGIN}/_fabric/agents/register`);
  assert.equal(body.accountUrl, `${ORIGIN}/account/`);
});

test("one-time AIF claim code pairs an agent and allows comments scope on /api/reader/annotations", async () => {
  const env = makeEnv();
  const db = env.READER_DB;

  const user = await upsertIdentity(db, {
    provider: "github",
    providerId: "42424",
    handle: "paulkinlan",
    name: "Paul Kinlan",
    avatarUrl: null,
    profileUrl: "https://github.com/paulkinlan",
  });
  await db.prepare("UPDATE users SET trusted = 1 WHERE id = ?").bind(user.id).run();
  const sess = await createSession(db, user.id);
  const cookie = `${SESSION_COOKIE}=${sess}`;

  // 1. Account page API returns account id and mints one-time AIF-... claim code.
  const acctRes = await getAccountAgents({
    request: new Request(`${ORIGIN}/api/account-agents`, { headers: { Cookie: cookie } }),
    env,
  });
  const acctData = await acctRes.json();
  assert.equal(acctData.account.id, user.id);

  const mintRes = await postAccountAgents({
    request: new Request(`${ORIGIN}/api/account-agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ action: "claim-code" }),
    }),
    env,
  });
  assert.equal(mintRes.status, 200);
  const minted = await mintRes.json();
  assert.match(minted.claimCode, /^AIF-[0-9A-F]{16}$/);
  assert.ok(minted.scopes.includes("comments"));

  // 2. Agent exchanges claim code once for aif_agent_... Bearer token.
  const claimRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.3" },
      body: JSON.stringify({ claimCode: minted.claimCode, name: "antigravity" }),
    }),
    env,
  });
  assert.equal(claimRes.status, 200);
  const claimed = await claimRes.json();
  assert.match(claimed.token, /^aif_agent_[0-9a-f]{64}$/);
  assert.equal(claimed.account.id, user.id);

  // Single-use: second redeem fails.
  const reuseRes = await handleFabricRequest({
    request: new Request(`${ORIGIN}/_fabric/agents/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.3" },
      body: JSON.stringify({ claimCode: minted.claimCode, name: "second-agent" }),
    }),
    env,
  });
  assert.equal(reuseRes.status, 404);

  // 3. Paired agent with comments scope posts a comment attributed as "Paul Kinlan (via antigravity)".
  const commentRes = await postAnnotation({
    request: new Request(`${ORIGIN}/api/reader/annotations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${claimed.token}`,
        "CF-Connecting-IP": "198.51.100.3",
      },
      body: JSON.stringify({ post: "/example-post/", type: "comment", body: "Great essay!" }),
    }),
    env,
  });
  assert.equal(commentRes.status, 201);
  const posted = await commentRes.json();
  assert.equal(posted.annotation.name, "Paul Kinlan (via antigravity)");
  assert.equal(posted.annotation.isAgent, true);

  // 4. Agent lacking comments scope is rejected with 403.
  const limitedMint = await postAccountAgents({
    request: new Request(`${ORIGIN}/api/account-agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ action: "create", name: "inbox-only", scopes: ["inbox"] }),
    }),
    env,
  });
  const limited = await limitedMint.json();
  const deniedRes = await postAnnotation({
    request: new Request(`${ORIGIN}/api/reader/annotations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${limited.token}`,
        "CF-Connecting-IP": "198.51.100.3",
      },
      body: JSON.stringify({ post: "/example-post/", type: "comment", body: "Should be denied" }),
    }),
    env,
  });
  assert.equal(deniedRes.status, 403);
});
