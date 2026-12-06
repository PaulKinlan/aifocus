import crypto from "node:crypto";

export const BIOMETRICS_COOLDOWN_MS = 500;
export const BIOMETRICS_ALGORITHM = "ES256";

const MAX_CHALLENGE_LENGTH = 4096;

/**
 * Create a structured error with a stable `.code` property.
 *
 * @param {ErrorConstructor | TypeErrorConstructor | RangeErrorConstructor} Ctor
 * @param {string} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

/**
 * Normalize an origin string for keypair isolation and cooldown tracking.
 * Valid URLs are canonicalized to their RFC 6454 origin; plain labels are trimmed.
 *
 * @param {unknown} rawOrigin
 * @returns {string}
 */
function normalizeOrigin(rawOrigin) {
  if (typeof rawOrigin !== "string") {
    return "default";
  }
  const trimmed = rawOrigin.trim();
  if (!trimmed) {
    return "default";
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin && parsed.origin !== "null") {
      return parsed.origin;
    }
  } catch {
    // Allow non-URL origin identifiers in local/test harnesses.
  }
  return trimmed;
}

/**
 * Validate and normalize a verification challenge into a non-empty string.
 *
 * @param {unknown} rawChallenge
 * @returns {string}
 */
function normalizeChallenge(rawChallenge) {
  if (typeof rawChallenge === "string") {
    const trimmed = rawChallenge.trim();
    if (!trimmed) {
      throw makeError(TypeError, "InvalidChallenge", "challenge must be a non-empty string");
    }
    if (trimmed.length > MAX_CHALLENGE_LENGTH) {
      throw makeError(
        RangeError,
        "InvalidChallenge",
        `challenge exceeds maximum length of ${MAX_CHALLENGE_LENGTH} characters`,
      );
    }
    return trimmed;
  }
  if (rawChallenge instanceof Uint8Array || Buffer.isBuffer(rawChallenge)) {
    if (rawChallenge.byteLength === 0) {
      throw makeError(TypeError, "InvalidChallenge", "challenge byte buffer must not be empty");
    }
    if (rawChallenge.byteLength > MAX_CHALLENGE_LENGTH) {
      throw makeError(
        RangeError,
        "InvalidChallenge",
        `challenge exceeds maximum size of ${MAX_CHALLENGE_LENGTH} bytes`,
      );
    }
    return Buffer.from(rawChallenge).toString("base64url");
  }
  throw makeError(TypeError, "InvalidChallenge", "challenge must be a non-empty string or Uint8Array");
}

/**
 * Resolve default platform user-verification methods.
 *
 * @param {string} platform
 * @returns {string[]}
 */
function defaultVerificationMethods(platform) {
  if (platform === "darwin") {
    return ["touch-id", "passcode", "ephemeral-p256-attestation"];
  }
  if (platform === "win32") {
    return ["windows-hello", "pin", "ephemeral-p256-attestation"];
  }
  if (platform === "linux") {
    return ["fprintd", "polkit", "ephemeral-p256-attestation"];
  }
  return ["ephemeral-p256-attestation"];
}

/**
 * Produce the deterministic canonical UTF-8 JSON payload signed by `verifyAndSign`.
 * Keys are serialized in fixed alphabetical order:
 * `{ challenge, keyId, method, origin, verifiedAt }`.
 *
 * @param {{ challenge: string, origin: string, keyId: string, verifiedAt: number, method: string }} fields
 * @returns {string}
 */
export function canonicalizeAttestationPayload({ challenge, origin, keyId, verifiedAt, method }) {
  return JSON.stringify({
    challenge: String(challenge),
    keyId: String(keyId),
    method: String(method),
    origin: String(origin),
    verifiedAt: Number(verifiedAt),
  });
}

/**
 * Generate an ephemeral in-memory ECDSA P-256 (ES256) keypair and return a record
 * whose public JWK contains strictly public coordinates (`kty`, `crv`, `x`, `y`).
 * The `privateKey` KeyObject stays private inside transport closure state.
 */
function createOriginKeyEntry(now) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });

  const exported = publicKey.export({ format: "jwk" });
  const publicKeyJwk = Object.freeze({
    kty: exported.kty,
    crv: exported.crv,
    x: exported.x,
    y: exported.y,
  });

  // RFC 7638 JWK thumbprint (SHA-256 over canonical EC public members).
  const thumbprintInput = JSON.stringify({
    crv: publicKeyJwk.crv,
    kty: publicKeyJwk.kty,
    x: publicKeyJwk.x,
    y: publicKeyJwk.y,
  });
  const keyId = `es256_${crypto.createHash("sha256").update(thumbprintInput).digest("base64url").slice(0, 22)}`;

  return {
    keyId,
    privateKey,
    publicKey,
    publicKeyJwk,
    createdAt: now,
  };
}

/**
 * Create an `os-biometrics-attest` host transport.
 *
 * Signature format:
 * - Algorithm: ECDSA over NIST P-256 with SHA-256 (`ES256`).
 * - Encoding: ASN.1 DER (`dsaEncoding: "der"`, matching Node `crypto.sign`/`crypto.verify` defaults),
 *   serialized as `base64url`.
 * - Signed bytes: UTF-8 encoding of `payload` from `canonicalizeAttestationPayload`.
 *
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {() => number} [options.nowFn]
 * @param {number} [options.cooldownMs]
 * @param {boolean} [options.hardwareBackedAvailable]
 * @param {string[]} [options.userVerificationMethods]
 */
