// Direct ATProto OAuth 2.1 client for the aifoc.us Bluesky publisher.
// Ported from html-in-canvas-demos: Web Crypto + fetch only, using READER_DB
// (migrations/0012_bluesky.sql) and SITE_ORIGIN (https://aifoc.us).

import { readBoundedBytes } from "./read-bounded.js";

export const OAUTH_SCOPE = "atproto transition:generic";
export const CLIENT_NAME = "aifoc.us";
export const CLIENT_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
export const STATE_TTL_MS = 10 * 60 * 1000;
export const REFRESH_SKEW_MS = 120 * 1000;

const CLIENT_JWK_KEY = "atproto_client_jwk";
const DOMAIN_DID_KEY = "atproto_domain_did";
const DOH_URL = "https://cloudflare-dns.com/dns-query";
const PLC_DIRECTORY = "https://plc.directory";
const PUBLIC_APPVIEW = "https://public.api.bsky.app";
const DISCOVERY_TIMEOUT_MS = 10_000;
const AS_TIMEOUT_MS = 15_000;
const MAX_DOC_BYTES = 256 * 1024;
const EC_P256 = { name: "ECDSA", namedCurve: "P-256" };
const ES256 = { name: "ECDSA", hash: "SHA-256" };

const enc = new TextEncoder();
const dec = new TextDecoder();
const defaultFetch = (...args) => fetch(...args);
const nowSec = () => Math.floor(Date.now() / 1000);

export class AtprotoError extends Error {
  constructor(message, { status, code } = {}) {
    super(String(message).slice(0, 600));
    this.name = "AtprotoError";
    if (status) this.status = status;
    if (code) this.code = code;
  }
}

function log(event, data = {}) {
  console.log(JSON.stringify({ src: "atproto-oauth", event, ...data }));
}

