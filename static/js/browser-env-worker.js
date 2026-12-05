const SHA256_RE = /^[0-9a-f]{64}$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const encoder = new TextEncoder();

const PLACEMENT_BOUNDS = {
  maxDeadlineMs: 300000,
  maxOutputBytes: 65536,
  maxActiveTasks: 4,
};

const TRANSPORT_SCHEMA = "voicebox-transport/1";
const MAX_TRANSPORT_FILES = 100;
const MAX_TRANSPORT_BYTES = 4 * 1024 * 1024;

let boundState = null;

const workspaceFiles = new Map([
  [
    "src/demo.js",
    "// Browser sandbox demo fixture\nexport function greet(name) {\n  return `hello ${name}`;\n}\n",
  ],
  [
    "agents.md",
    "# Demo Trial Fixture\n- Scope: opfs workspace inside browser placement.\n- Rules: no dotfiles exported.\n",
  ],
]);

async function sha256Hex(text) {
  const bytes = encoder.encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function validateTransportPath(relPath) {
  if (typeof relPath !== "string" || relPath.trim().length === 0) {
    return { ok: false, refused: "invalid-transport-path", why: "transport path must be a non-empty string" };
  }
  if (relPath.includes("\0")) {
    return { ok: false, refused: "invalid-transport-path", why: "transport path must not contain null bytes" };
  }
  if (relPath.includes("\\")) {
    return { ok: false, refused: "invalid-transport-path", why: "transport paths must use forward slashes" };
  }
  if (relPath.startsWith("/") || WINDOWS_DRIVE_RE.test(relPath)) {
    return { ok: false, refused: "outside-root", why: `transport path '${relPath}' is absolute` };
  }
  const segments = relPath.split("/");
  for (const seg of segments) {
    if (seg === "..") {
      return { ok: false, refused: "outside-root", why: `transport path '${relPath}' escapes root via '..'` };
    }
    if (seg === "" || seg === ".") {
      return { ok: false, refused: "invalid-transport-path", why: `transport path '${relPath}' has empty or '.' segment` };
    }
    if (seg === ".git") {
      return { ok: false, refused: "dotfile-refused", why: `transport path '${relPath}' targets protected .git internal paths` };
    }
    if (seg.startsWith(".")) {
      return { ok: false, refused: "dotfile-refused", why: `dotfile segment '${seg}' is refused on export and import` };
    }
  }
  return { ok: true, normalized: segments.join("/") };
}

async function runBoundaryProbe() {
  const noWindow = typeof window === "undefined";
  const noDocument = typeof document === "undefined";
  let opfsStatus = "unavailable";

  try {
    if (navigator.storage && typeof navigator.storage.getDirectory === "function") {
      await navigator.storage.getDirectory();
      opfsStatus = "fenced (OPFS origin-private)";
    }
  } catch {
    opfsStatus = "blocked (storage access error)";
  }

  const level = noWindow && noDocument ? "L1.5" : "not-earned";
  return {
    schema: "sandbox-probe/1",
    level,
    filesystem: opfsStatus,
    processes: noWindow && noDocument ? "fenced (DedicatedWorker isolate)" : "not-fenced",
    network: "passes (origin-same only under worker CSP)",
    syscalls: "Browser Worker isolate (no DOM, no raw sockets)",
    measuredAt: new Date().toISOString(),
  };
}

async function exportBundle(paths) {
  const entries = [];
  let totalBytes = 0;
  const targetPaths = Array.isArray(paths) && paths.length > 0 ? paths : Array.from(workspaceFiles.keys());

  if (targetPaths.length > MAX_TRANSPORT_FILES) {
    return { ok: false, refused: "too-many-files", why: `exceeds ${MAX_TRANSPORT_FILES} file limit` };
  }

  for (const relPath of targetPaths) {
    const pathCheck = validateTransportPath(relPath);
    if (!pathCheck.ok) return pathCheck;
    const content = workspaceFiles.get(pathCheck.normalized);
    if (typeof content !== "string") {
      return { ok: false, refused: "file-not-found", why: `file '${pathCheck.normalized}' missing in workspace` };
    }
    const bytes = encoder.encode(content).byteLength;
    totalBytes += bytes;
    if (totalBytes > MAX_TRANSPORT_BYTES) {
      return { ok: false, refused: "bundle-too-large", why: `exceeds ${MAX_TRANSPORT_BYTES} byte limit` };
    }
    entries.push({
      path: pathCheck.normalized,
      bytes,
      sha256: await sha256Hex(content),
      content,
    });
  }

  return {
    ok: true,
    bundle: {
      schema: TRANSPORT_SCHEMA,
      sourceEnvironment: boundState ? boundState.key : "browser-worker",
      sourceKind: "opfs",
      exportedAt: new Date().toISOString(),
      files: entries,
    },
  };
}

async function importBundle(bundle) {
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    return { ok: false, refused: "invalid-bundle", why: "transport bundle must be a JSON object" };
  }
  if (bundle.schema !== TRANSPORT_SCHEMA) {
    return { ok: false, refused: "unsupported-schema", why: `unsupported schema '${String(bundle.schema)}'` };
  }
  if (!Array.isArray(bundle.files)) {
    return { ok: false, refused: "invalid-files", why: "bundle.files must be an array" };
  }
  if (bundle.files.length > MAX_TRANSPORT_FILES) {
    return { ok: false, refused: "too-many-files", why: `bundle has ${bundle.files.length} files (max ${MAX_TRANSPORT_FILES})` };
  }

  const seen = new Set();
  const staged = [];
  let totalBytes = 0;

  for (const item of bundle.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, refused: "invalid-file-entry", why: "file entry must be an object" };
    }
    const pathCheck = validateTransportPath(item.path);
    if (!pathCheck.ok) return pathCheck;
    if (seen.has(pathCheck.normalized)) {
      return { ok: false, refused: "duplicate-path", why: `duplicate path '${pathCheck.normalized}'` };
    }
    seen.add(pathCheck.normalized);

    if (typeof item.content !== "string") {
      return { ok: false, refused: "invalid-file-content", why: "content must be UTF-8 string" };
    }
    if (typeof item.sha256 !== "string" || !SHA256_RE.test(item.sha256)) {
      return { ok: false, refused: "invalid-sha256", why: "sha256 must be 64 lowercase hex characters" };
    }
    const actualBytes = encoder.encode(item.content).byteLength;
    if (actualBytes !== item.bytes) {
      return { ok: false, refused: "bytes-mismatch", why: `'${pathCheck.normalized}' declared ${item.bytes} B but measured ${actualBytes} B` };
    }
    const actualHash = await sha256Hex(item.content);
    if (actualHash !== item.sha256) {
      return { ok: false, refused: "sha256-mismatch", why: `'${pathCheck.normalized}' SHA-256 digest mismatch` };
    }
    totalBytes += actualBytes;
    if (totalBytes > MAX_TRANSPORT_BYTES) {
      return { ok: false, refused: "bundle-too-large", why: `bundle exceeds ${MAX_TRANSPORT_BYTES} B` };
    }
    staged.push([pathCheck.normalized, item.content]);
  }

  for (const [p, content] of staged) {
    workspaceFiles.set(p, content);
  }
  return { ok: true, importedCount: staged.length, paths: staged.map(([p]) => p) };
}

