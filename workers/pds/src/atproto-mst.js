// Canonical ATProto Merkle Search Tree (repo v3, fanout 4) plus Sync v1.1
// commit diff / inductive verification helpers. Zero dependencies.
//
// Tree shape (atproto.com/specs/repository):
//   - key height = floor(leadingZeroBits(sha256(key)) / 2)
//   - every key lives in the node at layer == its height; the root sits at the
//     max height; subtrees between keys sit exactly one layer below
//   - empty tree == single node { l: null, e: [] }
//   - empty intermediate nodes { l: child, e: [] } are kept so subtrees stay
//     at their exact layer; empty nodes are never at the top or bottom
//   - node = { l: Cid|null, e: [{ p, k, v, t }] } with per-node prefix
//     compression against the previous key in the same node

import { Cid, encodeDagCbor, decodeDagCborExact, sha256, utf8Encode, verifyLowSP256 } from './atproto-cbor.js';

const textDecoder = new TextDecoder('utf-8', { fatal: true });

// ---------------------------------------------------------------------------
// Keys and heights
// ---------------------------------------------------------------------------

export async function mstKeyHeight(keyStr) {
  const hash = await sha256(utf8Encode(keyStr));
  let zeros = 0;
  for (const byte of hash) {
    if (byte === 0) {
      zeros += 8;
      continue;
    }
    zeros += Math.clz32(byte) - 24;
    break;
  }
  return Math.floor(zeros / 2);
}

const KEY_PART = /^[a-zA-Z0-9_~.:-]+$/;

export function isValidMstKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 1024) return false;
  const parts = key.split('/');
  return parts.length === 2 && KEY_PART.test(parts[0]) && KEY_PART.test(parts[1]) && parts[1] !== '.' && parts[1] !== '..';
}

function assertKey(key) {
  if (!isValidMstKey(key)) throw new Error(`invalid MST key ${JSON.stringify(key)}`);
}

