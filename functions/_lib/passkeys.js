// WebAuthn / Passkeys server helpers using @simplewebauthn/server.
//
// Follows Modern Web Guidance passkey best practices:
// - Verified via @simplewebauthn/server (never hand-rolled COSE/CBOR parsing).
// - RP ID is resolved on the server and returned to clients (never derived from
//   window.location.hostname on the client).
// - Single-use challenges are stored in D1 (passkey_challenges) with atomic
//   DELETE ... RETURNING consumption and stored expected userVerification.
// - authenticatorAttachment is omitted so both platform passkeys and roaming
//   hardware security keys work.
// - Unknown credentials on login-verify return an explicit HTTP 404 signal so
//   clients can call PublicKeyCredential.signalUnknownCredential().
// - Public keys are stored as Base64URL TEXT in D1 (multi-KB / PQC ready).

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import {
  base64url,
  base64urlDecode,
  createSession,
  publicUser,
  randomToken,
  sessionCookie,
  subscribedCookie,
} from "./auth.js";

const RP_NAME = "aifoc.us";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();

export function resolveRp(request, env) {
  const reqUrl = new URL(request.url);
  const rpID = env?.WEBAUTHN_RP_ID || reqUrl.hostname;
  const expectedOrigin = reqUrl.origin;
  return { rpName: RP_NAME, rpID, expectedOrigin };
}

