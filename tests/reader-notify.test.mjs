// New-comment alerts (functions/_lib/notify.js): pending notes, comments, and
// replies plus auto-approved items from trusted accounts send one request to
// the aifocus-mailer Worker over the MAILER service binding; the site author's
// own writes, highlights, and a missing binding send nothing; a failed send
// does not fail the reader's request. The mailer Worker itself (workers/mailer)
// only ever sends to its configured recipient.

import test from "node:test";
import assert from "node:assert/strict";
import { onRequestPost as postAnnotation } from "../functions/api/reader/annotations.js";
import { buildAnnotationEmail, buildPendingEmail, notifyAnnotation, notifyPendingAnnotation } from "../functions/_lib/notify.js";
import { upsertIdentity, createSession } from "../functions/_lib/auth.js";
import mailer from "../workers/mailer/src/index.js";
import { ORIGIN, POST, makeEnv, req, READER_A, signIn } from "./helpers/reader-fixtures.mjs";

function fakeMailer(status = 200) {
  const calls = [];
  return {
    calls,
    MAILER: {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        if (status === "throw") throw new Error("binding down");
        return new Response("{}", { status });
      },
    },
  };
}

async function comment(env, session, body = "Nice post", waitUntil, extra = {}) {
  return postAnnotation({
    request: req("/api/reader/annotations", { method: "POST", body: { post: POST, type: "comment", body, ...extra }, reader: READER_A, session }),
    env,
    waitUntil,
  });
}

test("pending comment sends one request to the mailer", async () => {
  const m = fakeMailer();
  const env = makeEnv({ MAILER: m.MAILER });
  const { session } = await signIn(env, "ana");
  const pending = [];
  const res = await comment(env, session, "Nice post", (p) => pending.push(p));
  assert.equal(res.status, 201);
  await Promise.all(pending);
  assert.equal(pending.length, 1, "the send is handed to waitUntil");
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].init.method, "POST");
  const sent = JSON.parse(m.calls[0].init.body);
  assert.deepEqual(Object.keys(sent).sort(), ["subject", "text"], "the caller cannot choose a recipient");
  assert.match(sent.subject, /New comment from ANA needs review/);
  assert.match(sent.text, /Nice post/);
  assert.match(sent.text, new RegExp(`${ORIGIN}/admin/`));
});

test("trusted auto-approved comments, notes, and replies also email with a reply link", async () => {
  const m = fakeMailer();
  const env = makeEnv({ MAILER: m.MAILER });
  const { session, user } = await signIn(env, "bo");
  env.READER_DB.raw.prepare("UPDATE users SET trusted = 1 WHERE id = ?").run(user.id);

  // Trusted comment
  const cRes = await comment(env, session, "Thoughtful follow-up");
  assert.equal(cRes.status, 201);
  const cJson = await cRes.json();
  assert.equal(cJson.annotation.status, "approved");

  // Trusted note
  const nRes = await postAnnotation({
    request: req("/api/reader/annotations", {
      method: "POST",
      body: { post: POST, type: "note", quote: { exact: "reverse engineering" }, body: "Worth unpacking" },
      reader: READER_A,
      session,
    }),
    env,
  });
  assert.equal(nRes.status, 201);
  assert.equal((await nRes.json()).annotation.status, "approved");

  // Trusted reply
  const rRes = await comment(env, session, "Replying in thread", undefined, { parentId: cJson.annotation.id });
  assert.equal(rRes.status, 201);
  assert.equal((await rRes.json()).annotation.status, "approved");

  assert.equal(m.calls.length, 3);
  const firstSent = JSON.parse(m.calls[0].init.body);
  assert.equal(firstSent.subject, "[aifoc.us] New comment from BO (trusted)");
  assert.match(firstSent.text, /New comment published on \/setting-goals\/ \(trusted account\)/);
  assert.match(firstSent.text, new RegExp(`Read and reply: ${ORIGIN}${POST}#reader`));
  assert.match(firstSent.text, /Thoughtful follow-up/);

  const secondSent = JSON.parse(m.calls[1].init.body);
  assert.equal(secondSent.subject, "[aifoc.us] New note from BO (trusted)");
  assert.match(secondSent.text, /> reverse engineering/);

  const thirdSent = JSON.parse(m.calls[2].init.body);
  assert.equal(thirdSent.subject, "[aifoc.us] New reply from BO (trusted)");
});

