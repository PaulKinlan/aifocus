import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createD1 } from "./helpers/d1.mjs";
import { publicAnnotation, randomId } from "../functions/_lib/reader.js";
import {
  AGENT_READER_ID,
  publishInboxMessageToEssay,
  readCommentThread,
  replyToCommentThread,
  setThreadAgentStopped,
  syncAnnotationToInboxAndWakeAgent,
} from "../functions/_lib/fabric/comments.js";
import { onRequestPost as moderatePost } from "../functions/api/admin/moderate.js";
import { onRequestPost as commentAdminPost } from "../functions/api/admin/fabric/comment.js";
import { resetAccessCache } from "../functions/_lib/access.js";
import { AUD, makeSigner, TEAM } from "./helpers/reader-fixtures.mjs";

const MIGRATIONS = [
  "0001_reader.sql",
  "0003_auth.sql",
  "0009_admin_actions.sql",
  "0011_comment_replies.sql",
  "0018_fabric.sql",
  "0019_fabric_webhook_secret.sql",
  "0020_fabric_pr_followup.sql",
  "0021_fabric_agents_and_guids.sql",
  "0022_fabric_comment_bridge.sql",
].map((f) => fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)));

const ORIGIN = "https://aifoc.us";
const WEBHOOK = "https://relay.example.com/hook";

function makeEnv(extra = {}) {
  return {
    READER_DB: createD1(MIGRATIONS),
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    FABRIC_AGENT_WEBHOOK_URL: WEBHOOK,
    FABRIC_AGENT_TOKEN: "test-fabric-agent-token",
    ...extra,
  };
}

