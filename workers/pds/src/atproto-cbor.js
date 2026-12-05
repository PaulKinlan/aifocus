// Zero-dependency ATProto primitives for Cloudflare Workers (and Node >= 20):
// strict DRISL / DAG-CBOR codec, CIDv1, CARv1, TIDs, base58btc, and P-256
// (ES256, low-S) signing keys encoded as did:key multikeys.
//
// Only Web Crypto + plain JS. Every function here is deterministic except the
// key generation and TID clock.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export const CODEC_DAG_CBOR = 0x71;
export const CODEC_RAW = 0x55;
const SHA2_256 = 0x12;

// ---------------------------------------------------------------------------
// Byte helpers
// ---------------------------------------------------------------------------

export function utf8Encode(str) {
  return textEncoder.encode(str);
}

export function bytesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

// DAG-CBOR / DRISL map key ordering: shorter UTF-8 encoding first, then
// bytewise. ("z" < "aa").
function compareKeyBytes(a, b) {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

// ---------------------------------------------------------------------------
// base32 (RFC 4648, lowercase, no padding) for CIDs
// ---------------------------------------------------------------------------

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const B32_LOOKUP = new Map([...B32].map((c, i) => [c, i]));

function base32Encode(bytes) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const out = [];
  let bits = 0;
  let value = 0;
  for (const ch of str) {
    const v = B32_LOOKUP.get(ch);
    if (v === undefined) throw new Error(`invalid base32 character ${JSON.stringify(ch)}`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  if (bits >= 5 || value !== 0) throw new Error('invalid base32 padding bits');
  return new Uint8Array(out);
}

// ---------------------------------------------------------------------------
// base64 (standard + url) for $bytes and JWKs
// ---------------------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = new Map();
for (let i = 0; i < 64; i++) {
  B64_LOOKUP.set(B64[i], i);
  B64_LOOKUP.set(B64URL[i], i);
}

export function base64Encode(bytes, { url = false, pad = false } = {}) {
  const alpha = url ? B64URL : B64;
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += alpha[(n >> 18) & 63] + alpha[(n >> 12) & 63] + alpha[(n >> 6) & 63] + alpha[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += alpha[(n >> 18) & 63] + alpha[(n >> 12) & 63] + (pad ? '==' : '');
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += alpha[(n >> 18) & 63] + alpha[(n >> 12) & 63] + alpha[(n >> 6) & 63] + (pad ? '=' : '');
  }
  return out;
}

// Accepts standard or url alphabets, with or without padding.
export function base64Decode(str) {
  if (typeof str !== 'string') throw new TypeError('base64 input must be a string');
  const s = str.replace(/=+$/, '');
  if (s.length % 4 === 1) throw new Error('invalid base64 length');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let o = 0;
  for (const ch of s) {
    const v = B64_LOOKUP.get(ch);
    if (v === undefined) throw new Error(`invalid base64 character ${JSON.stringify(ch)}`);
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) {
      out[o++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// base58btc
// ---------------------------------------------------------------------------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_LOOKUP = new Map([...B58].map((c, i) => [c, i]));

export function encodeBase58(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = []; // little-endian base58 digits
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}

export function decodeBase58(str) {
  if (typeof str !== 'string') throw new TypeError('base58 input must be a string');
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const bytes = []; // little-endian
  for (let i = zeros; i < str.length; i++) {
    const v = B58_LOOKUP.get(str[i]);
    if (v === undefined) throw new Error(`invalid base58 character ${JSON.stringify(str[i])}`);
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
  return out;
}

// ---------------------------------------------------------------------------
// Unsigned LEB128 varints (multiformats / CAR)
// ---------------------------------------------------------------------------

export function encodeVarint(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`invalid varint ${n}`);
  const out = [];
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
  return new Uint8Array(out);
}

export function decodeVarint(bytes, offset = 0) {
  let value = 0;
  let mul = 1;
  let pos = offset;
  for (;;) {
    if (pos >= bytes.length) throw new Error('truncated varint');
    const b = bytes[pos++];
    value += (b & 0x7f) * mul;
    if (!Number.isSafeInteger(value)) throw new Error('varint too large');
    if ((b & 0x80) === 0) {
      if (b === 0 && pos - offset > 1) throw new Error('non-minimal varint');
      break;
    }
    mul *= 0x80;
  }
  return { value, bytesRead: pos - offset };
}

// ---------------------------------------------------------------------------
// CIDv1 (dag-cbor 0x71 / raw 0x55, sha2-256)
// ---------------------------------------------------------------------------

export class Cid {
  #bytes;
  #str = null;

  constructor(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Cid bytes must be a Uint8Array');
    if (bytes.length !== 36) throw new Error(`unsupported CID length ${bytes.length}`);
    if (bytes[0] !== 0x01) throw new Error('only CIDv1 is supported');
    if (bytes[1] !== CODEC_DAG_CBOR && bytes[1] !== CODEC_RAW) {
      throw new Error(`unsupported CID codec 0x${bytes[1].toString(16)}`);
    }
    if (bytes[2] !== SHA2_256 || bytes[3] !== 0x20) throw new Error('only sha2-256 CIDs are supported');
    this.#bytes = Uint8Array.from(bytes);
  }

  static fromString(str) {
    if (typeof str !== 'string' || str[0] !== 'b') {
      throw new Error(`invalid CID string ${JSON.stringify(str)} (expected base32 'b...')`);
    }
    return new Cid(base32Decode(str.slice(1)));
  }

  static fromDigest(codec, digest) {
    if (digest.length !== 32) throw new Error('sha2-256 digest must be 32 bytes');
    const bytes = new Uint8Array(36);
    bytes[0] = 0x01;
    bytes[1] = codec;
    bytes[2] = SHA2_256;
    bytes[3] = 0x20;
    bytes.set(digest, 4);
    return new Cid(bytes);
  }

  static async fromDagCbor(bytes) {
    return Cid.fromDigest(CODEC_DAG_CBOR, await sha256(bytes));
  }

  static async fromRaw(bytes) {
    return Cid.fromDigest(CODEC_RAW, await sha256(bytes));
  }

  // Accepts a Cid, a 'b...' string, or a {$link} object.
  static from(value) {
    if (value instanceof Cid) return value;
    if (typeof value === 'string') return Cid.fromString(value);
    if (value && typeof value === 'object' && typeof value.$link === 'string') return Cid.fromString(value.$link);
    throw new TypeError(`cannot interpret ${String(value)} as a CID`);
  }

  get bytes() {
    return this.#bytes;
  }

  get codec() {
    return this.#bytes[1];
  }

  get digest() {
    return this.#bytes.subarray(4);
  }

  toString() {
    if (this.#str === null) this.#str = 'b' + base32Encode(this.#bytes);
    return this.#str;
  }

  toJSON() {
    return { $link: this.toString() };
  }

  equals(other) {
    if (!(other instanceof Cid)) return false;
    return bytesEqual(this.#bytes, other.bytes);
  }

  // True when bytes hash to this CID.
  async verify(bytes) {
    return bytesEqual(await sha256(bytes), this.digest);
  }
}

// ---------------------------------------------------------------------------
// Strict DAG-CBOR encoder
// ---------------------------------------------------------------------------

class ByteWriter {
  constructor() {
    this.buf = new Uint8Array(256);
    this.len = 0;
  }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  byte(b) {
    this.ensure(1);
    this.buf[this.len++] = b;
  }
  bytes(arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.len);
    this.len += arr.length;
  }
  result() {
    return this.buf.slice(0, this.len);
  }
}

const TWO_64 = 1n << 64n;

function writeHead(w, major, n) {
  const m = major << 5;
  if (typeof n === 'bigint') {
    if (n < 0n || n >= TWO_64) throw new RangeError('CBOR argument out of range');
    if (n < 0x100000000n) n = Number(n);
    else {
      w.byte(m | 27);
      for (let i = 7; i >= 0; i--) w.byte(Number((n >> BigInt(i * 8)) & 0xffn));
      return;
    }
  }
  if (n < 24) w.byte(m | n);
  else if (n < 0x100) {
    w.byte(m | 24);
    w.byte(n);
  } else if (n < 0x10000) {
    w.byte(m | 25);
    w.byte(n >> 8);
    w.byte(n & 0xff);
  } else if (n < 0x100000000) {
    w.byte(m | 26);
    w.byte((n >>> 24) & 0xff);
    w.byte((n >>> 16) & 0xff);
    w.byte((n >>> 8) & 0xff);
    w.byte(n & 0xff);
  } else {
    writeHead(w, major, BigInt(n));
  }
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function encodeValue(w, v, depth) {
  if (depth > 512) throw new Error('DAG-CBOR: value nested too deeply');
  if (v === null) return w.byte(0xf6);
  if (v === true) return w.byte(0xf5);
  if (v === false) return w.byte(0xf4);
  switch (typeof v) {
    case 'number': {
      if (!Number.isFinite(v)) throw new Error(`DAG-CBOR: cannot encode non-finite number ${v}`);
      if (Number.isInteger(v)) {
        if (!Number.isSafeInteger(v)) throw new Error(`DAG-CBOR: integer ${v} is outside the safe range; use BigInt`);
        if (v >= 0) writeHead(w, 0, v);
        else writeHead(w, 1, -1 - v);
        return;
      }
      // Non-integral: DAG-CBOR mandates 64-bit floats.
      w.byte(0xfb);
      const dv = new DataView(new ArrayBuffer(8));
      dv.setFloat64(0, v);
      w.bytes(new Uint8Array(dv.buffer));
      return;
    }
    case 'bigint':
      if (v >= 0n) writeHead(w, 0, v);
      else writeHead(w, 1, -1n - v);
      return;
    case 'string': {
      const b = textEncoder.encode(v);
      writeHead(w, 3, b.length);
      w.bytes(b);
      return;
    }
    case 'undefined':
      throw new Error('DAG-CBOR: cannot encode undefined');
    case 'object':
      break;
    default:
      throw new Error(`DAG-CBOR: cannot encode ${typeof v}`);
  }
  if (v instanceof Cid) {
    w.byte(0xd8);
    w.byte(42);
    const cidBytes = v.bytes;
    writeHead(w, 2, cidBytes.length + 1);
    w.byte(0x00);
    w.bytes(cidBytes);
    return;
  }
  if (v instanceof Uint8Array) {
    writeHead(w, 2, v.length);
    w.bytes(v);
    return;
  }
  if (Array.isArray(v)) {
    writeHead(w, 4, v.length);
    for (let i = 0; i < v.length; i++) {
      if (v[i] === undefined) throw new Error('DAG-CBOR: cannot encode undefined array element');
      encodeValue(w, v[i], depth + 1);
    }
    return;
  }
  let pairs;
  if (v instanceof Map) {
    pairs = [];
    for (const [k, val] of v) {
      if (typeof k !== 'string') throw new Error('DAG-CBOR: map keys must be strings');
      if (val !== undefined) pairs.push([k, val]);
    }
  } else if (isPlainObject(v)) {
    pairs = [];
    for (const k of Object.keys(v)) {
      if (v[k] !== undefined) pairs.push([k, v[k]]);
    }
  } else {
    throw new Error(`DAG-CBOR: cannot encode object of type ${v?.constructor?.name ?? 'unknown'}`);
  }
  const encoded = pairs.map(([k, val]) => [textEncoder.encode(k), val]);
  encoded.sort((a, b) => compareKeyBytes(a[0], b[0]));
  for (let i = 1; i < encoded.length; i++) {
    if (compareKeyBytes(encoded[i - 1][0], encoded[i][0]) === 0) throw new Error('DAG-CBOR: duplicate map key');
  }
  writeHead(w, 5, encoded.length);
  for (const [kb, val] of encoded) {
    writeHead(w, 3, kb.length);
    w.bytes(kb);
    encodeValue(w, val, depth + 1);
  }
}

export function encodeDagCbor(value) {
  const w = new ByteWriter();
  encodeValue(w, value, 0);
  return w.result();
}

// ---------------------------------------------------------------------------
// Strict DAG-CBOR decoder
// ---------------------------------------------------------------------------

class Reader {
  constructor(bytes, pos) {
    this.bytes = bytes;
    this.pos = pos;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  need(n) {
    if (this.pos + n > this.bytes.length) throw new Error('DAG-CBOR: unexpected end of input');
  }
  u8() {
    this.need(1);
    return this.bytes[this.pos++];
  }
}

function readArg(r, info) {
  if (info < 24) return info;
  if (info === 24) {
    const v = r.u8();
    if (v < 24) throw new Error('DAG-CBOR: non-canonical integer encoding');
    return v;
  }
  if (info === 25) {
    r.need(2);
    const v = r.view.getUint16(r.pos);
    r.pos += 2;
    if (v < 0x100) throw new Error('DAG-CBOR: non-canonical integer encoding');
    return v;
  }
  if (info === 26) {
    r.need(4);
    const v = r.view.getUint32(r.pos);
    r.pos += 4;
    if (v < 0x10000) throw new Error('DAG-CBOR: non-canonical integer encoding');
    return v;
  }
  if (info === 27) {
    r.need(8);
    const v = r.view.getBigUint64(r.pos);
    r.pos += 8;
    if (v < 0x100000000n) throw new Error('DAG-CBOR: non-canonical integer encoding');
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
  }
  if (info === 31) throw new Error('DAG-CBOR: indefinite-length items are not allowed');
  throw new Error(`DAG-CBOR: reserved additional info ${info}`);
}

function readLength(r, info) {
  const n = readArg(r, info);
  if (typeof n === 'bigint') throw new Error('DAG-CBOR: length too large');
  return n;
}

function readString(r, info) {
  const len = readLength(r, info);
  r.need(len);
  const s = textDecoder.decode(r.bytes.subarray(r.pos, r.pos + len));
  r.pos += len;
  return s;
}

function decodeItem(r, depth) {
  if (depth > 512) throw new Error('DAG-CBOR: value nested too deeply');
  const initial = r.u8();
  const major = initial >> 5;
  const info = initial & 31;
  switch (major) {
    case 0:
      return readArg(r, info);
    case 1: {
      const n = readArg(r, info);
      if (typeof n === 'bigint') return -1n - n;
      const v = -1 - n;
      return Number.isSafeInteger(v) ? v : -1n - BigInt(n);
    }
    case 2: {
      const len = readLength(r, info);
      r.need(len);
      const out = r.bytes.slice(r.pos, r.pos + len);
      r.pos += len;
      return out;
    }
    case 3:
      return readString(r, info);
    case 4: {
      const len = readLength(r, info);
      const out = [];
      for (let i = 0; i < len; i++) out.push(decodeItem(r, depth + 1));
      return out;
    }
    case 5: {
      const len = readLength(r, info);
      const out = {};
      let prevKey = null;
      for (let i = 0; i < len; i++) {
        const kInitial = r.u8();
        if (kInitial >> 5 !== 3) throw new Error('DAG-CBOR: map keys must be strings');
        const start = r.pos;
        const key = readString(r, kInitial & 31);
        const keyBytes = textEncoder.encode(key);
        if (prevKey !== null) {
          const cmp = compareKeyBytes(prevKey, keyBytes);
          if (cmp === 0) throw new Error(`DAG-CBOR: duplicate map key ${JSON.stringify(key)}`);
          if (cmp > 0) throw new Error(`DAG-CBOR: map keys not in canonical order at ${JSON.stringify(key)}`);
        }
        void start;
        prevKey = keyBytes;
        const value = decodeItem(r, depth + 1);
        Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
    case 6: {
      const tag = readArg(r, info);
      if (tag !== 42) throw new Error(`DAG-CBOR: unsupported tag ${tag}`);
      const inner = r.u8();
      if (inner >> 5 !== 2) throw new Error('DAG-CBOR: tag 42 must wrap a byte string');
      const len = readLength(r, inner & 31);
      r.need(len);
      const b = r.bytes.subarray(r.pos, r.pos + len);
      r.pos += len;
      if (b.length < 1 || b[0] !== 0x00) throw new Error('DAG-CBOR: tag 42 CID must start with 0x00');
      return new Cid(b.slice(1));
    }
    case 7: {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 23) throw new Error('DAG-CBOR: undefined is not allowed');
      if (info === 27) {
        r.need(8);
        const f = r.view.getFloat64(r.pos);
        r.pos += 8;
        if (!Number.isFinite(f)) throw new Error('DAG-CBOR: NaN/Infinity are not allowed');
        // Integral values must be CBOR integers so decode -> encode round-trips.
        if (Number.isInteger(f)) throw new Error('DAG-CBOR: integral float is non-canonical');
        return f;
      }
      if (info === 25 || info === 26) throw new Error('DAG-CBOR: only 64-bit floats are allowed');
      if (info === 31) throw new Error('DAG-CBOR: unexpected break');
      throw new Error(`DAG-CBOR: unsupported simple value ${info}`);
    }
  }
  throw new Error('unreachable');
}

export function decodeDagCbor(bytes, offset = 0) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('decodeDagCbor expects a Uint8Array');
  const r = new Reader(bytes, offset);
  const value = decodeItem(r, 0);
  return { value, bytesRead: r.pos - offset };
}

export function decodeDagCborExact(bytes) {
  const { value, bytesRead } = decodeDagCbor(bytes, 0);
  if (bytesRead !== bytes.length) throw new Error('DAG-CBOR: trailing bytes after value');
  return value;
}

// Event-stream frames are two concatenated DAG-CBOR objects: header, body.
export function decodeTwoCborItems(bytes) {
  const first = decodeDagCbor(bytes, 0);
  const second = decodeDagCbor(bytes, first.bytesRead);
  if (first.bytesRead + second.bytesRead !== bytes.length) throw new Error('DAG-CBOR: trailing bytes after frame body');
  return [first.value, second.value];
}

// ---------------------------------------------------------------------------
// ATProto JSON <-> data model
// ---------------------------------------------------------------------------

export function toAtprotoJson(value) {
  if (value instanceof Cid) return { $link: value.toString() };
  if (value instanceof Uint8Array) return { $bytes: base64Encode(value) };
  if (Array.isArray(value)) return value.map(toAtprotoJson);
  if (isPlainObject(value)) {
    const out = {};
    for (const k of Object.keys(value)) {
      if (value[k] !== undefined) {
        Object.defineProperty(out, k, { value: toAtprotoJson(value[k]), enumerable: true, writable: true, configurable: true });
      }
    }
    return out;
  }
  return value;
}

export function fromAtprotoJson(value) {
  if (Array.isArray(value)) return value.map(fromAtprotoJson);
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '$link' && typeof value.$link === 'string') return Cid.fromString(value.$link);
    if (keys.length === 1 && keys[0] === '$bytes' && typeof value.$bytes === 'string') return base64Decode(value.$bytes);
    const out = {};
    for (const k of keys) {
      if (value[k] !== undefined) {
        Object.defineProperty(out, k, { value: fromAtprotoJson(value[k]), enumerable: true, writable: true, configurable: true });
      }
    }
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// CARv1
// ---------------------------------------------------------------------------

function blockEntries(blocks) {
  const out = [];
  for (const [key, bytes] of blocks) {
    const cid = Cid.from(key);
    if (!(bytes instanceof Uint8Array)) throw new TypeError(`block ${cid} must be a Uint8Array`);
    out.push([cid, bytes]);
  }
  return out;
}

export function encodeCar(roots, blocks) {
  const rootList = (roots ?? []).map((r) => Cid.from(r));
  const header = encodeDagCbor({ version: 1, roots: rootList });
  const chunks = [encodeVarint(header.length), header];
  for (const [cid, bytes] of blockEntries(blocks ?? [])) {
    chunks.push(encodeVarint(cid.bytes.length + bytes.length), cid.bytes, bytes);
  }
  return concatBytes(chunks);
}

function readCidPrefix(bytes, offset) {
  let pos = offset;
  const version = decodeVarint(bytes, pos);
  pos += version.bytesRead;
  if (version.value !== 1) throw new Error('CAR: only CIDv1 blocks are supported');
  const codec = decodeVarint(bytes, pos);
  pos += codec.bytesRead;
  const mh = decodeVarint(bytes, pos);
  pos += mh.bytesRead;
  const mhLen = decodeVarint(bytes, pos);
  pos += mhLen.bytesRead;
  pos += mhLen.value;
  if (pos > bytes.length) throw new Error('CAR: truncated CID');
  return { cid: new Cid(bytes.slice(offset, pos)), bytesRead: pos - offset };
}

export function decodeCar(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('decodeCar expects a Uint8Array');
  const hLen = decodeVarint(bytes, 0);
  let pos = hLen.bytesRead;
  if (pos + hLen.value > bytes.length) throw new Error('CAR: truncated header');
  const header = decodeDagCborExact(bytes.subarray(pos, pos + hLen.value));
  pos += hLen.value;
  if (!header || header.version !== 1) throw new Error('CAR: unsupported version');
  if (!Array.isArray(header.roots) || !header.roots.every((r) => r instanceof Cid)) {
    throw new Error('CAR: header roots must be an array of CIDs');
  }
  const blocks = new Map();
  while (pos < bytes.length) {
    const sLen = decodeVarint(bytes, pos);
    pos += sLen.bytesRead;
    const end = pos + sLen.value;
    if (end > bytes.length) throw new Error('CAR: truncated block');
    const { cid, bytesRead } = readCidPrefix(bytes.subarray(0, end), pos);
    blocks.set(cid.toString(), bytes.slice(pos + bytesRead, end));
    pos = end;
  }
  return { version: 1, roots: header.roots, blocks };
}

// Checks every block hashes to its CID. Returns true or throws.
export async function verifyCarBlocks(blocks) {
  for (const [key, bytes] of blocks) {
    const cid = Cid.from(key);
    if (!(await cid.verify(bytes))) throw new Error(`block ${cid} does not match its CID`);
  }
  return true;
}

// ---------------------------------------------------------------------------
// TIDs
// ---------------------------------------------------------------------------

const S32 = '234567abcdefghijklmnopqrstuvwxyz';
const S32_LOOKUP = new Map([...S32].map((c, i) => [c, i]));
const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
// Lazily initialised: Workers forbid random generation in global scope.
let CLOCK_ID = null;
let lastTidTimestamp = 0n;

export function isValidTid(str) {
  return typeof str === 'string' && TID_RE.test(str);
}

export function encodeTid(timestampMicros, clockId = 0) {
  let v = (BigInt(timestampMicros) << 10n) | (BigInt(clockId) & 0x3ffn);
  let out = '';
  for (let i = 0; i < 13; i++) {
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
  if (ts <= lastTidTimestamp) ts = lastTidTimestamp + 1n;
  if (prevTid) {
    const prevTs = decodeTid(prevTid).timestamp;
    if (ts <= prevTs) ts = prevTs + 1n;
  }
  lastTidTimestamp = ts;
  if (CLOCK_ID === null) CLOCK_ID = crypto.getRandomValues(new Uint16Array(1))[0] & 0x3ff;
  return encodeTid(ts, CLOCK_ID);
}

// ---------------------------------------------------------------------------
// P-256 keys and low-S ECDSA
// ---------------------------------------------------------------------------

const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;
const P256_MULTICODEC = [0x80, 0x24]; // varint(0x1200) p256-pub

function bytesToBigInt(bytes) {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function bigIntToBytes(v, len) {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new RangeError('integer too large');
  return out;
}

function modPow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

export function jwkToPublicKeyMultibase(publicJwk) {
  if (!publicJwk || publicJwk.kty !== 'EC' || publicJwk.crv !== 'P-256') throw new Error('expected a P-256 EC JWK');
  const x = base64Decode(publicJwk.x);
  const y = base64Decode(publicJwk.y);
  if (x.length !== 32 || y.length !== 32) throw new Error('invalid P-256 JWK coordinates');
  const prefix = (y[31] & 1) === 0 ? 0x02 : 0x03;
  return 'z' + encodeBase58(Uint8Array.from([...P256_MULTICODEC, prefix, ...x]));
}

export function publicKeyMultibaseToJwk(multibase) {
  let s = multibase;
  if (s.startsWith('did:key:')) s = s.slice(8);
  if (s[0] !== 'z') throw new Error('expected base58btc multibase (z...)');
  const bytes = decodeBase58(s.slice(1));
  if (bytes.length !== 35 || bytes[0] !== P256_MULTICODEC[0] || bytes[1] !== P256_MULTICODEC[1]) {
    throw new Error('not a compressed P-256 multikey');
  }
  const prefix = bytes[2];
  if (prefix !== 0x02 && prefix !== 0x03) throw new Error('invalid compressed point prefix');
  const xBytes = bytes.slice(3);
  const x = bytesToBigInt(xBytes);
  if (x >= P256_P) throw new Error('invalid P-256 x coordinate');
  const rhs = (((x * x) % P256_P) * x - 3n * x + P256_B) % P256_P;
  const rhsMod = (rhs + P256_P) % P256_P;
  let y = modPow(rhsMod, (P256_P + 1n) / 4n, P256_P);
  if ((y * y) % P256_P !== rhsMod) throw new Error('point is not on the P-256 curve');
  if (Number(y & 1n) !== (prefix & 1)) y = P256_P - y;
  return {
    kty: 'EC',
    crv: 'P-256',
    x: base64Encode(xBytes, { url: true }),
    y: base64Encode(bigIntToBytes(y, 32), { url: true }),
  };
}

export async function generateP256SigningKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { privateJwk, publicJwk, publicKeyMultibase: jwkToPublicKeyMultibase(publicJwk) };
}

const keyCache = new Map();

async function importP256(jwk, usage) {
  const cacheKey = `${usage}:${jwk.x}:${jwk.y}:${usage === 'sign' ? jwk.d : ''}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    const clean = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
    if (usage === 'sign') clean.d = jwk.d;
    key = await crypto.subtle.importKey('jwk', clean, { name: 'ECDSA', namedCurve: 'P-256' }, false, [usage]);
    if (keyCache.size > 64) keyCache.clear();
    keyCache.set(cacheKey, key);
  }
  return key;
}

export async function signLowSP256(privateJwk, messageBytes) {
  if (!privateJwk?.d) throw new Error('signLowSP256 needs a private JWK');
  const key = await importP256(privateJwk, 'sign');
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, messageBytes));
  if (sig.length !== 64) throw new Error('unexpected ECDSA signature length');
  const s = bytesToBigInt(sig.subarray(32));
  if (s > P256_HALF_N) sig.set(bigIntToBytes(P256_N - s, 32), 32);
  return sig;
}

export async function verifyLowSP256(publicJwkOrMultibase, messageBytes, sig64) {
  try {
    if (!(sig64 instanceof Uint8Array) || sig64.length !== 64) return false;
    const r = bytesToBigInt(sig64.subarray(0, 32));
    const s = bytesToBigInt(sig64.subarray(32));
    if (r === 0n || r >= P256_N || s === 0n || s > P256_HALF_N) return false;
    const jwk = typeof publicJwkOrMultibase === 'string' ? publicKeyMultibaseToJwk(publicJwkOrMultibase) : publicJwkOrMultibase;
    const key = await importP256(jwk, 'verify');
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig64, messageBytes);
  } catch {
    return false;
  }
}
