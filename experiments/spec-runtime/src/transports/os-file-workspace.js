import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_WORKSPACE_DIR = path.join(ROOT, ".cache", "sandbox-workspace");

export const ALLOWED_FINDER_TAGS = Object.freeze([
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Blue",
  "Purple",
  "Gray",
  "Work",
  "Draft",
  "Review",
]);

const ALLOWED_FINDER_TAG_SET = new Set(ALLOWED_FINDER_TAGS);
const META_FILENAME = ".workspace-meta.json";
const TRASH_DIRNAME = ".trash";
const MAX_SAMPLE_FILE_BYTES = 256 * 1024;

const MIME_BY_EXT = {
  ".txt": { mimeType: "text/plain", kind: "Plain Text Document" },
  ".md": { mimeType: "text/markdown", kind: "Markdown Document" },
  ".json": { mimeType: "application/json", kind: "JSON Document" },
  ".js": { mimeType: "text/javascript", kind: "JavaScript Source" },
  ".mjs": { mimeType: "text/javascript", kind: "JavaScript Module" },
  ".ts": { mimeType: "text/typescript", kind: "TypeScript Source" },
  ".html": { mimeType: "text/html", kind: "HTML Document" },
  ".css": { mimeType: "text/css", kind: "CSS Stylesheet" },
  ".csv": { mimeType: "text/csv", kind: "CSV Table" },
  ".xml": { mimeType: "application/xml", kind: "XML Document" },
  ".yaml": { mimeType: "application/yaml", kind: "YAML Document" },
  ".yml": { mimeType: "application/yaml", kind: "YAML Document" },
  ".idl": { mimeType: "text/plain", kind: "WebIDL Definition" },
};

function makeError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

function isWithinRoot(realRoot, targetPath) {
  return targetPath === realRoot || targetPath.startsWith(realRoot + path.sep);
}

export function validateFinderTags(tags) {
  if (!Array.isArray(tags)) {
    throw makeError("InvalidFinderTag", "tags must be an array of strings");
  }
  const seen = new Set();
  const normalized = [];
  for (const raw of tags) {
    if (typeof raw !== "string" || !ALLOWED_FINDER_TAG_SET.has(raw)) {
      throw makeError(
        "InvalidFinderTag",
        `Tag '${String(raw)}' is not permitted. Allowed tags: ${ALLOWED_FINDER_TAGS.join(", ")}`,
      );
    }
    if (!seen.has(raw)) {
      seen.add(raw);
      normalized.push(raw);
    }
  }
  return normalized;
}

