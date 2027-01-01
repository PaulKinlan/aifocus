// Zero-dependency Git object + packfile v2 committer for Cloudflare Artifacts.
//
// Reads only the touched files and ancestor trees via `env.ARTIFACTS.get(repo)`
// (never cloning the full 66 MiB repository into Worker memory), builds new
// blob/tree/commit objects in pure JS using Web Crypto SHA-1 + CompressionStream,
// and pushes a single fast-forward commit over Smart HTTP `git-receive-pack`
// with a short-lived write token revoked in `finally`.

import { firstLineTitle } from "./security.js";
import { applyChanges, isSafeGithubPrPath } from "./source.js";

const DEFAULT_REPO = "aifocus";
const DEFAULT_BRANCH = "main";
const DEFAULT_AUTHOR = { name: "Paul Kinlan", email: "paul@aifoc.us" };
const DEFAULT_COMMITTER = { name: "aifoc.us Fabric", email: "paul@aifoc.us" };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function concatBytes(arrays) {
  let total = 0;
  for (const a of arrays) total += a.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes) {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function sha1Bytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return new Uint8Array(digest);
}

async function hashGitObject(typeStr, bodyBytes) {
  const header = encoder.encode(`${typeStr} ${bodyBytes.byteLength}\0`);
  const full = concatBytes([header, bodyBytes]);
  return bytesToHex(await sha1Bytes(full));
}

function normalizeMode(entry) {
  const raw = String(entry?.mode || (entry?.type === "tree" ? "40000" : "100644"));
  if (entry?.type === "tree" || raw === "040000" || raw === "40000") return "40000";
  return raw;
}

function compareBytes(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

export async function gitBlobObject(input) {
  const bytes = input instanceof Uint8Array ? input : encoder.encode(String(input));
  const sha = await hashGitObject("blob", bytes);
  return { type: 3, sha, bytes };
}

export async function gitTreeObject(entries) {
  const normalized = entries.map((entry) => {
    const mode = normalizeMode(entry);
    const sortKey = encoder.encode(mode === "40000" ? `${entry.name}/` : entry.name);
    const hash = entry.hash || entry.sha;
    return { mode, name: entry.name, hash, sortKey };
  });
  normalized.sort((a, b) => compareBytes(a.sortKey, b.sortKey));

  const chunks = [];
  for (const entry of normalized) {
    chunks.push(encoder.encode(`${entry.mode} ${entry.name}\0`));
    chunks.push(hexToBytes(entry.hash));
  }
  const bytes = concatBytes(chunks);
  const sha = await hashGitObject("tree", bytes);
  return { type: 2, sha, bytes };
}

export async function gitCommitObject({
  treeSha,
  parentSha,
  author = DEFAULT_AUTHOR,
  committer = DEFAULT_COMMITTER,
  message,
  timestampSec = Math.floor(Date.now() / 1000),
}) {
  const msg = String(message ?? "").endsWith("\n") ? String(message) : `${message ?? ""}\n`;
  const lines = [
    `tree ${treeSha}`,
    ...(parentSha ? [`parent ${parentSha}`] : []),
    `author ${author.name} <${author.email}> ${timestampSec} +0000`,
    `committer ${committer.name} <${committer.email}> ${timestampSec} +0000`,
    "",
    msg,
  ];
  const bytes = encoder.encode(lines.join("\n"));
  const sha = await hashGitObject("commit", bytes);
  return { type: 1, sha, bytes };
}

function encodePackObjectHeader(type, size) {
  const bytes = [];
  let n = size;
  let byte = (type << 4) | (n & 0x0f);
  n = Math.floor(n / 16);
  while (n > 0) {
    bytes.push(byte | 0x80);
    byte = n & 0x7f;
    n = Math.floor(n / 128);
  }
  bytes.push(byte);
  return new Uint8Array(bytes);
}

async function zlibDeflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function uint32BE(n) {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, n, false);
  return buf;
}

export async function buildPackfile(objects) {
  const unique = [];
  const seen = new Set();
  for (const obj of objects) {
    if (seen.has(obj.sha)) continue;
    seen.add(obj.sha);
    unique.push(obj);
  }

  const parts = [
    encoder.encode("PACK"),
    uint32BE(2),
    uint32BE(unique.length),
  ];
  for (const obj of unique) {
    parts.push(encodePackObjectHeader(obj.type, obj.bytes.byteLength));
    parts.push(await zlibDeflate(obj.bytes));
  }
  const body = concatBytes(parts);
  const checksum = await sha1Bytes(body);
  return concatBytes([body, checksum]);
}