export function cleanDisplayName(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

export function cleanPasskeyLabel(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

export function deriveDefaultLabel(request) {
  const ua = String(request?.headers?.get("User-Agent") || "");
  if (/iPhone/i.test(ua)) return "iPhone passkey";
  if (/iPad/i.test(ua)) return "iPad passkey";
  if (/Android/i.test(ua)) return "Android passkey";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macOS passkey";
  if (/Windows/i.test(ua)) return "Windows passkey";
  if (/Linux|CrOS/i.test(ua)) return "Linux passkey";
  return "Passkey";
}

function userIdBytes(userId) {
  if (typeof userId === "string" && BASE64URL_RE.test(userId)) {
    try {
      const decoded = base64urlDecode(userId);
      if (decoded.length > 0 && base64url(decoded) === userId) return decoded;
    } catch {
      // Fall through to UTF-8 encoding for legacy non-base64url IDs.
    }
  }
  return textEncoder.encode(String(userId));
}

function parseTransports(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export async function listPasskeys(db, userId) {
  const { results = [] } = await db
    .prepare(
      `SELECT id, name, device_type, backed_up, transports, aaguid, created_at, last_used_at
       FROM passkeys WHERE user_id = ? ORDER BY created_at ASC`,
    )
    .bind(userId)
    .all();
  return results.map((r) => ({
    id: r.id,
    name: r.name || "Passkey",
    deviceType: r.device_type || "singleDevice",
    backedUp: Boolean(r.backed_up),
    transports: parseTransports(r.transports),
    aaguid: r.aaguid || "",
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at ?? null,
  }));
}

async function storeChallenge(
  db,
  { kind, challenge, userId = null, displayName = null, userVerification = "preferred" },
  now = Date.now(),
) {
  const id = randomToken(24);
  await db.prepare("DELETE FROM passkey_challenges WHERE expires_at <= ?").bind(now).run();
  await db
    .prepare(
      `INSERT INTO passkey_challenges (id, kind, challenge, user_id, display_name, user_verification, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, kind, challenge, userId, displayName, userVerification, now + CHALLENGE_TTL_MS)
    .run();
  return id;
}

async function consumeChallenge(db, challengeId, expectedKind, now = Date.now()) {
  if (typeof challengeId !== "string" || challengeId.length > 64 || !BASE64URL_RE.test(challengeId)) return null;
  const row = await db
    .prepare("DELETE FROM passkey_challenges WHERE id = ? RETURNING *")
    .bind(challengeId)
    .first();
  if (!row) return null;
  if (row.kind !== expectedKind || Number(row.expires_at) <= now) return null;
  return row;
}

export async function beginRegistration({ request, env, db, user = null, displayName = "", now = Date.now() }) {
  const { rpName, rpID } = resolveRp(request, env);
  let userId;
  let userName;
  let userDisplayName;
  let excludeCredentials = [];
  let storedDisplayName = null;

  if (user) {
    userId = user.id;
    userName = user.display_name || user.id;
    userDisplayName = user.display_name || user.id;
    const existing = await listPasskeys(db, user.id);
    excludeCredentials = existing.map((p) => ({
      id: p.id,
      ...(p.transports.length ? { transports: p.transports } : {}),
    }));
  } else {
    const cleaned = cleanDisplayName(displayName);
    if (!cleaned) {
      return { status: 400, error: "Please enter a display name (1–40 characters)." };
    }
    userId = randomToken(16);
    userName = cleaned;
    userDisplayName = cleaned;
    storedDisplayName = cleaned;
  }

  const userVerification = "preferred";
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: userIdBytes(userId),
    userName,
    userDisplayName,
    attestationType: "none",
    excludeCredentials,
    // Omit authenticatorAttachment so both platform passkeys and roaming
    // security keys can be registered.
    authenticatorSelection: {
      residentKey: "required",
      userVerification,
    },
    timeout: 60000,
  });

  const challengeId = await storeChallenge(
    db,
    {
      kind: "register",
      challenge: options.challenge,
      userId,
      displayName: storedDisplayName,
      userVerification,
    },
    now,
  );

  return { status: 200, challengeId, rpId: rpID, options };
}

export async function finishRegistration({
  request,
  env,
  db,
  currentUser = null,
  challengeId,
  credential,
  label = "",
  now = Date.now(),
}) {
  const { rpID, expectedOrigin } = resolveRp(request, env);
  if (!credential || typeof credential !== "object") {
    return { status: 400, error: "Missing passkey credential." };
  }
  const challengeRow = await consumeChallenge(db, challengeId, "register", now);
  if (!challengeRow) {
    return { status: 400, error: "Passkey registration expired. Try again." };
  }

  const isAddingToExisting = Boolean(currentUser);
  if (isAddingToExisting) {
    if (challengeRow.user_id !== currentUser.id) {
      return { status: 400, error: "Passkey registration session mismatch. Try again." };
    }
  } else if (!challengeRow.display_name) {
    return { status: 400, error: "Passkey registration was started while signed in. Try again." };
  }

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: challengeRow.user_verification === "required",
    });
  } catch (err) {
    console.error("passkey register verify failed", err?.message || err);
    return { status: 400, error: "Could not verify passkey registration." };
  }

  if (!verification?.verified || !verification.registrationInfo) {
    return { status: 400, error: "Passkey registration was not verified." };
  }

  const info = verification.registrationInfo;
  const cred = info.credential;
  const credId = cred.id;
  const existing = await db.prepare("SELECT id FROM passkeys WHERE id = ?").bind(credId).first();
  if (existing) {
    return { status: 409, error: "This passkey is already registered." };
  }

  const publicKeyB64 = base64url(cred.publicKey);
  const counter = Number(cred.counter) || 0;
  const deviceType = info.credentialDeviceType || "singleDevice";
  const backedUp = info.credentialBackedUp ? 1 : 0;
  const aaguid = typeof info.aaguid === "string" ? info.aaguid : "";
  const transports = Array.isArray(credential?.response?.transports)
    ? credential.response.transports.filter((t) => typeof t === "string")
    : [];
  const name = cleanPasskeyLabel(label) || deriveDefaultLabel(request);
  const userId = challengeRow.user_id;

  const insertPasskeyStmt = db
    .prepare(
      `INSERT INTO passkeys (id, user_id, public_key, counter, device_type, backed_up, transports, aaguid, name, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    )
    .bind(credId, userId, publicKeyB64, counter, deviceType, backedUp, JSON.stringify(transports), aaguid, name, now);

  let setCookies = [];
  let userRow;
  if (isAddingToExisting) {
    await insertPasskeyStmt.run();
    userRow = currentUser;
  } else {
    const insertUserStmt = db
      .prepare(
        `INSERT INTO users (id, display_name, avatar_url, profile_url, trusted, status, created_at, updated_at)
         VALUES (?, ?, NULL, NULL, 0, 'active', ?, ?)`,
      )
      .bind(userId, challengeRow.display_name, now, now);
    await db.batch([insertUserStmt, insertPasskeyStmt]);
    userRow = await db.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
    const token = await createSession(db, userId, now);
    setCookies = [sessionCookie(token)];
  }

  const passkeys = await listPasskeys(db, userId);
  const created = passkeys.find((p) => p.id === credId) || null;
  return {
    status: isAddingToExisting ? 200 : 201,
    ok: true,
    user: publicUser(userRow),
    rpId: rpID,
    userId,
    passkey: created,
    allAcceptedCredentialIds: passkeys.map((p) => p.id),
    setCookies,
  };
}

export async function beginAuthentication({ request, env, db, now = Date.now() }) {
  const { rpID } = resolveRp(request, env);
  const userVerification = "preferred";
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification,
    allowCredentials: [],
    timeout: 60000,
  });

  const challengeId = await storeChallenge(
    db,
    {
      kind: "login",
      challenge: options.challenge,
      userVerification,
    },
    now,
  );

  return { status: 200, challengeId, rpId: rpID, options };
}

export async function finishAuthentication({
  request,
  env,
  db,
  challengeId,
  credential,
  now = Date.now(),
}) {
  const { rpID, expectedOrigin } = resolveRp(request, env);
  if (!credential || typeof credential !== "object" || typeof credential.id !== "string") {
    return { status: 400, error: "Missing passkey credential." };
  }
  const challengeRow = await consumeChallenge(db, challengeId, "login", now);
  if (!challengeRow) {
    return { status: 400, error: "Sign-in timed out. Try again." };
  }

  const passkey = await db.prepare("SELECT * FROM passkeys WHERE id = ?").bind(credential.id).first();
  if (!passkey) {
    // Explicit 404 lets the client invoke PublicKeyCredential.signalUnknownCredential().
    return {
      status: 404,
      error: "This passkey is not recognized for this site.",
      code: "unknown_credential",
      rpId: rpID,
    };
  }

  const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(passkey.user_id).first();
  if (!user) {
    return {
      status: 404,
      error: "This passkey is not recognized for this site.",
      code: "unknown_credential",
      rpId: rpID,
    };
  }
  if (user.status !== "active") {
    return { status: 403, error: "This account cannot sign in." };
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: challengeRow.user_verification === "required",
      credential: {
        id: passkey.id,
        publicKey: base64urlDecode(passkey.public_key),
        counter: Number(passkey.counter) || 0,
        transports: parseTransports(passkey.transports),
      },
    });
  } catch (err) {
    console.error("passkey login verify failed", err?.message || err);
    return { status: 400, error: "Could not verify passkey sign-in." };
  }

  if (!verification?.verified || !verification.authenticationInfo) {
    return { status: 401, error: "Passkey sign-in was not verified." };
  }

  const info = verification.authenticationInfo;
  const nextCounter = Math.max(Number(passkey.counter) || 0, Number(info.newCounter) || 0);
  const backedUp = info.credentialBackedUp ? 1 : Number(passkey.backed_up) ? 1 : 0;

  await db
    .prepare("UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?")
    .bind(nextCounter, backedUp, now, passkey.id)
    .run();

  const token = await createSession(db, user.id, now);
  const setCookies = [sessionCookie(token)];
  if (user.newsletter_subscribed_at) setCookies.push(subscribedCookie());

  return {
    status: 200,
    ok: true,
    user: publicUser(user),
    rpId: rpID,
    setCookies,
  };
}
