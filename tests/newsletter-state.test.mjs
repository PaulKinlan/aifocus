import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createD1 } from "./helpers/d1.mjs";
import { onRequest } from "../functions/_middleware.js";
import { onRequestGet as getAccount, onRequestPatch as patchAccount } from "../functions/api/account.js";
import { onRequestGet as me } from "../functions/api/auth/me.js";
import { SESSION_COOKIE, SUBSCRIBED_COOKIE, upsertIdentity, createSession } from "../functions/_lib/auth.js";

const ORIGIN = "https://aifoc.us";
const migration = (name) => fileURLToPath(new URL(`../migrations/${name}`, import.meta.url));
const MIGRATIONS_WITH_NEWSLETTER = [
  "0001_reader.sql",
  "0003_auth.sql",
  "0005_reaction_ip.sql",
  "0006_write_events.sql",
  "0010_read_events.sql",
  "0014_newsletter.sql",
].map(migration);

const MIGRATIONS_PRE_NEWSLETTER = [
  "0001_reader.sql",
  "0003_auth.sql",
  "0005_reaction_ip.sql",
  "0006_write_events.sql",
  "0010_read_events.sql",
].map(migration);

async function seedSignedIn(migrations = MIGRATIONS_WITH_NEWSLETTER) {
  const db = createD1(migrations);
  const user = await upsertIdentity(db, {
    provider: "github",
    providerId: "nl-user-1",
    handle: "reader",
    name: "Reader",
    profileUrl: "https://github.com/reader",
  });
  const token = await createSession(db, user.id);
  return { env: { READER_DB: db }, user, token };
}

const makeReq = (path, { method = "GET", origin, cookie, body } = {}) => {
  const headers = new Headers();
  if (origin) headers.set("Origin", origin);
  if (cookie) headers.set("Cookie", cookie);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
};

test("middleware: ?subscribed=1 sets 1-year server cookie on content pages", async () => {
  const res = await onRequest({
    request: makeReq("/in-browser-ai-router/?subscribed=1"),
    next: async () => new Response("<html>ok</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    env: {},
  });
  const setCookie = res.headers.get("Set-Cookie") || "";
  assert.match(setCookie, new RegExp(`^${SUBSCRIBED_COOKIE}=1; Path=/; Max-Age=31536000; Secure; SameSite=Lax$`));
});

test("middleware: /?subscribed=1 preserves query param and sets server cookie on latest-post redirect", async () => {
  const res = await onRequest({
    request: makeReq("/?subscribed=1"),
    next: async () => new Response("<html>home</html>", { status: 200 }),
    env: {
      ASSETS: {
        fetch: async () => new Response("/in-browser-ai-router/", { status: 200 }),
      },
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), `${ORIGIN}/in-browser-ai-router/?subscribed=1`);
  assert.equal(
    res.headers.get("Set-Cookie"),
    `${SUBSCRIBED_COOKIE}=1; Path=/; Max-Age=31536000; Secure; SameSite=Lax`,
  );
});

test("middleware: normal page request without ?subscribed=1 sets no subscribed cookie", async () => {
  const res = await onRequest({
    request: makeReq("/in-browser-ai-router/"),
    next: async () => new Response("<html>ok</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    env: {},
  });
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("PATCH /api/account: refuses foreign origin (403), signed-out (401), and non-boolean body (400)", async () => {
  const { env, token } = await seedSignedIn();

  const foreign = await patchAccount({
    request: makeReq("/api/account", {
      method: "PATCH",
      origin: "https://evil.example",
      cookie: `${SESSION_COOKIE}=${token}`,
      body: { newsletterSubscribed: true },
    }),
    env,
  });
  assert.equal(foreign.status, 403);

  const signedOut = await patchAccount({
    request: makeReq("/api/account", {
      method: "PATCH",
      origin: ORIGIN,
      body: { newsletterSubscribed: true },
    }),
    env,
  });
  assert.equal(signedOut.status, 401);

  const badBody = await patchAccount({
    request: makeReq("/api/account", {
      method: "PATCH",
      origin: ORIGIN,
      cookie: `${SESSION_COOKIE}=${token}`,
      body: { newsletterSubscribed: "yes" },
    }),
    env,
  });
  assert.equal(badBody.status, 400);
});

test("PATCH /api/account: toggles newsletter preference in D1, cookie, GET /api/account, and GET /api/auth/me", async () => {
  const { env, token } = await seedSignedIn();
  const cookie = `${SESSION_COOKIE}=${token}`;

  const onRes = await patchAccount({
    request: makeReq("/api/account", {
      method: "PATCH",
      origin: ORIGIN,
      cookie,
      body: { newsletterSubscribed: true },
    }),
    env,
  });
  assert.equal(onRes.status, 200);
  const onBody = await onRes.json();
  assert.equal(onBody.newsletterSubscribed, true);
  assert.equal(typeof onBody.newsletterSubscribedAt, "number");
  assert.equal(
    onRes.headers.get("Set-Cookie"),
    `${SUBSCRIBED_COOKIE}=1; Path=/; Max-Age=31536000; Secure; SameSite=Lax`,
  );

  const accOn = await (await getAccount({ request: makeReq("/api/account", { cookie }), env })).json();
  assert.equal(accOn.user.newsletterSubscribed, true);
  const meOn = await (await me({ request: makeReq("/api/auth/me", { cookie }), env })).json();
  assert.equal(meOn.user.newsletterSubscribed, true);

  const offRes = await patchAccount({
    request: makeReq("/api/account", {
      method: "PATCH",
      origin: ORIGIN,
      cookie,
      body: { newsletterSubscribed: false },
    }),
    env,
  });
  assert.equal(offRes.status, 200);
  const offBody = await offRes.json();
  assert.equal(offBody.newsletterSubscribed, false);
  assert.equal(offBody.newsletterSubscribedAt, null);
  assert.equal(
    offRes.headers.get("Set-Cookie"),
    `${SUBSCRIBED_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`,
  );

  const accOff = await (await getAccount({ request: makeReq("/api/account", { cookie }), env })).json();
  assert.equal(accOff.user.newsletterSubscribed, false);
  const meOff = await (await me({ request: makeReq("/api/auth/me", { cookie }), env })).json();
  assert.equal(meOff.user.newsletterSubscribed, false);
});

test("pre-migration DB: GET /api/account and GET /api/auth/me return false, PATCH returns 503 cleanly", async () => {
  const { env, token } = await seedSignedIn(MIGRATIONS_PRE_NEWSLETTER);
  const cookie = `${SESSION_COOKIE}=${token}`;

  const accRes = await getAccount({ request: makeReq("/api/account", { cookie }), env });
  assert.equal(accRes.status, 200);
  assert.equal((await accRes.json()).user.newsletterSubscribed, false);

  const meRes = await me({ request: makeReq("/api/auth/me", { cookie }), env });
  assert.equal(meRes.status, 200);
  assert.equal((await meRes.json()).user.newsletterSubscribed, false);

  const patchRes = await patchAccount({
    request: makeReq("/api/account", {
      method: "PATCH",
      origin: ORIGIN,
      cookie,
      body: { newsletterSubscribed: true },
    }),
    env,
  });
  assert.equal(patchRes.status, 503);
});
