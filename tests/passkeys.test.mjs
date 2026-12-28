// End-to-end WebAuthn / Passkey tests using a real P-256 ECDSA software
// authenticator verified by @simplewebauthn/server against SQLite/D1.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createD1 } from "./helpers/d1.mjs";
import { onRequestGet as passkeyGet, onRequestPost as passkeyPost } from "../functions/api/auth/passkey/[step].js";
import { onRequestGet as getAccount } from "../functions/api/account.js";
import { onRequestGet as getMe } from "../functions/api/auth/me.js";
import { SESSION_COOKIE, base64url, createSession, upsertIdentity } from "../functions/_lib/auth.js";

const MIGRATIONS = [
  "0001_reader.sql",
  "0003_auth.sql",
  "0005_reaction_ip.sql",
  "0006_write_events.sql",
  "0008_auth_start_log.sql",
  "0010_read_events.sql",
  "0018_fabric.sql",
  "0021_fabric_agents_and_guids.sql",
  "0023_passkeys.sql",
].map((f) => fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)));

const ORIGIN = "https://aifoc.us";
const RP_ID = "aifoc.us";

// --- Minimal CBOR + DER + software WebAuthn authenticator helpers ---
function cborUint(major, value) {
  const mt = major << 5;
  if (value < 24) return Uint8Array.of(mt | value);
  if (value < 0x100) return Uint8Array.of(mt | 24, value);
  if (value < 0x10000) return Uint8Array.of(mt | 25, (value >> 8) & 0xff, value & 0xff);
  return Uint8Array.of(mt | 26, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}
function cborInt(n) {
  return n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n);
}
function cborBytes(bytes) {
  const head = cborUint(2, bytes.length);
  const out = new Uint8Array(head.length + bytes.length);
  out.set(head);
  out.set(bytes, head.length);
  return out;
}
function cborText(str) {
  const bytes = new TextEncoder().encode(str);
  const head = cborUint(3, bytes.length);
  const out = new Uint8Array(head.length + bytes.length);
  out.set(head);
  out.set(bytes, head.length);
  return out;
}
function concat(...arrays) {
  const len = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}
function cborMap(entries) {
  return concat(cborUint(5, entries.length), ...entries.flat());
}
function rawSigToDer(raw) {
  const trimInt = (slice) => {
    let i = 0;
    while (i < slice.length - 1 && slice[i] === 0) i += 1;
    let body = slice.slice(i);
    if (body[0] & 0x80) body = concat(Uint8Array.of(0), body);
    return concat(Uint8Array.of(0x02, body.length), body);
  };
  const r = trimInt(raw.slice(0, 32));
  const s = trimInt(raw.slice(32, 64));
  return concat(Uint8Array.of(0x30, r.length + s.length), r, s);
}

async function createSoftPasskey(rpId = RP_ID, origin = ORIGIN) {
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  const rawX = Buffer.from(jwk.x, "base64url");
  const rawY = Buffer.from(jwk.y, "base64url");
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)], // kty: EC2
    [cborInt(3), cborInt(-7)], // alg: ES256
    [cborInt(-1), cborInt(1)], // crv: P-256
    [cborInt(-2), cborBytes(new Uint8Array(rawX))],
    [cborInt(-3), cborBytes(new Uint8Array(rawY))],
  ]);
  const credentialIdBytes = crypto.getRandomValues(new Uint8Array(32));
  const id = base64url(credentialIdBytes);
  let signCount = 0;

  const rpIdHash = async () => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)));
  const uint32be = (n) => Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  const uint16be = (n) => Uint8Array.of((n >>> 8) & 0xff, n & 0xff);

  return {
    id,
    async register(challenge) {
      const clientDataJSON = new TextEncoder().encode(
        JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
      );
      const aaguid = new Uint8Array(16);
      const flags = Uint8Array.of(0x01 | 0x04 | 0x40); // UP | UV | AT
      const authData = concat(
        await rpIdHash(),
        flags,
        uint32be(signCount),
        aaguid,
        uint16be(credentialIdBytes.length),
        credentialIdBytes,
        coseKey,
      );
      const attestationObject = cborMap([
        [cborText("fmt"), cborText("none")],
        [cborText("attStmt"), cborMap([])],
        [cborText("authData"), cborBytes(authData)],
      ]);
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: base64url(clientDataJSON),
          attestationObject: base64url(attestationObject),
          transports: ["internal", "hybrid"],
        },
        clientExtensionResults: {},
      };
    },
    async authenticate(challenge, { bumpCounter = true } = {}) {
      if (bumpCounter) signCount += 1;
      const clientDataJSON = new TextEncoder().encode(
        JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
      );
      const clientDataHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataJSON));
      const flags = Uint8Array.of(0x01 | 0x04 | 0x10 | 0x08); // UP | UV | BS | BE
      const authenticatorData = concat(await rpIdHash(), flags, uint32be(signCount));
      const signed = concat(authenticatorData, clientDataHash);
      const rawSig = new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keyPair.privateKey, signed),
      );
      const derSig = rawSigToDer(rawSig);
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: base64url(clientDataJSON),
          authenticatorData: base64url(authenticatorData),
          signature: base64url(derSig),
        },
        clientExtensionResults: {},
      };
    },
  };
}