export function pktLine(str) {
  const payload = str instanceof Uint8Array ? str : encoder.encode(String(str));
  const lenHex = (payload.byteLength + 4).toString(16).padStart(4, "0");
  return concatBytes([encoder.encode(lenHex), payload]);
}

function buildTreeNode(entries = []) {
  const map = new Map();
  for (const entry of entries) {
    const mode = normalizeMode(entry);
    map.set(entry.name, {
      name: entry.name,
      mode,
      type: mode === "40000" ? "tree" : entry.type || "blob",
      hash: entry.hash,
    });
  }
  return map;
}

async function readTreeEntries(repo, hash) {
  const res = await repo.readTree(hash);
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.entries)) return res.entries;
  return [];
}

async function commitTouchedFiles(repo, headSha, touched) {
  const newObjects = [];
  const rootEntries = await readTreeEntries(repo, headSha);
  const root = { map: buildTreeNode(rootEntries), children: new Map() };

  async function ensureDir(segments) {
    let node = root;
    for (const seg of segments) {
      let child = node.children.get(seg);
      if (!child) {
        const existing = node.map.get(seg);
        if (existing && existing.type === "tree") {
          const entries = await readTreeEntries(repo, existing.hash);
          child = { map: buildTreeNode(entries), children: new Map() };
        } else {
          child = { map: new Map(), children: new Map() };
        }
        node.children.set(seg, child);
      }
      node = child;
    }
    return node;
  }

  for (const item of touched) {
    const segments = item.path.split("/");
    const fileName = segments.pop();
    const dirNode = await ensureDir(segments);
    if (item.after === null) {
      dirNode.map.delete(fileName);
      dirNode.children.delete(fileName);
    } else {
      const blob = await gitBlobObject(item.after);
      newObjects.push(blob);
      dirNode.map.set(fileName, {
        name: fileName,
        mode: "100644",
        type: "blob",
        hash: blob.sha,
      });
      dirNode.children.delete(fileName);
    }
  }

  async function writeNode(node) {
    for (const [name, child] of node.children.entries()) {
      const childSha = await writeNode(child);
      if (childSha === null) {
        node.map.delete(name);
      } else {
        node.map.set(name, {
          name,
          mode: "40000",
          type: "tree",
          hash: childSha,
        });
      }
    }
    if (node !== root && node.map.size === 0) return null;
    const tree = await gitTreeObject([...node.map.values()]);
    newObjects.push(tree);
    return tree.sha;
  }

  const rootTreeSha = await writeNode(root);
  return { rootTreeSha, newObjects };
}

function parseReceivePackStatus(text, refName) {
  const clean = String(text ?? "");
  const unpackOk = clean.includes("unpack ok");
  const refOk = clean.includes(`ok ${refName}`);
  if (unpackOk && refOk) return { ok: true };
  const ngMatch = /ng [^\r\n]+/i.exec(clean);
  const unpackErr = /unpack [^\r\n]+/i.exec(clean);
  const detail = ngMatch?.[0] || (!unpackOk ? unpackErr?.[0] : "") || "push rejected";
  const isConflict = /non-fast-forward|fetch first|already exists|out of date/i.test(detail);
  return {
    ok: false,
    status: isConflict ? 409 : 502,
    error: `Artifacts push failed: ${detail.trim()}`,
  };
}