export async function resolveJailedPath(workspaceDir, rawPath, { allowRoot = false } = {}) {
  await fs.promises.mkdir(workspaceDir, { recursive: true });
  const realRoot = await fs.promises.realpath(workspaceDir);

  if (typeof rawPath !== "string") {
    throw makeError("PathEscapeError", "Path must be a string");
  }
  if (rawPath.includes("\0")) {
    throw makeError("PathEscapeError", "Path contains null byte");
  }

  const trimmed = rawPath.trim();
  if (!trimmed) {
    if (allowRoot) {
      return { realRoot, fullPath: realRoot, relativePath: "" };
    }
    throw makeError("PathEscapeError", "Path must not be empty");
  }

  if (path.isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    throw makeError("PathEscapeError", `Absolute path is forbidden outside workspace jail: '${rawPath}'`);
  }

  const rawSegments = trimmed.replace(/\\/g, "/").split("/");
  for (const seg of rawSegments) {
    if (seg === "..") {
      throw makeError("PathEscapeError", `Parent traversal '..' is forbidden: '${rawPath}'`);
    }
  }

  const candidate = path.resolve(realRoot, trimmed);
  if (!isWithinRoot(realRoot, candidate)) {
    throw makeError("PathEscapeError", `Resolved path escapes workspace jail: '${rawPath}'`);
  }

  const relNative = path.relative(realRoot, candidate);
  if (!relNative) {
    if (allowRoot) {
      return { realRoot, fullPath: realRoot, relativePath: "" };
    }
    throw makeError("PathEscapeError", "Target path must reference a file inside the workspace");
  }

  const parts = relNative.split(path.sep).filter(Boolean);
  if (parts[0] === TRASH_DIRNAME || parts[0] === META_FILENAME) {
    throw makeError("PathEscapeError", `Reserved workspace internal path cannot be accessed directly: '${rawPath}'`);
  }

  let current = realRoot;
  for (const seg of parts) {
    current = path.join(current, seg);
    let stat;
    try {
      stat = await fs.promises.lstat(current);
    } catch (err) {
      if (err && err.code === "ENOENT") {
        break;
      }
      throw err;
    }

    if (stat.isSymbolicLink()) {
      try {
        const realTarget = await fs.promises.realpath(current);
        if (!isWithinRoot(realRoot, realTarget)) {
          throw makeError("PathEscapeError", `Symlink target escapes workspace jail: '${rawPath}'`);
        }
      } catch (err) {
        if (err && err.code === "PathEscapeError") {
          throw err;
        }
        // Dangling symlink or loop: inspect link target directly and reject escapes.
        let linkTarget;
        try {
          linkTarget = await fs.promises.readlink(current);
        } catch {
          throw makeError("PathEscapeError", `Unresolvable symlink inside workspace: '${rawPath}'`);
        }
        const resolvedLink = path.resolve(path.dirname(current), linkTarget);
        if (!isWithinRoot(realRoot, resolvedLink)) {
          throw makeError("PathEscapeError", `Dangling symlink target escapes workspace jail: '${rawPath}'`);
        }
        throw makeError("PathEscapeError", `Unresolvable symlink target rejected: '${rawPath}'`);
      }
    } else {
      const realCurrent = await fs.promises.realpath(current);
      if (!isWithinRoot(realRoot, realCurrent)) {
        throw makeError("PathEscapeError", `Canonical realpath escapes workspace jail: '${rawPath}'`);
      }
    }
  }

  // Verify deepest existing ancestor realpath as final guard.
  let probe = candidate;
  while (true) {
    try {
      const realProbe = await fs.promises.realpath(probe);
      if (!isWithinRoot(realRoot, realProbe)) {
        throw makeError("PathEscapeError", `Ancestor realpath escapes workspace jail: '${rawPath}'`);
      }
      break;
    } catch (err) {
      if (err && err.code === "PathEscapeError") {
        throw err;
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        break;
      }
      probe = parent;
    }
  }

  return {
    realRoot,
    fullPath: candidate,
    relativePath: parts.join("/"),
  };
}