function requireDb(db) {
  if (!db) throw new AtprotoError("READER_DB binding is not configured", { status: 503 });
  return db;
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

export function b64url(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : new Uint8Array(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64urlDecode(str) {
  const clean = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(clean + "=".repeat((4 - (clean.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const b64urlJson = (obj) => b64url(enc.encode(JSON.stringify(obj)));

export function randomToken(bytes = 32) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64url(a);
}

export async function sha256B64url(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(text)))));
}

// ---------------------------------------------------------------------------
// SSRF guard + bounded fetch helpers
// ---------------------------------------------------------------------------

function privateIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** Parse and vet a URL before fetching: https, default port, no userinfo, no private/loopback hosts. */
export function assertPublicHttpsUrl(raw, what = "URL") {
  let u;
  try {
    u = new URL(String(raw ?? ""));
  } catch {
    throw new AtprotoError(`${what} is not a valid URL`, { status: 400 });
  }
  if (u.protocol !== "https:") throw new AtprotoError(`${what} must use https: (got ${u.protocol})`, { status: 400 });
  if (u.username || u.password) throw new AtprotoError(`${what} must not contain credentials`, { status: 400 });
  if (u.port && u.port !== "443") throw new AtprotoError(`${what} must use the default HTTPS port`, { status: 400 });
  const host = u.hostname.replace(/\.+$/, "").toLowerCase();
  if (!host || host.startsWith("[") || host.includes(":")) {
    throw new AtprotoError(`${what} must not be an IPv6 literal`, { status: 400 });
  }
  const priv = privateIpv4(host);
  if (priv === true) {
    throw new AtprotoError(`${what} points at a private or loopback address (${host})`, { status: 400 });
  }
  if (priv === null) {
    if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|arpa|invalid)$/.test(host)) {
      throw new AtprotoError(`${what} host is not a public DNS name (${host})`, { status: 400 });
    }
  }
  return u;
}

async function readLimited(res, max = MAX_DOC_BYTES) {
  const bytes = await readBoundedBytes(res, max);
  if (!bytes) throw new AtprotoError(`response too large (over ${max} bytes)`);
  return dec.decode(bytes);
}

async function fetchPublic(url, { fetchFn = defaultFetch, accept = "application/json", what = "URL" } = {}) {
  const u = assertPublicHttpsUrl(url, what);
  return fetchFn(u.toString(), {
    method: "GET",
    headers: { accept },
    redirect: "manual",
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
}

async function fetchJson(url, opts = {}) {
  const res = await fetchPublic(url, opts);
  if (!res.ok) throw new AtprotoError(`${opts.what || url} returned HTTP ${res.status}`);
  const text = await readLimited(res);
  try {
    return JSON.parse(text);
  } catch {
    throw new AtprotoError(`${opts.what || url} is not valid JSON`);
  }
}

// ---------------------------------------------------------------------------
// Identity: handle <-> DID <-> PDS
// ---------------------------------------------------------------------------

const HANDLE_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeHandle(raw) {
  const s = String(raw ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!s || s.length > 253 || !HANDLE_RE.test(s)) return null;
  if (/\.(localhost|local|internal|arpa|invalid)$/.test(s)) return null;
  return s;
}

export function normalizeDid(raw) {
  const s = String(raw ?? "").trim();
  if (/^did:plc:[a-z2-7]{24}$/.test(s)) return s;
  const m = s.match(/^did:web:([A-Za-z0-9.-]+)$/);
  if (m && normalizeHandle(m[1])) return `did:web:${m[1].toLowerCase()}`;
  return null;
}

export async function resolveHandle(handle, { fetchFn = defaultFetch } = {}) {
  const h = normalizeHandle(handle);
  if (!h) throw new AtprotoError(`Invalid handle: ${String(handle).slice(0, 80)}`);
  const errors = [];

  try {
    const res = await fetchFn(`${DOH_URL}?name=${encodeURIComponent(`_atproto.${h}`)}&type=TXT`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = JSON.parse(await readLimited(res, 64 * 1024));
      const dids = new Set();
      for (const ans of data?.Answer || []) {
        if (ans?.type !== undefined && Number(ans.type) !== 16) continue;
        const txt = String(ans?.data || "").replace(/"\s+"/g, "").replace(/^"|"$/g, "").trim();
        if (!txt.startsWith("did=")) continue;
        const did = normalizeDid(txt.slice(4));
        if (did) dids.add(did);
      }
      if (dids.size === 1) return { did: [...dids][0], method: "dns" };
      errors.push(dids.size > 1 ? "dns: conflicting did= records" : "dns: no did= record");
    } else {
      errors.push(`dns: HTTP ${res.status}`);
    }
  } catch (err) {
    errors.push(`dns: ${err?.message || err}`);
  }

  try {
    const res = await fetchPublic(`https://${h}/.well-known/atproto-did`, {
      fetchFn,
      accept: "text/plain",
      what: "handle well-known",
    });
    if (res.ok) {
      const did = normalizeDid((await readLimited(res, 2048)).trim().split(/\s+/)[0]);
      if (did) return { did, method: "https" };
      errors.push("https: body is not a supported DID");
    } else {
      errors.push(`https: HTTP ${res.status}`);
    }
  } catch (err) {
    errors.push(`https: ${err?.message || err}`);
  }

  try {
    const data = await fetchJson(
      `${PUBLIC_APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(h)}`,
      { fetchFn, what: "AppView resolveHandle" },
    );
    const did = normalizeDid(data?.did);
    if (did) return { did, method: "appview" };
    errors.push("appview: no DID");
  } catch (err) {
    errors.push(`appview: ${err?.message || err}`);
  }

  throw new AtprotoError(`Could not resolve @${h} to a DID (${errors.join("; ")})`);
}

export async function resolveDidDocument(did, { fetchFn = defaultFetch } = {}) {
  const d = normalizeDid(did);
  if (!d) throw new AtprotoError(`Unsupported DID: ${String(did).slice(0, 80)} (did:plc and did:web only)`);
  const url = d.startsWith("did:plc:")
    ? `${PLC_DIRECTORY}/${encodeURIComponent(d)}`
    : `https://${d.slice("did:web:".length)}/.well-known/did.json`;
  const doc = await fetchJson(url, {
    fetchFn,
    accept: "application/did+ld+json, application/json",
    what: `DID document for ${d}`,
  });
  if (!doc || doc.id !== d) throw new AtprotoError(`DID document id mismatch for ${d}`);
  return doc;
}

export function pdsFromDidDoc(doc) {
  const did = doc?.id;
  const svc = (Array.isArray(doc?.service) ? doc.service : []).find(
    (s) =>
      (s?.id === "#atproto_pds" || s?.id === `${did}#atproto_pds`) &&
      s?.type === "AtprotoPersonalDataServer" &&
      typeof s?.serviceEndpoint === "string",
  );
  if (!svc) throw new AtprotoError(`DID document for ${did} has no #atproto_pds service`);
  return assertPublicHttpsUrl(svc.serviceEndpoint, "PDS serviceEndpoint").origin;
}

export function handleFromDidDoc(doc) {
  const first = (Array.isArray(doc?.alsoKnownAs) ? doc.alsoKnownAs : []).find(
    (a) => typeof a === "string" && a.startsWith("at://"),
  );
  return first ? normalizeHandle(first.slice(5)) : null;
}

export async function resolveIdentity(input, { fetchFn = defaultFetch } = {}) {
  const raw = String(input ?? "").trim().replace(/^@/, "");
  if (!raw) throw new AtprotoError("Enter a handle (e.g. paul.kinlan.me), a DID, or a PDS URL (e.g. https://bsky.social)");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const u = assertPublicHttpsUrl(raw, "PDS URL");
    return { kind: "pds", did: null, handle: null, handleVerified: false, pdsUrl: u.origin, didDoc: null };
  }
  let did;
  let inputHandle = null;
  if (raw.startsWith("did:")) {
    did = normalizeDid(raw);
    if (!did) throw new AtprotoError(`Unsupported DID: ${raw.slice(0, 80)} (did:plc and did:web only)`);
  } else {
    inputHandle = normalizeHandle(raw);
    if (!inputHandle) throw new AtprotoError(`Invalid handle: ${raw.slice(0, 80)}`);
    did = (await resolveHandle(inputHandle, { fetchFn })).did;
  }
  const didDoc = await resolveDidDocument(did, { fetchFn });
  const pdsUrl = pdsFromDidDoc(didDoc);
  const docHandle = handleFromDidDoc(didDoc);
  let handle = null;
  let handleVerified = false;
  if (inputHandle) {
    if (docHandle !== inputHandle) {
      throw new AtprotoError(
        `@${inputHandle} resolves to ${did}, but that DID document claims ${docHandle ? `@${docHandle}` : "no handle"} (bidirectional handle verification failed)`,
      );
    }
    handle = inputHandle;
    handleVerified = true;
  } else if (docHandle) {
    try {
      if ((await resolveHandle(docHandle, { fetchFn })).did === did) {
        handle = docHandle;
        handleVerified = true;
      }
    } catch {
      // Fall back to DID if handle verification fails.
    }
  }
  return { kind: inputHandle ? "handle" : "did", did, handle, handleVerified, pdsUrl, didDoc };
}

export async function discoverAuthServer(pdsUrl, { fetchFn = defaultFetch } = {}) {
  const pds = assertPublicHttpsUrl(pdsUrl, "PDS URL").origin;
  let issuer;
  const prmRes = await fetchPublic(`${pds}/.well-known/oauth-protected-resource`, {
    fetchFn,
    what: "protected resource metadata",
  });
  if (prmRes.ok) {
    let prm;
    try {
      prm = JSON.parse(await readLimited(prmRes));
    } catch {
      throw new AtprotoError(`${pds} protected resource metadata is not valid JSON`);
    }
    if (prm?.resource && String(prm.resource).replace(/\/+$/, "") !== pds) {
      throw new AtprotoError(`Protected resource metadata resource mismatch (${prm.resource} != ${pds})`);
    }
    issuer = Array.isArray(prm?.authorization_servers) ? prm.authorization_servers[0] : null;
    if (typeof issuer !== "string" || !issuer) throw new AtprotoError(`${pds} lists no authorization server`);
  } else if (prmRes.status === 404) {
    issuer = pds;
  } else {
    throw new AtprotoError(`protected resource metadata returned HTTP ${prmRes.status}`);
  }
  const issuerUrl = assertPublicHttpsUrl(issuer, "authorization server issuer");
  if (issuerUrl.origin !== issuer) throw new AtprotoError(`Authorization server issuer must be a bare https origin (got ${issuer})`);

  const asMeta = await fetchJson(`${issuer}/.well-known/oauth-authorization-server`, {
    fetchFn,
    what: "authorization server metadata",
  });
  if (asMeta?.issuer !== issuer) {
    throw new AtprotoError(`Authorization server metadata issuer mismatch (expected ${issuer}, got ${asMeta?.issuer})`);
  }
  const endpoints = {
    parEndpoint: asMeta.pushed_authorization_request_endpoint,
    authorizationEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
  };
  for (const [name, value] of Object.entries(endpoints)) {
    if (typeof value !== "string" || !value) throw new AtprotoError(`Authorization server metadata is missing ${name}`);
    assertPublicHttpsUrl(value, name);
  }
  const lacks = (field, value) => Array.isArray(asMeta[field]) && !asMeta[field].includes(value);
  if (lacks("dpop_signing_alg_values_supported", "ES256")) throw new AtprotoError("Authorization server does not support ES256 DPoP");
  if (lacks("token_endpoint_auth_methods_supported", "private_key_jwt")) {
    throw new AtprotoError("Authorization server does not support private_key_jwt");
  }
  if (lacks("scopes_supported", "atproto")) throw new AtprotoError("Authorization server does not support the atproto scope");
  if (asMeta.client_id_metadata_document_supported === false) {
    throw new AtprotoError("Authorization server does not support client metadata documents");
  }
  return { pdsUrl: pds, issuer, ...endpoints, revocationEndpoint: asMeta.revocation_endpoint || null };
}

// ---------------------------------------------------------------------------
// ES256 keys + JWT signing
// ---------------------------------------------------------------------------

export function publicJwkOf(jwk) {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

export async function generateEs256Jwk() {
  const kp = await crypto.subtle.generateKey(EC_P256, true, ["sign", "verify"]);
  const j = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const privateJwk = { kty: j.kty, crv: j.crv, x: j.x, y: j.y, d: j.d };
  return { privateJwk, publicJwk: publicJwkOf(privateJwk) };
}

export async function jwkThumbprint(jwk) {
  return sha256B64url(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }));
}

async function importSigningKey(jwk) {
  if (!jwk?.d) throw new AtprotoError("signing key is missing its private component");
  return crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d },
    EC_P256,
    false,
    ["sign"],
  );
}

