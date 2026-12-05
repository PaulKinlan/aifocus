// ATProto sortable 13-character base32-sortable timestamp identifiers (TIDs).

const S32 = "234567abcdefghijklmnopqrstuvwxyz";
const S32_LOOKUP = new Map([...S32].map((c, i) => [c, i]));
const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

let clockId = null;
let lastTimestamp = 0n;

export function isValidTid(str) {
  return typeof str === "string" && TID_RE.test(str);
}

export function encodeTid(timestampMicros, id = 0) {
  let v = (BigInt(timestampMicros) << 10n) | (BigInt(id) & 0x3ffn);
  let out = "";
  for (let i = 0; i < 13; i += 1) {
    out = S32[Number(v & 31n)] + out;
    v >>= 5n;
  }
  return out;
}

export function decodeTid(str) {
  if (!isValidTid(str)) throw new Error(`invalid TID ${JSON.stringify(str)}`);
  let v = 0n;
  for (const ch of str) v = (v << 5n) | BigInt(S32_LOOKUP.get(ch));
  return { timestamp: v >> 10n, clockId: Number(v & 0x3ffn) };
}

export function nextTid(prevTid) {
  let ts = BigInt(Date.now()) * 1000n;
  if (ts <= lastTimestamp) ts = lastTimestamp + 1n;
  if (prevTid) {
    const prevTs = decodeTid(prevTid).timestamp;
    if (ts <= prevTs) ts = prevTs + 1n;
  }
  lastTimestamp = ts;
  if (clockId === null) clockId = crypto.getRandomValues(new Uint16Array(1))[0] & 0x3ff;
  return encodeTid(ts, clockId);
}

/**
 * Deterministic 13-character ATProto TID derived from a page's YYYY-MM-DD date
 * and normalized root-relative path (/slug/ or /labs/track/slug/).
 * Matches themes/aifocustheme/layouts/_partials/standard-doc-tid.html byte-for-byte.
 */
export async function deterministicDocTid(dateStr, href) {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(dateStr ?? "").trim());
  let unixSec = 1704067200;
  if (match) {
    const ms = Date.parse(`${match[1]}T00:00:00Z`);
    if (Number.isFinite(ms)) {
      const sec = Math.floor(ms / 1000);
      if (sec > 0) unixSec = sec;
    }
  }
  let normPath = String(href || "/").trim();
  if (!normPath.startsWith("/")) normPath = `/${normPath}`;
  if (!normPath.endsWith("/")) normPath = `${normPath}/`;

  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normPath)));
  let hashHex = "";
  for (let i = 0; i < 4; i += 1) {
    hashHex += digest[i].toString(16).padStart(2, "0");
  }
  const val20 = parseInt(hashHex.slice(0, 5), 16);
  const val12 = parseInt(hashHex.slice(5, 8), 16);
  const subSecMicros = val20 % 1_000_000;
  const id = val12 % 1024;
  const tsMicros = BigInt(unixSec) * 1_000_000n + BigInt(subSecMicros);
  return encodeTid(tsMicros, id);
}
