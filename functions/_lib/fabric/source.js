// Source manifest access, path validation, change application, and unified diff
// generation for the Fabric protocol endpoints on aifoc.us.

export const SCOPES = ["/", "/stats", "/browser-changes"];

const ALLOWED_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".ts",
  ".tsx",
  ".html",
  ".css",
  ".md",
  ".json",
  ".toml",
  ".sql",
  ".py",
  ".sh",
  ".tsv",
  ".csv",
  ".txt",
  ".xml",
  ".svg",
  ".yml",
  ".yaml",
]);

const ALLOWED_BASENAMES = new Set(["_headers", "Makefile", "LICENSE"]);
const BLOCKED_WRITE_EXACT = new Set([
  "package.json",
  "package-lock.json",
  "wrangler.toml",
  "static/_headers",
  "tools/fabric-build.mjs",
  "tools/csp-hashes.mjs",
  "functions/_lib/access.js",
  "functions/_lib/headers.js",
  "functions/_lib/auth.js",
  "functions/_lib/atproto-oauth.js",
  "functions/_lib/pds-admin.js",
]);
const BLOCKED_WRITE_PREFIXES = [
  ".github/",
  ".wrangler/",
  "workers/",
  "migrations/",
  "functions/api/admin/",
  "functions/admin/",
  "functions/api/auth/",
  "functions/oauth/",
];
const SAFE_GITHUB_PR_PREFIXES = [
  "content/",
  "layouts/",
  "themes/",
  "assets/",
  "static/",
  "data/",
  "archetypes/",
];
const MAX_TOTAL_CHANGE_BYTES = 256 * 1024;
const MAX_CHANGES = 100;

export function scopePrefix(scope) {
  return scope === "/" ? "" : scope;
}

export function isSafeRepoPath(p) {
  if (typeof p !== "string" || !p || p.length > 300) return false;
  if (p.startsWith("/") || p.endsWith("/")) return false;
  if (p.includes("\\") || p.includes("..") || p.includes("//")) return false;
  if (/[\x00-\x1f\x7f]/.test(p)) return false;
  if (
    p.startsWith(".git/") ||
    p === ".git" ||
    p.startsWith(".env") ||
    p.startsWith(".dev.vars")
  ) {
    return false;
  }
  const segments = p.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return false;
    if (!/^[a-zA-Z0-9._@+-]+$/.test(seg)) return false;
    if (seg === ".env" || seg.startsWith(".env.") || seg === ".dev.vars") {
      return false;
    }
  }
  return true;
}

export function isAllowedRepoFile(p) {
  if (!isSafeRepoPath(p)) return false;
  const base = p.split("/").at(-1);
  if (ALLOWED_BASENAMES.has(base)) return true;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;
  return ALLOWED_EXTENSIONS.has(base.slice(dot).toLowerCase());
}

export function isWritableRepoFile(p) {
  if (!isAllowedRepoFile(p)) return false;
  if (BLOCKED_WRITE_EXACT.has(p)) return false;
  if (BLOCKED_WRITE_PREFIXES.some((prefix) => p.startsWith(prefix))) return false;
  return true;
}

export function isSafeGithubPrPath(p) {
  if (!isWritableRepoFile(p)) return false;
  if (p.startsWith("assets/js/admin-")) return false;
  if (p === "README.md") return true;
  return SAFE_GITHUB_PR_PREFIXES.some((prefix) => p.startsWith(prefix));
}

export function isPathInScope(manifest, scope, filePath) {
  if (scope === "/") return true;
  if (typeof filePath !== "string" || !filePath) return false;
  const prefixes = manifest?.scopes?.[scope]?.matchPrefixes || [];
  return prefixes.some((prefix) => filePath.startsWith(prefix));
}

