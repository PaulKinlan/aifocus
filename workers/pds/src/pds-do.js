// Self-hosted did:web ATProto micro-PDS: one repo (did:web:<site hostname>, handle = hostname) in a
// SQLite-backed Durable Object. Zero npm dependencies: DAG-CBOR/CAR/keys from ./atproto-cbor.js, the
// MST and Sync v1.1 inductive commit diffs from ./atproto-mst.js.
//
// RPC (from src/bluesky.js and src/admin.js): getIdentity, getDidDocument, putBlob, commitOps,
// getRecordInfo, updateProfile, requestCrawl.
// HTTP (forwarded by src/index.js, open CORS, no auth; this PDS has no write XRPC endpoints at all):
//   /.well-known/did.json, /.well-known/atproto-did, /xrpc/_health
//   com.atproto.server.describeServer, com.atproto.identity.resolveHandle
//   com.atproto.sync.{subscribeRepos (WebSocket, hibernation), getRepo, getCheckout, getLatestCommit,
//     getRepoStatus, listRepos, getRecord, getBlocks, getBlob, listBlobs}
//   com.atproto.repo.{describeRepo, getRecord, listRecords}
//
// Storage: meta (key/value: did, handle, origin, keys, rev, commit_cid, data_cid, commit_bytes, crawl
// telemetry), records (path -> DAG-CBOR bytes), blobs, firehose_events (DRISL frames, newest 5000 kept).
// MST blocks are derived from records (rebuilt on cold start, cached in memory).
import { DurableObject } from 'cloudflare:workers';
import {
  Cid,
  encodeDagCbor,
  decodeDagCborExact,
  fromAtprotoJson,
  toAtprotoJson,
  encodeCar,
  nextTid,
  generateP256SigningKey,
  signLowSP256,
} from './atproto-cbor.js';
import { buildMst, getMstProofBlocks, buildCommitDiffBlocks, verifyCommitInductive } from './atproto-mst.js';

export const FIREHOSE_KEEP = 5000;
// A replay at or above this frame count warns, so a client that reconnects
// with a stale cursor every few minutes shows up in Workers Logs (and then in
// the daily report) instead of only as a Pages internalError count (gh#180).
const REPLAY_WARN_FRAMES = 4000;
export const DEFAULT_RELAY = 'https://bsky.network';
export const PROFILE_PATH = 'app.bsky.actor.profile/self';
export const PUBLICATION_COLLECTION = 'site.standard.publication';
export const DOCUMENT_COLLECTION = 'site.standard.document';
export const DEFAULT_DISPLAY_NAME = 'AI Focus';
export const DEFAULT_PUBLICATION_DESCRIPTION = 'Essays and live web-platform labs on how AI is changing the web and web development, by Paul Kinlan.';
export const PROFILE_MAX_IMAGE_BYTES = 1_000_000;
export const PROFILE_ALLOWED_MIMES = ['image/jpeg', 'image/png'];
export const DEFAULT_AVATAR_PATH = '/images/bluesky-avatar.png';
export const DEFAULT_BANNER_PATH = '/images/bluesky-banner.png';
const MAX_BLOB_BYTES = 5 * 1024 * 1024;
const MAX_OPS = 200;
const NSID_RE = /^[a-zA-Z]([a-zA-Z0-9-]{0,62})?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,62})?){2,}$/;
const RKEY_RE = /^[a-zA-Z0-9._:~-]{1,512}$/;

export function defaultProfileDescription(hostname) {
  return `Essays and labs on how AI is changing the web and web development, by @paul.kinlan.me. https://${hostname}`;
}

export function recommendedProfile(hostname) {
  return {
    displayName: 'AI Focus',
    description: `Essays and live web-platform labs by @paul.kinlan.me on agents, browser sandboxes, protocols, and AI-assisted development.\n\nhttps://${hostname}`,
  };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, atproto-accept-labelers',
};