const makeEnv = () => ({ READER_DB: createD1(MIGRATIONS) });

function makeReq(path, { method = "GET", body, session, origin = ORIGIN, ip = "198.51.100.1", ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X)" } = {}) {
  const headers = new Headers({ "CF-Connecting-IP": ip, "User-Agent": ua });
  if (origin !== null) headers.set("Origin", origin);
  if (session) headers.set("Cookie", `${SESSION_COOKIE}=${session}`);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function extractSessionCookie(res) {
  const setCookie = res.headers.get("Set-Cookie") || "";
  const m = new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(setCookie);
  return m ? m[1] : null;
}

test("passkey: register new named account, discoverable sign-in, rename, lockout guard, and delete", async () => {
  const env = makeEnv();
  const meRes = await getMe({ request: makeReq("/api/auth/me"), env });
  const meBody = await meRes.json();
  assert.equal(meBody.passkeyAvailable, true);

  // 1. Register new named account without OAuth
  const optRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/register-options", {
      method: "POST",
      body: { displayName: "Ada Lovelace" },
    }),
    env,
    params: { step: "register-options" },
  });
  assert.equal(optRes.status, 200);
  const optData = await optRes.json();
  assert.equal(optData.rpId, RP_ID);
  assert.equal(optData.options.rp.id, RP_ID);
  assert.equal(optData.options.authenticatorSelection?.authenticatorAttachment, undefined);

  const key1 = await createSoftPasskey();
  const regCredential = await key1.register(optData.options.challenge);
  const verifyRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/register-verify", {
      method: "POST",
      body: { challengeId: optData.challengeId, credential: regCredential },
    }),
    env,
    params: { step: "register-verify" },
  });
  assert.equal(verifyRes.status, 201, await verifyRes.clone().text());
  const verifyData = await verifyRes.json();
  assert.equal(verifyData.ok, true);
  assert.equal(verifyData.user.displayName, "Ada Lovelace");
  assert.equal(verifyData.userId, verifyData.user.id);
  assert.equal(optData.options.user.id, verifyData.user.id, "options.user.id matches Base64URL users.id");
  assert.equal(verifyData.passkey.name, "macOS passkey");

  const session1 = extractSessionCookie(verifyRes);
  assert.ok(session1, "session cookie issued on new passkey account");

  // Replaying the same challenge is rejected
  const replayRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/register-verify", {
      method: "POST",
      body: { challengeId: optData.challengeId, credential: regCredential },
    }),
    env,
    params: { step: "register-verify" },
  });
  assert.equal(replayRes.status, 400);

  // GET /api/account returns the passkey and rpId
  const acctRes = await getAccount({ request: makeReq("/api/account", { session: session1 }), env });
  assert.equal(acctRes.status, 200);
  const acctData = await acctRes.json();
  assert.equal(acctData.rpId, RP_ID);
  assert.equal(acctData.passkeys.length, 1);
  assert.equal(acctData.passkeys[0].id, key1.id);

  // 2. Discoverable sign-in with key1
  const loginOptRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/login-options", { method: "POST", body: {} }),
    env,
    params: { step: "login-options" },
  });
  assert.equal(loginOptRes.status, 200);
  const loginOptData = await loginOptRes.json();
  assert.deepEqual(loginOptData.options.allowCredentials, []);

  const assertion = await key1.authenticate(loginOptData.options.challenge);
  const loginVerifyRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/login-verify", {
      method: "POST",
      body: { challengeId: loginOptData.challengeId, credential: assertion },
    }),
    env,
    params: { step: "login-verify" },
  });
  assert.equal(loginVerifyRes.status, 200, await loginVerifyRes.clone().text());
  const loginVerifyData = await loginVerifyRes.json();
  assert.equal(loginVerifyData.user.id, verifyData.user.id);
  assert.ok(extractSessionCookie(loginVerifyRes));

  const rowAfterLogin = env.READER_DB.raw.prepare("SELECT counter, last_used_at FROM passkeys WHERE id = ?").get(key1.id);
  assert.equal(Number(rowAfterLogin.counter), 1);
  assert.ok(rowAfterLogin.last_used_at > 0);

  // 3. Unknown credential returns explicit HTTP 404 for signalUnknownCredential()
  const unknownOpt = await (
    await passkeyPost({
      request: makeReq("/api/auth/passkey/login-options", { method: "POST", body: {} }),
      env,
      params: { step: "login-options" },
    })
  ).json();
  const unknownKey = await createSoftPasskey();
  const unknownVerifyRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/login-verify", {
      method: "POST",
      body: {
        challengeId: unknownOpt.challengeId,
        credential: await unknownKey.authenticate(unknownOpt.options.challenge),
      },
    }),
    env,
    params: { step: "login-verify" },
  });
  assert.equal(unknownVerifyRes.status, 404);
  const unknownBody = await unknownVerifyRes.json();
  assert.equal(unknownBody.code, "unknown_credential");
  assert.equal(unknownBody.rpId, RP_ID);

  // 4. Lockout guard blocks removing the only sign-in method
  const blockedDelete = await passkeyPost({
    request: makeReq("/api/auth/passkey/delete", {
      method: "POST",
      session: session1,
      body: { id: key1.id },
    }),
    env,
    params: { step: "delete" },
  });
  assert.equal(blockedDelete.status, 400);

  // 5. Add a second passkey; excludeCredentials includes key1
  const opt2Res = await passkeyPost({
    request: makeReq("/api/auth/passkey/register-options", {
      method: "POST",
      session: session1,
      body: {},
    }),
    env,
    params: { step: "register-options" },
  });
  const opt2 = await opt2Res.json();
  assert.deepEqual(
    opt2.options.excludeCredentials.map((c) => c.id),
    [key1.id],
  );
  const key2 = await createSoftPasskey();
  const reg2Res = await passkeyPost({
    request: makeReq("/api/auth/passkey/register-verify", {
      method: "POST",
      session: session1,
      body: { challengeId: opt2.challengeId, credential: await key2.register(opt2.options.challenge), label: "YubiKey" },
    }),
    env,
    params: { step: "register-verify" },
  });
  assert.equal(reg2Res.status, 200);
  const reg2Data = await reg2Res.json();
  assert.equal(reg2Data.passkey.name, "YubiKey");
  assert.equal(reg2Data.allAcceptedCredentialIds.length, 2);

  // 6. Rename key1
  const renameRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/rename", {
      method: "POST",
      session: session1,
      body: { id: key1.id, name: "Work MacBook" },
    }),
    env,
    params: { step: "rename" },
  });
  assert.equal(renameRes.status, 200);
  assert.equal((await renameRes.json()).name, "Work MacBook");

  // 7. Delete key1 now succeeds and returns remainingIds for signalAllAcceptedCredentials
  const delRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/delete", {
      method: "POST",
      session: session1,
      body: { id: key1.id },
    }),
    env,
    params: { step: "delete" },
  });
  assert.equal(delRes.status, 200);
  const delData = await delRes.json();
  assert.equal(delData.rpId, RP_ID);
  assert.equal(delData.userId, verifyData.user.id);
  assert.deepEqual(delData.remainingIds, [key2.id]);
});