export async function loadManifest(env, origin, { fetchImpl = fetch } = {}) {
  const url = new URL("/_fabric-manifest.json", origin).toString();
  const fetcher = env?.ASSETS?.fetch ? (u) => env.ASSETS.fetch(new Request(u)) : fetchImpl;
  try {
    const res = await fetcher(url);
    if (!res?.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object" || !data.files) return null;
    return data;
  } catch {
    return null;
  }
}

export function scopeFiles(manifest, scope) {
  const all = manifest?.files || {};
  if (scope === "/") return { ...all };
  const def = manifest?.scopes?.[scope];
  const prefixes = def?.matchPrefixes || [];
  const filtered = {};
  for (const [p, hash] of Object.entries(all)) {
    if (prefixes.some((prefix) => p.startsWith(prefix))) {
      filtered[p] = hash;
    }
  }
  return filtered;
}

export function scopeDatasets(manifest, scope) {
  const all = manifest?.datasets || {};
  if (scope === "/") return { ...all };
  const filtered = {};
  for (const [name, info] of Object.entries(all)) {
    if (info.scope === scope) filtered[name] = info;
  }
  return filtered;
}

export async function loadSourceText(
  env,
  origin,
  manifest,
  repoPath,
  { fetchImpl = fetch } = {},
) {
  if (!manifest?.files || !Object.hasOwn(manifest.files, repoPath)) return null;
  const hash = manifest.files[repoPath];
  if (!/^[0-9a-f]{64}$/i.test(hash)) return null;
  const url = new URL(`/_fabric-src/${hash}.txt`, origin).toString();
  const fetcher = env?.ASSETS?.fetch ? (u) => env.ASSETS.fetch(new Request(u)) : fetchImpl;
  try {
    const res = await fetcher(url);
    if (!res?.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

// Compute minimal line edit operations between arrays `a` and `b`.
// Returns [{ from, to, lines }] relative to `a`.
export function computeEdits(a, b) {
  let start = 0;
  let end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++;
  }
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  if (x.length === 0 && y.length === 0) return [];
  if (x.length > 1500 || y.length > 1500 || x.length * y.length > 250_000) {
    return [{ from: start, to: a.length - end, lines: y }];
  }

  const m = x.length;
  const n = y.length;
  const shared = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      shared[i][j] =
        x[i] === y[j]
          ? shared[i + 1][j + 1] + 1
          : Math.max(shared[i + 1][j], shared[i][j + 1]);
    }
  }

  const found = [];
  let current = null;
  for (let i = 0, j = 0; i < m || j < n; ) {
    if (i < m && j < n && x[i] === y[j]) {
      i++;
      j++;
      current = null;
      continue;
    }
    if (!current) {
      current = { from: start + i, to: start + i, lines: [] };
      found.push(current);
    }
    if (i < m && (j === n || shared[i + 1][j] >= shared[i][j + 1])) {
      i++;
      current.to++;
    } else {
      current.lines.push(y[j++]);
    }
  }
  return found;
}

function splitLinesForDiff(text) {
  if (text === null || text === undefined || text === "") {
    return { lines: [], hasTrailingNewline: true };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  const hasTrailingNewline = normalized.endsWith("\n");
  const raw = hasTrailingNewline ? normalized.slice(0, -1) : normalized;
  return { lines: raw.split("\n"), hasTrailingNewline };
}

// Generate a standard unified diff compatible with `git apply`.
export function unifiedDiff(filePath, before, after, context = 3) {
  if (before === after) return "";
  const isNew = before === null || before === undefined;
  const isDeleted = after === null || after === undefined;
  const oldInfo = splitLinesForDiff(before);
  const newInfo = splitLinesForDiff(after);
  const oldLines = oldInfo.lines;
  const newLines = newInfo.lines;

  const edits = computeEdits(oldLines, newLines);
  if (edits.length === 0 && oldInfo.hasTrailingNewline === newInfo.hasTrailingNewline) {
    return "";
  }

  const headerOld = isNew ? "/dev/null" : `a/${filePath}`;
  const headerNew = isDeleted ? "/dev/null" : `b/${filePath}`;
  const out = [`--- ${headerOld}`, `+++ ${headerNew}`];

  if (edits.length === 0) {
    // Only trailing newline changed on the last line.
    const idx = Math.max(0, oldLines.length - 1);
    if (oldLines.length === 0) return "";
    out.push(`@@ -${idx + 1},1 +${idx + 1},1 @@`);
    out.push(`-${oldLines[idx]}`);
    if (!oldInfo.hasTrailingNewline) out.push("\\ No newline at end of file");
    out.push(`+${newLines[idx]}`);
    if (!newInfo.hasTrailingNewline) out.push("\\ No newline at end of file");
    return `${out.join("\n")}\n`;
  }

  // Group edits whose context windows overlap.
  const groups = [];
  for (const edit of edits) {
    const prev = groups.at(-1);
    if (prev && edit.from - prev.at(-1).to <= context * 2) {
      prev.push(edit);
    } else {
      groups.push([edit]);
    }
  }

  for (const group of groups) {
    const oldStartIdx = Math.max(0, group[0].from - context);
    const oldEndIdx = Math.min(oldLines.length, group.at(-1).to + context);
    let oldCount = 0;
    let newCount = 0;
    let deltaBefore = 0;
    for (const e of edits) {
      if (e.to <= group[0].from && e !== group[0]) {
        deltaBefore += e.lines.length - (e.to - e.from);
      }
    }
    const newStartIdx = oldStartIdx + deltaBefore;
    const body = [];
    let cursor = oldStartIdx;

    for (const edit of group) {
      for (; cursor < edit.from; cursor++) {
        body.push(` ${oldLines[cursor]}`);
        oldCount++;
        newCount++;
      }
      for (let i = edit.from; i < edit.to; i++) {
        body.push(`-${oldLines[i]}`);
        oldCount++;
        if (i === oldLines.length - 1 && !oldInfo.hasTrailingNewline) {
          body.push("\\ No newline at end of file");
        }
      }
      for (let j = 0; j < edit.lines.length; j++) {
        body.push(`+${edit.lines[j]}`);
        newCount++;
        if (
          edit === edits.at(-1) &&
          j === edit.lines.length - 1 &&
          oldEndIdx === oldLines.length &&
          edit.to === oldLines.length &&
          !newInfo.hasTrailingNewline
        ) {
          body.push("\\ No newline at end of file");
        }
      }
      cursor = edit.to;
    }

    for (; cursor < oldEndIdx; cursor++) {
      body.push(` ${oldLines[cursor]}`);
      oldCount++;
      newCount++;
    }

    const oldLineStart = oldCount === 0 ? 0 : oldStartIdx + 1;
    const newLineStart = newCount === 0 ? 0 : newStartIdx + 1;
    out.push(`@@ -${oldLineStart},${oldCount} +${newLineStart},${newCount} @@`);
    out.push(...body);
  }

  return `${out.join("\n")}\n`;
}

// Validate and apply a list of Fabric `changes` entries sequentially.
// Returns { touched: [{ path, before, after }], patchText } or throws { status, message }.
export async function applyChanges(changes, readFile, manifest) {
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES) {
    throw Object.assign(new Error(`\`changes\` must be a list of 1 to ${MAX_CHANGES} edits`), {
      status: 400,
    });
  }

  const beforeMap = new Map();
  const currentMap = new Map();
  let totalBytes = 0;
  const encoder = new TextEncoder();

  for (const edit of changes) {
    if (!edit || typeof edit !== "object") {
      throw Object.assign(new Error("Each change must be an object with `path` and `new`"), {
        status: 400,
      });
    }
    const { path: filePath, old = null, new: body } = edit;
    if (!isWritableRepoFile(filePath)) {
      throw Object.assign(new Error(`Disallowed or invalid file path: ${String(filePath)}`), {
        status: 400,
      });
    }
    if (
      (old !== null && typeof old !== "string") ||
      (body !== null && typeof body !== "string")
    ) {
      throw Object.assign(new Error("Each change needs `path` and `new` as text (or null to delete)"), {
        status: 400,
      });
    }
    if (body !== null) {
      totalBytes += encoder.encode(body).byteLength;
      if (totalBytes > MAX_TOTAL_CHANGE_BYTES) {
        throw Object.assign(new Error("Changes exceed the 256 KB limit"), {
          status: 413,
        });
      }
    }

    if (!currentMap.has(filePath)) {
      const exists = Boolean(manifest?.files && Object.hasOwn(manifest.files, filePath));
      const initial = exists ? await readFile(filePath) : null;
      beforeMap.set(filePath, initial);
      currentMap.set(filePath, initial);
    }

    const current = currentMap.get(filePath);
    if (body === null) {
      if (current === null) {
        throw Object.assign(new Error(`${filePath}: cannot delete a file that does not exist`), {
          status: 404,
        });
      }
      currentMap.set(filePath, null);
      continue;
    }

    if (old === null) {
      currentMap.set(filePath, body);
      continue;
    }

    if (current === null) {
      throw Object.assign(new Error(`${filePath}: file does not exist for partial edit`), {
        status: 404,
      });
    }
    const parts = old ? current.split(old) : [];
    const occurrences = Math.max(0, parts.length - 1);
    if (parts.length !== 2) {
      throw Object.assign(new Error(`${filePath}: \`old\` occurs ${occurrences} times`), {
        status: 422,
      });
    }
    currentMap.set(filePath, parts.join(body));
  }

  const touched = [];
  const patches = [];
  for (const [filePath, before] of beforeMap.entries()) {
    const after = currentMap.get(filePath);
    if (before === after) continue;
    touched.push({ path: filePath, before, after });
    const diff = unifiedDiff(filePath, before, after);
    if (diff) patches.push(diff);
  }

  return { touched, patchText: patches.join("\n") };
}
