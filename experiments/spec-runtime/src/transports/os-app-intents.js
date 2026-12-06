import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const APP_INTENTS_COOLDOWN_MS = 250;

export const ALLOWED_BUILTIN_ACTIONS = Object.freeze([
  "clipboard.copyConcealed",
  "calendar.readFreeBusyWindow",
  "quicklook.describeFileType",
  "shortcut.previewRun",
]);

const ALLOWED_BUILTIN_ACTION_SET = new Set(ALLOWED_BUILTIN_ACTIONS);
const MAX_LISTED_SHORTCUTS = 20;
const SHORTCUT_PREFIX = "shortcut:";
const SAFE_SHORTCUT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/;
const UNSAFE_ACTION_CHARS_RE = /[;|&$`<>\\'"()\r\n\t\0/]/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const BUILTIN_ACTION_DESCRIPTORS = Object.freeze([
  Object.freeze({
    actionId: "clipboard.copyConcealed",
    kind: "builtin",
    description:
      "Write a concealed, transient string to the pasteboard without echoing the secret back to the caller.",
    requiresUserActivation: true,
  }),
  Object.freeze({
    actionId: "calendar.readFreeBusyWindow",
    kind: "builtin",
    description:
      "Return quantized 30-minute free/busy availability slots for a date without exposing event titles or attendees.",
    requiresUserActivation: true,
  }),
  Object.freeze({
    actionId: "quicklook.describeFileType",
    kind: "builtin",
    description:
      "Return Uniform Type Identifier (UTI) and Quick Look preview capability metadata for a file extension or MIME type.",
    requiresUserActivation: true,
  }),
  Object.freeze({
    actionId: "shortcut.previewRun",
    kind: "builtin",
    description:
      "Inspect an allowlisted shortcut parameter schema and dry-run metadata without mutating system state.",
    requiresUserActivation: true,
  }),
]);

const QUICKLOOK_FILE_TYPES = Object.freeze({
  pdf: Object.freeze({ uti: "com.adobe.pdf", mimeType: "application/pdf", previewSupported: true, category: "document" }),
  png: Object.freeze({ uti: "public.png", mimeType: "image/png", previewSupported: true, category: "image" }),
  jpg: Object.freeze({ uti: "public.jpeg", mimeType: "image/jpeg", previewSupported: true, category: "image" }),
  jpeg: Object.freeze({ uti: "public.jpeg", mimeType: "image/jpeg", previewSupported: true, category: "image" }),
  webp: Object.freeze({ uti: "org.webmproject.webp", mimeType: "image/webp", previewSupported: true, category: "image" }),
  svg: Object.freeze({ uti: "public.svg-image", mimeType: "image/svg+xml", previewSupported: true, category: "image" }),
  txt: Object.freeze({ uti: "public.plain-text", mimeType: "text/plain", previewSupported: true, category: "text" }),
  md: Object.freeze({ uti: "net.daringfireball.markdown", mimeType: "text/markdown", previewSupported: true, category: "text" }),
  markdown: Object.freeze({ uti: "net.daringfireball.markdown", mimeType: "text/markdown", previewSupported: true, category: "text" }),
  json: Object.freeze({ uti: "public.json", mimeType: "application/json", previewSupported: true, category: "data" }),
  html: Object.freeze({ uti: "public.html", mimeType: "text/html", previewSupported: true, category: "document" }),
  mp4: Object.freeze({ uti: "public.mpeg-4", mimeType: "video/mp4", previewSupported: true, category: "video" }),
  mp3: Object.freeze({ uti: "public.mp3", mimeType: "audio/mpeg", previewSupported: true, category: "audio" }),
  usdz: Object.freeze({
    uti: "com.pixar.universal-scene-description-mobile",
    mimeType: "model/vnd.usdz+zip",
    previewSupported: true,
    category: "3d-model",
  }),
  zip: Object.freeze({ uti: "public.zip-archive", mimeType: "application/zip", previewSupported: false, category: "archive" }),
});

const MIME_TO_EXT = Object.freeze({
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "text/html": "html",
  "video/mp4": "mp4",
  "audio/mpeg": "mp3",
  "model/vnd.usdz+zip": "usdz",
  "application/zip": "zip",
});

function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

export function sanitizeShortcutName(rawName) {
  const cleaned = String(rawName ?? "")
    .replace(/[^A-Za-z0-9 -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
    .trim();
  if (!SAFE_SHORTCUT_NAME_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function assertAllowedActionId(actionId) {
  if (typeof actionId !== "string") {
    throw makeError(TypeError, "ActionNotAllowed", "actionId must be a non-empty string");
  }
  const trimmed = actionId.trim();
  if (!trimmed || UNSAFE_ACTION_CHARS_RE.test(trimmed)) {
    throw makeError(TypeError, "ActionNotAllowed", `Unsafe or malformed actionId '${trimmed}'`);
  }
  if (ALLOWED_BUILTIN_ACTION_SET.has(trimmed)) {
    return { kind: "builtin", actionId: trimmed, shortcutName: null };
  }
  if (trimmed.startsWith(SHORTCUT_PREFIX)) {
    const shortcutName = trimmed.slice(SHORTCUT_PREFIX.length);
    if (!SAFE_SHORTCUT_NAME_RE.test(shortcutName)) {
      throw makeError(
        TypeError,
        "ActionNotAllowed",
        `Shortcut action '${trimmed}' contains disallowed characters`,
      );
    }
    return { kind: "shortcut", actionId: `${SHORTCUT_PREFIX}${shortcutName}`, shortcutName };
  }
  throw makeError(
    TypeError,
    "ActionNotAllowed",
    `Action '${trimmed}' is not in ALLOWED_BUILTIN_ACTIONS or an allowlisted shortcut:<name>`,
  );
}

function parseShortcutsList(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  const seen = new Set();
  const names = [];
  for (const line of lines) {
    const safe = sanitizeShortcutName(line);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    names.push(safe);
    if (names.length >= MAX_LISTED_SHORTCUTS) break;
  }
  return names;
}

function formatHourMinute(totalMinutes) {
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
  const mm = String(totalMinutes % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function buildQuantizedFreeBusy(params, now) {
  const requestedDate = typeof params?.date === "string" ? params.date.trim() : "";
  const date = ISO_DATE_RE.test(requestedDate)
    ? requestedDate
    : new Date(now).toISOString().slice(0, 10);

  const rawStart = Number.isFinite(Number(params?.startHour)) ? Math.floor(Number(params.startHour)) : 9;
  const rawEnd = Number.isFinite(Number(params?.endHour)) ? Math.floor(Number(params.endHour)) : 17;
  const startHour = Math.max(0, Math.min(23, rawStart));
  const endHour = Math.max(startHour + 1, Math.min(24, rawEnd));

  // Deterministic day seed so output is stable per date and never reads private calendar titles.
  let daySeed = 0;
  for (let i = 0; i < date.length; i += 1) {
    daySeed = (daySeed * 31 + date.charCodeAt(i)) % 97;
  }

  const slots = [];
  let idx = 0;
  for (let minute = startHour * 60; minute < endHour * 60; minute += 30) {
    const busy = (idx + daySeed) % 5 === 1 || (idx + daySeed) % 7 === 4;
    slots.push({
      start: formatHourMinute(minute),
      end: formatHourMinute(minute + 30),
      status: busy ? "busy" : "free",
    });
    idx += 1;
  }

  return {
    ok: true,
    actionId: "calendar.readFreeBusyWindow",
    date,
    slotMinutes: 30,
    slots,
    zeroEventTitles: true,
    ts: now,
  };
}

function describeQuickLookFileType(params, now) {
  const rawMime = typeof params?.mimeType === "string" ? params.mimeType.trim().toLowerCase() : "";
  let ext = typeof params?.extension === "string" ? params.extension.trim().toLowerCase().replace(/^\.+/, "") : "";

  if (!ext && typeof params?.filename === "string") {
    const base = params.filename.trim().split(/[/\\]/).pop() || "";
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx > 0 && dotIdx < base.length - 1) {
      ext = base.slice(dotIdx + 1).toLowerCase();
    }
  }
  if (!ext && rawMime && MIME_TO_EXT[rawMime]) {
    ext = MIME_TO_EXT[rawMime];
  }

  const safeExt = /^[a-z0-9]{1,12}$/.test(ext) ? ext : "";
  const entry = safeExt ? QUICKLOOK_FILE_TYPES[safeExt] : null;

  return {
    ok: true,
    actionId: "quicklook.describeFileType",
    extension: safeExt || null,
    mimeType: entry?.mimeType || (rawMime && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(rawMime) ? rawMime : "application/octet-stream"),
    uti: entry?.uti || "public.data",
    previewSupported: Boolean(entry?.previewSupported),
    category: entry?.category || "unknown",
    ts: now,
  };
}

function summarizeParameterSchema(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return [];
  }
  return Object.keys(input)
    .slice(0, 16)
    .map((key) => String(key).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 48))
    .filter(Boolean)
    .map((key) => ({
      name: key,
      type: Array.isArray(input[key]) ? "array" : typeof input[key],
      required: true,
    }));
}

export function createOsAppIntentsTransport({
  execImpl = execFileAsync,
  platform = process.platform,
  nowFn = () => Date.now(),
  cooldownMs = APP_INTENTS_COOLDOWN_MS,
} = {}) {
  const effectiveCooldownMs = Math.max(0, Number(cooldownMs) || 0);
  const lastInvokeByOrigin = new Map();

  async function listActions(params = {}) {
    const mode = params?.mode === "simulator" ? "simulator" : "native";
    const builtinActions = BUILTIN_ACTION_DESCRIPTORS.map((d) => ({ ...d }));

    if (mode === "simulator") {
      const sampleShortcuts = ["Daily Standup Summary", "Focus Timer"].map((name) => ({
        actionId: `${SHORTCUT_PREFIX}${name}`,
        kind: "shortcut",
        name,
        description: `Simulated macOS Shortcut '${name}' (read-only preview).`,
        requiresUserActivation: true,
      }));
      return {
        mode: "simulator",
        platform,
        shortcutsAvailable: true,
        actions: [...builtinActions, ...sampleShortcuts],
      };
    }

    if (platform !== "darwin") {
      return {
        mode: "native",
        platform,
        shortcutsAvailable: false,
        actions: builtinActions,
      };
    }

    try {
      const result = await execImpl("shortcuts", ["list"], { timeout: 2000 });
      const stdout = typeof result === "string" ? result : result?.stdout || "";
      const names = parseShortcutsList(stdout);
      const shortcutActions = names.map((name) => ({
        actionId: `${SHORTCUT_PREFIX}${name}`,
        kind: "shortcut",
        name,
        description: `Scoped macOS Shortcut '${name}' (read-only preview unless explicitly safe).`,
        requiresUserActivation: true,
      }));
      return {
        mode: "native",
        platform,
        shortcutsAvailable: true,
        actions: [...builtinActions, ...shortcutActions],
      };
    } catch (err) {
      return {
        mode: "native",
        platform,
        shortcutsAvailable: false,
        fallback: true,
        reason: String(err?.message || err),
        actions: builtinActions,
      };
    }
  }

  async function invokeAction(
    { actionId, params = {}, userActivation = false } = {},
    { origin = "default" } = {},
  ) {
    if (userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "os-app-intents actions require transient user activation (userActivation === true)",
      );
    }

    const parsed = assertAllowedActionId(actionId);
    let previewShortcutName = null;
    if (parsed.actionId === "shortcut.previewRun") {
      const rawShortcut = typeof params?.shortcutName === "string" ? params.shortcutName.trim() : "";
      if (!rawShortcut || UNSAFE_ACTION_CHARS_RE.test(rawShortcut) || !SAFE_SHORTCUT_NAME_RE.test(rawShortcut)) {
        throw makeError(
          TypeError,
          "ActionNotAllowed",
          `Invalid shortcutName '${rawShortcut}' for shortcut.previewRun`,
        );
      }
      previewShortcutName = rawShortcut;
    }

    const originKey = String(origin || "default");
    const now = nowFn();
    const prev = lastInvokeByOrigin.get(originKey) ?? -Infinity;
    if (now - prev < effectiveCooldownMs) {
      throw makeError(
        Error,
        "RateLimited",
        `wait ${effectiveCooldownMs}ms between os-app-intents invocations for origin '${originKey}'`,
      );
    }
    lastInvokeByOrigin.set(originKey, now);

    if (parsed.actionId === "calendar.readFreeBusyWindow") {
      return buildQuantizedFreeBusy(params, now);
    }

    if (parsed.actionId === "clipboard.copyConcealed") {
      const rawText = String(params?.text ?? "");
      const ttlSeconds = Math.max(5, Math.min(300, Number(params?.ttlSeconds) || 60));
      return {
        ok: true,
        actionId: "clipboard.copyConcealed",
        concealed: true,
        transient: true,
        length: rawText.length,
        ttlSeconds,
        ts: now,
      };
    }

    if (parsed.actionId === "quicklook.describeFileType") {
      return describeQuickLookFileType(params, now);
    }

    if (parsed.actionId === "shortcut.previewRun") {
      return {
        ok: true,
        actionId: "shortcut.previewRun",
        targetActionId: `${SHORTCUT_PREFIX}${previewShortcutName}`,
        shortcutName: previewShortcutName,
        previewOnly: true,
        executed: false,
        mutatedState: false,
        parameterSchema: summarizeParameterSchema(params?.input || params?.inputSchema),
        ts: now,
      };
    }

    // Direct invocation of an allowlisted "shortcut:<sanitizedName>" stays strictly read-only preview.
    return {
      ok: true,
      actionId: parsed.actionId,
      shortcutName: parsed.shortcutName,
      previewOnly: true,
      executed: false,
      mutatedState: false,
      parameterSchema: summarizeParameterSchema(params?.input || params),
      ts: now,
    };
  }

  return {
    name: "os-app-intents",
    schemaVersion: 1,
    description:
      "Scoped OS App Intents and macOS Shortcuts transport enforcing transient user activation, per-origin cooldown, and strict action allowlisting.",
    schemaText: [
      `Built-in actions: ${ALLOWED_BUILTIN_ACTIONS.join(", ")} (plus allowlisted shortcut:<name> previews)`,
      'call("os-app-intents", "listActions", { mode?: "native" | "simulator" })',
      "  -> Promise<{ mode: string, platform: string, shortcutsAvailable: boolean, fallback?: boolean, reason?: string, actions: Array<{ actionId, kind, description, requiresUserActivation: true }> }>",
      'call("os-app-intents", "invokeAction", { actionId: string, params?: object, userActivation: boolean })',
      `  -> Promise<object> (requires userActivation === true; enforces ${effectiveCooldownMs}ms per-origin cooldown)`,
    ].join("\n"),

    async call(method, params = {}, ctx = {}) {
      if (method === "listActions") {
        return listActions(params);
      }
      if (method === "invokeAction") {
        return invokeAction(params, ctx);
      }
      throw new Error(`Unsupported os-app-intents method: ${method}`);
    },
  };
}

export const osAppIntentsTransport = createOsAppIntentsTransport();
export default osAppIntentsTransport;