test("passkey: link to existing OAuth account, block cross-user rename, cross-origin CSRF, and blocked users", async () => {
  const env = makeEnv();
  const alice = await upsertIdentity(env.READER_DB, {
    provider: "github",
    providerId: "101",
    handle: "alice",
    name: "Alice",
  });
  const aliceSession = await createSession(env.READER_DB, alice.id);
  const bob = await upsertIdentity(env.READER_DB, {
    provider: "github",
    providerId: "202",
    handle: "bob",
    name: "Bob",
  });
  const bobSession = await createSession(env.READER_DB, bob.id);

  // Cross-origin POST is rejected with 403
  const csrfRes = await passkeyPost({
    request: makeReq("/api/auth/passkey/login-options", {
      method: "POST",
      origin: "https://evil.example",
      body: {},
    }),
    env,
    params: { step: "login-options" },
  });
  assert.equal(csrfRes.status, 403);

  // Alice links a passkey
  const opt = await (
    await passkeyPost({
      request: makeReq("/api/auth/passkey/register-options", {
        method: "POST",
        session: aliceSession,
        body: {},
      }),
      env,
      params: { step: "register-options" },
    })
  ).json();
  const key = await createSoftPasskey();
  const reg = await passkeyPost({
    request: makeReq("/api/auth/passkey/register-verify", {
      method: "POST",
      session: aliceSession,
      body: { challengeId: opt.challengeId, credential: await key.register(opt.options.challenge) },
    }),
    env,
    params: { step: "register-verify" },
  });
  assert.equal(reg.status, 200);

  // GET list shows Alice's passkey
  const listRes = await passkeyGet({
    request: makeReq("/api/auth/passkey/list", { session: aliceSession }),
    env,
    params: { step: "list" },
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.passkeys.length, 1);

  // Bob cannot rename Alice's passkey
  const crossRename = await passkeyPost({
    request: makeReq("/api/auth/passkey/rename", {
      method: "POST",
      session: bobSession,
      body: { id: key.id, name: "Hijacked" },
    }),
    env,
    params: { step: "rename" },
  });
  assert.equal(crossRename.status, 404);

  // Alice CAN delete her sole passkey because she still has a GitHub identity
  const delAlice = await passkeyPost({
    request: makeReq("/api/auth/passkey/delete", {
      method: "POST",
      session: aliceSession,
      body: { id: key.id },
    }),
    env,
    params: { step: "delete" },
  });
  assert.equal(delAlice.status, 200);

  // Blocked user cannot sign in with passkey
  const optBob = await (
    await passkeyPost({
      request: makeReq("/api/auth/passkey/register-options", { method: "POST", session: bobSession, body: {} }),
      env,
      params: { step: "register-options" },
    })
  ).json();
  const bobKey = await createSoftPasskey();
  await passkeyPost({
    request: makeReq("/api/auth/passkey/register-verify", {
      method: "POST",
      session: bobSession,
      body: { challengeId: optBob.challengeId, credential: await bobKey.register(optBob.options.challenge) },
    }),
    env,
    params: { step: "register-verify" },
  });
  env.READER_DB.raw.prepare("UPDATE users SET status = 'blocked' WHERE id = ?").run(bob.id);
  const loginOpt = await (
    await passkeyPost({
      request: makeReq("/api/auth/passkey/login-options", { method: "POST", body: {} }),
      env,
      params: { step: "login-options" },
    })
  ).json();
  const blockedLogin = await passkeyPost({
    request: makeReq("/api/auth/passkey/login-verify", {
      method: "POST",
      body: { challengeId: loginOpt.challengeId, credential: await bobKey.authenticate(loginOpt.options.challenge) },
    }),
    env,
    params: { step: "login-verify" },
  });
  assert.equal(blockedLogin.status, 403);
});

test("passkey: concurrent deletes cannot remove the last sign-in method (#123)", async () => {
  const env = makeEnv();
  const user = await upsertIdentity(env.READER_DB, { provider: "github", providerId: "303", handle: "cara", name: "Cara" });
  const session = await createSession(env.READER_DB, user.id);
  env.READER_DB.raw.prepare("DELETE FROM identities WHERE user_id = ?").run(user.id);
  const add = env.READER_DB.raw.prepare(
    "INSERT INTO passkeys (id, user_id, public_key, counter, name, created_at) VALUES (?, ?, 'pk', 0, 'key', 1)",
  );
  add.run("key-one", user.id);
  add.run("key-two", user.id);
  const remove = (id) =>
    passkeyPost({
      request: makeReq("/api/auth/passkey/delete", { method: "POST", session, body: { id } }),
      env,
      params: { step: "delete" },
    });
  const statuses = (await Promise.all([remove("key-one"), remove("key-two")])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 400]);
  assert.equal(env.READER_DB.raw.prepare("SELECT COUNT(*) AS n FROM passkeys").get().n, 1);
});

test("passkey: verify steps are metered and long challenge ids are refused (#117)", async () => {
  for (const step of ["login-verify", "register-verify"]) {
    const env = makeEnv();
    const post = () =>
      passkeyPost({
        request: makeReq(`/api/auth/passkey/${step}`, { method: "POST", body: { challengeId: "aa", credential: { id: "x" } } }),
        env,
        params: { step },
      });
    assert.equal((await post()).status, 400);
    const { ip_hash: ipHash } = env.READER_DB.raw.prepare("SELECT ip_hash FROM read_events").get();
    const spend = env.READER_DB.raw.prepare("INSERT INTO read_events (ip_hash, created_at) VALUES (?, ?)");
    for (let i = 0; i < 600; i++) spend.run(ipHash, Date.now());
    assert.equal((await post()).status, 429, step);
  }
});
