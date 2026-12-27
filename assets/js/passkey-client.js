// Client-side WebAuthn / Passkeys helper.
//
// Follows Modern Web Guidance passkey best practices:
// - Imports webauthn-polyfills so parseCreationOptionsFromJSON,
//   parseRequestOptionsFromJSON, getClientCapabilities, and .toJSON() work
//   across browsers.
// - Never derives rpId from window.location.hostname; always trusts the rpId
//   returned by the server.
// - Aborts any active Conditional UI request before starting a modal ceremony.
// - Reports unknown credentials (HTTP 404) with signalUnknownCredential() and
//   syncs accepted credentials with signalAllAcceptedCredentials(), both inside
//   non-fatal try/catch blocks with console.warn.

import "webauthn-polyfills";

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
let conditionalController = null;

export const isValidBase64Url = (value) => typeof value === "string" && BASE64URL_RE.test(value);

export function abortConditionalSignIn() {
  if (conditionalController) {
    conditionalController.abort();
    conditionalController = null;
  }
}

export async function getPasskeyCapabilities() {
  if (typeof window === "undefined" || typeof window.PublicKeyCredential === "undefined") {
    return {
      supported: false,
      canCreate: false,
      canConditionalGet: false,
      userVerifyingPlatformAuthenticator: false,
    };
  }
  const PKC = window.PublicKeyCredential;
  try {
    if (typeof PKC.getClientCapabilities === "function") {
      const caps = await PKC.getClientCapabilities();
      const uvpa = Boolean(caps?.userVerifyingPlatformAuthenticator);
      const hybrid = Boolean(caps?.hybridTransport);
      const canConditionalGet = Boolean(caps?.conditionalGet);
      return {
        supported: true,
        canCreate: uvpa || hybrid || Boolean(caps?.passkeyPlatformAuthenticator),
        canConditionalGet,
        userVerifyingPlatformAuthenticator: uvpa,
      };
    }
  } catch (err) {
    console.warn("passkey capability check failed", err);
  }
  let uvpa = false;
  let canConditionalGet = false;
  try {
    if (typeof PKC.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
      uvpa = await PKC.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch {}
  try {
    if (typeof PKC.isConditionalMediationAvailable === "function") {
      canConditionalGet = await PKC.isConditionalMediationAvailable();
    }
  } catch {}
  return {
    supported: true,
    canCreate: uvpa,
    canConditionalGet,
    userVerifyingPlatformAuthenticator: uvpa,
  };
}

export async function syncAcceptedCredentials({ rpId, userId, allAcceptedCredentialIds }) {
  if (typeof window === "undefined" || typeof window.PublicKeyCredential === "undefined") return;
  const PKC = window.PublicKeyCredential;
  if (typeof PKC.signalAllAcceptedCredentials !== "function") return;
  if (typeof rpId !== "string" || !rpId || !isValidBase64Url(userId)) return;
  if (!Array.isArray(allAcceptedCredentialIds)) return;
  const cleanIds = allAcceptedCredentialIds.filter(isValidBase64Url);
  try {
    await PKC.signalAllAcceptedCredentials({
      rpId,
      userId,
      allAcceptedCredentialIds: cleanIds,
    });
  } catch (err) {
    console.warn("passkey signalAllAcceptedCredentials failed", err);
  }
}

export async function reportUnknownCredential({ rpId, credentialId }) {
  if (typeof window === "undefined" || typeof window.PublicKeyCredential === "undefined") return;
  const PKC = window.PublicKeyCredential;
  if (typeof PKC.signalUnknownCredential !== "function") return;
  if (typeof rpId !== "string" || !rpId || !isValidBase64Url(credentialId)) return;
  try {
    await PKC.signalUnknownCredential({ rpId, credentialId });
  } catch (err) {
    console.warn("passkey signalUnknownCredential failed", err);
  }
}

async function postJson(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

function friendlyPasskeyError(err, fallback) {
  if (err?.name === "NotAllowedError") return "Passkey prompt was cancelled.";
  if (err?.name === "InvalidStateError") return "This passkey is already registered on your account.";
  if (err?.name === "AbortError") {
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    return abortErr;
  }
  return err?.message || fallback;
}

export async function registerPasskey({ displayName, label } = {}) {
  abortConditionalSignIn();
  if (typeof window === "undefined" || typeof window.PublicKeyCredential === "undefined") {
    throw new Error("Passkeys are not supported in this browser.");
  }
  const optRes = await postJson("/api/auth/passkey/register-options", {
    ...(displayName !== undefined ? { displayName } : {}),
  });
  if (!optRes.ok) {
    throw new Error(optRes.data?.error || `HTTP ${optRes.status}`);
  }
  const publicKey = window.PublicKeyCredential.parseCreationOptionsFromJSON(optRes.data.options);
  let credential;
  try {
    credential = await navigator.credentials.create({ publicKey });
  } catch (err) {
    const msg = friendlyPasskeyError(err, "Could not create a passkey.");
    if (msg instanceof Error) throw msg;
    throw new Error(msg);
  }
  if (!credential) throw new Error("Passkey registration was cancelled.");
  const encoded = credential.toJSON();
  const verifyRes = await postJson("/api/auth/passkey/register-verify", {
    challengeId: optRes.data.challengeId,
    credential: encoded,
    ...(label !== undefined ? { label } : {}),
  });
  if (!verifyRes.ok) {
    throw new Error(verifyRes.data?.error || `HTTP ${verifyRes.status}`);
  }
  return verifyRes.data;
}

export async function authenticatePasskey({ conditional = false, signal } = {}) {
  if (!conditional) abortConditionalSignIn();
  if (typeof window === "undefined" || typeof window.PublicKeyCredential === "undefined") {
    throw new Error("Passkeys are not supported in this browser.");
  }
  const optRes = await postJson("/api/auth/passkey/login-options", {});
  if (!optRes.ok) {
    throw new Error(optRes.data?.error || `HTTP ${optRes.status}`);
  }
  const publicKey = window.PublicKeyCredential.parseRequestOptionsFromJSON(optRes.data.options);
  let credential;
  try {
    credential = await navigator.credentials.get({
      publicKey,
      mediation: conditional ? "conditional" : "optional",
      signal,
    });
  } catch (err) {
    const msg = friendlyPasskeyError(err, "Could not sign in with a passkey.");
    if (msg instanceof Error) throw msg;
    throw new Error(msg);
  }
  if (!credential) throw new Error("Passkey sign-in was cancelled.");
  const encoded = credential.toJSON();
  const verifyRes = await postJson("/api/auth/passkey/login-verify", {
    challengeId: optRes.data.challengeId,
    credential: encoded,
  });
  if (verifyRes.status === 404) {
    await reportUnknownCredential({
      rpId: verifyRes.data?.rpId || optRes.data.rpId || publicKey.rpId,
      credentialId: encoded.id,
    });
    const err = new Error(
      "This passkey is no longer recognized for this site. Please sign in another way or create a new passkey.",
    );
    err.status = 404;
    err.code = "unknown_credential";
    throw err;
  }
  if (!verifyRes.ok) {
    const err = new Error(verifyRes.data?.error || `HTTP ${verifyRes.status}`);
    err.status = verifyRes.status;
    throw err;
  }
  return verifyRes.data;
}

export async function startConditionalSignIn(onSuccess, onError) {
  abortConditionalSignIn();
  const caps = await getPasskeyCapabilities();
  if (!caps.canConditionalGet) return;
  const controller = new AbortController();
  conditionalController = controller;
  try {
    const res = await authenticatePasskey({ conditional: true, signal: controller.signal });
    if (conditionalController === controller) conditionalController = null;
    if (typeof onSuccess === "function") await onSuccess(res);
  } catch (err) {
    if (conditionalController === controller) conditionalController = null;
    if (err?.name === "AbortError" || controller.signal.aborted) return;
    if (typeof onError === "function") onError(err);
  }
}