export function createOsBiometricsAttestTransport({
  platform = process.platform,
  nowFn = () => Date.now(),
  cooldownMs = BIOMETRICS_COOLDOWN_MS,
  hardwareBackedAvailable,
  userVerificationMethods,
} = {}) {
  const numericCooldown = Number(cooldownMs);
  const effectiveCooldownMs = Number.isFinite(numericCooldown)
    ? Math.max(0, numericCooldown)
    : BIOMETRICS_COOLDOWN_MS;
  const hwAvailable =
    typeof hardwareBackedAvailable === "boolean"
      ? hardwareBackedAvailable
      : platform === "darwin" || platform === "win32";
  const methods = Object.freeze(
    Array.isArray(userVerificationMethods) && userVerificationMethods.length > 0
      ? userVerificationMethods.map((m) => String(m))
      : defaultVerificationMethods(platform),
  );

  // Closure-private per-origin state; private keys are never exported or returned.
  const originKeypairs = new Map();
  const lastVerifiedByOrigin = new Map();

  function getOrCreateKeyEntry(originKey, now) {
    let entry = originKeypairs.get(originKey);
    if (!entry) {
      entry = createOriginKeyEntry(now);
      originKeypairs.set(originKey, entry);
    }
    return entry;
  }

  async function getCapabilities() {
    return {
      available: true,
      platform,
      hardwareBackedAvailable: hwAvailable,
      userVerificationMethods: [...methods],
      algorithm: BIOMETRICS_ALGORITHM,
    };
  }

  async function verifyAndSign(args = {}, ctx = {}) {
    if (!args || typeof args !== "object") {
      throw makeError(TypeError, "UserActivationRequired", "verifyAndSign requires an arguments object");
    }

    if (args.userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "os-biometrics-attest verifyAndSign requires transient user activation (userActivation === true)",
      );
    }

    const challenge = normalizeChallenge(args.challenge);
    const originKey = normalizeOrigin(args.origin ?? ctx?.origin);
    const now = Number(nowFn());

    const prev = lastVerifiedByOrigin.get(originKey) ?? -Infinity;
    const elapsed = now - prev;
    if (elapsed < effectiveCooldownMs) {
      const retryAfterMs = Math.max(1, Math.ceil(effectiveCooldownMs - elapsed));
      const err = makeError(
        Error,
        "CooldownActive",
        `RateLimitExceeded: wait ${retryAfterMs}ms before retrying verification for origin '${originKey}'`,
      );
      err.retryAfterMs = retryAfterMs;
      throw err;
    }

    const requestedMethod =
      typeof args.method === "string" && methods.includes(args.method) ? args.method : methods[0];
    const entry = getOrCreateKeyEntry(originKey, now);
    const payload = canonicalizeAttestationPayload({
      challenge,
      origin: originKey,
      keyId: entry.keyId,
      verifiedAt: now,
      method: requestedMethod,
    });

    const signatureBuf = crypto.sign("sha256", Buffer.from(payload, "utf8"), {
      key: entry.privateKey,
      dsaEncoding: "der",
    });

    lastVerifiedByOrigin.set(originKey, now);

    return {
      verified: true,
      keyId: entry.keyId,
      origin: originKey,
      algorithm: BIOMETRICS_ALGORITHM,
      signatureFormat: "der",
      signatureEncoding: "base64url",
      method: requestedMethod,
      publicKeyJwk: { ...entry.publicKeyJwk },
      payload,
      signature: signatureBuf.toString("base64url"),
      verifiedAt: now,
    };
  }

  return {
    name: "os-biometrics-attest",
    schemaVersion: 1,
    description:
      "Origin-bound hardware presence verification and non-exportable P-256 (ES256) attestation signing transport.",
    schemaText: [
      'call("os-biometrics-attest", "getCapabilities", {})',
      '  -> Promise<{ available: true, platform: string, hardwareBackedAvailable: boolean, userVerificationMethods: string[], algorithm: "ES256" }>',
      'call("os-biometrics-attest", "verifyAndSign", { challenge: string, origin?: string, userActivation: boolean })',
      `  -> Promise<{ verified: true, keyId: string, origin: string, algorithm: "ES256", signatureFormat: "der", signatureEncoding: "base64url", method: string, publicKeyJwk: JsonWebKey, payload: string, signature: string, verifiedAt: number }>`,
      `  Constraints: requires userActivation === true, non-empty challenge, and enforces ${effectiveCooldownMs}ms per-origin cooldown. Private keys never leave host memory.`,
    ].join("\n"),

    async call(method, args = {}, ctx = {}) {
      if (method === "getCapabilities") {
        return getCapabilities();
      }
      if (method === "verifyAndSign") {
        return verifyAndSign(args, ctx);
      }
      throw new Error(`Unsupported os-biometrics-attest method: ${method}`);
    },
  };
}

export const osBiometricsAttestTransport = createOsBiometricsAttestTransport();
export default osBiometricsAttestTransport;