// Keys are restricted to ASCII, so JS string order == UTF-8 byte order.
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toEntryList(entries) {
  const list = [];
  const iter = entries instanceof Map ? entries.entries() : entries ?? [];
  for (const [key, value] of iter) {
    assertKey(key);
    list.push([key, Cid.from(value)]);
  }
  list.sort((a, b) => cmp(a[0], b[0]));
  for (let i = 1; i < list.length; i++) {
    if (list[i - 1][0] === list[i][0]) throw new Error(`duplicate MST key ${list[i][0]}`);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Node encoding
// ---------------------------------------------------------------------------

function commonPrefixLength(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

// left: Cid|null, entries: [{ key, val: Cid, right: Cid|null }]
function encodeNode(left, entries) {
  let prev = new Uint8Array(0);
  const e = entries.map((entry) => {
    const kb = utf8Encode(entry.key);
    const p = commonPrefixLength(prev, kb);
    prev = kb;
    return { p, k: kb.slice(p), v: entry.val, t: entry.right ?? null };
  });
  return encodeDagCbor({ l: left ?? null, e });
}

const EMPTY_NODE_BYTES = encodeNode(null, []);

function decodeNode(bytes) {
  const node = decodeDagCborExact(bytes);
  if (!node || typeof node !== 'object' || Array.isArray(node) || !Array.isArray(node.e)) {
    throw new Error('MST: malformed node');
  }
  const left = node.l ?? null;
  if (left !== null && !(left instanceof Cid)) throw new Error('MST: node.l must be a CID or null');
  let prev = new Uint8Array(0);
  let prevKey = null;
  const entries = node.e.map((entry, i) => {
    if (!entry || typeof entry !== 'object') throw new Error('MST: malformed entry');
    const { p, k, v } = entry;
    const t = entry.t ?? null;
    if (!Number.isSafeInteger(p) || p < 0 || p > prev.length) throw new Error('MST: invalid prefix length');
    if (i === 0 && p !== 0) throw new Error('MST: first entry must have p = 0');
    if (!(k instanceof Uint8Array)) throw new Error('MST: entry.k must be bytes');
    if (!(v instanceof Cid)) throw new Error('MST: entry.v must be a CID');
    if (t !== null && !(t instanceof Cid)) throw new Error('MST: entry.t must be a CID or null');
    const full = new Uint8Array(p + k.length);
    full.set(prev.subarray(0, p));
    full.set(k, p);
    const key = textDecoder.decode(full);
    if (prevKey !== null && cmp(prevKey, key) >= 0) throw new Error('MST: entries out of order');
    prev = full;
    prevKey = key;
    return { key, val: v, right: t };
  });
  return { left, entries };
}

async function putNode(out, left, entries) {
  const bytes = encodeNode(left, entries);
  const cid = await Cid.fromDagCbor(bytes);
  out.set(cid.toString(), bytes);
  return cid;
}

// ---------------------------------------------------------------------------
// Deterministic full build
// ---------------------------------------------------------------------------

export async function buildMst(entries) {
  const list = toEntryList(entries);
  const blocks = new Map();
  if (list.length === 0) {
    const cid = await Cid.fromDagCbor(EMPTY_NODE_BYTES);
    blocks.set(cid.toString(), EMPTY_NODE_BYTES);
    return { rootCid: cid, blocks };
  }
  const heights = await Promise.all(list.map(([k]) => mstKeyHeight(k)));
  const items = list.map(([key, val], i) => ({ key, val, h: heights[i] }));
  const top = Math.max(...heights);

  async function build(slice, layer) {
    if (slice.length === 0) return null;
    if (layer < 0) throw new Error('MST: internal layer underflow');
    const runs = [[]];
    const here = [];
    for (const item of slice) {
      if (item.h === layer) {
        here.push(item);
        runs.push([]);
      } else {
        runs[runs.length - 1].push(item);
      }
    }
    if (here.length === 0) {
      // Empty intermediate node keeps the subtree at its exact layer.
      return putNode(blocks, await build(slice, layer - 1), []);
    }
    const left = await build(runs[0], layer - 1);
    const nodeEntries = [];
    for (let i = 0; i < here.length; i++) {
      nodeEntries.push({ key: here[i].key, val: here[i].val, right: await build(runs[i + 1], layer - 1) });
    }
    return putNode(blocks, left, nodeEntries);
  }

  const rootCid = await build(items, top);
  return { rootCid, blocks };
}

// ---------------------------------------------------------------------------
// Proof paths (sync, no hashing): CIDs from the root down the lookup path.
// ---------------------------------------------------------------------------

export function getMstProofBlocks(rootCid, blocks, keyStr) {
  const out = new Set();
  let cur = Cid.from(rootCid);
  const seen = new Set();
  while (cur) {
    const id = cur.toString();
    if (seen.has(id)) throw new Error('MST: cycle detected');
    seen.add(id);
    const bytes = blocks.get(id);
    if (!bytes) break;
    out.add(id);
    const node = decodeNode(bytes);
    let idx = 0;
    while (idx < node.entries.length && node.entries[idx].key < keyStr) idx++;
    if (idx < node.entries.length && node.entries[idx].key === keyStr) break;
    cur = idx === 0 ? node.left : node.entries[idx - 1].right;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Partial-tree engine. Works over an incomplete block map: only nodes on the
// paths it actually touches must be present; untouched subtrees stay as CIDs.
// A "sub" is null | Cid (lazy) | { left: sub, entries: [{ key, val, right: sub }] }.
// ---------------------------------------------------------------------------

class BlockSource {
  constructor(blocks, { verifyHashes = false, reads = null } = {}) {
    this.blocks = blocks;
    this.verifyHashes = verifyHashes;
    this.reads = reads;
    this.cache = new Map();
    this.heights = new Map();
  }

  async height(key) {
    let h = this.heights.get(key);
    if (h === undefined) {
      h = await mstKeyHeight(key);
      this.heights.set(key, h);
    }
    return h;
  }

  async raw(cid) {
    const id = cid.toString();
    if (this.reads) this.reads.add(id);
    let node = this.cache.get(id);
    if (node) return node;
    const bytes = this.blocks.get(id);
    if (!bytes) throw new Error(`MST: missing block ${id}`);
    if (this.verifyHashes && !(await cid.verify(bytes))) throw new Error(`MST: block ${id} does not match its CID`);
    if (cid.codec !== 0x71) throw new Error(`MST: node ${id} is not dag-cbor`);
    node = decodeNode(bytes);
    this.cache.set(id, node);
    return node;
  }

  // Load a node that must sit at `layer`, validating canonical structure.
  async load(cid, layer) {
    if (layer < 0) throw new Error('MST: subtree below layer 0');
    const node = await this.raw(cid);
    if (node.entries.length === 0 && node.left === null) throw new Error('MST: empty node inside tree');
    for (const e of node.entries) {
      if ((await this.height(e.key)) !== layer) throw new Error(`MST: key ${e.key} at wrong layer`);
    }
    if (layer === 0 && (node.left !== null || node.entries.some((e) => e.right !== null))) {
      throw new Error('MST: layer 0 node has children');
    }
    return { left: node.left, entries: node.entries.map((e) => ({ ...e })) };
  }
}

function childAt(n, idx) {
  return idx === 0 ? n.left : n.entries[idx - 1].right;
}

function withChild(n, idx, child) {
  const entries = n.entries.slice();
  let left = n.left;
  if (idx === 0) left = child;
  else entries[idx - 1] = { ...entries[idx - 1], right: child };
  return normalize({ left, entries });
}

function normalize(n) {
  return n.entries.length === 0 && n.left === null ? null : n;
}

function indexOf(n, key) {
  let idx = 0;
  while (idx < n.entries.length && n.entries[idx].key < key) idx++;
  return idx;
}

async function loadSub(src, sub, layer) {
  return sub instanceof Cid ? src.load(sub, layer) : sub;
}

async function subInsert(src, sub, layer, key, val, h) {
  if (sub === null) {
    if (layer === h) return { left: null, entries: [{ key, val, right: null }] };
    return { left: await subInsert(src, null, layer - 1, key, val, h), entries: [] };
  }
  const n = await loadSub(src, sub, layer);
  const idx = indexOf(n, key);
  if (layer > h) return withChild(n, idx, await subInsert(src, childAt(n, idx), layer - 1, key, val, h));
  if (idx < n.entries.length && n.entries[idx].key === key) throw new Error(`MST: key ${key} already exists`);
  const [lo, hi] = await subSplit(src, childAt(n, idx), layer - 1, key);
  const entries = n.entries.slice();
  let left = n.left;
  if (idx === 0) left = lo;
  else entries[idx - 1] = { ...entries[idx - 1], right: lo };
  entries.splice(idx, 0, { key, val, right: hi });
  return { left, entries };
}

async function subSplit(src, sub, layer, key) {
  if (sub === null) return [null, null];
  const n = await loadSub(src, sub, layer);
  const idx = indexOf(n, key);
  if (idx < n.entries.length && n.entries[idx].key === key) throw new Error(`MST: split key ${key} exists`);
  const [cl, ch] = await subSplit(src, childAt(n, idx), layer - 1, key);
  const loEntries = n.entries.slice(0, idx);
  let loLeft = n.left;
  if (idx === 0) loLeft = cl;
  else loEntries[idx - 1] = { ...loEntries[idx - 1], right: cl };
  return [normalize({ left: loLeft, entries: loEntries }), normalize({ left: ch, entries: n.entries.slice(idx) })];
}

async function subMerge(src, a, b, layer) {
  if (a === null) return b;
  if (b === null) return a;
  const na = await loadSub(src, a, layer);
  const nb = await loadSub(src, b, layer);
  if (na.entries.length === 0) {
    return normalize({ left: await subMerge(src, na.left, nb.left, layer - 1), entries: nb.entries.slice() });
  }
  const last = na.entries[na.entries.length - 1];
  return {
    left: na.left,
    entries: [
      ...na.entries.slice(0, -1),
      { ...last, right: await subMerge(src, last.right, nb.left, layer - 1) },
      ...nb.entries,
    ],
  };
}

async function subDelete(src, sub, layer, key, h, expected) {
  if (sub === null) throw new Error(`MST: key ${key} not found`);
  const n = await loadSub(src, sub, layer);
  const idx = indexOf(n, key);
  if (layer > h) return withChild(n, idx, await subDelete(src, childAt(n, idx), layer - 1, key, h, expected));
  if (!(idx < n.entries.length && n.entries[idx].key === key)) throw new Error(`MST: key ${key} not found`);
  if (expected && !n.entries[idx].val.equals(expected)) throw new Error(`MST: key ${key} has unexpected value`);
  const merged = await subMerge(src, childAt(n, idx), n.entries[idx].right, layer - 1);
  const entries = n.entries.slice();
  let left = n.left;
  if (idx === 0) left = merged;
  else entries[idx - 1] = { ...entries[idx - 1], right: merged };
  entries.splice(idx, 1);
  return normalize({ left, entries });
}

async function subUpdate(src, sub, layer, key, h, expected, val) {
  if (sub === null) throw new Error(`MST: key ${key} not found`);
  const n = await loadSub(src, sub, layer);
  const idx = indexOf(n, key);
  if (layer > h) return withChild(n, idx, await subUpdate(src, childAt(n, idx), layer - 1, key, h, expected, val));
  if (!(idx < n.entries.length && n.entries[idx].key === key)) throw new Error(`MST: key ${key} not found`);
  if (expected && !n.entries[idx].val.equals(expected)) throw new Error(`MST: key ${key} has unexpected value`);
  const entries = n.entries.slice();
  entries[idx] = { ...entries[idx], val };
  return { left: n.left, entries };
}

async function subGet(src, sub, layer, key) {
  while (sub !== null) {
    const n = await loadSub(src, sub, layer);
    const idx = indexOf(n, key);
    if (idx < n.entries.length && n.entries[idx].key === key) return n.entries[idx].val;
    sub = childAt(n, idx);
    layer--;
  }
  return null;
}

async function serializeSub(sub, out) {
  if (sub === null) return null;
  if (sub instanceof Cid) return sub;
  const left = await serializeSub(sub.left, out);
  const entries = [];
  for (const e of sub.entries) entries.push({ key: e.key, val: e.val, right: await serializeSub(e.right, out) });
  return putNode(out, left, entries);
}

class PartialMst {
  constructor(src, root, layer) {
    this.src = src;
    this.root = root; // null == empty tree
    this.layer = layer;
  }

  static async open(src, rootCid) {
    const node = await src.raw(rootCid);
    if (node.entries.length === 0) {
      if (node.left !== null) throw new Error('MST: root is an empty node with a child (top not pruned)');
      return new PartialMst(src, null, 0);
    }
    return new PartialMst(src, rootCid, await src.height(node.entries[0].key));
  }

  async get(key) {
    const h = await this.src.height(key);
    if (this.root === null || h > this.layer) return null;
    return subGet(this.src, this.root, this.layer, key);
  }

  async insert(key, val) {
    const h = await this.src.height(key);
    if (this.root === null) {
      this.root = await subInsert(this.src, null, h, key, val, h);
      this.layer = h;
      return;
    }
    let root = this.root;
    let layer = this.layer;
    while (layer < h) {
      root = { left: root, entries: [] };
      layer++;
    }
    this.root = await subInsert(this.src, root, layer, key, val, h);
    this.layer = layer;
  }

  async delete(key, expected) {
    const h = await this.src.height(key);
    if (this.root === null || h > this.layer) throw new Error(`MST: key ${key} not found`);
    let root = await subDelete(this.src, this.root, this.layer, key, h, expected);
    let layer = this.layer;
    // Prune empty nodes off the top.
    while (root !== null) {
      const n = await loadSub(this.src, root, layer);
      if (n.entries.length > 0) break;
      root = n.left;
      layer--;
    }
    this.root = root;
    this.layer = root === null ? 0 : layer;
  }

  async update(key, expected, val) {
    const h = await this.src.height(key);
    if (this.root === null || h > this.layer) throw new Error(`MST: key ${key} not found`);
    this.root = await subUpdate(this.src, this.root, this.layer, key, h, expected, val);
  }

  async rootCid(out = new Map()) {
    if (this.root === null) {
      const cid = await Cid.fromDagCbor(EMPTY_NODE_BYTES);
      out.set(cid.toString(), EMPTY_NODE_BYTES);
      return cid;
    }
    return serializeSub(this.root, out);
  }
}

// ---------------------------------------------------------------------------
// Ops
// ---------------------------------------------------------------------------

function optCid(v) {
  return v === null || v === undefined ? null : Cid.from(v);
}

// Normalises to { action, path, cid: Cid|null, prev: Cid|null }.
export function normalizeOps(ops) {
  const seen = new Set();
  return (ops ?? []).map((op) => {
    const action = op?.action;
    const path = op?.path;
    assertKey(path);
    if (seen.has(path)) throw new Error(`duplicate op path ${path}`);
    seen.add(path);
    const cid = optCid(op.cid);
    const prev = optCid(op.prev);
    if (action === 'create') {
      if (!cid) throw new Error(`create ${path} needs cid`);
      if (prev) throw new Error(`create ${path} must not have prev`);
    } else if (action === 'update') {
      if (!cid || !prev) throw new Error(`update ${path} needs cid and prev`);
    } else if (action === 'delete') {
      if (cid) throw new Error(`delete ${path} must have cid null`);
      if (!prev) throw new Error(`delete ${path} needs prev`);
    } else {
      throw new Error(`unknown op action ${JSON.stringify(action)}`);
    }
    return { action, path, cid, prev };
  });
}

// Diff two entry sets into Sync v1.1 ops (sorted by path).
export function computeOps(prevEntries, nextEntries) {
  const prev = new Map(toEntryList(prevEntries));
  const next = new Map(toEntryList(nextEntries));
  const paths = [...new Set([...prev.keys(), ...next.keys()])].sort(cmp);
  const ops = [];
  for (const path of paths) {
    const a = prev.get(path) ?? null;
    const b = next.get(path) ?? null;
    if (!a) ops.push({ action: 'create', path, cid: b, prev: null });
    else if (!b) ops.push({ action: 'delete', path, cid: null, prev: a });
    else if (!a.equals(b)) ops.push({ action: 'update', path, cid: b, prev: a });
  }
  return ops;
}

// Starting from the post-commit tree, check each op holds forward, then undo
// it. Returns the reconstructed previous root CID.
async function invertOps(src, dataCid, ops) {
  const tree = await PartialMst.open(src, dataCid);
  for (const op of [...ops].reverse()) {
    if (op.action === 'create') {
      await tree.delete(op.path, op.cid);
    } else if (op.action === 'update') {
      await tree.update(op.path, op.cid, op.prev);
    } else {
      if ((await tree.get(op.path)) !== null) throw new Error(`MST: deleted key ${op.path} still present`);
      await tree.insert(op.path, op.prev);
    }
  }
  return tree.rootCid();
}

// Incrementally apply ops to an existing tree without rebuilding it. Only the
// nodes along touched paths need to be present in `blocks`. Returns the new
// root plus every node block created by the change.
export async function applyMstOps({ rootCid, blocks, ops }) {
  const normOps = normalizeOps(ops);
  const src = new BlockSource(toBlockMap(blocks));
  const tree = await PartialMst.open(src, Cid.from(rootCid));
  for (const op of normOps) {
    if (op.action === 'create') await tree.insert(op.path, op.cid);
    else if (op.action === 'update') await tree.update(op.path, op.prev, op.cid);
    else await tree.delete(op.path, op.prev);
  }
  const newBlocks = new Map();
  const newRoot = await tree.rootCid(newBlocks);
  return { rootCid: newRoot, blocks: newBlocks };
}

function toBlockMap(blocks) {
  if (blocks instanceof Map) return blocks;
  const m = new Map();
  for (const [k, v] of blocks ?? []) m.set(Cid.from(k).toString(), v);
  return m;
}

// ---------------------------------------------------------------------------
// Sync v1.1 commit diff
// ---------------------------------------------------------------------------

export async function buildCommitDiffBlocks({
  prevEntries,
  nextEntries,
  prevBlocks, // optional, accepted for API symmetry; trees are rebuilt from entries
  nextBlocks, // optional, ditto
  ops,
  recordBlocks,
  commitCid,
  commitBytes,
}) {
  void prevBlocks;
  void nextBlocks;
  const prevList = toEntryList(prevEntries);
  const nextList = toEntryList(nextEntries);
  const prevMap = new Map(prevList);
  const nextMap = new Map(nextList);

  // Fill in op.prev from prevEntries when the caller omitted it, then check
  // the ops really describe prev -> next.
  const filled = (ops ?? []).map((op) => ({
    ...op,
    prev: op.prev ?? (op.action === 'create' ? null : prevMap.get(op.path) ?? null),
  }));
  const normOps = normalizeOps(filled);
  const touched = new Set(normOps.map((o) => o.path));
  for (const op of normOps) {
    const before = prevMap.get(op.path) ?? null;
    const after = nextMap.get(op.path) ?? null;
    const okBefore = op.action === 'create' ? before === null : before !== null && before.equals(op.prev);
    const okAfter = op.action === 'delete' ? after === null : after !== null && after.equals(op.cid);
    if (!okBefore || !okAfter) throw new Error(`op ${op.action} ${op.path} does not match prev/next entries`);
  }
  for (const [path, cid] of nextMap) {
    if (!touched.has(path) && !(prevMap.get(path)?.equals(cid))) throw new Error(`unlisted change at ${path}`);
  }
  for (const path of prevMap.keys()) {
    if (!touched.has(path) && !nextMap.has(path)) throw new Error(`unlisted delete at ${path}`);
  }

  const prevTree = await buildMst(prevList);
  const nextTree = await buildMst(nextList);

  const commit = decodeDagCborExact(commitBytes);
  if (!(commit?.data instanceof Cid) || !commit.data.equals(nextTree.rootCid)) {
    throw new Error('commit.data does not match the MST built from nextEntries');
  }
  const realCommitCid = await Cid.fromDagCbor(commitBytes);
  if (commitCid && !Cid.from(commitCid).equals(realCommitCid)) throw new Error('commitCid does not match commitBytes');

  const out = new Map();
  out.set(realCommitCid.toString(), commitBytes);

  // New / changed MST nodes.
  for (const [id, bytes] of nextTree.blocks) if (!prevTree.blocks.has(id)) out.set(id, bytes);

  // Record blocks for creates and updates.
  const records = toBlockMap(recordBlocks ?? new Map());
  for (const op of normOps) {
    if (op.action === 'delete') continue;
    const id = op.cid.toString();
    const bytes = records.get(id);
    if (!bytes) throw new Error(`missing record block ${id} for ${op.path}`);
    out.set(id, bytes);
  }

  // Covering proofs: lookup path for each op key and its neighbours in the
  // new tree, so any inverter can split / merge around the key.
  const nextKeys = nextList.map(([k]) => k);
  const addProof = (key) => {
    for (const id of getMstProofBlocks(nextTree.rootCid, nextTree.blocks, key)) out.set(id, nextTree.blocks.get(id));
  };
  for (const op of normOps) {
    addProof(op.path);
    let lo = 0;
    let hi = nextKeys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nextKeys[mid] < op.path) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) addProof(nextKeys[lo - 1]);
    const after = nextKeys[lo] === op.path ? lo + 1 : lo;
    if (after < nextKeys.length) addProof(nextKeys[after]);
  }

  // Plus every node our own inverter actually reads.
  const reads = new Set();
  const tracked = new BlockSource(nextTree.blocks, { reads });
  const inverted = await invertOps(tracked, nextTree.rootCid, normOps);
  if (!inverted.equals(prevTree.rootCid)) throw new Error('internal: inversion over full tree did not reach prev root');
  for (const id of reads) out.set(id, nextTree.blocks.get(id));

  // Self-check: the slice alone must invert back to the previous root.
  const check = await invertOps(new BlockSource(out, { verifyHashes: true }), nextTree.rootCid, normOps);
  if (!check.equals(prevTree.rootCid)) throw new Error('internal: diff slice does not invert to prev root');

  return out;
}

export async function verifyCommitInductive({ commitBytes, blocks, expectedDid, publicKeyMultibase, prevDataCid, prevCommitCid, ops }) {
  const blockMap = toBlockMap(blocks);
  const commitCid = await Cid.fromDagCbor(commitBytes);
  const inMap = blockMap.get(commitCid.toString());
  if (inMap && !(await commitCid.verify(inMap))) throw new Error('commit block in slice does not match commit CID');

  const commit = decodeDagCborExact(commitBytes);
  if (!commit || typeof commit !== 'object' || Array.isArray(commit)) throw new Error('commit is not a map');
  if (commit.version !== 3) throw new Error(`unsupported commit version ${commit.version}`);
  if (typeof commit.did !== 'string' || (expectedDid !== undefined && commit.did !== expectedDid)) {
    throw new Error(`commit did ${commit.did} does not match ${expectedDid}`);
  }
  if (!(commit.data instanceof Cid)) throw new Error('commit.data must be a CID');
  if (typeof commit.rev !== 'string') throw new Error('commit.rev must be a string');
  if (!('prev' in commit) || (commit.prev !== null && !(commit.prev instanceof Cid))) {
    throw new Error('commit.prev must be present and a CID or null');
  }
  if (prevCommitCid !== undefined) {
    const expectedPrevCommit = prevCommitCid === null ? null : Cid.from(prevCommitCid);
    const matches = expectedPrevCommit === null
      ? commit.prev === null
      : commit.prev instanceof Cid && commit.prev.equals(expectedPrevCommit);
    if (!matches) throw new Error('commit.prev does not match the expected previous commit');
  }
  if (!(commit.sig instanceof Uint8Array) || commit.sig.length !== 64) throw new Error('commit.sig must be 64 bytes');

  const unsigned = {};
  for (const k of Object.keys(commit)) if (k !== 'sig') unsigned[k] = commit[k];
  if (!(await verifyLowSP256(publicKeyMultibase, encodeDagCbor(unsigned), commit.sig))) {
    throw new Error('commit signature is invalid');
  }

  const normOps = normalizeOps(ops);
  for (const op of normOps) {
    if (op.action === 'delete') continue;
    const bytes = blockMap.get(op.cid.toString());
    if (!bytes) throw new Error(`missing record block ${op.cid} for ${op.path}`);
    if (!(await op.cid.verify(bytes))) throw new Error(`record block ${op.cid} does not match its CID`);
  }

  // Forward: every op must hold in the tree rooted at commit.data. Backward:
  // undoing the ops must land exactly on prevDataCid.
  const src = new BlockSource(blockMap, { verifyHashes: true });
  const inverted = await invertOps(src, commit.data, normOps);
  const expectedPrev = prevDataCid ? Cid.from(prevDataCid) : await Cid.fromDagCbor(EMPTY_NODE_BYTES);
  if (!inverted.equals(expectedPrev)) {
    throw new Error(`inverted MST root ${inverted} does not match prevData ${expectedPrev}`);
  }
  return { ok: true, commitCid, commit };
}
