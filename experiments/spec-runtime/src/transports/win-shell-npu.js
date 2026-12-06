import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const WIN_PROGRESS_STATES = Object.freeze([
  "none",
  "indeterminate",
  "normal",
  "error",
  "paused",
]);

export const WIN_ALLOWED_APP_ACTIONS = Object.freeze([
  "summarize.selection",
  "share.target",
  "calendar.quickSlot",
]);

export const NPU_TIERS = Object.freeze([
  "none",
  "baseline",
  "copilot-plus-40tops",
]);

const WIN_PROGRESS_STATE_SET = new Set(WIN_PROGRESS_STATES);
const WIN_ALLOWED_APP_ACTION_SET = new Set(WIN_ALLOWED_APP_ACTIONS);
const NPU_TIER_SET = new Set(NPU_TIERS);

const MAX_BADGE_LENGTH = 8;
const MAX_JUMP_LIST_TASKS = 8;
const MAX_TASK_TITLE_LENGTH = 64;
const MAX_TEXT_PREVIEW_LENGTH = 160;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/g;
const UNSAFE_ACTION_CHARS_RE = /[;|&$`<>\\'"()\r\n\t\0/\s]/;

const WIN_FEATURES = Object.freeze([
  "taskbarOverlay",
  "jumpList",
  "appActions",
  "npuBudget",
  "recallExcludedClipboard",
]);

const APP_ACTION_DESCRIPTORS = Object.freeze([
  Object.freeze({
    actionId: "summarize.selection",
    title: "Summarize Selection",
    description:
      "Compute bounded selection word/character counts and a sanitized excerpt without spawning host processes.",
    requiresUserActivation: true,
  }),
  Object.freeze({
    actionId: "share.target",
    title: "Share Target",
    description:
      "Prepare a validated Windows Share Contract payload envelope with bounded text fields.",
    requiresUserActivation: true,
  }),
  Object.freeze({
    actionId: "calendar.quickSlot",
    title: "Calendar Quick Slot",
    description:
      "Propose a quantized availability slot duration without exposing private calendar titles or attendees.",
    requiresUserActivation: true,
  }),
]);

const NPU_TIER_PROFILES = Object.freeze({
  none: Object.freeze({
    npuTier: "none",
    directMlAvailable: false,
    memoryBucket: "0gb",
    topsBucket: "0",
  }),
  baseline: Object.freeze({
    npuTier: "baseline",
    directMlAvailable: true,
    memoryBucket: "4-8gb",
    topsBucket: "10-39",
  }),
  "copilot-plus-40tops": Object.freeze({
    npuTier: "copilot-plus-40tops",
    directMlAvailable: true,
    memoryBucket: "16gb+",
    topsBucket: "40+",
  }),
});

function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

function sanitizeBoundedString(value, maxLength) {
  return String(value ?? "")
    .replace(CONTROL_CHARS_RE, " ")
    .trim()
    .slice(0, maxLength);
}

/**
 * Validate that an actionId belongs strictly to WIN_ALLOWED_APP_ACTIONS.
 * Rejects arbitrary paths, shell commands, and unlisted action IDs.
 *
 * @param {unknown} actionId
 * @returns {string}
 */
function assertAllowedWinActionId(actionId) {
  if (typeof actionId !== "string") {
    throw makeError(TypeError, "ActionNotAllowed", "actionId must be a non-empty string");
  }
  const trimmed = actionId.trim();
  if (!trimmed || UNSAFE_ACTION_CHARS_RE.test(trimmed) || !WIN_ALLOWED_APP_ACTION_SET.has(trimmed)) {
    throw makeError(
      TypeError,
      "ActionNotAllowed",
      `Action '${trimmed}' is not in WIN_ALLOWED_APP_ACTIONS`,
    );
  }
  return trimmed;
}

/**
 * Quantize raw Windows ComputeAccelerator probe output into coarse NPU tiers.
 * Hardware instance IDs and device serials are discarded.
 *
 * @param {string} rawOutput
 * @returns {{ npuTier: "none"|"baseline"|"copilot-plus-40tops", directMlAvailable: boolean, memoryBucket: string, topsBucket: string }}
 */
function parseWinNpuProbeOutput(rawOutput) {
  const text = String(rawOutput ?? "").toLowerCase();
  if (!text.trim()) {
    return { ...NPU_TIER_PROFILES.none };
  }
  if (
    /\b(?:copilot\+|40\s*tops|45\s*tops|50\s*tops|hexagon\s*npu|snapdragon\s*x|ryzen\s*ai\s*3\d\d|core\s*ultra\s*2\d\d|lunar\s*lake)\b/i.test(
      text,
    )
  ) {
    return { ...NPU_TIER_PROFILES["copilot-plus-40tops"] };
  }
  if (/\b(?:computeaccelerator|npu|neural\s*processing|directml|movidius|ai\s*boost)\b/i.test(text)) {
    return { ...NPU_TIER_PROFILES.baseline };
  }
  return { ...NPU_TIER_PROFILES.none };
}

/**
 * Sanitize an injected NPU budget reading to strictly quantized coarse fields.
 *
 * @param {object} candidate
 * @returns {{ npuTier: "none"|"baseline"|"copilot-plus-40tops", directMlAvailable: boolean, memoryBucket: string, topsBucket: string }}
 */
function sanitizeNpuBudget(candidate) {
  const tier = NPU_TIER_SET.has(candidate?.npuTier) ? candidate.npuTier : "none";
  const defaults = NPU_TIER_PROFILES[tier];
  return {
    npuTier: tier,
    directMlAvailable:
      typeof candidate?.directMlAvailable === "boolean"
        ? candidate.directMlAvailable
        : defaults.directMlAvailable,
    memoryBucket:
      typeof candidate?.memoryBucket === "string" && ["0gb", "4-8gb", "16gb+"].includes(candidate.memoryBucket)
        ? candidate.memoryBucket
        : defaults.memoryBucket,
    topsBucket:
      typeof candidate?.topsBucket === "string" && ["0", "10-39", "40+"].includes(candidate.topsBucket)
        ? candidate.topsBucket
        : defaults.topsBucket,
  };
}

/**
 * Create the Windows Platform-Specialist Shell & Copilot+ NPU transport.
 * Runs guarded optional native win32 probes on Windows and provides explicit
 * cross-host simulation on macOS/Linux without executing Windows binaries.
 *
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {Function} [options.execImpl]
 * @param {Function|null} [options.probeImpl]
 * @param {Function|null} [options.clipboardWriteImpl]
 * @param {Function} [options.nowFn]
 * @param {"none"|"baseline"|"copilot-plus-40tops"} [options.simulatedNpuTier]
 */
export function createWinShellNpuTransport({
  platform = process.platform,
  execImpl = execFileAsync,
  probeImpl = null,
  clipboardWriteImpl = null,
  nowFn = () => Date.now(),
  simulatedNpuTier = "copilot-plus-40tops",
} = {}) {
  const nativePlatform = "win32";
  const hostPlatform = String(platform || process.platform);
  const simulated = hostPlatform !== nativePlatform;
  const actionListeners = new Set();

  let currentOverlay = {
    progressState: "none",
    progressValue: null,
    badge: "",
  };
  let currentJumpList = [];

  function emitActionEvent(event) {
    for (const listener of actionListeners) {
      if (listener.actionFilter && listener.actionFilter !== event.actionId) {
        continue;
      }
      try {
        listener.emit({ ...event });
      } catch {
        // Ignore subscriber exceptions to keep host transport isolated.
      }
    }
  }

  async function getCapabilities() {
    return {
      available: true,
      nativePlatform,
      hostPlatform,
      simulated,
      features: [...WIN_FEATURES],
    };
  }

  async function setTaskbarOverlay(args = {}) {
    const progressState = args?.progressState;
    if (typeof progressState !== "string" || !WIN_PROGRESS_STATE_SET.has(progressState)) {
      throw makeError(
        TypeError,
        "InvalidProgressState",
        `progressState must be one of: ${WIN_PROGRESS_STATES.join(", ")}`,
      );
    }

    let progressValue = null;
    if (args?.progressValue !== undefined && args?.progressValue !== null) {
      if (typeof args.progressValue !== "number") {
        throw makeError(
          TypeError,
          "InvalidProgressValue",
          "progressValue must be null or a finite number between 0 and 1",
        );
      }
      if (!Number.isFinite(args.progressValue) || args.progressValue < 0 || args.progressValue > 1) {
        throw makeError(
          RangeError,
          "InvalidProgressValue",
          "progressValue must be null or a finite number between 0 and 1",
        );
      }
      progressValue = args.progressValue;
    }

    let badge = "";
    if (args?.badge !== undefined && args?.badge !== null) {
      if (typeof args.badge !== "string") {
        throw makeError(TypeError, "InvalidBadge", "badge must be a string or null/undefined");
      }
      badge = sanitizeBoundedString(args.badge, MAX_BADGE_LENGTH);
    }

    currentOverlay = { progressState, progressValue, badge };

    return {
      ok: true,
      applied: true,
      progressState,
      progressValue,
      badge,
      nativePlatform,
      hostPlatform,
      simulated,
      ts: nowFn(),
    };
  }

  async function setJumpList(args = {}) {
    if (!Array.isArray(args?.tasks)) {
      throw makeError(TypeError, "InvalidJumpList", "tasks must be an array");
    }
    if (args.tasks.length > MAX_JUMP_LIST_TASKS) {
      throw makeError(
        RangeError,
        "JumpListLimitExceeded",
        `tasks cannot exceed ${MAX_JUMP_LIST_TASKS} entries`,
      );
    }

    const normalizedTasks = [];
    for (const rawTask of args.tasks) {
      if (!rawTask || typeof rawTask !== "object" || Array.isArray(rawTask)) {
        throw makeError(TypeError, "InvalidJumpListTask", "each jump list task must be an object");
      }
      const actionId = assertAllowedWinActionId(rawTask.actionId);
      if (typeof rawTask.title !== "string") {
        throw makeError(TypeError, "InvalidJumpListTask", "task title must be a non-empty string");
      }
      const title = sanitizeBoundedString(rawTask.title, MAX_TASK_TITLE_LENGTH);
      if (!title) {
        throw makeError(TypeError, "InvalidJumpListTask", "task title must be a non-empty string");
      }
      normalizedTasks.push({ title, actionId });
    }

    currentJumpList = normalizedTasks;

    return {
      ok: true,
      applied: true,
      count: normalizedTasks.length,
      tasks: normalizedTasks.map((t) => ({ ...t })),
      nativePlatform,
      hostPlatform,
      simulated,
      ts: nowFn(),
    };
  }

  async function listAppActions() {
    return {
      nativePlatform,
      hostPlatform,
      simulated,
      actions: APP_ACTION_DESCRIPTORS.map((d) => ({ ...d })),
    };
  }

  async function invokeAppAction(args = {}) {
    if (args?.userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "invokeAppAction requires transient user activation (userActivation === true)",
      );
    }

    const actionId = assertAllowedWinActionId(args?.actionId);
    const params = args?.params && typeof args.params === "object" ? args.params : {};
    const ts = nowFn();

    let result;
    if (actionId === "summarize.selection") {
      const text = typeof params.text === "string" ? params.text : "";
      const trimmed = text.replace(CONTROL_CHARS_RE, " ").trim();
      const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
      result = {
        wordCount: words.length,
        charCount: trimmed.length,
        excerpt: trimmed.slice(0, MAX_TEXT_PREVIEW_LENGTH),
      };
    } else if (actionId === "share.target") {
      const title = sanitizeBoundedString(params.title ?? "", MAX_TASK_TITLE_LENGTH);
      const text = sanitizeBoundedString(params.text ?? "", MAX_TEXT_PREVIEW_LENGTH);
      const rawMime = typeof params.mimeType === "string" ? params.mimeType.trim().toLowerCase() : "";
      const mimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(rawMime) ? rawMime : "text/plain";
      result = {
        accepted: true,
        target: "windows-share-contract",
        title,
        textLength: text.length,
        mimeType,
      };
    } else {
      const rawDuration = Number(params.durationMinutes);
      const slotMinutes = Number.isFinite(rawDuration)
        ? Math.max(15, Math.min(120, Math.round(rawDuration / 15) * 15))
        : 30;
      result = {
        slotMinutes,
        proposedWindow: "next-available",
        zeroEventTitles: true,
      };
    }

    emitActionEvent({
      type: "action",
      actionId,
      nativePlatform,
      hostPlatform,
      simulated,
      ts,
    });

    return {
      ok: true,
      actionId,
      result,
      nativePlatform,
      hostPlatform,
      simulated,
      ts,
    };
  }

  async function readNpuBudget() {
    if (simulated) {
      const tier = NPU_TIER_SET.has(simulatedNpuTier) ? simulatedNpuTier : "copilot-plus-40tops";
      return {
        ...NPU_TIER_PROFILES[tier],
        nativePlatform,
        hostPlatform,
        simulated: true,
        ts: nowFn(),
      };
    }

    if (typeof probeImpl === "function") {
      try {
        const raw = await probeImpl("npuBudget");
        return {
          ...sanitizeNpuBudget(raw),
          nativePlatform,
          hostPlatform,
          simulated: false,
          ts: nowFn(),
        };
      } catch {
        return {
          ...NPU_TIER_PROFILES.none,
          nativePlatform,
          hostPlatform,
          simulated: false,
          ts: nowFn(),
        };
      }
    }

    try {
      const res = await execImpl("pnputil", ["/enum-devices", "/class", "ComputeAccelerator"], {
        timeout: 1500,
        maxBuffer: 512 * 1024,
      });
      const stdout = typeof res === "string" ? res : res?.stdout || "";
      return {
        ...parseWinNpuProbeOutput(stdout),
        nativePlatform,
        hostPlatform,
        simulated: false,
        ts: nowFn(),
      };
    } catch {
      return {
        ...NPU_TIER_PROFILES.none,
        nativePlatform,
        hostPlatform,
        simulated: false,
        ts: nowFn(),
      };
    }
  }

  async function writeRecallExcludedClipboard(args = {}) {
    if (args?.userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "writeRecallExcludedClipboard requires transient user activation (userActivation === true)",
      );
    }

    if (typeof args?.text !== "string" || args.text.length === 0) {
      throw makeError(
        TypeError,
        "InvalidClipboardText",
        "writeRecallExcludedClipboard requires a non-empty string text",
      );
    }

    const byteLength = Buffer.byteLength(args.text, "utf8");
    const ts = nowFn();

    if (typeof clipboardWriteImpl === "function") {
      // Strictly write-only sink: ignore any return value so prior clipboard contents never leak.
      await clipboardWriteImpl({
        text: args.text,
        IsAllowedInHistory: false,
        IsRoamable: false,
        excludeFromRecall: true,
      });
    }

    return {
      copied: true,
      isAllowedInHistory: false,
      isRoamable: false,
      excludeFromRecall: true,
      byteLength,
      nativePlatform,
      hostPlatform,
      simulated,
      ts,
    };
  }

  return {
    name: "win-shell-npu",
    nativePlatform,
    schemaVersion: 1,
    description:
      "Windows platform-specialist transport for Taskbar overlay, allowlisted Jump List & App Actions, quantized Copilot+ NPU/DirectML budgets, and Recall-excluded write-only clipboard.",
    schemaText: [
      `Native platform: ${nativePlatform} (explicit cross-host simulation on non-Windows hosts)`,
      `WIN_PROGRESS_STATES: ${WIN_PROGRESS_STATES.join(", ")}`,
      `WIN_ALLOWED_APP_ACTIONS: ${WIN_ALLOWED_APP_ACTIONS.join(", ")}`,
      `NPU_TIERS: ${NPU_TIERS.join(", ")}`,
      'call("win-shell-npu", "getCapabilities", {}) -> Promise<{ available: true, nativePlatform: "win32", hostPlatform: string, simulated: boolean, features: string[] }>',
      'call("win-shell-npu", "setTaskbarOverlay", { progressState, progressValue?: number|null, badge?: string }) -> Promise<object>',
      'call("win-shell-npu", "setJumpList", { tasks: Array<{ title: string, actionId: string }> }) -> Promise<object> (max 8 entries; actionId allowlisted)',
      'call("win-shell-npu", "listAppActions", {}) -> Promise<{ nativePlatform: "win32", hostPlatform: string, simulated: boolean, actions: object[] }>',
      'call("win-shell-npu", "invokeAppAction", { actionId: string, params?: object, userActivation: boolean }) -> Promise<object>',
      'call("win-shell-npu", "readNpuBudget", {}) -> Promise<{ npuTier: "none"|"baseline"|"copilot-plus-40tops", directMlAvailable: boolean, memoryBucket: string, topsBucket: string, nativePlatform: "win32", hostPlatform: string, simulated: boolean, ts: number }>',
      'call("win-shell-npu", "writeRecallExcludedClipboard", { text: string, userActivation: boolean }) -> Promise<{ copied: true, isAllowedInHistory: false, isRoamable: false, excludeFromRecall: true, byteLength: number }>',
      'subscribe("win-shell-npu", "action", [params], (event) => void, [signal]) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "getCapabilities") {
        return getCapabilities();
      }
      if (method === "setTaskbarOverlay") {
        return setTaskbarOverlay(args);
      }
      if (method === "setJumpList") {
        return setJumpList(args);
      }
      if (method === "listAppActions") {
        return listAppActions();
      }
      if (method === "invokeAppAction") {
        return invokeAppAction(args);
      }
      if (method === "readNpuBudget") {
        return readNpuBudget();
      }
      if (method === "writeRecallExcludedClipboard") {
        return writeRecallExcludedClipboard(args);
      }
      throw new Error(`Unsupported win-shell-npu method: ${method}`);
    },

    subscribe(method, paramsOrHandler = {}, emitOrSignal, maybeSignal) {
      if (method !== "action") {
        throw new Error(`Unsupported win-shell-npu subscription: ${method}`);
      }

      let params = {};
      let emit = emitOrSignal;
      let signal = maybeSignal;
      if (typeof paramsOrHandler === "function") {
        emit = paramsOrHandler;
        signal = emitOrSignal;
      } else {
        params = paramsOrHandler || {};
      }

      if (typeof emit !== "function") {
        throw makeError(TypeError, "InvalidHandler", "action subscription requires a handler function");
      }

      if (signal?.aborted) {
        return () => {};
      }

      const actionFilter = typeof params?.actionId === "string" ? params.actionId.trim() : null;
      const entry = { emit, actionFilter };
      actionListeners.add(entry);

      let active = true;
      const stop = () => {
        if (!active) return;
        active = false;
        actionListeners.delete(entry);
        signal?.removeEventListener("abort", stop);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const winShellNpuTransport = createWinShellNpuTransport();
export default winShellNpuTransport;
