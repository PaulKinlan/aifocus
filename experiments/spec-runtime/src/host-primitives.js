import { execFile } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_RUNTIME_TRANSPORTS_DIR = path.join(PKG_ROOT, ".cache", "runtime-transports");

export const SAFE_CLI_ALLOWLIST = Object.freeze({
  darwin: Object.freeze([
    "pmset",
    "ioreg",
    "scutil",
    "sw_vers",
    "system_profiler",
    "sysctl",
    "defaults",
    "mdls",
    "shortcuts",
    "networksetup",
    "diskutil",
  ]),
  win32: Object.freeze([
    "pnputil",
    "systeminfo",
    "netsh",
    "where",
  ]),
  linux: Object.freeze([
    "uname",
    "lscpu",
    "upower",
    "gdbus",
    "pw-dump",
    "wayland-info",
    "timedatectl",
    "xdg-settings",
  ]),
});

export const BLOCKED_CLI_BINS = Object.freeze([
  "sh",
  "bash",
  "zsh",
  "cmd",
  "powershell",
  "pwsh",
  "rm",
  "sudo",
  "curl",
  "wget",
  "chmod",
  "chown",
  "dd",
  "mkfs",
  "kill",
  "ssh",
  "nc",
  "python",
  "python3",
  "perl",
  "ruby",
  "node",
  "osascript",
]);

export const ALLOWED_PROCSYS_PREFIXES = Object.freeze([
  "/sys/class/thermal/",
  "/sys/class/power_supply/",
  "/proc/loadavg",
  "/proc/meminfo",
]);

export const ALLOWED_DNS_RECORD_TYPES = Object.freeze(["A", "AAAA", "TXT", "MX"]);

const ALLOWED_DNS_RECORD_SET = new Set(ALLOWED_DNS_RECORD_TYPES);
const DNS_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const RAW_IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const DNS_CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/;
const MAX_DNS_HOSTNAME_LEN = 253;
const MAX_DNS_TIMEOUT_MS = 3000;
const MAX_DNS_RECORDS = 32;

const BLOCKED_CLI_SET = new Set(BLOCKED_CLI_BINS.map((b) => b.toLowerCase()));
const MAX_CLI_TIMEOUT_MS = 3000;
const MAX_CLI_STDOUT_BYTES = 65_536;
const MAX_PROCSYS_BYTES = 16_384;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_JAIL_FILE_BYTES = 256 * 1024;
const MAX_CLI_ARGS = 32;
const MAX_CLI_ARG_LEN = 512;
const MAX_CHALLENGE_LEN = 4096;
const SAFE_TRANSPORT_SEGMENT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_BIN_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FORBIDDEN_STATE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function makeCodedError(Ctor, code, message, extra = null) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  if (extra && typeof extra === "object") {
    Object.assign(err, extra);
  }
  return err;
}

function capUtf8Bytes(input, maxBytes) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      : Buffer.from(String(input ?? ""), "utf8");
  if (buf.byteLength <= maxBytes) {
    return buf.toString("utf8");
  }
  return buf.subarray(0, maxBytes).toString("utf8");
}

function normalizeBinName(rawBin) {
  if (typeof rawBin !== "string") {
    throw makeCodedError(Error, "CliNotAllowed", "CLI binary name must be a string");
  }
  const trimmed = rawBin.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw makeCodedError(Error, "CliNotAllowed", "CLI binary name is empty or contains null bytes");
  }

  // Check basename first so paths like /bin/bash or C:\Windows\cmd.exe immediately hit blocklist.
  const baseSegment = trimmed.split(/[\\/]/).pop() || "";
  const strippedLower = baseSegment.toLowerCase().replace(/\.(?:exe|cmd|bat|com|sh)$/i, "");
  if (BLOCKED_CLI_SET.has(strippedLower) || BLOCKED_CLI_SET.has(baseSegment.toLowerCase())) {
    throw makeCodedError(Error, "CliNotAllowed", `Binary '${rawBin}' is explicitly blocked`);
  }

  if (trimmed.includes("/") || trimmed.includes("\\") || !SAFE_BIN_TOKEN_RE.test(trimmed)) {
    throw makeCodedError(Error, "CliNotAllowed", `Binary '${rawBin}' must be a plain allowlisted executable name`);
  }

  return trimmed;
}