export async function signJwt(header, payload, privateJwk) {
  const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  const key = await importSigningKey(privateJwk);
  const sig = new Uint8Array(await crypto.subtle.sign(ES256, key, enc.encode(input)));
  if (sig.length !== 64) throw new AtprotoError(`unexpected ES256 signature length ${sig.length}`);
  return `${input}.${b64url(sig)}`;
}

// ---------------------------------------------------------------------------
// Confidential client metadata + JWKS
// ---------------------------------------------------------------------------

export function oauthClientConfig(env = {}) {
  const siteOrigin = String(env.SITE_ORIGIN || "https://aifoc.us").replace(/\/+$/, "");
  return {
    siteOrigin,
    clientId: `${siteOrigin}/oauth/client-metadata.json`,
    redirectUri: `${siteOrigin}/admin/atproto/callback`,
    jwksUri: `${siteOrigin}/oauth/jwks.json`,
    scope: OAUTH_SCOPE,
  };
}

export function clientMetadata(env = {}) {
  const cfg = oauthClientConfig(env);
  return {
    client_id: cfg.clientId,
    client_name: CLIENT_NAME,
    client_uri: cfg.siteOrigin,
    redirect_uris: [cfg.redirectUri],
    scope: OAUTH_SCOPE,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: "web",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    jwks_uri: cfg.jwksUri,
    dpop_bound_access_tokens: true,
  };
}