export function createOsFileWorkspaceTransport({
  workspaceDir = DEFAULT_WORKSPACE_DIR,
  platform = process.platform,
} = {}) {
  const changeListeners = new Set();
  let trashSeq = 0;

  async function ensureWorkspaceRoot() {
    await fs.promises.mkdir(workspaceDir, { recursive: true });
    return fs.promises.realpath(workspaceDir);
  }

  function metaPathFor(realRoot) {
    return path.join(realRoot, META_FILENAME);
  }

  function trashDirFor(realRoot) {
    return path.join(realRoot, TRASH_DIRNAME);
  }

  async function readMetadata(realRoot) {
    try {
      const raw = await fs.promises.readFile(metaPathFor(realRoot), "utf8");
      const parsed = JSON.parse(raw);
      return {
        tags: parsed && typeof parsed.tags === "object" && !Array.isArray(parsed.tags) ? { ...parsed.tags } : {},
        trash: Array.isArray(parsed?.trash) ? [...parsed.trash] : [],
      };
    } catch {
      return { tags: {}, trash: [] };
    }
  }

  async function writeMetadata(realRoot, meta) {
    const serialized = JSON.stringify(meta, null, 2);
    await fs.promises.writeFile(metaPathFor(realRoot), serialized, "utf8");
  }

  function emitChange(event) {
    if (changeListeners.size === 0) return;
    const payload = {
      ...event,
      timestamp: Date.now(),
    };
    for (const listener of [...changeListeners]) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber errors from workspace mutations.
      }
    }
  }

  async function collectFiles(realRoot, currentDir, relPrefix, metaTags, out) {
    const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (!relPrefix && (entry.name === META_FILENAME || entry.name === TRASH_DIRNAME)) {
        continue;
      }
      const entryPath = path.join(currentDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      // Skip symlinks pointing outside the jail during directory scans.
      if (entry.isSymbolicLink()) {
        try {
          const realTarget = await fs.promises.realpath(entryPath);
          if (!isWithinRoot(realRoot, realTarget)) {
            continue;
          }
        } catch {
          continue;
        }
      }

      if (entry.isDirectory()) {
        await collectFiles(realRoot, entryPath, relPath, metaTags, out);
      } else if (entry.isFile()) {
        const stat = await fs.promises.stat(entryPath);
        out.push({
          path: relPath,
          name: entry.name,
          extension: path.extname(entry.name).toLowerCase(),
          sizeBytes: stat.size,
          updatedAt: stat.mtimeMs,
          tags: Array.isArray(metaTags[relPath]) ? [...metaTags[relPath]] : [],
        });
      }
    }
  }

  async function listWorkspace() {
    const realRoot = await ensureWorkspaceRoot();
    const meta = await readMetadata(realRoot);
    const files = [];
    await collectFiles(realRoot, realRoot, "", meta.tags, files);

    const trash = meta.trash.map((entry) => ({
      trashId: entry.trashId,
      originalPath: entry.originalPath,
      trashedAt: entry.trashedAt,
      sizeBytes: entry.sizeBytes,
      tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
    }));

    return {
      workspaceDir: realRoot,
      files,
      trash,
      count: files.length,
      trashCount: trash.length,
      allowedFinderTags: [...ALLOWED_FINDER_TAGS],
      platform: String(platform),
    };
  }

  async function writeSampleFile(args = {}) {
    const rawPath = typeof args?.path === "string" ? args.path : args?.name;
    const { realRoot, fullPath, relativePath } = await resolveJailedPath(workspaceDir, rawPath);

    const content = typeof args?.content === "string" ? args.content : String(args?.content ?? "");
    const sizeBytes = Buffer.byteLength(content, "utf8");
    if (sizeBytes > MAX_SAMPLE_FILE_BYTES) {
      throw makeError(
        "FileTooLarge",
        `Content is ${sizeBytes} bytes, exceeding workspace sample limit of ${MAX_SAMPLE_FILE_BYTES} bytes`,
      );
    }

    const hasExplicitTags = args?.tags !== undefined;
    const validatedTags = hasExplicitTags ? validateFinderTags(args.tags) : null;

    let existed = false;
    try {
      const st = await fs.promises.lstat(fullPath);
      if (st.isDirectory()) {
        throw makeError("InvalidPath", `Target path is a directory: '${relativePath}'`);
      }
      existed = true;
    } catch (err) {
      if (!err || err.code !== "ENOENT") {
        throw err;
      }
    }

    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
    // Re-verify jail after mkdir to guard against TOCTOU symlink swaps.
    await resolveJailedPath(workspaceDir, relativePath);
    await fs.promises.writeFile(fullPath, content, "utf8");

    const stat = await fs.promises.stat(fullPath);
    const meta = await readMetadata(realRoot);
    const tags = validatedTags !== null ? validatedTags : Array.isArray(meta.tags[relativePath]) ? [...meta.tags[relativePath]] : [];
    meta.tags[relativePath] = tags;
    await writeMetadata(realRoot, meta);

    emitChange({
      type: "writeSampleFile",
      path: relativePath,
      sizeBytes: stat.size,
      tags,
      created: !existed,
    });

    return {
      path: relativePath,
      sizeBytes: stat.size,
      tags,
      updatedAt: stat.mtimeMs,
      created: !existed,
    };
  }

  async function setFinderTags(args = {}) {
    const { realRoot, fullPath, relativePath } = await resolveJailedPath(workspaceDir, args?.path);
    const tags = validateFinderTags(args?.tags);

    let stat;
    try {
      stat = await fs.promises.stat(fullPath);
    } catch (err) {
      if (err && err.code === "ENOENT") {
        throw makeError("FileNotFound", `File does not exist in workspace: '${relativePath}'`);
      }
      throw err;
    }
    if (!stat.isFile()) {
      throw makeError("InvalidPath", `Finder tags require a regular file: '${relativePath}'`);
    }

    const meta = await readMetadata(realRoot);
    meta.tags[relativePath] = tags;
    await writeMetadata(realRoot, meta);

    emitChange({
      type: "setFinderTags",
      path: relativePath,
      tags,
    });

    return {
      path: relativePath,
      tags,
      allowedTags: [...ALLOWED_FINDER_TAGS],
      updatedAt: Date.now(),
    };
  }

  async function describeQuickLook(args = {}) {
    const { realRoot, fullPath, relativePath } = await resolveJailedPath(workspaceDir, args?.path);

    let stat;
    try {
      stat = await fs.promises.stat(fullPath);
    } catch (err) {
      if (err && err.code === "ENOENT") {
        throw makeError("FileNotFound", `File does not exist in workspace: '${relativePath}'`);
      }
      throw err;
    }
    if (!stat.isFile()) {
      throw makeError("InvalidPath", `Quick Look requires a regular file: '${relativePath}'`);
    }

    const content = await fs.promises.readFile(fullPath, "utf8");
    const ext = path.extname(relativePath).toLowerCase();
    const typeInfo = MIME_BY_EXT[ext] || { mimeType: "application/octet-stream", kind: "Workspace File" };
    const allLines = content.length > 0 ? content.split(/\r?\n/) : [];
    const previewLines = allLines.slice(0, 8).map((line) => (line.length > 160 ? `${line.slice(0, 157)}...` : line));
    const previewText = content.length > 512 ? `${content.slice(0, 509)}...` : content;
    const words = content.trim() ? content.trim().split(/\s+/).length : 0;

    const meta = await readMetadata(realRoot);
    const tags = Array.isArray(meta.tags[relativePath]) ? [...meta.tags[relativePath]] : [];

    return {
      path: relativePath,
      name: path.basename(relativePath),
      extension: ext,
      mimeType: typeInfo.mimeType,
      kind: typeInfo.kind,
      sizeBytes: stat.size,
      lineCount: allLines.length,
      wordCount: words,
      modifiedAt: stat.mtimeMs,
      tags,
      previewLines,
      previewText,
      quickLookSupported: true,
      platform: String(platform),
    };
  }

  async function moveToTrash(args = {}) {
    const { realRoot, fullPath, relativePath } = await resolveJailedPath(workspaceDir, args?.path);

    let stat;
    try {
      stat = await fs.promises.stat(fullPath);
    } catch (err) {
      if (err && err.code === "ENOENT") {
        throw makeError("FileNotFound", `File does not exist in workspace: '${relativePath}'`);
      }
      throw err;
    }
    if (!stat.isFile()) {
      throw makeError("InvalidPath", `moveToTrash requires a regular file: '${relativePath}'`);
    }

    const trashDir = trashDirFor(realRoot);
    await fs.promises.mkdir(trashDir, { recursive: true });

    trashSeq += 1;
    const safeName = path.basename(relativePath).replace(/[^a-zA-Z0-9._-]/g, "_");
    const trashId = `${Date.now()}-${trashSeq}-${safeName}`;
    const trashFilePath = path.join(trashDir, trashId);

    await fs.promises.rename(fullPath, trashFilePath);

    const meta = await readMetadata(realRoot);
    const savedTags = Array.isArray(meta.tags[relativePath]) ? [...meta.tags[relativePath]] : [];
    delete meta.tags[relativePath];
    const trashedAt = Date.now();
    meta.trash.push({
      trashId,
      originalPath: relativePath,
      trashedAt,
      sizeBytes: stat.size,
      tags: savedTags,
    });
    await writeMetadata(realRoot, meta);

    emitChange({
      type: "moveToTrash",
      path: relativePath,
      trashId,
      tags: savedTags,
    });

    return {
      trashed: true,
      trashId,
      originalPath: relativePath,
      trashedAt,
      sizeBytes: stat.size,
      tags: savedTags,
    };
  }

  async function restoreFromTrash(args = {}) {
    const realRoot = await ensureWorkspaceRoot();
    const meta = await readMetadata(realRoot);

    const requestedTrashId = typeof args?.trashId === "string" ? args.trashId.trim() : "";
    const requestedPath = typeof args?.path === "string" ? args.path.trim() : "";

    let idx = -1;
    if (requestedTrashId) {
      idx = meta.trash.findIndex((entry) => entry.trashId === requestedTrashId);
    } else if (requestedPath) {
      for (let i = meta.trash.length - 1; i >= 0; i -= 1) {
        if (meta.trash[i].originalPath === requestedPath) {
          idx = i;
          break;
        }
      }
    }

    if (idx < 0) {
      throw makeError(
        "TrashEntryNotFound",
        `No trashed item matching '${requestedTrashId || requestedPath}'`,
      );
    }

    const entry = meta.trash[idx];
    const targetRel = typeof args?.targetPath === "string" && args.targetPath.trim() ? args.targetPath : entry.originalPath;
    const { fullPath: restoreFullPath, relativePath: restoredPath } = await resolveJailedPath(workspaceDir, targetRel);

    const trashFilePath = path.join(trashDirFor(realRoot), entry.trashId);
    try {
      await fs.promises.stat(trashFilePath);
    } catch {
      throw makeError("TrashEntryNotFound", `Trash payload missing on disk for '${entry.trashId}'`);
    }

    await fs.promises.mkdir(path.dirname(restoreFullPath), { recursive: true });
    await resolveJailedPath(workspaceDir, restoredPath);
    await fs.promises.rename(trashFilePath, restoreFullPath);

    meta.trash.splice(idx, 1);
    const restoredTags = Array.isArray(entry.tags) ? [...entry.tags] : [];
    meta.tags[restoredPath] = restoredTags;
    await writeMetadata(realRoot, meta);

    const restoredAt = Date.now();
    emitChange({
      type: "restoreFromTrash",
      path: restoredPath,
      trashId: entry.trashId,
      tags: restoredTags,
    });

    return {
      restored: true,
      trashId: entry.trashId,
      path: restoredPath,
      tags: restoredTags,
      restoredAt,
    };
  }

  return {
    name: "os-file-workspace",
    schemaVersion: 1,
    description:
      "Strictly jailed sandbox file workspace supporting sample file authoring, allowlisted Finder tags, Quick Look metadata inspection, and reversible workspace trash.",
    schemaText: [
      'call("os-file-workspace", "listWorkspace", {}) -> Promise<{ workspaceDir, files, trash, count, trashCount, allowedFinderTags, platform }>',
      'call("os-file-workspace", "writeSampleFile", { path: string, content?: string, tags?: string[] }) -> Promise<{ path, sizeBytes, tags, updatedAt, created }>',
      'call("os-file-workspace", "setFinderTags", { path: string, tags: string[] }) -> Promise<{ path, tags, allowedTags, updatedAt }>',
      'call("os-file-workspace", "describeQuickLook", { path: string }) -> Promise<{ path, name, extension, mimeType, kind, sizeBytes, lineCount, wordCount, modifiedAt, tags, previewLines, previewText, quickLookSupported, platform }>',
      'call("os-file-workspace", "moveToTrash", { path: string }) -> Promise<{ trashed: true, trashId, originalPath, trashedAt, sizeBytes, tags }>',
      'call("os-file-workspace", "restoreFromTrash", { trashId?: string, path?: string, targetPath?: string }) -> Promise<{ restored: true, trashId, path, tags, restoredAt }>',
      'subscribe("os-file-workspace", "change", handler) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      switch (method) {
        case "listWorkspace":
          return listWorkspace();
        case "writeSampleFile":
          return writeSampleFile(args);
        case "setFinderTags":
          return setFinderTags(args);
        case "describeQuickLook":
          return describeQuickLook(args);
        case "moveToTrash":
          return moveToTrash(args);
        case "restoreFromTrash":
          return restoreFromTrash(args);
        default:
          throw makeError("UnsupportedMethod", `Unsupported os-file-workspace method: ${method}`);
      }
    },

    subscribe(method, paramsOrHandler, emitArg, signalArg) {
      if (method !== "change") {
        throw makeError("UnsupportedSubscription", `Unsupported os-file-workspace subscription: ${method}`);
      }
      let handler = emitArg;
      let signal = signalArg;
      if (typeof paramsOrHandler === "function") {
        handler = paramsOrHandler;
        signal = emitArg;
      }
      if (typeof handler !== "function") {
        throw makeError("InvalidSubscription", "subscribe('change', handler) requires a callback function");
      }
      if (signal?.aborted) {
        return () => {};
      }

      changeListeners.add(handler);
      const stop = () => {
        changeListeners.delete(handler);
        signal?.removeEventListener("abort", stop);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const osFileWorkspaceTransport = createOsFileWorkspaceTransport();
export default osFileWorkspaceTransport;