class XrpcError extends Error {
  constructor(status, error, message) {
    super(message || error);
    this.status = status;
    this.error = error;
  }
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
function toBytes(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return new Uint8Array(0);
}
function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
/** One subscribeRepos frame: DAG-CBOR header followed by DAG-CBOR body. */
export function encodeFrame(header, body) {
  return concatBytes(encodeDagCbor(header), encodeDagCbor(body));
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra },
  });
}
function car(bytes) {
  return new Response(bytes, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car', 'cache-control': 'no-store', ...CORS } });
}
function xrpcErr(status, error, message) {
  return json({ error, message: message || error }, status);
}

export class AtprotoPds extends DurableObject {
  #lock = Promise.resolve();
  #repo = null; // { dataCid: string, entries: Map<string, Cid>, recordBlocks: Map<string, Uint8Array>, mst: { rootCid, blocks } }

  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS records (path TEXT PRIMARY KEY, cid TEXT NOT NULL, bytes BLOB NOT NULL, updated_at INTEGER NOT NULL)');
      sql.exec(
        'CREATE TABLE IF NOT EXISTS blobs (cid TEXT PRIMARY KEY, mime_type TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB NOT NULL, created_at INTEGER NOT NULL)',
      );
      sql.exec(
        'CREATE TABLE IF NOT EXISTS firehose_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, frame BLOB NOT NULL, rev TEXT, created_at INTEGER NOT NULL)',
      );
    });
  }

  // ------------------------------------------------------------------ storage helpers
  get #sql() {
    return this.ctx.storage.sql;
  }
  #meta(key) {
    const rows = this.#sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray();
    return rows.length ? rows[0].value : null;
  }
  #setMeta(key, value) {
    this.#sql.exec('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
  }
  #tx(fn) {
    const storage = this.ctx.storage;
    return typeof storage.transactionSync === 'function' ? storage.transactionSync(fn) : fn();
  }
  #maxSeq() {
    const rows = this.#sql.exec('SELECT COALESCE(MAX(seq), 0) AS m FROM firehose_events').toArray();
    return Number(rows[0]?.m || 0);
  }
  #minSeq() {
    const rows = this.#sql.exec('SELECT COALESCE(MIN(seq), 0) AS m FROM firehose_events').toArray();
    return Number(rows[0]?.m || 0);
  }
  /** Append one frame (inside a transaction). The body gets its seq here. Returns the frame bytes. */
  #appendEvent(type, body, rev = null) {
    const seq = this.#maxSeq() + 1;
    const frame = encodeFrame({ op: 1, t: type }, { ...body, seq });
    this.#sql.exec(
      'INSERT INTO firehose_events (seq, event_type, frame, rev, created_at) VALUES (?, ?, ?, ?, ?)',
      seq,
      type,
      toArrayBuffer(frame),
      rev,
      Date.now(),
    );
    this.#sql.exec('DELETE FROM firehose_events WHERE seq <= ?', seq - FIREHOSE_KEEP);
    return frame;
  }
  #broadcast(frames) {
    for (const ws of this.ctx.getWebSockets()) {
      for (const f of frames) {
        try {
          ws.send(f);
        } catch {}
      }
    }
  }
  /** Serialize every repo mutation: hashing/signing awaits would otherwise let two commits interleave. */
  #exclusive(fn) {
    const run = this.#lock.then(fn, fn);
    this.#lock = run.catch(() => {});
    return run;
  }

  #canonicalOrigin(origin) {
    const stored = this.#meta('origin');
    if (stored) return stored;
    const raw = this.env?.SITE_ORIGIN || origin;
    if (!raw) throw new Error('AtprotoPds needs an origin (or SITE_ORIGIN) to bootstrap');
    return new URL(String(raw)).origin;
  }

  #identityBase() {
    return {
      did: this.#meta('did'),
      handle: this.#meta('handle'),
      origin: this.#meta('origin'),
      publicKeyMultibase: this.#meta('public_key_multibase'),
    };
  }

  /** Load the current repo (records + derived MST), cached until the data root changes. */
  async #loadRepo() {
    const dataCid = this.#meta('data_cid');
    if (this.#repo && this.#repo.dataCid === dataCid) return this.#repo;
    const entries = new Map();
    const recordBlocks = new Map();
    for (const r of this.#sql.exec('SELECT path, cid, bytes FROM records ORDER BY path').toArray()) {
      entries.set(r.path, Cid.fromString(r.cid));
      recordBlocks.set(r.cid, toBytes(r.bytes));
    }
    const mst = await buildMst(entries);
    if (dataCid && mst.rootCid.toString() !== dataCid) {
      throw new Error(`repo corrupt: rebuilt MST root ${mst.rootCid} != stored data_cid ${dataCid}`);
    }
    this.#repo = { dataCid: mst.rootCid.toString(), entries, recordBlocks, mst };
    return this.#repo;
  }

  // ------------------------------------------------------------------ bootstrap
  async ensureInitialized(origin) {
    if (this.#meta('commit_cid')) return this.#identityBase();
    return this.#exclusive(async () => {
      if (this.#meta('commit_cid')) return this.#identityBase();
      const canonical = this.#canonicalOrigin(origin);
      const hostname = new URL(canonical).hostname;
      const did = `did:web:${hostname}`;
      const keys = await generateP256SigningKey();
      const profile = {
        $type: 'app.bsky.actor.profile',
        displayName: DEFAULT_DISPLAY_NAME,
        description: defaultProfileDescription(hostname),
        createdAt: new Date().toISOString(),
      };
      const empty = { dataCid: null, entries: new Map(), recordBlocks: new Map(), mst: await buildMst(new Map()) };
      const ctx = { did, handle: hostname, privateJwk: keys.privateJwk, publicKeyMultibase: keys.publicKeyMultibase, prevRev: null, prevCommitCid: null };
      const prepared = await this.#prepareCommit(ctx, empty, [{ action: 'create', collection: 'app.bsky.actor.profile', rkey: 'self', record: profile }]);
      const time = new Date().toISOString();
      const frames = this.#tx(() => {
        this.#setMeta('did', did);
        this.#setMeta('handle', hostname);
        this.#setMeta('origin', canonical);
        this.#setMeta('private_jwk', JSON.stringify(keys.privateJwk));
        this.#setMeta('public_jwk', JSON.stringify(keys.publicJwk));
        this.#setMeta('public_key_multibase', keys.publicKeyMultibase);
        this.#setMeta('created_at', time);
        const out = [this.#appendEvent('#account', { did, time, active: true }), this.#appendEvent('#identity', { did, time, handle: hostname })];
        out.push(this.#persistCommit(prepared, time));
        return out;
      });
      this.#broadcast(frames);
      console.log(JSON.stringify({ src: 'pds', event: 'bootstrapped', did, rev: prepared.rev, commit: prepared.commitCid.toString() }));
      return this.#identityBase();
    });
  }

  // ------------------------------------------------------------------ commits
  /**
   * Validate ops against `repo`, build the next MST, sign a v3 commit and the Sync v1.1 diff CAR.
   * Pure (no storage writes). Throws XrpcError(400) on invalid input.
   */
  async #prepareCommit(ctx, repo, opsList) {
    if (!Array.isArray(opsList) || !opsList.length) throw new XrpcError(400, 'InvalidRequest', 'commitOps needs at least one op');
    if (opsList.length > MAX_OPS) throw new XrpcError(400, 'InvalidRequest', `too many ops (max ${MAX_OPS})`);
    const nextEntries = new Map(repo.entries);
    const newRecordBlocks = new Map();
    const firehoseOps = [];
    const results = [];
    const touched = new Set();
    for (const raw of opsList) {
      const collection = String(raw?.collection || '');
      if (!NSID_RE.test(collection)) throw new XrpcError(400, 'InvalidRequest', `invalid collection NSID: ${collection}`);
      let action = raw?.action;
      if (!['create', 'update', 'delete'].includes(action)) throw new XrpcError(400, 'InvalidRequest', `invalid action: ${action}`);
      const rkey = raw.rkey ? String(raw.rkey) : action === 'create' ? nextTid() : '';
      if (!RKEY_RE.test(rkey) || rkey === '.' || rkey === '..') throw new XrpcError(400, 'InvalidRequest', `invalid rkey: ${rkey}`);
      const path = `${collection}/${rkey}`;
      if (touched.has(path)) throw new XrpcError(400, 'InvalidRequest', `duplicate op for ${path}`);
      touched.add(path);
      const prev = repo.entries.get(path) || null;
      if (action === 'create' && prev) throw new XrpcError(400, 'RecordAlreadyExists', `${path} already exists`);
      if (action === 'update' && !prev) action = 'create';
      if (action === 'delete') {
        if (!prev) throw new XrpcError(400, 'RecordNotFound', `${path} does not exist`);
        nextEntries.delete(path);
        firehoseOps.push({ action, path, cid: null, prev });
        results.push({ action, collection, rkey, uri: `at://${ctx.did}/${path}`, cid: null });
        continue;
      }
      const record = fromAtprotoJson(raw.record);
      if (!record || typeof record !== 'object' || Array.isArray(record) || record instanceof Uint8Array) {
        throw new XrpcError(400, 'InvalidRecord', `${path}: record must be an object`);
      }
      const bad = findInvalidValue(record);
      if (bad) throw new XrpcError(400, 'InvalidRecord', `${path}: ${bad}`);
      if (record.$type === undefined) record.$type = collection;
      if (record.$type !== collection) throw new XrpcError(400, 'InvalidRecord', `${path}: $type ${record.$type} != collection ${collection}`);
      let bytes;
      try {
        bytes = encodeDagCbor(record);
      } catch (err) {
        throw new XrpcError(400, 'InvalidRecord', `${path}: ${err?.message || err}`);
      }
      const cid = await Cid.fromDagCbor(bytes);
      nextEntries.set(path, cid);
      newRecordBlocks.set(cid.toString(), bytes);
      firehoseOps.push(action === 'update' ? { action, path, cid, prev } : { action, path, cid });
      results.push({ action, collection, rkey, uri: `at://${ctx.did}/${path}`, cid: cid.toString() });
    }
    const next = await buildMst(nextEntries);
    const rev = nextTid(ctx.prevRev || undefined);
    if (ctx.prevRev && !(rev > ctx.prevRev)) throw new Error(`non-monotonic rev ${rev} <= ${ctx.prevRev}`);
    const prevCommit = ctx.prevCommitCid == null ? null : Cid.from(ctx.prevCommitCid);
    const unsigned = { did: ctx.did, version: 3, data: next.rootCid, rev, prev: prevCommit };
    const sig = await signLowSP256(ctx.privateJwk, encodeDagCbor(unsigned));
    const commitBytes = encodeDagCbor({ ...unsigned, sig });
    const commitCid = await Cid.fromDagCbor(commitBytes);
    const diff = await buildCommitDiffBlocks({
      prevEntries: repo.entries,
      nextEntries,
      prevBlocks: repo.mst.blocks,
      nextBlocks: next.blocks,
      ops: firehoseOps,
      recordBlocks: newRecordBlocks,
      commitCid,
      commitBytes,
    });
    // Never persist a commit a relay would reject.
    await verifyCommitInductive({
      commitBytes,
      blocks: diff,
      expectedDid: ctx.did,
      publicKeyMultibase: ctx.publicKeyMultibase,
      prevDataCid: repo.mst.rootCid,
      prevCommitCid: prevCommit,
      ops: firehoseOps,
    });
    const recordBlocks = new Map(repo.recordBlocks);
    for (const [k, v] of newRecordBlocks) recordBlocks.set(k, v);
    return {
      did: ctx.did,
      rev,
      prevRev: ctx.prevRev,
      prevData: repo.dataCid ? repo.mst.rootCid : null,
      commitCid,
      commitBytes,
      dataCid: next.rootCid,
      nextEntries,
      next,
      newRecordBlocks,
      recordBlocks,
      firehoseOps,
      results,
      carBytes: encodeCar([commitCid], diff),
      touched,
    };
  }

  /** Write a prepared commit (call inside #tx). Returns the #commit frame. */
  #persistCommit(p, time) {
    const now = Date.now();
    for (const op of p.firehoseOps) {
      if (op.action === 'delete') {
        this.#sql.exec('DELETE FROM records WHERE path = ?', op.path);
      } else {
        const cidStr = op.cid.toString();
        this.#sql.exec(
          'INSERT INTO records (path, cid, bytes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET cid = excluded.cid, bytes = excluded.bytes, updated_at = excluded.updated_at',
          op.path,
          cidStr,
          toArrayBuffer(p.newRecordBlocks.get(cidStr)),
          now,
        );
      }
    }
    this.#setMeta('rev', p.rev);
    this.#setMeta('commit_cid', p.commitCid.toString());
    this.#setMeta('data_cid', p.dataCid.toString());
    this.#setMeta('commit_bytes', bytesToB64(p.commitBytes));
    const body = {
      repo: p.did,
      rev: p.rev,
      since: p.prevRev || null,
      commit: p.commitCid,
      time,
      rebase: false,
      tooBig: false,
      ops: p.firehoseOps,
      blobs: [],
      blocks: p.carBytes,
    };
    if (p.prevData) body.prevData = p.prevData;
    const frame = this.#appendEvent('#commit', body, p.rev);
    // Cache the new repo state only after it is persisted.
    const recordBlocks = new Map(p.recordBlocks);
    for (const op of p.firehoseOps) if (op.action !== 'create' && op.prev) {
      const prevStr = op.prev.toString();
      if (![...p.nextEntries.values()].some((c) => c.toString() === prevStr)) recordBlocks.delete(prevStr);
    }
    this.#repo = { dataCid: p.dataCid.toString(), entries: p.nextEntries, recordBlocks, mst: p.next };
    return frame;
  }

  /** Apply create/update/delete ops in one signed commit; appends + broadcasts the #commit frame. */
  async commitOps(origin, opsList) {
    await this.ensureInitialized(origin);
    return this.#exclusive(() => this.#commitLocked(opsList));
  }

  /**
   * commitOps for callers that already hold #exclusive, so what they read and what they commit cannot
   * be separated by another commit. `alongside` runs in the commit's own storage transaction.
   */
  async #commitLocked(opsList, alongside = () => {}) {
    const ident = this.#identityBase();
    const repo = await this.#loadRepo();
    const ctx = {
      did: ident.did,
      handle: ident.handle,
      privateJwk: JSON.parse(this.#meta('private_jwk')),
      publicKeyMultibase: ident.publicKeyMultibase,
      prevRev: this.#meta('rev'),
      prevCommitCid: this.#meta('commit_cid'),
    };
    let prepared;
    try {
      prepared = await this.#prepareCommit(ctx, repo, opsList);
    } catch (err) {
      if (err instanceof XrpcError) throw new Error(`${err.error}: ${err.message}`);
      throw err;
    }
    const time = new Date().toISOString();
    const frame = this.#tx(() => {
      alongside();
      return this.#persistCommit(prepared, time);
    });
    this.#broadcast([frame]);
    console.log(JSON.stringify({ src: 'pds', event: 'commit', rev: prepared.rev, commit: prepared.commitCid.toString(), ops: prepared.results.length }));
    return { did: ident.did, handle: ident.handle, rev: prepared.rev, commitCid: prepared.commitCid.toString(), results: prepared.results };
  }

  /** Store a blob (content-addressed, raw codec). Returns the ATProto blob ref (JSON form). */
  async putBlob(origin, mimeType, bytes) {
    await this.ensureInitialized(origin);
    const { ref, store } = await this.#prepareBlob(mimeType, bytes);
    store();
    return ref;
  }

  /** Validate and hash a blob. `store` writes it, so a caller can do that together with a commit. */
  async #prepareBlob(mimeType, bytes) {
    const data = toBytes(bytes);
    if (!data.length) throw new Error('InvalidRequest: empty blob');
    if (data.length > MAX_BLOB_BYTES) throw new Error(`BlobTooLarge: ${data.length} bytes (max ${MAX_BLOB_BYTES})`);
    const mime = String(mimeType || 'application/octet-stream').slice(0, 100);
    const cid = await Cid.fromRaw(data);
    return {
      ref: { $type: 'blob', ref: { $link: cid.toString() }, mimeType: mime, size: data.length },
      store: () =>
        this.#sql.exec(
          'INSERT OR IGNORE INTO blobs (cid, mime_type, size, bytes, created_at) VALUES (?, ?, ?, ?, ?)',
          cid.toString(),
          mime,
          data.length,
          toArrayBuffer(data),
          Date.now(),
        ),
    };
  }

  /** { uri, cid } of a record, or null (used to resolve ambiguous publish failures). */
  async getRecordInfo(origin, collection, rkey) {
    const ident = await this.ensureInitialized(origin);
    const path = `${collection}/${rkey}`;
    const rows = this.#sql.exec('SELECT cid FROM records WHERE path = ?', path).toArray();
    return rows.length ? { uri: `at://${ident.did}/${path}`, cid: rows[0].cid } : null;
  }

  async getProfile(origin) {
    await this.ensureInitialized(origin);
    return this.#profileOf(await this.#loadRepo());
  }

  #profileOf(repo) {
    const cid = repo.entries.get(PROFILE_PATH);
    if (!cid) return null;
    return toAtprotoJson(decodeDagCborExact(repo.recordBlocks.get(cid.toString())));
  }

  /** Create or update the canonical site.standard.publication record for this PDS. */
  async ensurePublication(origin, patch = {}) {
    await this.ensureInitialized(origin);
    return this.#exclusive(() => this.#ensurePublicationLocked(patch));
  }

  async #ensurePublicationLocked(patch) {
    const ident = this.#identityBase();
    const repo = await this.#loadRepo();
    // Fall back to a record already in the repo: its key was once saved separately from the commit.
    const inRepo = [...repo.entries.keys()].find((path) => path.startsWith(`${PUBLICATION_COLLECTION}/`));
    const existingRkey = this.#meta('standard_pub_rkey') || inRepo?.slice(PUBLICATION_COLLECTION.length + 1) || null;
    const existingCid = existingRkey ? repo.entries.get(`${PUBLICATION_COLLECTION}/${existingRkey}`) : null;
    const existingRecord = existingCid ? toAtprotoJson(decodeDagCborExact(repo.recordBlocks.get(existingCid.toString()))) : null;

    const rkey = existingRkey && RKEY_RE.test(existingRkey) ? existingRkey : nextTid();
    const profile = this.#profileOf(repo);
    const record = {
      $type: PUBLICATION_COLLECTION,
      url: ident.origin,
      name: String(patch.name ?? existingRecord?.name ?? profile?.displayName ?? DEFAULT_DISPLAY_NAME).trim().slice(0, 128),
      description: String(patch.description ?? existingRecord?.description ?? DEFAULT_PUBLICATION_DESCRIPTION).trim().slice(0, 500),
      preferences: {
        showInDiscover: patch.showInDiscover !== undefined ? Boolean(patch.showInDiscover) : existingRecord?.preferences?.showInDiscover !== false,
      },
      ...(profile?.avatar ? { icon: profile.avatar } : {}),
    };

    // Compared by CID: a decoded record's keys come back in DAG-CBOR order, not in the order above.
    if (existingCid && (await Cid.fromDagCbor(encodeDagCbor(fromAtprotoJson(record)))).equals(existingCid)) {
      this.#setMeta('standard_pub_rkey', rkey);
      return {
        uri: `at://${ident.did}/${PUBLICATION_COLLECTION}/${rkey}`,
        cid: existingCid.toString(),
        rkey,
        record: existingRecord,
        created: false,
      };
    }

    const res = await this.#commitLocked(
      [{ action: existingRecord ? 'update' : 'create', collection: PUBLICATION_COLLECTION, rkey, record }],
      () => this.#setMeta('standard_pub_rkey', rkey),
    );
    const entry = res.results[0];
    return {
      uri: entry.uri,
      cid: entry.cid,
      rkey,
      record,
      created: !existingRecord,
    };
  }

  async getPublicationInfo(origin) {
    await this.ensureInitialized(origin);
    const existingRkey = this.#meta('standard_pub_rkey');
    if (existingRkey) {
      const repo = await this.#loadRepo();
      const cid = repo.entries.get(`${PUBLICATION_COLLECTION}/${existingRkey}`);
      if (cid) {
        const ident = this.#identityBase();
        return {
          uri: `at://${ident.did}/${PUBLICATION_COLLECTION}/${existingRkey}`,
          cid: cid.toString(),
          rkey: existingRkey,
          record: toAtprotoJson(decodeDagCborExact(repo.recordBlocks.get(cid.toString()))),
          created: false,
        };
      }
    }
    return this.ensurePublication(origin);
  }

  /** Update profile fields (displayName, description, avatar, banner) on app.bsky.actor.profile/self, keeping untouched fields. */
  async updateProfile(origin, patch = {}) {
    await this.ensureInitialized(origin);
    return this.#exclusive(() => this.#updateProfileLocked(patch));
  }

  async #updateProfileLocked({ displayName, description, avatar, banner }) {
    const newBlobs = [];
    const current = this.#profileOf(await this.#loadRepo()) || { $type: 'app.bsky.actor.profile' };
    const next = { ...current, $type: 'app.bsky.actor.profile' };
    if (displayName !== undefined) {
      const v = String(displayName).trim();
      if ([...v].length > 64) throw new Error('InvalidRecord: displayName is limited to 64 characters');
      if (v) next.displayName = v;
      else delete next.displayName;
    }
    if (description !== undefined) {
      const v = String(description).trim();
      if ([...v].length > 256) throw new Error('InvalidRecord: description is limited to 256 characters');
      if (v) next.description = v;
      else delete next.description;
    }
    for (const [field, val] of [
      ['avatar', avatar],
      ['banner', banner],
    ]) {
      if (val === undefined) continue;
      if (val === null) {
        delete next[field];
        continue;
      }
      if (val && typeof val === 'object' && val.bytes !== undefined) {
        const mime = String(val.mimeType || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!PROFILE_ALLOWED_MIMES.includes(mime)) {
          throw new Error('InvalidRecord: profile images must be image/jpeg or image/png');
        }
        const bytes = toBytes(val.bytes);
        if (!bytes.length) throw new Error('InvalidRecord: empty profile image');
        if (bytes.length > PROFILE_MAX_IMAGE_BYTES) {
          throw new Error(`BlobTooLarge: profile image exceeds ${PROFILE_MAX_IMAGE_BYTES} bytes`);
        }
        const blob = await this.#prepareBlob(mime, bytes);
        newBlobs.push(blob);
        next[field] = blob.ref;
        continue;
      }
      if (val && typeof val === 'object' && val.$type === 'blob' && typeof val?.ref?.$link === 'string') {
        const mime = String(val.mimeType || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!PROFILE_ALLOWED_MIMES.includes(mime)) {
          throw new Error('InvalidRecord: profile images must be image/jpeg or image/png');
        }
        const size = Number(val.size || 0);
        if (size <= 0 || size > PROFILE_MAX_IMAGE_BYTES) {
          throw new Error(`BlobTooLarge: profile image exceeds ${PROFILE_MAX_IMAGE_BYTES} bytes`);
        }
        const exists = this.#sql.exec('SELECT 1 FROM blobs WHERE cid = ?', val.ref.$link).toArray();
        if (!exists.length) throw new Error(`InvalidRecord: ${field} blob ${val.ref.$link} not found`);
        next[field] = val;
        continue;
      }
      throw new Error(`InvalidRecord: invalid ${field} payload`);
    }
    // Images are stored with the commit that refers to them, so a refused update leaves none behind.
    const res = await this.#commitLocked(
      [{ action: 'update', collection: 'app.bsky.actor.profile', rkey: 'self', record: next }],
      () => newBlobs.forEach((blob) => blob.store()),
    );
    return { ...res, profile: next };
  }

  async getIdentity(origin) {
    const ident = await this.ensureInitialized(origin);
    const count = (q) => Number(this.#sql.exec(q).toArray()[0]?.n || 0);
    const pubRkey = this.#meta('standard_pub_rkey');
    return {
      did: ident.did,
      handle: ident.handle,
      pdsUrl: ident.origin,
      publicKeyMultibase: ident.publicKeyMultibase,
      rev: this.#meta('rev'),
      commitCid: this.#meta('commit_cid'),
      dataCid: this.#meta('data_cid'),
      recordsCount: count('SELECT COUNT(*) AS n FROM records'),
      postsCount: count(`SELECT COUNT(*) AS n FROM records WHERE path LIKE 'app.bsky.feed.post/%'`),
      standardDocsCount: count(`SELECT COUNT(*) AS n FROM records WHERE path LIKE '${DOCUMENT_COLLECTION}/%'`),
      publicationUri: pubRkey ? `at://${ident.did}/${PUBLICATION_COLLECTION}/${pubRkey}` : null,
      blobsCount: count('SELECT COUNT(*) AS n FROM blobs'),
      firehoseSeq: this.#maxSeq(),
      connectedSubscribers: this.ctx.getWebSockets().length,
      lastCrawlAt: this.#meta('last_crawl_at') ? Number(this.#meta('last_crawl_at')) : null,
      lastCrawlStatus: this.#meta('last_crawl_status'),
      lastCrawlError: this.#meta('last_crawl_error') || null,
      lastCrawlRelay: this.#meta('last_crawl_relay'),
    };
  }

  async getDidDocument(origin) {
    const ident = await this.ensureInitialized(origin);
    return didDocument(ident);
  }

  /** Ask a relay to crawl this PDS. Never throws; telemetry lands in meta. */
  async requestCrawl(origin, relayUrl = DEFAULT_RELAY, fetchFn = fetch) {
    const ident = await this.ensureInitialized(origin);
    const hostname = new URL(ident.origin).hostname;
    const relay = String(relayUrl || DEFAULT_RELAY).replace(/\/+$/, '');
    const at = Date.now();
    let result;
    if (this.env?.SKIP_RELAY_CRAWL) {
      result = { ok: true, status: 'skipped', error: null };
    } else {
      try {
        const res = await fetchFn(`${relay}/xrpc/com.atproto.sync.requestCrawl`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ hostname }),
        });
        let detail = '';
        if (!res.ok) {
          try {
            const b = await res.json();
            detail = [b?.error, b?.message].filter(Boolean).join(': ');
          } catch {}
        }
        result = res.ok ? { ok: true, status: `HTTP ${res.status}`, error: null } : { ok: false, status: `HTTP ${res.status}`, error: detail || res.statusText || 'request failed' };
      } catch (err) {
        result = { ok: false, status: 'network-error', error: String(err?.message || err).slice(0, 300) };
      }
    }
    this.#tx(() => {
      this.#setMeta('last_crawl_at', at);
      this.#setMeta('last_crawl_status', result.status);
      this.#setMeta('last_crawl_error', result.error || '');
      this.#setMeta('last_crawl_relay', relay);
    });
    console.log(JSON.stringify({ src: 'pds', event: 'request-crawl', relay, hostname, ...result }));
    return { ...result, relay, hostname, at };
  }

  // ------------------------------------------------------------------ HTTP
  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, 'access-control-max-age': '86400' } });
    const isWs = (request.headers.get('upgrade') || '').toLowerCase() === 'websocket';
    if (!isWs && request.method !== 'GET' && request.method !== 'HEAD') {
      if (p.startsWith('/xrpc/')) return xrpcErr(405, 'MethodNotImplemented', 'This PDS only serves read-only XRPC queries');
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD, OPTIONS', ...CORS } });
    }
    try {
      const ident = await this.ensureInitialized(url.origin);
      if (p === '/.well-known/did.json') {
        return new Response(JSON.stringify(didDocument(ident), null, 2), {
          headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', ...CORS },
        });
      }
      if (p === '/.well-known/atproto-did') {
        return new Response(ident.did, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300', ...CORS } });
      }
      if (p === '/.well-known/site.standard.publication') {
        const pub = await this.getPublicationInfo(url.origin);
        return new Response(pub.uri, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300', ...CORS } });
      }
      if (!p.startsWith('/xrpc/')) return xrpcErr(404, 'NotFound', 'Not found');
      const method = p.slice('/xrpc/'.length);
      if (method === 'com.atproto.sync.subscribeRepos') return this.#subscribe(request, url, isWs);
      return await this.#xrpc(method, url.searchParams, ident);
    } catch (err) {
      if (err instanceof XrpcError) return xrpcErr(err.status, err.error, err.message);
      console.error(JSON.stringify({ src: 'pds', event: 'fetch-error', path: p, error: String(err?.stack || err) }));
      return xrpcErr(500, 'InternalServerError', 'Internal server error');
    }
  }

  #requireRepo(params, ident, name = 'did') {
    const v = (params.get(name) || '').trim();
    if (!v) throw new XrpcError(400, 'InvalidRequest', `Missing required parameter: ${name}`);
    if (v !== ident.did && v.toLowerCase() !== ident.handle) throw new XrpcError(404, 'RepoNotFound', `Could not find repo: ${v}`);
  }

  async #xrpc(method, params, ident) {
    switch (method) {
      case '_health':
        return json({ version: 'aifocus-micro-pds/1' });
      case 'com.atproto.server.describeServer':
        return json({ did: ident.did, availableUserDomains: [], inviteCodeRequired: true, phoneVerificationRequired: false, links: {}, contact: {} });
      case 'com.atproto.identity.resolveHandle': {
        const h = (params.get('handle') || '').trim().toLowerCase().replace(/^@/, '');
        if (!h) throw new XrpcError(400, 'InvalidRequest', 'Missing required parameter: handle');
        if (h !== ident.handle) throw new XrpcError(400, 'HandleNotFound', 'Unable to resolve handle');
        return json({ did: ident.did });
      }
      case 'com.atproto.sync.getLatestCommit':
        this.#requireRepo(params, ident);
        return json({ cid: this.#meta('commit_cid'), rev: this.#meta('rev') });
      case 'com.atproto.sync.getRepoStatus':
        this.#requireRepo(params, ident);
        return json({ did: ident.did, active: true, rev: this.#meta('rev') });
      case 'com.atproto.sync.listRepos':
        return json({ repos: [{ did: ident.did, head: this.#meta('commit_cid'), rev: this.#meta('rev'), active: true }] });
      case 'com.atproto.sync.getRepo':
      case 'com.atproto.sync.getCheckout': {
        // `since` is accepted; the full repo is always a valid (superset) answer.
        this.#requireRepo(params, ident);
        const { roots, blocks } = await this.#fullRepoBlocks();
        return car(encodeCar(roots, blocks));
      }
      case 'com.atproto.sync.getRecord': {
        this.#requireRepo(params, ident);
        const collection = params.get('collection') || '';
        const rkey = params.get('rkey') || '';
        if (!collection || !rkey) throw new XrpcError(400, 'InvalidRequest', 'Missing collection or rkey');
        const repo = await this.#loadRepo();
        const commitCid = Cid.fromString(this.#meta('commit_cid'));
        const blocks = new Map([[commitCid.toString(), b64ToBytes(this.#meta('commit_bytes'))]]);
        const path = `${collection}/${rkey}`;
        for (const c of getMstProofBlocks(repo.mst.rootCid, repo.mst.blocks, path)) {
          const k = String(c);
          if (repo.mst.blocks.has(k)) blocks.set(k, repo.mst.blocks.get(k));
        }
        const rc = repo.entries.get(path);
        if (rc) blocks.set(rc.toString(), repo.recordBlocks.get(rc.toString()));
        return car(encodeCar([commitCid], blocks));
      }
      case 'com.atproto.sync.getBlocks': {
        this.#requireRepo(params, ident);
        const wanted = params.getAll('cids').flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
        const { blocks: all } = await this.#fullRepoBlocks();
        const out = new Map();
        const missing = [];
        for (const c of wanted) {
          let key;
          try {
            key = Cid.fromString(c).toString();
          } catch {
            throw new XrpcError(400, 'InvalidRequest', `Invalid CID: ${c}`);
          }
          if (all.has(key)) out.set(key, all.get(key));
          else missing.push(c);
        }
        if (missing.length) throw new XrpcError(400, 'BlockNotFound', `Could not find blocks: ${missing.join(', ')}`);
        return car(encodeCar([], out));
      }
      case 'com.atproto.sync.getBlob': {
        this.#requireRepo(params, ident);
        const cid = params.get('cid') || '';
        const rows = this.#sql.exec('SELECT mime_type, size, bytes FROM blobs WHERE cid = ?', cid).toArray();
        if (!rows.length) throw new XrpcError(404, 'BlobNotFound', 'Blob not found');
        const bytes = toBytes(rows[0].bytes);
        return new Response(bytes, {
          headers: {
            'content-type': rows[0].mime_type,
            'content-length': String(bytes.length),
            'cache-control': 'public, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
            ...CORS,
          },
        });
      }
      case 'com.atproto.sync.listBlobs': {
        this.#requireRepo(params, ident);
        const limit = clampInt(params.get('limit'), 500, 1, 1000);
        const cursor = params.get('cursor') || '';
        const rows = this.#sql.exec('SELECT cid FROM blobs WHERE cid > ? ORDER BY cid LIMIT ?', cursor, limit).toArray();
        const cids = rows.map((r) => r.cid);
        return json(cids.length === limit ? { cids, cursor: cids[cids.length - 1] } : { cids });
      }
      case 'com.atproto.repo.describeRepo': {
        this.#requireRepo(params, ident, 'repo');
        const repo = await this.#loadRepo();
        const collections = [...new Set([...repo.entries.keys()].map((k) => k.split('/')[0]))].sort();
        return json({ handle: ident.handle, did: ident.did, didDoc: didDocument(ident), collections, handleIsCorrect: true });
      }
      case 'com.atproto.repo.getRecord': {
        this.#requireRepo(params, ident, 'repo');
        const collection = params.get('collection') || '';
        const rkey = params.get('rkey') || '';
        if (!collection || !rkey) throw new XrpcError(400, 'InvalidRequest', 'Missing collection or rkey');
        const repo = await this.#loadRepo();
        const path = `${collection}/${rkey}`;
        const cid = repo.entries.get(path);
        const want = params.get('cid');
        if (!cid || (want && want !== cid.toString())) throw new XrpcError(404, 'RecordNotFound', `Could not locate record: at://${ident.did}/${path}`);
        return json({ uri: `at://${ident.did}/${path}`, cid: cid.toString(), value: await this.#recordJson(repo, cid) });
      }
      case 'com.atproto.repo.listRecords': {
        this.#requireRepo(params, ident, 'repo');
        const collection = params.get('collection') || '';
        if (!collection) throw new XrpcError(400, 'InvalidRequest', 'Missing required parameter: collection');
        const limit = clampInt(params.get('limit'), 50, 1, 100);
        const reverse = params.get('reverse') === 'true';
        const cursor = params.get('cursor') || '';
        const repo = await this.#loadRepo();
        const prefix = `${collection}/`;
        let keys = [...repo.entries.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)).sort();
        if (!reverse) keys.reverse(); // newest (highest TID) first by default
        if (cursor) keys = keys.filter((k) => (reverse ? k > cursor : k < cursor));
        const page = keys.slice(0, limit);
        const records = [];
        for (const rkey of page) {
          const cid = repo.entries.get(prefix + rkey);
          records.push({ uri: `at://${ident.did}/${prefix}${rkey}`, cid: cid.toString(), value: await this.#recordJson(repo, cid) });
        }
        return json(page.length === limit && keys.length > limit ? { records, cursor: page[page.length - 1] } : { records });
      }
      default:
        throw new XrpcError(501, 'MethodNotImplemented', `Method not implemented: ${method}`);
    }
  }

  async #recordJson(repo, cid) {
    return toAtprotoJson(decodeDagCborExact(repo.recordBlocks.get(cid.toString())));
  }

  async #fullRepoBlocks() {
    const repo = await this.#loadRepo();
    const commitCid = Cid.fromString(this.#meta('commit_cid'));
    const blocks = new Map([[commitCid.toString(), b64ToBytes(this.#meta('commit_bytes'))]]);
    for (const [k, v] of repo.mst.blocks) blocks.set(String(k), v);
    for (const c of repo.entries.values()) blocks.set(c.toString(), repo.recordBlocks.get(c.toString()));
    return { roots: [commitCid], blocks };
  }

  // ------------------------------------------------------------------ firehose (WebSocket hibernation)
  #subscribe(request, url, isWs) {
    if (!isWs) return xrpcErr(426, 'InvalidRequest', 'com.atproto.sync.subscribeRepos requires a WebSocket upgrade');
    const rawCursor = url.searchParams.get('cursor');
    let cursor = null;
    if (rawCursor !== null && rawCursor !== '') {
      cursor = Number(rawCursor);
      if (!Number.isInteger(cursor) || cursor < 0) return xrpcErr(400, 'InvalidRequest', 'cursor must be a non-negative integer');
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const head = this.#maxSeq();
    if (cursor !== null && cursor > head) {
      // A client that reconnects with the same future cursor cycles: refused,
      // reconnect, refused. The warn makes the loop countable in Workers Logs.
      console.warn('subscribeRepos closed with FutureCursor: client cursor ahead of stream head');
      try {
        server.send(encodeFrame({ op: -1 }, { error: 'FutureCursor', message: 'Cursor is ahead of stream head' }));
        server.close(1008, 'FutureCursor');
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }
    if (cursor !== null) {
      // Events strictly after the cursor (the cursor is the last seq the consumer saw; 0 = everything retained).
      const oldest = this.#minSeq();
      if (oldest && cursor < oldest - 1) {
        try {
          server.send(encodeFrame({ op: 1, t: '#info' }, { name: 'OutdatedCursor', message: 'Requested cursor exceeded limit. Possibly missing events' }));
        } catch {}
      }
      // Iterate the cursor lazily instead of .toArray(): every relay
      // reconnecting after a restart replays at once, and materialising up to
      // FIREHOSE_KEEP frames per subscription in one array stacks their memory
      // on the same object that just restarted (gh#180).
      let replayed = 0;
      for (const r of this.#sql.exec('SELECT frame FROM firehose_events WHERE seq > ? ORDER BY seq', cursor)) {
        try {
          server.send(toBytes(r.frame));
        } catch {
          break; // The client is gone; stop paying for the rest of the replay.
        }
        replayed++;
      }
      if (replayed >= REPLAY_WARN_FRAMES) {
        console.warn(`subscribeRepos replayed ${replayed} frames to one client from an old cursor`);
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(_ws, _message) {
    // subscribeRepos is server -> client only; client messages are ignored.
  }
  webSocketClose(ws, code, reason) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {}
  }
  webSocketError(ws) {
    console.warn('subscribeRepos socket error: closing the subscription with 1011');
    try {
      ws.close(1011, 'error');
    } catch {}
  }
}

export function didDocument(ident) {
  return {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'],
    id: ident.did,
    alsoKnownAs: [`at://${ident.handle}`],
    verificationMethod: [{ id: `${ident.did}#atproto`, type: 'Multikey', controller: ident.did, publicKeyMultibase: ident.publicKeyMultibase }],
    service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: ident.origin }],
  };
}

/** ATProto data model: integers only (no floats), safe-integer range, no undefined. Returns a reason or null. */
function findInvalidValue(v, at = '$', depth = 0) {
  if (depth > 32) return `${at}: nested too deeply`;
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || v instanceof Uint8Array || v instanceof Cid) return null;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? null : `${at}: floats and unsafe integers are not allowed in ATProto records`;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const r = findInvalidValue(v[i], `${at}[${i}]`, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) return `${at}.${k}: undefined is not allowed`;
      const r = findInvalidValue(x, `${at}.${k}`, depth + 1);
      if (r) return r;
    }
    return null;
  }
  return `${at}: unsupported ${typeof v} value`;
}

function clampInt(raw, dflt, min, max) {
  const n = raw === null || raw === '' ? dflt : Number(raw);
  if (!Number.isInteger(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToBytes(b64) {
  const s = atob(String(b64 || ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