export async function getClientKey(env) {
  const db = requireDb(env?.READER_DB);
  const read = () => db.prepare("SELECT value FROM app_secrets WHERE key = ?").bind(CLIENT_JWK_KEY).first();
  let row = await read();
  if (!row?.value) {
    const { privateJwk } = await generateEs256Jwk();
    const kid = await jwkThumbprint(privateJwk);
    await db
      .prepare("INSERT OR IGNORE INTO app_secrets (key, value, created_at) VALUES (?, ?, ?)")
      .bind(CLIENT_JWK_KEY, JSON.stringify({ ...privateJwk, kid }), Date.now())
      .run();
    row = await read();
    log("client-key-generated", { kid });
  }
  const jwk = JSON.parse(row.value);
  return { privateJwk: jwk, publicJwk: publicJwkOf(jwk), kid: jwk.kid || (await jwkThumbprint(jwk)) };
}

export async function clientJwks(env) {
  const { publicJwk, kid } = await getClientKey(env);
  return {
    keys: [{ kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y, kid, use: "sig", alg: "ES256" }],
  };
}

export async function createClientAssertion(env, audience) {
  const { privateJwk, kid } = await getClientKey(env);
  const { clientId } = oauthClientConfig(env);
  const iat = nowSec();
  return signJwt(
    { alg: "ES256", typ: "JWT", kid },
    { iss: clientId, sub: clientId, aud: audience, jti: crypto.randomUUID(), iat, exp: iat + 60 },
    privateJwk,
  );
}

// ---------------------------------------------------------------------------
// DPoP
// ---------------------------------------------------------------------------