export async function commitPrToArtifacts(
  env,
  pr,
  _manifest,
  { repoName = DEFAULT_REPO, branch = DEFAULT_BRANCH, commitMessage = "", fetchImpl = fetch } = {},
) {
  if (!env?.ARTIFACTS || typeof env.ARTIFACTS.get !== "function") {
    return {
      ok: false,
      status: 501,
      error: "ARTIFACTS binding is not configured on this Worker.",
    };
  }

  let changes;
  try {
    changes = JSON.parse(pr.changes_json || "[]");
  } catch {
    return { ok: false, status: 400, error: "Invalid changes_json on pull request" };
  }
  if (!Array.isArray(changes) || changes.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "This pull request contains no file changes to commit",
    };
  }

  for (const edit of changes) {
    if (!isSafeGithubPrPath(edit?.path)) {
      return {
        ok: false,
        status: 403,
        error: `Path cannot be committed via automated Fabric merge; download the .patch file instead: ${String(edit?.path)}`,
      };
    }
  }

  // env.ARTIFACTS.get() hands back an RPC stub. Every use below is awaited to
  // completion before returning (no streaming bodies), so dispose the stub on
  // the way out: dropping it without dispose() makes the runtime log
  // "An RPC stub was not disposed properly" (gh#189). dispose is optional so
  // plain test mocks keep working.
  const repo = await env.ARTIFACTS.get(repoName);
  try {
    return await pushPrChangesThroughArtifacts(repo, {
      pr,
      repoName,
      branch,
      changes,
      commitMessage,
      fetchImpl,
    });
  } finally {
    try { repo?.dispose?.(); } catch { /* disposal is best-effort */ }
  }
}

async function pushPrChangesThroughArtifacts(
  repo,
  { pr, repoName, branch, changes, commitMessage, fetchImpl },
) {
  const log = await repo.log({ ref: branch, limit: 1 });
  const headSha = log?.[0]?.hash;
  if (!headSha || !/^[0-9a-f]{40}$/.test(headSha)) {
    return {
      ok: false,
      status: 503,
      error: `Could not resolve HEAD commit for ${repoName}/${branch}`,
    };
  }

  // Load the live tip-of-main content for every path referenced by `changes`
  // so edits apply cleanly against the real repository instead of clobbering
  // newer commits made since the last static build.
  const referencedPaths = [...new Set(changes.map((c) => c.path))];
  const headFiles = new Map();
  const liveManifestFiles = {};
  for (const repoPath of referencedPaths) {
    const blob = await repo.readFile({ ref: headSha, path: repoPath });
    if (blob) {
      headFiles.set(repoPath, await blob.text());
      liveManifestFiles[repoPath] = headSha;
    } else {
      headFiles.set(repoPath, null);
    }
  }

  let applied;
  try {
    applied = await applyChanges(
      changes,
      async (p) => headFiles.get(p) ?? null,
      { files: liveManifestFiles },
    );
  } catch (err) {
    return {
      ok: false,
      status: err.status || 422,
      error: err.message || "Changes could not be applied cleanly to current main",
    };
  }
  if (applied.touched.length === 0) {
    return { ok: false, status: 400, error: "Changes produce no diff against main" };
  }

  const { rootTreeSha, newObjects } = await commitTouchedFiles(repo, headSha, applied.touched);
  const customMessage = typeof commitMessage === "string" ? commitMessage.trim().slice(0, 2000) : "";
  const title = `fabric: ${firstLineTitle(pr.note, 72)} (#${pr.id})`;
  const message = customMessage || (pr.note ? `${title}\n\n${pr.note}` : title);
  const commit = await gitCommitObject({
    treeSha: rootTreeSha,
    parentSha: headSha,
    message,
  });
  newObjects.push(commit);

  const packfile = await buildPackfile(newObjects);
  const refName = `refs/heads/${branch}`;
  const reqBody = concatBytes([
    pktLine(`${headSha} ${commit.sha} ${refName}\0report-status\n`),
    encoder.encode("0000"),
    packfile,
  ]);

  const { remote } = await repo.info();
  const token = await repo.createToken("write", 60);
  const secret = String(token.plaintext || "").split("?expires=")[0];
  try {
    const res = await fetchImpl(`${String(remote).replace(/\/+$/, "")}/git-receive-pack`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`x:${secret}`)}`,
        "Content-Type": "application/x-git-receive-pack-request",
        Accept: "application/x-git-receive-pack-result",
        "User-Agent": "aifocus-fabric/1.0",
      },
      body: reqBody,
    });
    const statusText = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: res.status === 409 ? 409 : 502,
        error: `Artifacts git-receive-pack HTTP ${res.status}`,
      };
    }
    const parsed = parseReceivePackStatus(statusText, refName);
    if (!parsed.ok) return parsed;
    return {
      ok: true,
      commit: commit.sha,
      shortCommit: commit.sha.slice(0, 7),
      branch,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err?.message || "Artifacts push failed",
    };
  } finally {
    if (token?.id && typeof repo.revokeToken === "function") {
      await repo.revokeToken(token.id).catch(() => {});
    }
  }
}