function validateCliArgs(bin, argv) {
  if (!Array.isArray(argv)) {
    throw makeCodedError(Error, "CliNotAllowed", "CLI argv must be an array of strings");
  }
  if (argv.length > MAX_CLI_ARGS) {
    throw makeCodedError(Error, "CliNotAllowed", `CLI argv exceeds maximum ${MAX_CLI_ARGS} arguments`);
  }

  const cleanArgs = argv.map((arg) => {
    if (typeof arg !== "string") {
      throw makeCodedError(Error, "CliNotAllowed", "Every CLI argument must be a string");
    }
    if (arg.includes("\0") || arg.length > MAX_CLI_ARG_LEN) {
      throw makeCodedError(Error, "CliNotAllowed", "CLI argument contains null byte or exceeds length limit");
    }
    return arg;
  });

  const lowerBin = bin.toLowerCase();
  const first = cleanArgs[0] || "";
  const firstLower = first.toLowerCase();

  switch (lowerBin) {
    case "defaults": {
      if (firstLower !== "read" && firstLower !== "read-type") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `defaults only permits 'read' or 'read-type' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "diskutil": {
      if (firstLower !== "info" && firstLower !== "list") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `diskutil only permits 'info' or 'list' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "networksetup": {
      if (!/^-list[a-z0-9-]+$/i.test(first) && firstLower !== "-getinfo") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `networksetup only permits '-list*' or '-getinfo' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "shortcuts": {
      if (firstLower !== "list") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `shortcuts only permits read-only 'list' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "pmset": {
      if (firstLower !== "-g") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `pmset only permits read-only '-g' queries (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "sysctl": {
      for (const arg of cleanArgs) {
        if (arg === "-w" || arg.includes("=")) {
          throw makeCodedError(Error, "CliNotAllowed", "sysctl write operations are not permitted");
        }
      }
      break;
    }

    case "scutil": {
      const allowedScutil = new Set(["--nwi", "--dns", "--proxy", "--get"]);
      if (!allowedScutil.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `scutil only permits read-only queries (--nwi, --dns, --proxy, --get); got '${first || "<none>"}'`,
        );
      }
      break;
    }

    case "pnputil": {
      const allowedPnp = new Set(["/enum-devices", "/enum-drivers", "/enum-classes", "/enum-interfaces"]);
      if (!allowedPnp.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `pnputil only permits read-only /enum-* queries (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "netsh": {
      const lowerArgs = cleanArgs.map((a) => a.toLowerCase());
      const forbiddenNetsh = new Set(["set", "add", "delete", "reset", "exec", "dump", "advfirewall"]);
      if (!lowerArgs.includes("show") || lowerArgs.some((a) => forbiddenNetsh.has(a))) {
        throw makeCodedError(Error, "CliNotAllowed", "netsh only permits read-only 'show' queries");
      }
      break;
    }

    case "timedatectl": {
      const allowedTimedate = new Set(["", "status", "show", "list-timezones"]);
      if (!allowedTimedate.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `timedatectl only permits read-only status/show/list-timezones (got '${first}')`,
        );
      }
      break;
    }

    case "xdg-settings": {
      if (firstLower !== "get" && firstLower !== "check") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `xdg-settings only permits 'get' or 'check' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "upower": {
      const allowedUpower = new Set(["-e", "--enumerate", "-i", "--show-info", "-d", "--dump", "--version"]);
      if (first && !allowedUpower.has(firstLower)) {
        throw makeCodedError(Error, "CliNotAllowed", `upower flag '${first}' is not allowlisted`);
      }
      break;
    }

    case "gdbus": {
      if (firstLower !== "introspect") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `gdbus only permits read-only 'introspect' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    default:
      break;
  }

  return cleanArgs;
}

function assertValidTransportSegment(rawName) {
  const clean = typeof rawName === "string" ? rawName.trim() : "";
  if (!SAFE_TRANSPORT_SEGMENT_RE.test(clean)) {
    throw makeCodedError(
      Error,
      "PathEscapeError",
      `Invalid transportName '${String(rawName)}': must match /^[a-z0-9][a-z0-9-]{0,63}$/`,
    );
  }
  return clean;
}

function isWithinDir(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function assertNoSymlinkEscape(jailRoot, targetPath) {
  const realRoot = fs.realpathSync(jailRoot);
  const rel = path.relative(jailRoot, targetPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw makeCodedError(Error, "PathEscapeError", "Target path escapes jail root");
  }

  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = jailRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (!fs.existsSync(cursor)) {
      // Check even broken symlinks via lstatSync
      try {
        const st = fs.lstatSync(cursor);
        if (st.isSymbolicLink()) {
          throw makeCodedError(Error, "PathEscapeError", `Symlink '${part}' is not permitted inside jailFs`);
        }
      } catch (err) {
        if (err?.code === "PathEscapeError") throw err;
      }
      break;
    }
    const st = fs.lstatSync(cursor);
    if (st.isSymbolicLink()) {
      const resolved = fs.realpathSync(cursor);
      if (resolved !== realRoot && !isWithinDir(realRoot, resolved)) {
        throw makeCodedError(Error, "PathEscapeError", `Symlink '${part}' escapes jailFs directory`);
      }
      throw makeCodedError(Error, "PathEscapeError", `Symlink '${part}' is not permitted inside jailFs`);
    }
  }
}

export function redactNetworkPii(text) {
  let out = String(text ?? "");
  if (!out) return "";

  // 1. Redact labeled SSID / BSSID / Wi-Fi network names first.
  out = out.replace(
    /\b(B?SSID|AirPort\s+Network|Current\s+Wi-?Fi\s+Network|Wi-?Fi\s+Network|Network\s+Name)\s*([:=])\s*("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,;]+)/gi,
    (_m, label, sep) => `${label}${sep} [REDACTED_SSID]`,
  );

  // 2. Redact 6-octet MAC / BSSID addresses before IPv6 so colon-separated MACs match cleanly.
  out = out.replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, "[REDACTED_MAC]");

  // 3. Redact IPv4 addresses (with optional CIDR prefix).
  out = out.replace(
    /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\/(?:3[0-2]|[12]?\d))?\b/g,
    "[REDACTED_IPV4]",
  );

  // 4. Redact full and compressed IPv6 addresses (including optional zone IDs like %en0 and CIDR).
  // Require either a :: compression marker or at least 4 colon-separated hex groups so HH:MM:SS timestamps stay intact.
  out = out.replace(
    /(?<![A-Za-z0-9:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:|:(?::[0-9a-f]{1,4}){1,7}|(?:[0-9a-f]{1,4}:){1,6}:[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,5}(?::[0-9a-f]{1,4}){1,2}|(?:[0-9a-f]{1,4}:){1,4}(?::[0-9a-f]{1,4}){1,3}|(?:[0-9a-f]{1,4}:){1,3}(?::[0-9a-f]{1,4}){1,4}|(?:[0-9a-f]{1,4}:){1,2}(?::[0-9a-f]{1,4}){1,5}|[0-9a-f]{1,4}:(?::[0-9a-f]{1,4}){1,6}|::)(?:%[A-Za-z0-9._-]+)?(?:\/(?:12[0-8]|1[01]\d|[1-9]?\d))?(?![A-Za-z0-9:])/gi,
    "[REDACTED_IPV6]",
  );

  return out;
}

export function createHostPrimitiveContext({
  transportName = "host-transport",
  platform = process.platform,
  arch = process.arch,
  baseDir = DEFAULT_RUNTIME_TRANSPORTS_DIR,
  execImpl = execFileAsync,
  readFileImpl = fs.promises.readFile,
  dnsImpl = dns,
  nowFn = () => Date.now(),
} = {}) {
  const safeName = assertValidTransportSegment(transportName);
  const osName = String(platform || process.platform);
  const archName = String(arch || process.arch);

  const platformInfo = Object.freeze({
    os: osName,
    arch: archName,
    isDarwin: osName === "darwin",
    isWin32: osName === "win32",
    isLinux: osName === "linux",
  });

  const resolvedBaseDir = path.resolve(String(baseDir || DEFAULT_RUNTIME_TRANSPORTS_DIR));
  const transportRootDir = path.resolve(resolvedBaseDir, safeName);
  if (!isWithinDir(resolvedBaseDir, transportRootDir)) {
    throw makeCodedError(Error, "PathEscapeError", `Transport root escapes baseDir for '${safeName}'`);
  }
  const stateFilePath = path.join(transportRootDir, "state.json");
  const jailRootDir = path.join(transportRootDir, "files");

  // Closure-private per-origin P-256 ECDSA keypairs (private keys are never returned).
  const originKeys = new Map();
  // Closure-private cooldown tracking timestamps.
  const cooldownMap = new Map();

  async function runAllowlistedCli(bin, argv = [], opts = {}) {
    const cleanBin = normalizeBinName(bin);
    const osAllowlist = SAFE_CLI_ALLOWLIST[osName] || [];
    if (!osAllowlist.includes(cleanBin)) {
      throw makeCodedError(
        Error,
        "CliNotAllowed",
        `Binary '${cleanBin}' is not allowlisted for platform '${osName}'`,
      );
    }

    const cleanArgv = validateCliArgs(cleanBin, argv);
    const requestedTimeout = Number(opts?.timeoutMs ?? opts?.timeout ?? MAX_CLI_TIMEOUT_MS);
    const timeout = Number.isFinite(requestedTimeout)
      ? Math.max(50, Math.min(MAX_CLI_TIMEOUT_MS, requestedTimeout))
      : MAX_CLI_TIMEOUT_MS;

    const rawResult = await execImpl(cleanBin, cleanArgv, {
      timeout,
      maxBuffer: MAX_CLI_STDOUT_BYTES,
      shell: false,
      windowsHide: true,
    });

    const rawStdout = typeof rawResult === "string" ? rawResult : rawResult?.stdout ?? "";
    const rawStderr = typeof rawResult === "string" ? "" : rawResult?.stderr ?? "";

    return {
      ok: true,
      bin: cleanBin,
      argv: [...cleanArgv],
      stdout: capUtf8Bytes(rawStdout, MAX_CLI_STDOUT_BYTES),
      stderr: capUtf8Bytes(rawStderr, MAX_CLI_STDOUT_BYTES),
    };
  }

  async function readProcSys(filePath) {
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw makeCodedError(Error, "PathEscapeError", "readProcSys requires a non-empty POSIX path");
    }
    if (filePath.includes("\0") || filePath.includes("\\")) {
      throw makeCodedError(Error, "PathEscapeError", `Disallowed characters in path '${filePath}'`);
    }
    const rawSegments = filePath.split("/");
    if (rawSegments.includes("..")) {
      throw makeCodedError(Error, "PathEscapeError", `Parent traversal '..' is forbidden in '${filePath}'`);
    }
    if (!filePath.startsWith("/")) {
      throw makeCodedError(Error, "PathEscapeError", `Path '${filePath}' must be an absolute /proc or /sys path`);
    }

    const canonical = path.posix.resolve(filePath);
    const allowed = ALLOWED_PROCSYS_PREFIXES.some((prefix) =>
      prefix.endsWith("/")
        ? canonical.startsWith(prefix) && canonical.length > prefix.length
        : canonical === prefix,
    );
    if (!allowed) {
      throw makeCodedError(
        Error,
        "PathEscapeError",
        `Path '${canonical}' is outside ALLOWED_PROCSYS_PREFIXES`,
      );
    }

    const content = await readFileImpl(canonical, "utf8");
    return capUtf8Bytes(content, MAX_PROCSYS_BYTES);
  }

  function loadStateObject() {
    if (!fs.existsSync(stateFilePath)) {
      return Object.create(null);
    }
    try {
      const raw = fs.readFileSync(stateFilePath, "utf8");
      const parsed = JSON.parse(raw);
      const out = Object.create(null);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (!FORBIDDEN_STATE_KEYS.has(k)) {
            out[k] = v;
          }
        }
      }
      return out;
    } catch {
      return Object.create(null);
    }
  }

  function saveStateObject(obj) {
    const plain = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!FORBIDDEN_STATE_KEYS.has(k) && v !== undefined) {
        plain[k] = v;
      }
    }
    const serialized = JSON.stringify(plain, null, 2);
    const byteLen = Buffer.byteLength(serialized, "utf8");
    if (byteLen > MAX_STATE_BYTES) {
      throw makeCodedError(
        RangeError,
        "StateLimitExceeded",
        `State payload (${byteLen} bytes) exceeds 256KB cap (${MAX_STATE_BYTES} bytes)`,
      );
    }
    fs.mkdirSync(transportRootDir, { recursive: true });
    fs.writeFileSync(stateFilePath, serialized, "utf8");
  }

  const state = Object.freeze({
    get(key) {
      if (typeof key !== "string" || !key || FORBIDDEN_STATE_KEYS.has(key)) {
        return undefined;
      }
      const data = loadStateObject();
      if (!Object.prototype.hasOwnProperty.call(data, key)) return undefined;
      return JSON.parse(JSON.stringify(data[key]));
    },
    set(key, value) {
      if (typeof key !== "string" || !key.trim() || key.length > 128 || FORBIDDEN_STATE_KEYS.has(key)) {
        throw makeCodedError(TypeError, "InvalidStateKey", `Invalid state key '${String(key)}'`);
      }
      const normalized = value === undefined ? null : JSON.parse(JSON.stringify(value));
      const data = loadStateObject();
      data[key] = normalized;
      saveStateObject(data);
      return JSON.parse(JSON.stringify(normalized));
    },
    getAll() {
      const data = loadStateObject();
      return JSON.parse(JSON.stringify({ ...data }));
    },
  });

  function resolveJailedFilePath(rel) {
    if (typeof rel !== "string" || !rel.trim()) {
      throw makeCodedError(Error, "PathEscapeError", "jailFs path must be a non-empty relative path");
    }
    const trimmed = rel.trim();
    const normalizedPosix = trimmed.replace(/\\/g, "/");
    if (
      normalizedPosix.includes("\0") ||
      normalizedPosix.startsWith("/") ||
      /^[A-Za-z]:/.test(normalizedPosix) ||
      normalizedPosix.split("/").some((seg) => seg === "..")
    ) {
      throw makeCodedError(Error, "PathEscapeError", `Path '${rel}' escapes jailFs directory`);
    }

    fs.mkdirSync(jailRootDir, { recursive: true });
    const target = path.resolve(jailRootDir, normalizedPosix);
    if (!isWithinDir(jailRootDir, target)) {
      throw makeCodedError(Error, "PathEscapeError", `Resolved path '${rel}' escapes jailFs directory`);
    }
    assertNoSymlinkEscape(jailRootDir, target);
    const cleanRel = path.relative(jailRootDir, target).split(path.sep).join("/");
    return { target, cleanRel };
  }

  const jailFs = Object.freeze({
    list() {
      if (!fs.existsSync(jailRootDir)) return [];
      const realRoot = fs.realpathSync(jailRootDir);
      const out = [];
      const walk = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile()) {
            const resolved = fs.realpathSync(full);
            if (isWithinDir(realRoot, resolved)) {
              out.push(path.relative(jailRootDir, full).split(path.sep).join("/"));
            }
          }
        }
      };
      walk(jailRootDir);
      out.sort();
      return out;
    },
    readText(rel) {
      const { target } = resolveJailedFilePath(rel);
      const buf = fs.readFileSync(target);
      return capUtf8Bytes(buf, MAX_JAIL_FILE_BYTES);
    },
    writeText(rel, content) {
      const { target, cleanRel } = resolveJailedFilePath(rel);
      const text = String(content ?? "");
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > MAX_JAIL_FILE_BYTES) {
        throw makeCodedError(
          RangeError,
          "FileTooLarge",
          `Content (${bytes} bytes) exceeds jailFs limit (${MAX_JAIL_FILE_BYTES} bytes)`,
        );
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      assertNoSymlinkEscape(jailRootDir, target);
      fs.writeFileSync(target, text, "utf8");
      return { path: cleanRel, bytes };
    },
  });

  function getOrCreateOriginKey(origin) {
    let entry = originKeys.get(origin);
    if (!entry) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const publicKeyJwk = publicKey.export({ format: "jwk" });
      const keyId = crypto
        .createHash("sha256")
        .update(`${safeName}:${origin}:${publicKeyJwk.x}:${publicKeyJwk.y}`)
        .digest("hex")
        .slice(0, 16);
      entry = {
        keyId,
        privateKey,
        publicKeyJwk: Object.freeze({
          kty: publicKeyJwk.kty,
          crv: publicKeyJwk.crv,
          x: publicKeyJwk.x,
          y: publicKeyJwk.y,
        }),
      };
      originKeys.set(origin, entry);
    }
    return entry;
  }

  const cryptoKit = Object.freeze({
    sha256Hex(text) {
      return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
    },
    signOriginChallenge(origin, challenge) {
      const cleanOrigin = typeof origin === "string" ? origin.trim() : "";
      const cleanChallenge = typeof challenge === "string" ? challenge.trim() : "";
      if (!cleanOrigin) {
        throw makeCodedError(TypeError, "InvalidOrigin", "origin must be a non-empty string");
      }
      if (!cleanChallenge || cleanChallenge.length > MAX_CHALLENGE_LEN) {
        throw makeCodedError(
          TypeError,
          "InvalidChallenge",
          `challenge must be 1..${MAX_CHALLENGE_LEN} characters`,
        );
      }
      const entry = getOrCreateOriginKey(cleanOrigin);
      const signedAt = Number(nowFn());
      const payload = JSON.stringify({
        origin: cleanOrigin,
        challenge: cleanChallenge,
        keyId: entry.keyId,
        signedAt,
      });
      const signature = crypto
        .sign("sha256", Buffer.from(payload, "utf8"), {
          key: entry.privateKey,
          dsaEncoding: "der",
        })
        .toString("base64url");
      return {
        algorithm: "ES256",
        signatureFormat: "der",
        signatureEncoding: "base64url",
        keyId: entry.keyId,
        origin: cleanOrigin,
        payload,
        signature,
        publicKeyJwk: { ...entry.publicKeyJwk },
        signedAt,
      };
    },
  });

  function quantize(value, buckets) {
    if (!Array.isArray(buckets) || buckets.length === 0) {
      throw makeCodedError(TypeError, "InvalidBuckets", "quantize requires a non-empty numeric buckets array");
    }
    const finiteBuckets = buckets.map(Number).filter(Number.isFinite);
    if (finiteBuckets.length === 0) {
      throw makeCodedError(TypeError, "InvalidBuckets", "quantize buckets must contain at least one finite number");
    }
    const n = Number(value);
    if (!Number.isFinite(n)) {
      return finiteBuckets[0];
    }
    let best = finiteBuckets[0];
    let bestDist = Math.abs(n - best);
    for (let i = 1; i < finiteBuckets.length; i += 1) {
      const dist = Math.abs(n - finiteBuckets[i]);
      if (dist < bestDist) {
        bestDist = dist;
        best = finiteBuckets[i];
      }
    }
    return best;
  }

  function requireUserActivation(args) {
    if (args?.userActivation !== true) {
      throw makeCodedError(
        Error,
        "UserActivationRequired",
        "Operation requires transient user activation (args.userActivation === true)",
      );
    }
    return true;
  }

  function enforceCooldown(key, ms) {
    const cleanKey = typeof key === "string" && key.trim() ? key.trim() : "default";
    const cooldownMs = Number(ms);
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
      throw makeCodedError(TypeError, "InvalidCooldown", "cooldown ms must be a non-negative finite number");
    }
    const now = Number(nowFn());
    const prev = cooldownMap.get(cleanKey);
    if (prev !== undefined && now - prev < cooldownMs) {
      const retryAfterMs = Math.max(0, cooldownMs - (now - prev));
      throw makeCodedError(
        Error,
        "CooldownActive",
        `Cooldown active for '${cleanKey}'; retry after ${retryAfterMs}ms`,
        { retryAfterMs },
      );
    }
    cooldownMap.set(cleanKey, now);
    return { ok: true, key: cleanKey, cooldownMs, ts: now };
  }

  function validateDnsHostname(rawHostname) {
    if (typeof rawHostname !== "string" || !rawHostname) {
      throw makeCodedError(TypeError, "InvalidHostname", "hostname must be a non-empty string");
    }
    if (
      DNS_CONTROL_OR_SPACE_RE.test(rawHostname) ||
      rawHostname.includes("://") ||
      rawHostname.includes(":") ||
      rawHostname.includes("/") ||
      rawHostname.includes("\\")
    ) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': URL schemes, IPv6 colons, whitespace, and control characters are forbidden`,
      );
    }
    if (rawHostname.length > MAX_DNS_HOSTNAME_LEN || RAW_IPV4_RE.test(rawHostname)) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': raw IP addresses and hostnames exceeding ${MAX_DNS_HOSTNAME_LEN} chars are forbidden`,
      );
    }
    if (!DNS_HOSTNAME_RE.test(rawHostname)) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': must be a valid dotted DNS domain name`,
      );
    }
    const lastLabel = rawHostname.split(".").pop() || "";
    if (/^\d+$/.test(lastLabel)) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': numeric-only top-level label is forbidden`,
      );
    }
    return rawHostname.toLowerCase();
  }

  function validateDnsRecordType(rawType) {
    const clean = typeof rawType === "string" ? rawType.trim().toUpperCase() : "";
    if (!ALLOWED_DNS_RECORD_SET.has(clean)) {
      throw makeCodedError(
        TypeError,
        "InvalidRecordType",
        `Unsupported DNS recordType '${String(rawType)}'; allowed: ${ALLOWED_DNS_RECORD_TYPES.join(", ")}`,
      );
    }
    return clean;
  }

  const dnsKit = Object.freeze({
    async lookup(hostname, { recordType = "A" } = {}) {
      const cleanHost = validateDnsHostname(hostname);
      const cleanType = validateDnsRecordType(recordType);
      const measuredAt = Number(nowFn());

      const runQuery = async () => {
        if (cleanType === "A") {
          const rows = await dnsImpl.resolve4(cleanHost);
          return Array.isArray(rows) ? rows.slice(0, MAX_DNS_RECORDS).map((r) => String(r)) : [];
        }
        if (cleanType === "AAAA") {
          const rows = await dnsImpl.resolve6(cleanHost);
          return Array.isArray(rows) ? rows.slice(0, MAX_DNS_RECORDS).map((r) => String(r)) : [];
        }
        if (cleanType === "TXT") {
          const rows = await dnsImpl.resolveTxt(cleanHost);
          return Array.isArray(rows)
            ? rows.slice(0, MAX_DNS_RECORDS).map((entry) => (Array.isArray(entry) ? entry.join("") : String(entry)))
            : [];
        }
        const rows = await dnsImpl.resolveMx(cleanHost);
        return Array.isArray(rows)
          ? rows.slice(0, MAX_DNS_RECORDS).map((entry) => ({
              exchange: String(entry?.exchange ?? ""),
              priority: Number(entry?.priority ?? 0),
            }))
          : [];
      };

      let timer = null;
      try {
        const records = await Promise.race([
          runQuery(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error(`DNS lookup timed out after ${MAX_DNS_TIMEOUT_MS}ms`);
              err.code = "ETIMEOUT";
              reject(err);
            }, MAX_DNS_TIMEOUT_MS);
          }),
        ]);
        return {
          hostname: cleanHost,
          recordType: cleanType,
          records,
          measuredAt,
        };
      } catch (err) {
        return {
          hostname: cleanHost,
          recordType: cleanType,
          records: [],
          error: String(err?.code || err?.message || "DNS_ERROR"),
          measuredAt,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  });

  return Object.freeze({
    platform: platformInfo,
    runAllowlistedCli,
    readProcSys,
    dns: dnsKit,
    state,
    jailFs,
    crypto: cryptoKit,
    quantize,
    requireUserActivation,
    enforceCooldown,
    redactNetworkPii,
  });
}