test("no email without the binding, for the site author, or for highlights", async () => {
  const bare = makeEnv();
  const a = await signIn(bare, "ana");
  assert.equal((await comment(bare, a.session)).status, 201);

  const m = fakeMailer();
  const env = makeEnv({ MAILER: m.MAILER, SITE_AUTHOR_IDENTITIES: "github:45510" });
  const authorUser = await upsertIdentity(env.READER_DB, {
    provider: "github",
    providerId: "45510",
    handle: "PaulKinlan",
    name: "Paul Kinlan",
    avatarUrl: "https://avatars.githubusercontent.com/u/45510?v=4",
    profileUrl: "https://github.com/PaulKinlan",
  });
  const authorSession = await createSession(env.READER_DB, authorUser.id);
  const authorRes = await comment(env, authorSession, "Author reply");
  assert.equal(authorRes.status, 201);
  assert.equal((await authorRes.json()).annotation.status, "approved");

  await postAnnotation({
    request: req("/api/reader/annotations", { method: "POST", body: { post: POST, type: "highlight", quote: { exact: "I didn't realise" } }, reader: READER_A }),
    env,
  });

  // Also test direct guard in notifyAnnotation & notifyPendingAnnotation
  assert.equal(
    await notifyAnnotation({ MAILER: m.MAILER }, { row: { status: "approved", type: "comment", post: POST, body: "x" }, origin: ORIGIN, isAuthor: true }),
    false,
  );
  assert.equal(
    await notifyPendingAnnotation({ MAILER: m.MAILER }, { row: { status: "approved", type: "comment", post: POST, body: "x" }, origin: ORIGIN }),
    false,
  );
  assert.equal(m.calls.length, 0);
});

test("a failed send is logged and does not fail the comment", async () => {
  const errors = console.error;
  console.error = () => {};
  try {
    for (const status of [502, "throw"]) {
      const m = fakeMailer(status);
      const env = makeEnv({ MAILER: m.MAILER });
      const { session } = await signIn(env, "ana");
      assert.equal((await comment(env, session)).status, 201);
      assert.equal(m.calls.length, 1);
    }
    const ok = await notifyPendingAnnotation({ MAILER: fakeMailer("throw").MAILER }, {
      row: { status: "pending", type: "comment", post: POST, body: "x" },
      origin: ORIGIN,
    });
    assert.equal(ok, false);
  } finally {
    console.error = errors;
  }
});

test("email body includes the passage for notes and truncates long text", () => {
  const { subject, text } = buildPendingEmail({
    row: { status: "pending", type: "note", post: POST, author_name: "ANA", quote_exact: "reverse engineering", body: "y".repeat(2000), screen: "safe" },
    origin: ORIGIN,
  });
  assert.match(subject, /New note from ANA needs review/);
  assert.match(text, /> reverse engineering/);
  assert.match(text, /Safety screen: safe/);
  assert.ok(text.length < 1800);

  const trusted = buildAnnotationEmail({
    row: { status: "approved", type: "comment", post: POST, author_name: "BO", body: "Great read", screen: "safe" },
    origin: ORIGIN,
  });
  assert.equal(trusted.subject, "[aifoc.us] New comment from BO (trusted)");
  assert.match(trusted.text, /Read and reply: https:\/\/aifoc\.us\/setting-goals\/#reader/);
});

test("a reply is labelled as a reply", () => {
  const { subject } = buildPendingEmail({ row: { status: "pending", type: "comment", parent_id: "a".repeat(32), post: POST, author_name: "ANA", body: "x" }, origin: ORIGIN });
  assert.match(subject, /New reply from ANA needs review/);
});

test("mailer worker sends only to its configured recipient from its configured sender", async () => {
  const sent = [];
  const env = {
    MODERATION_EMAIL_FROM: "comments@aifoc.us",
    MODERATION_EMAIL_TO: "moderator@example.com",
    EMAIL: { send: async (msg) => { sent.push(msg); return { messageId: "m1" }; } },
  };
  const post = (body) => mailer.fetch(new Request("https://aifocus-mailer/send", { method: "POST", body: JSON.stringify(body) }), env);

  let res = await post({ subject: "Hi\r\nBcc: x@evil.test", text: "body", to: "attacker@evil.test" });
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "moderator@example.com");
  assert.equal(sent[0].from.email, "comments@aifoc.us");
  assert.doesNotMatch(sent[0].subject, /[\r\n]/);

  assert.equal((await post({ subject: "", text: "x" })).status, 400);
  assert.equal((await mailer.fetch(new Request("https://aifocus-mailer/send"), env)).status, 405);
  const unconfigured = { ...env, MODERATION_EMAIL_TO: "" };
  assert.equal((await mailer.fetch(new Request("https://x/", { method: "POST", body: "{}" }), unconfigured)).status, 503);
  const whitespaceOnly = { ...env, MODERATION_EMAIL_TO: " ,  " };
  assert.equal((await mailer.fetch(new Request("https://x/", { method: "POST", body: "{}" }), whitespaceOnly)).status, 503);

  sent.length = 0;
  const multiEnv = { ...env, MODERATION_EMAIL_TO: "paul@aifoc.us, paul.kinlan@gmail.com" };
  res = await mailer.fetch(
    new Request("https://aifocus-mailer/send", {
      method: "POST",
      body: JSON.stringify({ subject: "Multi", text: "body", to: "attacker@evil.test" }),
    }),
    multiEnv,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(sent[0].to, ["paul@aifoc.us", "paul.kinlan@gmail.com"]);

  const failing = { ...env, EMAIL: { send: async () => { const e = new Error("no"); e.code = "E_SENDER_NOT_VERIFIED"; throw e; } } };
  const errors = console.error;
  console.error = () => {};
  try {
    res = await mailer.fetch(new Request("https://x/", { method: "POST", body: JSON.stringify({ subject: "s", text: "t" }) }), failing);
  } finally {
    console.error = errors;
  }
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error, "E_SENDER_NOT_VERIFIED");
});
