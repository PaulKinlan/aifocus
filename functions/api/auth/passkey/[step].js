// GET/POST /api/auth/passkey/:step
//
// Steps:
//   GET  /api/auth/passkey/list
//   POST /api/auth/passkey/register-options
//   POST /api/auth/passkey/register-verify
//   POST /api/auth/passkey/login-options
//   POST /api/auth/passkey/login-verify
//   POST /api/auth/passkey/rename
//   POST /api/auth/passkey/delete

import { getSessionUser } from "../../../_lib/auth.js";
import { applySecurityHeaders } from "../../../_lib/headers.js";
import {
  beginAuthentication,
  beginRegistration,
  cleanPasskeyLabel,
  finishAuthentication,
  finishRegistration,
  listPasskeys,
  resolveRp,
} from "../../../_lib/passkeys.js";
import { hashIp, isSameOrigin, json, reserveReadEvent, UNKNOWN_IP_BUCKET } from "../../../_lib/reader.js";
import { reserveAuthStartSlot } from "../start/[provider].js";

function jsonWithCookies(body, status = 200, setCookies = []) {
  const res = json(body, status);
  if (!setCookies.length) return res;
  const headers = new Headers(res.headers);
  for (const c of setCookies) headers.append("Set-Cookie", c);
  return applySecurityHeaders(new Response(res.body, { status, headers }));
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

// Spends one slot of the shared per-IP read budget. Returns a refusal response,
// or null when the request may go on.
async function refuseOverReadBudget(request, db) {
  let ipHash = null;
  try {
    ipHash = await hashIp(db, request.headers.get("CF-Connecting-IP"));
  } catch (err) {
    console.error("passkey: ip hash failed, using shared bucket", err?.message || err);
  }
  const budget = await reserveReadEvent(db, ipHash);
  if (budget === "limited") return json({ error: "Too many requests. Please try again later." }, 429);
  if (budget === "error") return json({ error: "Passkeys are unavailable. Please try again later." }, 503);
  return null;
}

export async function onRequestGet({ request, env, params }) {
  if (params.step !== "list") return json({ error: "Not found" }, 404);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Passkeys are not available." }, 503);

  const refused = await refuseOverReadBudget(request, db);
  if (refused) return refused;

  const user = await getSessionUser(request, db);
  if (!user) return json({ error: "Not signed in" }, 401);

  const { rpID } = resolveRp(request, env);
  return json({
    rpId: rpID,
    userId: user.id,
    passkeys: await listPasskeys(db, user.id),
  });
}

export async function onRequestPost({ request, env, params }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Passkeys are not available." }, 503);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  const step = params.step;
  const now = Date.now();

  if (step === "register-options" || step === "login-options") {
    const ipHash = (await hashIp(db, request.headers.get("CF-Connecting-IP"))) ?? UNKNOWN_IP_BUCKET;
    if (!(await reserveAuthStartSlot(db, ipHash, now))) {
      return json({ error: "Too many sign-in attempts. Wait a while and try again." }, 429);
    }
  }

  // Verifying consumes a stored challenge, which is a D1 write an anonymous
  // caller can trigger. It uses the wider read budget rather than the sign-in
  // start budget, so one sign-in does not cost two of the 30 hourly starts.
  if (step === "register-verify" || step === "login-verify") {
    const refused = await refuseOverReadBudget(request, db);
    if (refused) return refused;
  }

  if (step === "register-options") {
    const body = (await readJsonBody(request)) || {};
    const currentUser = await getSessionUser(request, db);
    const out = await beginRegistration({
      request,
      env,
      db,
      user: currentUser,
      displayName: body.displayName,
      now,
    });
    if (out.error) return json({ error: out.error }, out.status);
    return json({ challengeId: out.challengeId, rpId: out.rpId, options: out.options }, 200);
  }

  if (step === "register-verify") {
    const body = await readJsonBody(request);
    if (!body) return json({ error: "Invalid JSON" }, 400);
    const currentUser = await getSessionUser(request, db);
    const out = await finishRegistration({
      request,
      env,
      db,
      currentUser,
      challengeId: body.challengeId,
      credential: body.credential,
      label: body.label,
      now,
    });
    if (out.error) return json({ error: out.error }, out.status);
    return jsonWithCookies(
      {
        ok: true,
        user: out.user,
        rpId: out.rpId,
        userId: out.userId,
        passkey: out.passkey,
        allAcceptedCredentialIds: out.allAcceptedCredentialIds,
      },
      out.status,
      out.setCookies,
    );
  }

  if (step === "login-options") {
    const out = await beginAuthentication({ request, env, db, now });
    return json({ challengeId: out.challengeId, rpId: out.rpId, options: out.options }, 200);
  }

  if (step === "login-verify") {
    const body = await readJsonBody(request);
    if (!body) return json({ error: "Invalid JSON" }, 400);
    const out = await finishAuthentication({
      request,
      env,
      db,
      challengeId: body.challengeId,
      credential: body.credential,
      now,
    });
    if (out.error) {
      return json(
        {
          error: out.error,
          ...(out.code ? { code: out.code } : {}),
          ...(out.rpId ? { rpId: out.rpId } : {}),
        },
        out.status,
      );
    }
    return jsonWithCookies(
      { ok: true, user: out.user, rpId: out.rpId },
      out.status,
      out.setCookies,
    );
  }

  if (step === "rename") {
    const user = await getSessionUser(request, db);
    if (!user) return json({ error: "Not signed in" }, 401);
    const body = await readJsonBody(request);
    if (!body || typeof body.id !== "string") return json({ error: "Invalid request" }, 400);
    const name = cleanPasskeyLabel(body.name);
    if (!name) return json({ error: "Passkey name must be 1–60 characters." }, 400);
    const result = await db
      .prepare("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?")
      .bind(name, body.id, user.id)
      .run();
    const changes = result?.meta?.changes ?? result?.changes ?? 0;
    if (!changes) return json({ error: "Passkey not found." }, 404);
    return json({ ok: true, id: body.id, name }, 200);
  }

  if (step === "delete") {
    const user = await getSessionUser(request, db);
    if (!user) return json({ error: "Not signed in" }, 401);
    const body = await readJsonBody(request);
    if (!body || typeof body.id !== "string") return json({ error: "Invalid request" }, 400);

    const target = await db
      .prepare("SELECT id FROM passkeys WHERE id = ? AND user_id = ?")
      .bind(body.id, user.id)
      .first();
    if (!target) return json({ error: "Passkey not found." }, 404);

    // The remaining sign-in methods are counted inside the DELETE, so two
    // concurrent requests cannot each remove one of the last two.
    const removed = await db
      .prepare(
        `DELETE FROM passkeys
         WHERE id = ?1 AND user_id = ?2
           AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?2)
             + (SELECT COUNT(*) FROM identities WHERE user_id = ?2) > 1`,
      )
      .bind(body.id, user.id)
      .run();
    if (!(removed?.meta?.changes ?? removed?.changes ?? 0)) {
      return json(
        {
          error:
            "You cannot remove your only sign-in method. Add another passkey, link an external account, or delete your account instead.",
        },
        400,
      );
    }

    const remaining = await listPasskeys(db, user.id);
    const { rpID } = resolveRp(request, env);
    return json({
      ok: true,
      rpId: rpID,
      userId: user.id,
      remainingIds: remaining.map((p) => p.id),
    });
  }

  return json({ error: "Not found" }, 404);
}
