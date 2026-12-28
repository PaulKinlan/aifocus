// Security helpers for the Fabric protocol endpoints on aifoc.us.
// Pure Web Standard APIs; safe to import from Pages Functions and Node tests.

import { UNKNOWN_IP_BUCKET } from "../reader.js";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Replace invisible formatting, bidi control, and tag characters with explicit
// escape sequences so reviewers see spoofed text in notes and diffs.
// U+FE0F is left alone because ordinary emoji contain it.
export function plain(text) {
  return String(text ?? "").replace(
    /[\u00ad\u061c\u115f\u1160\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e01ef}]/gu,
    (ch) => `\\u{${ch.codePointAt(0).toString(16)}}`,
  );
}

export function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Detect whether the caller presented any session, bearer, or Access credential.
// Never emit Access-Control-Allow-Origin: * when this returns true.
export function isAuthenticatedRequest(request) {
  if (!request?.headers) return false;
  if (request.headers.get("Authorization")) return true;
  if (request.headers.get("Cf-Access-Jwt-Assertion")) return true;
  const cookie = request.headers.get("Cookie") || "";
  return /(?:^|;\s*)(?:aifocus_session|CF_Authorization)=/.test(cookie);
}

// Conditional read-only CORS header per PROTOCOL.md.
// Only GET requests from unauthenticated callers for non-HTML payloads get "*".
export function corsHeaders(request, { isHtml = false } = {}) {
  if (!request || request.method?.toUpperCase() !== "GET") return {};
  if (isHtml) return {};
  if (isAuthenticatedRequest(request)) return {};
  return { "Access-Control-Allow-Origin": "*" };
}

// Reject any webhook URL that could reach loopback, private networks, metadata
// endpoints, non-HTTPS schemes, credentials, non-default ports, or forbidden hosts.
export function isPublicWebhookUrl(raw, { forbiddenHosts = [] } = {}) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return false;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;

  // "localhost." and "aifoc.us." name the same hosts as without the final dot.
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  for (const entry of forbiddenHosts) {
    const forbidden = String(entry || "").trim().toLowerCase();
    if (!forbidden) continue;
    if (host === forbidden || host.endsWith(`.${forbidden}`)) {
      return false;
    }
  }
  // Reject bare IPv6 literals ([::1], [fc00::], etc.)
  if (host.startsWith("[") || host.includes(":")) return false;
  // Reject bare IPv4 literals (private, loopback, link-local, metadata, public IPs)
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  // Reject single-label hostnames and integer/hex IP encodings
  if (!host.includes(".")) return false;
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return false;
  return true;
}

// Finish slow side work, such as notifications, after the response has been sent.
// Without a runtime `waitUntil` (in tests), wait for it instead.
export async function runAfterResponse(waitUntil, work) {
  const running = Promise.resolve()
    .then(work)
    .catch((err) => console.error("fabric background work failed:", err?.message ?? err));
  if (typeof waitUntil === "function") waitUntil(running);
  else await running;
}

export async function hmacSha256Hex(secret, payload) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(String(secret ?? "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(String(payload ?? "")),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function countFabricEvents(
  db,
  bucket,
  key,
  windowMs,
  now = Date.now(),
) {
  if (!db || typeof db.prepare !== "function") return 0;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM fabric_rate_events
         WHERE bucket = ?1 AND ip_hash = ?2 AND created_at > ?3`,
      )
      .bind(bucket, String(key || UNKNOWN_IP_BUCKET), now - windowMs)
      .first();
    return Number(row?.n ?? 0);
  } catch (err) {
    console.error("fabric event count failed:", err?.message ?? err);
    return 0;
  }
}

export async function recordFabricEvent(
  db,
  bucket,
  key,
  now = Date.now(),
  windowMs = 86_400_000,
) {
  if (!db || typeof db.batch !== "function") return;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO fabric_rate_events (bucket, ip_hash, created_at) VALUES (?1, ?2, ?3)`,
        )
        .bind(bucket, String(key || UNKNOWN_IP_BUCKET), now),
      db
        .prepare(
          `DELETE FROM fabric_rate_events WHERE bucket = ?1 AND created_at <= ?2`,
        )
        .bind(bucket, now - windowMs * 2),
    ]);
  } catch (err) {
    console.error("fabric event record failed:", err?.message ?? err);
  }
}

// Atomically reserve one rate-limit slot in fabric_rate_events.
// Fail-closed: returns { ok: false, reason: "unavailable" } when D1 is missing
// or errors, and { ok: false, reason: "limited" } when the IP is over budget.
export async function reserveFabricSlot(
  db,
  bucket,
  ipHash,
  limit,
  windowMs,
  now = Date.now(),
) {
  if (!db || typeof db.batch !== "function") {
    return { ok: false, reason: "unavailable" };
  }
  const key = ipHash || UNKNOWN_IP_BUCKET;
  try {
    const results = await db.batch([
      db
        .prepare(
          `INSERT INTO fabric_rate_events (bucket, ip_hash, created_at)
           SELECT ?1, ?2, ?3
           WHERE (SELECT COUNT(*) FROM fabric_rate_events
                  WHERE bucket = ?1 AND ip_hash = ?2 AND created_at > ?4) < ?5`,
        )
        .bind(bucket, key, now, now - windowMs, limit),
      db
        .prepare(
          `DELETE FROM fabric_rate_events WHERE bucket = ?1 AND created_at <= ?2`,
        )
        .bind(bucket, now - windowMs * 2),
    ]);
    const changes = results[0]?.meta?.changes ?? results[0]?.changes ?? 0;
    return changes > 0 ? { ok: true } : { ok: false, reason: "limited" };
  } catch (err) {
    console.error("fabric rate limit failed:", err?.message ?? err);
    return { ok: false, reason: "unavailable" };
  }
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(String(text ?? "")),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function prefersJson(request) {
  const accept = request?.headers?.get("Accept") || "";
  return /\bapplication\/json\b|\bjson\b/i.test(accept);
}

export function prefersHtml(request) {
  const accept = request?.headers?.get("Accept") || "";
  return /\btext\/html\b/i.test(accept) && !/\bapplication\/json\b/i.test(accept);
}

export function prefersMarkdown(request) {
  const accept = request?.headers?.get("Accept") || "";
  return (
    /\b(?:text\/markdown|text\/x-markdown|application\/markdown)\b/i.test(accept) &&
    !/\bapplication\/json\b/i.test(accept)
  );
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 4);
}

export function firstLineTitle(note, maxLen = 120) {
  const line = String(note ?? "")
    .trim()
    .split(/\r?\n/)[0]
    .trim();
  return line.slice(0, maxLen) || "Untitled change";
}