export function normalizeHtu(url) {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

export async function createDpopProof({ privateJwk, publicJwk, htm, htu, nonce, accessToken }) {
  const payload = {
    jti: crypto.randomUUID(),
    htm: String(htm || "POST").toUpperCase(),
    htu: normalizeHtu(htu),
    iat: nowSec(),
    ...(nonce ? { nonce } : {}),
    ...(accessToken ? { ath: await sha256B64url(accessToken) } : {}),
  };
  return signJwt({ typ: "dpop+jwt", alg: "ES256", jwk: publicJwkOf(publicJwk || privateJwk) }, payload, privateJwk);
}

async function errorCodeOf(res) {
  const www = res.headers.get("www-authenticate") || "";
  const m = www.match(/error="?([A-Za-z_]+)"?/);
  if (m) return m[1];
  try {
    const body = await res.clone().json();
    return typeof body?.error === "string" ? body.error : "";
  } catch {
    return "";
  }
}

async function dpopRequest({ fetchFn = defaultFetch, url, method = "POST", headers = {}, body, keys, nonce, accessToken, timeoutMs }) {
  let current = nonce || null;
  for (let attempt = 0; ; attempt += 1) {
    const proof = await createDpopProof({ ...keys, htm: method, htu: url, nonce: current, accessToken });
    const reqHeaders = { ...headers, dpop: proof, ...(accessToken ? { authorization: `DPoP ${accessToken}` } : {}) };
    const init = { method, headers: reqHeaders, body: typeof body === "function" ? await body() : body, redirect: "manual" };
    if (timeoutMs) init.signal = AbortSignal.timeout(timeoutMs);
    const res = await fetchFn(url, init);
    const served = res.headers.get("dpop-nonce");
    const changed = Boolean(served && served !== current);
    if (served) current = served;
    if (attempt === 0 && changed && (res.status === 400 || res.status === 401) && (await errorCodeOf(res)) === "use_dpop_nonce") {
      try {
        await res.body?.cancel();
      } catch {}
      continue;
    }
    return { res, nonce: current };
  }
}

const keysOf = (row) => ({ privateJwk: JSON.parse(row.dpop_private_jwk), publicJwk: JSON.parse(row.dpop_public_jwk) });

async function oauthErrorFrom(res, step) {
  let data = null;
  try {
    data = await res.json();
  } catch {}
  const detail = [data?.error, data?.error_description].filter(Boolean).join(": ");
  return new AtprotoError(`${step} failed (HTTP ${res.status}${detail ? ` ${detail}` : ""})`, { status: res.status, code: data?.error });
}

async function tokenRequest(env, { issuer, tokenEndpoint, params, keys, nonce, fetchFn, step }) {
  const { clientId } = oauthClientConfig(env);
  const { res, nonce: served } = await dpopRequest({
    fetchFn,
    url: tokenEndpoint,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    keys,
    nonce,
    timeoutMs: AS_TIMEOUT_MS,
    body: async () =>
      new URLSearchParams({
        ...params,
        client_id: clientId,
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        client_assertion: await createClientAssertion(env, issuer),
      }).toString(),
  });
  if (!res.ok) throw await oauthErrorFrom(res, step);
  const data = await res.json().catch(() => null);
  return { data, nonce: served };
}

function validateTokenResponse(data, { expectedSub, requireRefresh } = {}) {
  if (!data || typeof data.access_token !== "string" || !data.access_token) throw new AtprotoError("Token response has no access_token");
  if (String(data.token_type || "").toLowerCase() !== "dpop") throw new AtprotoError(`Token response token_type must be DPoP (got ${data.token_type})`);
  const sub = normalizeDid(data.sub);
  if (!sub) throw new AtprotoError("Token response has no valid sub DID");
  if (expectedSub && sub !== expectedSub) throw new AtprotoError(`Token response sub ${sub} does not match ${expectedSub}`);
  const scope = String(data.scope || "").trim();
  if (!scope.split(/\s+/).includes("atproto")) throw new AtprotoError(`Token response scope lacks atproto (got "${scope}")`);
  if (requireRefresh && (typeof data.refresh_token !== "string" || !data.refresh_token)) throw new AtprotoError("Token response has no refresh_token");
  const ttl = Math.max(30, Math.min(Number(data.expires_in) || 300, 30 * 86400));
  return { sub, scope, accessToken: data.access_token, refreshToken: data.refresh_token || null, expiresAt: Date.now() + ttl * 1000 };
}

// ---------------------------------------------------------------------------
// Connect (PAR) -> callback -> sessions
// ---------------------------------------------------------------------------

export async function startOAuthConnect(env, db, input, { fetchFn = defaultFetch } = {}) {
  requireDb(db);
  const ident = await resolveIdentity(input, { fetchFn });
  const as = await discoverAuthServer(ident.pdsUrl, { fetchFn });
  const cfg = oauthClientConfig(env);
  const dpop = await generateEs256Jwk();
  const verifier = randomToken(32);
  const challenge = await sha256B64url(verifier);
  const state = randomToken(24);
  const loginHint = ident.handle || ident.did || "";
  const params = {
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: OAUTH_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  };
  const { res, nonce } = await dpopRequest({
    fetchFn,
    url: as.parEndpoint,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    keys: dpop,
    timeoutMs: AS_TIMEOUT_MS,
    body: async () =>
      new URLSearchParams({
        ...params,
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        client_assertion: await createClientAssertion(env, as.issuer),
      }).toString(),
  });
  if (!res.ok) throw await oauthErrorFrom(res, "Pushed authorization request");
  const par = await res.json().catch(() => null);
  if (typeof par?.request_uri !== "string" || !par.request_uri) throw new AtprotoError("Pushed authorization request returned no request_uri");

  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM atproto_oauth_states WHERE expires_at < ?").bind(now),
    db
      .prepare(
        `INSERT INTO atproto_oauth_states (state, verifier, did, handle, pds_url, issuer, token_endpoint,
           dpop_private_jwk, dpop_public_jwk, dpop_nonce, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        state,
        verifier,
        ident.did,
        ident.handle,
        ident.pdsUrl,
        as.issuer,
        as.tokenEndpoint,
        JSON.stringify(dpop.privateJwk),
        JSON.stringify(dpop.publicJwk),
        nonce,
        now,
        now + STATE_TTL_MS,
      ),
  ]);
  const authorizeUrl = new URL(as.authorizationEndpoint);
  authorizeUrl.searchParams.set("client_id", cfg.clientId);
  authorizeUrl.searchParams.set("request_uri", par.request_uri);
  log("par-ok", { issuer: as.issuer, did: ident.did, handle: ident.handle });
  return { ok: true, authorizeUrl: authorizeUrl.toString(), issuer: as.issuer, did: ident.did, handle: ident.handle, pdsUrl: ident.pdsUrl };
}

export async function finishOAuthCallback(env, db, urlParams, { fetchFn = defaultFetch } = {}) {
  requireDb(db);
  const p = urlParams instanceof URLSearchParams ? urlParams : new URLSearchParams(urlParams || "");
  const state = p.get("state");
  if (!state) throw new AtprotoError("OAuth callback is missing state", { status: 400 });
  const now = Date.now();
  const row = await db.prepare("DELETE FROM atproto_oauth_states WHERE state = ? RETURNING *").bind(state).first();
  if (!row) throw new AtprotoError("Unknown or already-used OAuth state; start the connection again", { status: 400 });
  if (Number(row.expires_at) < now) throw new AtprotoError("OAuth state expired; start the connection again", { status: 400 });
  if (p.get("error")) {
    throw new AtprotoError(
      `Authorization was not granted: ${p.get("error")}${p.get("error_description") ? `: ${p.get("error_description")}` : ""}`,
      { status: 400 },
    );
  }
  const iss = p.get("iss");
  if (iss && iss !== row.issuer) throw new AtprotoError(`OAuth callback iss ${iss} does not match ${row.issuer}`, { status: 400 });
  const code = p.get("code");
  if (!code) throw new AtprotoError("OAuth callback is missing code", { status: 400 });

  const cfg = oauthClientConfig(env);
  const keys = keysOf(row);
  const { data, nonce } = await tokenRequest(env, {
    issuer: row.issuer,
    tokenEndpoint: row.token_endpoint,
    params: { grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: row.verifier },
    keys,
    nonce: row.dpop_nonce,
    fetchFn,
    step: "Token exchange",
  });
  const tok = validateTokenResponse(data, { requireRefresh: true });
  if (row.did && tok.sub !== row.did) {
    throw new AtprotoError(`Signed in as ${tok.sub}, but the connection was started for ${row.did}`, { status: 400 });
  }
  const ident = await resolveIdentity(tok.sub, { fetchFn });
  const as = await discoverAuthServer(ident.pdsUrl, { fetchFn });
  if (as.issuer !== row.issuer) {
    throw new AtprotoError(`Issuer mismatch: ${tok.sub} is served by ${as.issuer}, not ${row.issuer}`, { status: 400 });
  }
  const handle = ident.handle || tok.sub;
  const ts = Date.now();
  await db.batch([
    db.prepare("DELETE FROM atproto_sessions"),
    db
      .prepare(
        `INSERT INTO atproto_sessions (did, handle, pds_url, issuer, token_endpoint, scope, access_token, refresh_token,
           expires_at, dpop_private_jwk, dpop_public_jwk, as_dpop_nonce, pds_dpop_nonce, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .bind(
        tok.sub,
        handle,
        ident.pdsUrl,
        row.issuer,
        as.tokenEndpoint,
        tok.scope,
        tok.accessToken,
        tok.refreshToken,
        tok.expiresAt,
        row.dpop_private_jwk,
        row.dpop_public_jwk,
        nonce,
        ts,
      ),
    db.prepare("DELETE FROM atproto_oauth_states WHERE expires_at < ?").bind(ts),
  ]);
  log("connected", { did: tok.sub, handle, issuer: row.issuer, pdsUrl: ident.pdsUrl });
  return { ok: true, did: tok.sub, handle, handleVerified: ident.handleVerified, pdsUrl: ident.pdsUrl, issuer: row.issuer, scope: tok.scope, expiresAt: tok.expiresAt };
}

export async function getActiveOAuthSession(db) {
  requireDb(db);
  return db.prepare("SELECT * FROM atproto_sessions ORDER BY updated_at DESC LIMIT 1").first();
}

async function getSessionByDid(db, did) {
  return db.prepare("SELECT * FROM atproto_sessions WHERE did = ?").bind(did).first();
}

export async function refreshOAuthSession(env, db, session, { fetchFn = defaultFetch } = {}) {
  let result;
  try {
    result = await tokenRequest(env, {
      issuer: session.issuer,
      tokenEndpoint: session.token_endpoint,
      params: { grant_type: "refresh_token", refresh_token: session.refresh_token },
      keys: keysOf(session),
      nonce: session.as_dpop_nonce,
      fetchFn,
      step: "Token refresh",
    });
  } catch (err) {
    const latest = await getSessionByDid(db, session.did).catch(() => null);
    if (latest && latest.refresh_token !== session.refresh_token) return latest;
    throw new AtprotoError(`${err?.message || err}; reconnect via ATProto OAuth in /admin/`, { status: err?.status || 401, code: err?.code });
  }
  const tok = validateTokenResponse(result.data, { expectedSub: session.did });
  const next = {
    ...session,
    access_token: tok.accessToken,
    refresh_token: tok.refreshToken || session.refresh_token,
    expires_at: tok.expiresAt,
    scope: tok.scope,
    as_dpop_nonce: result.nonce || session.as_dpop_nonce || null,
    updated_at: Date.now(),
  };
  const upd = await db
    .prepare(
      `UPDATE atproto_sessions SET access_token = ?, refresh_token = ?, expires_at = ?, scope = ?, as_dpop_nonce = ?, updated_at = ?
       WHERE did = ? AND refresh_token = ?`,
    )
    .bind(next.access_token, next.refresh_token, next.expires_at, next.scope, next.as_dpop_nonce, next.updated_at, session.did, session.refresh_token)
    .run();
  if (Number(upd?.meta?.changes || 0) !== 1) {
    const latest = await getSessionByDid(db, session.did);
    if (!latest) throw new AtprotoError("ATProto session was disconnected during token refresh", { status: 401 });
    return latest;
  }
  log("refreshed", { did: session.did, expiresAt: next.expires_at });
  return next;
}

export async function ensureFreshOAuthSession(env, db, session, opts = {}) {
  if (Number(session.expires_at) - Date.now() > REFRESH_SKEW_MS) return session;
  return refreshOAuthSession(env, db, session, opts);
}

export function createOAuthPdsClient(env, db, session, { fetchFn = defaultFetch } = {}) {
  let current = session;
  return {
    mode: "oauth",
    get did() {
      return current.did;
    },
    get handle() {
      return current.handle;
    },
    get pds() {
      return current.pds_url;
    },
    async fetch(path, { method = "POST", headers = {}, body } = {}) {
      let refreshed = false;
      for (;;) {
        const before = current.pds_dpop_nonce || null;
        const { res, nonce } = await dpopRequest({
          fetchFn,
          url: `${current.pds_url}${path}`,
          method,
          headers,
          body,
          keys: keysOf(current),
          nonce: before,
          accessToken: current.access_token,
        });
        if (nonce && nonce !== before) {
          current = { ...current, pds_dpop_nonce: nonce };
          await db
            .prepare("UPDATE atproto_sessions SET pds_dpop_nonce = ? WHERE did = ?")
            .bind(nonce, current.did)
            .run()
            .catch(() => {});
        }
        if (res.status === 401 && !refreshed) {
          const code = await errorCodeOf(res);
          if (code === "invalid_token" || code === "InvalidToken" || code === "ExpiredToken") {
            refreshed = true;
            try {
              current = await refreshOAuthSession(env, db, current, { fetchFn });
            } catch (err) {
              if (!err.status) err.status = 401;
              throw err;
            }
            continue;
          }
        }
        return res;
      }
    },
  };
}

export async function openOAuthClient(env, db, opts = {}) {
  const session = await getActiveOAuthSession(db);
  if (!session) return null;
  const fresh = await ensureFreshOAuthSession(env, db, session, opts);
  return createOAuthPdsClient(env, db, fresh, opts);
}

export async function disconnectOAuth(db) {
  requireDb(db);
  const res = await db.prepare("DELETE FROM atproto_sessions").run();
  log("disconnected", { removed: Number(res?.meta?.changes || 0) });
  return { ok: true, removed: Number(res?.meta?.changes || 0) };
}

// ---------------------------------------------------------------------------
// Domain handle: /.well-known/atproto-did
// ---------------------------------------------------------------------------

export async function getDomainDid(env) {
  const fromEnv = normalizeDid(env?.ATPROTO_DID);
  if (fromEnv) return { did: fromEnv, source: "env" };
  if (!env?.READER_DB) return { did: null, source: null };
  try {
    const row = await env.READER_DB.prepare("SELECT value FROM app_secrets WHERE key = ?").bind(DOMAIN_DID_KEY).first();
    const did = normalizeDid(row?.value);
    return did ? { did, source: "d1" } : { did: null, source: null };
  } catch {
    return { did: null, source: null };
  }
}

export async function setDomainDid(env, raw) {
  const db = requireDb(env?.READER_DB);
  const value = String(raw ?? "").trim();
  if (!value) {
    await db.prepare("DELETE FROM app_secrets WHERE key = ?").bind(DOMAIN_DID_KEY).run();
    return { ok: true, did: null };
  }
  const did = normalizeDid(value);
  if (!did) throw new AtprotoError("Enter a did:plc:... (24 base32 chars) or did:web:... DID", { status: 400 });
  await db
    .prepare("INSERT INTO app_secrets (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at")
    .bind(DOMAIN_DID_KEY, did, Date.now())
    .run();
  return { ok: true, did };
}

export async function getAtprotoStatus(env) {
  const cfg = oauthClientConfig(env);
  let session = null;
  if (env?.READER_DB) {
    try {
      session = await getActiveOAuthSession(env.READER_DB);
    } catch {
      session = null;
    }
  }
  const domain = await getDomainDid(env);
  return {
    clientId: cfg.clientId,
    redirectUri: cfg.redirectUri,
    oauth: session
      ? {
          connected: true,
          did: session.did,
          handle: session.handle,
          pdsUrl: session.pds_url,
          issuer: session.issuer,
          scope: session.scope,
          expiresAt: Number(session.expires_at),
          updatedAt: Number(session.updated_at),
        }
      : { connected: false },
    domainDid: {
      did: domain.did,
      source: domain.source,
      url: `${cfg.siteOrigin}/.well-known/atproto-did`,
      handle: new URL(cfg.siteOrigin).hostname,
    },
  };
}

// ---------------------------------------------------------------------------
// Public routes: /oauth/client-metadata.json, /oauth/jwks.json, /.well-known/atproto-did
// ---------------------------------------------------------------------------

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "content-type, accept",
};

function publicRes(body, status, type, cache, head) {
  return new Response(head ? null : body, { status, headers: { "content-type": type, "cache-control": cache, ...CORS } });
}

export async function handleAtprotoPublic(request, env, url) {
  const p = url.pathname;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD, OPTIONS", ...CORS } });
  }
  const head = request.method === "HEAD";
  const json = (data, status, cache) => publicRes(JSON.stringify(data, null, 2), status, "application/json; charset=utf-8", cache, head);
  if (p === "/oauth/client-metadata.json") return json(clientMetadata(env), 200, "public, max-age=300");
  if (p === "/oauth/jwks.json") return json(await clientJwks(env), 200, "public, max-age=300");
  if (p === "/.well-known/atproto-did") {
    const { did } = await getDomainDid(env);
    if (!did) return publicRes("No ATProto DID is configured for this domain.\n", 404, "text/plain; charset=utf-8", "no-store", head);
    return publicRes(did, 200, "text/plain; charset=utf-8", "public, max-age=300", head);
  }
  return json({ error: "not_found" }, 404, "no-store");
}