async function handlePortMessage(port, msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, action } = msg;

  if (action === "revoke") {
    if (boundState) boundState.revoked = true;
    port.postMessage({ id, ok: true, revoked: true });
    return;
  }

  if (!boundState || boundState.revoked) {
    port.postMessage({
      id,
      ok: false,
      refused: "NotAllowedError",
      why: "environment grant has been revoked; caller must re-request user consent",
    });
    return;
  }

  if (action === "probe") {
    const report = await runBoundaryProbe();
    port.postMessage({ id, ok: true, report });
    return;
  }

  if (action === "exec") {
    const deadlineMs = Number(msg.deadlineMs ?? 5000);
    const maxOutputBytes = Number(msg.maxOutputBytes ?? 16384);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > PLACEMENT_BOUNDS.maxDeadlineMs) {
      port.postMessage({
        id,
        ok: false,
        refused: "unbounded-executor",
        why: `requested deadlineMs (${deadlineMs}) exceeds browser placement max (${PLACEMENT_BOUNDS.maxDeadlineMs} ms)`,
      });
      return;
    }
    if (!Number.isFinite(maxOutputBytes) || maxOutputBytes <= 0 || maxOutputBytes > PLACEMENT_BOUNDS.maxOutputBytes) {
      port.postMessage({
        id,
        ok: false,
        refused: "unbounded-executor",
        why: `requested maxOutputBytes (${maxOutputBytes}) exceeds browser placement max (${PLACEMENT_BOUNDS.maxOutputBytes} B)`,
      });
      return;
    }

    const start = performance.now();
    const targetText = workspaceFiles.get("src/demo.js") || "";
    const digest = await sha256Hex(targetText + String(msg.nonce ?? ""));
    const summary = JSON.stringify({
      placement: "browser",
      origin: boundState.origin,
      key: boundState.key,
      filesInWorkspace: workspaceFiles.size,
      digestPrefix: digest.slice(0, 16),
      opfsChecked: true,
    });
    const outputBytes = encoder.encode(summary).byteLength;
    port.postMessage({
      id,
      ok: true,
      elapsedMs: Number((performance.now() - start).toFixed(2)),
      outputBytes,
      result: summary,
    });
    return;
  }

  if (action === "export-bundle") {
    const result = await exportBundle(msg.paths);
    port.postMessage({ id, ...result });
    return;
  }

  if (action === "import-bundle") {
    const result = await importBundle(msg.bundle);
    port.postMessage({ id, ...result });
    return;
  }

  port.postMessage({ id, ok: false, refused: "unknown-action", why: `unsupported action '${String(action)}'` });
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "bind-port") return;
  const port = event.ports && event.ports[0];
  if (!port) return;

  boundState = {
    key: String(data.key || ""),
    origin: String(data.origin || ""),
    revoked: false,
  };

  port.onmessage = (portEvent) => {
    void handlePortMessage(port, portEvent.data);
  };
  port.start();
  port.postMessage({ type: "bound", key: boundState.key, ok: true });
});