async function seedAnnotation(db, overrides = {}) {
  const row = {
    id: randomId(),
    post: "/extensible-web-apps/",
    reader: "reader-1",
    type: "comment",
    quote_exact: null,
    quote_prefix: null,
    quote_suffix: null,
    body: "Thoughts on this essay?",
    author_name: "Alice",
    user_id: null,
    parent_id: null,
    status: "pending",
    screen: "safe",
    ip_hash: "ip1",
    created_at: Date.now(),
    ...overrides,
  };
  await db
    .prepare(
      `INSERT INTO annotations
       (id, post, reader, type, quote_exact, quote_prefix, quote_suffix, body, author_name, user_id, parent_id, status, screen, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.post,
      row.reader,
      row.type,
      row.quote_exact,
      row.quote_prefix,
      row.quote_suffix,
      row.body,
      row.author_name,
      row.user_id,
      row.parent_id,
      row.status,
      row.screen,
      row.ip_hash,
      row.created_at,
    )
    .run();
  return row;
}

test("untrusted pending comment does not wake agent; trusted comment wakes with 2-attempt retry", async () => {
  const env = makeEnv();
  const db = env.READER_DB;
  const calls = [];
  const flakyFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (calls.length === 1) return new Response("fail", { status: 500 });
    return new Response("ok", { status: 200 });
  };

  // Pending / untrusted comment -> zero link, zero webhook call.
  const pendingRow = await seedAnnotation(db, { status: "pending" });
  const r1 = await syncAnnotationToInboxAndWakeAgent({
    db,
    env,
    origin: ORIGIN,
    row: pendingRow,
    isAuthor: false,
    isTrusted: false,
    fetchImpl: flakyFetch,
  });
  assert.deepEqual(r1, { linked: false, woke: false });
  assert.equal(calls.length, 0);

  // Trusted approved comment -> links inbox thread + retries failed webhook once.
  const trustedRow = await seedAnnotation(db, {
    status: "approved",
    author_name: "Steve Krouse",
    body: "Great idea — can your agent check section 2?",
  });
  const r2 = await syncAnnotationToInboxAndWakeAgent({
    db,
    env,
    origin: ORIGIN,
    row: trustedRow,
    isAuthor: false,
    isTrusted: true,
    fetchImpl: flakyFetch,
  });
  assert.equal(r2.linked, true);
  assert.equal(r2.woke, true);
  assert.equal(calls.length, 2, "must retry once on webhook failure");
  assert.equal(calls[1].body.type, "comment_event");
  assert.equal(calls[1].body.commentId, trustedRow.id);
  assert.equal(calls[1].body.threadId, r2.threadId);
  assert.equal(calls[1].body.by.trusted, true);

  // Agent-authored reply never re-wakes.
  const agentRow = await seedAnnotation(db, {
    reader: AGENT_READER_ID,
    status: "approved",
    parent_id: trustedRow.id,
    author_name: "Paul's Agent",
    body: "Checking now.",
  });
  const r3 = await syncAnnotationToInboxAndWakeAgent({
    db,
    env,
    origin: ORIGIN,
    row: agentRow,
    isAuthor: false,
    isTrusted: true,
    fetchImpl: flakyFetch,
  });
  assert.equal(r3.woke, false);
  assert.equal(calls.length, 2);
});

test("Approve & ask agent, inbox_only draft -> 1-click publish, public reply, and stop/resume", async () => {
  const env = makeEnv();
  const db = env.READER_DB;
  resetAccessCache();
  const { sign, fetchImpl: certsFetch } = await makeSigner();
  const jwt = await sign({
    aud: AUD,
    iss: `https://${TEAM}`,
    exp: Math.floor(Date.now() / 1000) + 600,
    email: "paul@aifoc.us",
  });
  const prevFetch = globalThis.fetch;
  const webhooks = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("cdn-cgi/access/certs")) return certsFetch(url, init);
    webhooks.push(JSON.parse(init.body));
    return new Response("ok", { status: 200 });
  };

  try {
    const held = await seedAnnotation(db, {
      status: "pending",
      author_name: "Visitor",
      body: "Can you clarify the sandbox boundary?",
    });

    // 1. Approve & ask agent via /api/admin/moderate
    const modRes = await moderatePost({
      request: new Request(`${ORIGIN}/api/admin/moderate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          "Cf-Access-Jwt-Assertion": jwt,
        },
        body: JSON.stringify({ ids: [held.id], status: "approved", askAgent: true }),
      }),
      env,
    });
    assert.equal(modRes.status, 200);
    const modBody = await modRes.json();
    assert.equal(modBody.agentWoken, 1);
    assert.equal(webhooks.length, 1);
    const threadId = webhooks[0].threadId;
    assert.equal(webhooks[0].event, "approved");

    // 2. Agent drafts inbox_only reply (stays out of annotations table).
    const draft = await replyToCommentThread({
      db,
      actor: "agent:paul",
      threadId,
      body: "Draft: opaque-origin iframes block cookies and storage.",
      visibility: "inbox_only",
    });
    assert.equal(draft.ok, true);
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE reader = ?").bind(AGENT_READER_ID).first()).n,
      0,
    );

    // 3. Paul 1-click publishes the draft to the essay via /api/admin/fabric/comment.
    const pubRes = await commentAdminPost({
      request: new Request(`${ORIGIN}/api/admin/fabric/comment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          "Cf-Access-Jwt-Assertion": jwt,
        },
        body: JSON.stringify({ action: "publish", threadId, messageId: draft.messageId }),
      }),
      env,
    });
    assert.equal(pubRes.status, 200);
    const pub = await pubRes.json();
    const publishedAnn = await db
      .prepare("SELECT * FROM annotations WHERE id = ?")
      .bind(pub.annotationId)
      .first();
    assert.equal(publishedAnn.status, "approved");
    assert.equal(publishedAnn.parent_id, held.id);
    assert.equal(publicAnnotation(publishedAnn).isAgent, true);

    // Two publishes that arrive together put one comment on the essay (#125).
    const second = await replyToCommentThread({ db, actor: "agent:paul", threadId, body: "Second draft.", visibility: "inbox_only" });
    const raced = await Promise.all(
      [1, 2].map(() => publishInboxMessageToEssay({ db, actor: "paul@aifoc.us", threadId, messageId: second.messageId })),
    );
    assert.deepEqual(raced.map((r) => r.ok).sort(), [false, true]);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE body = 'Second draft.'").first()).n, 1);
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS n FROM admin_actions WHERE action = 'fabric_comment_publish_draft'").first()).n,
      2,
      "one audit row per published draft",
    );

    // Publishing same draft twice returns 409.
    const dupRes = await publishInboxMessageToEssay({
      db,
      actor: "paul@aifoc.us",
      threadId,
      messageId: draft.messageId,
    });
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.status, 409);

    // 4. Agent posts a public reply directly -> mirrored to inbox + annotations.
    const direct = await replyToCommentThread({
      db,
      actor: "agent:paul",
      threadId,
      body: "Follow-up: also see /_fabric/fork for self-hosting.",
      visibility: "public",
    });
    assert.equal(direct.ok, true);
    const threadView = await readCommentThread(db, { threadId });
    assert.equal(threadView.ok, true);
    assert.equal(threadView.comments.length, 4);
    assert.equal(threadView.messages.length, 3);

    // 5. Stop agent mutes further wakes and notifies webhook with event="stopped".
    const stopped = await setThreadAgentStopped({
      db,
      env,
      origin: ORIGIN,
      actor: "paul@aifoc.us",
      threadId,
      stopped: true,
    });
    assert.equal(stopped.agentStopped, true);
    assert.equal(webhooks.at(-1).event, "stopped");

    const followUp = await seedAnnotation(db, {
      status: "approved",
      parent_id: held.id,
      author_name: "Steve Krouse",
      body: "Another reply while muted",
    });
    const beforeWakes = webhooks.length;
    const afterMute = await syncAnnotationToInboxAndWakeAgent({
      db,
      env,
      origin: ORIGIN,
      row: followUp,
      isAuthor: false,
      isTrusted: true,
    });
    assert.equal(afterMute.linked, true);
    assert.equal(afterMute.woke, false);
    assert.equal(afterMute.stopped, true);
    assert.equal(webhooks.length, beforeWakes);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
