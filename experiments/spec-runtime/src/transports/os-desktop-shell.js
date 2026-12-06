export const RESERVED_OS_HOTKEYS = Object.freeze([
  "Cmd+Q",
  "Cmd+Tab",
  "Cmd+Space",
  "Cmd+W",
  "Cmd+H",
  "Cmd+M",
  "Cmd+Opt+Esc",
  "Cmd+Ctrl+Q",
  "Cmd+Shift+Q",
  "Alt+F4",
  "Alt+Tab",
  "Ctrl+Alt+Delete",
  "Ctrl+Alt+Del",
  "Ctrl+Shift+Esc",
  "Super+L",
  "Super+D",
  "Super+Tab",
]);

export const NOTIFICATION_URGENCIES = Object.freeze(["low", "normal", "critical"]);
export const MAX_REGISTERED_HOTKEYS = 16;
export const MAX_NOTIFICATION_TITLE_LEN = 120;
export const MAX_NOTIFICATION_BODY_LEN = 500;
export const MAX_BADGE_LABEL_LEN = 32;

const MAX_RECENT_NOTIFICATIONS = 50;
const MAX_ACCELERATOR_LEN = 64;
const MAX_HOTKEY_ID_LEN = 64;
const SAFE_HOTKEY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const URGENCY_SET = new Set(NOTIFICATION_URGENCIES);

const MODIFIER_ORDER = Object.freeze(["Cmd", "Ctrl", "Alt", "Shift", "Super"]);
const MODIFIER_ALIASES = Object.freeze({
  cmd: "Cmd",
  command: "Cmd",
  meta: "Cmd",
  "⌘": "Cmd",
  ctrl: "Ctrl",
  control: "Ctrl",
  "⌃": "Ctrl",
  cmdorctrl: "CmdOrCtrl",
  commandorcontrol: "CmdOrCtrl",
  alt: "Alt",
  opt: "Alt",
  option: "Alt",
  "⌥": "Alt",
  shift: "Shift",
  "⇧": "Shift",
  super: "Super",
  win: "Super",
  windows: "Super",
  gui: "Super",
});

const KEY_ALIASES = Object.freeze({
  space: "Space",
  spacebar: "Space",
  tab: "Tab",
  enter: "Enter",
  return: "Enter",
  esc: "Esc",
  escape: "Esc",
  del: "Delete",
  delete: "Delete",
  backspace: "Backspace",
  up: "Up",
  arrowup: "Up",
  down: "Down",
  arrowdown: "Down",
  left: "Left",
  arrowleft: "Left",
  right: "Right",
  arrowright: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  insert: "Insert",
  plus: "Plus",
  minus: "Minus",
});

/**
 * Create a structured error with a stable `.code` property.
 *
 * @param {ErrorConstructor | TypeErrorConstructor | RangeErrorConstructor} Ctor
 * @param {string} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

/**
 * Normalize a desktop accelerator string case-insensitively into a canonical form.
 * Handles modifier aliases (`Command`/`Cmd`/`Meta` -> `Cmd`, `Opt`/`Option`/`Alt` -> `Alt`,
 * `Control`/`Ctrl` -> `Ctrl`, `CmdOrCtrl`/`CommandOrControl` -> `Cmd` on `darwin` or `Ctrl`
 * on non-`darwin`, `Win`/`Windows`/`Super` -> `Super`), key aliases (`Del`/`Delete` -> `Delete`),
 * and deterministic modifier ordering.
 *
 * @param {unknown} rawAccelerator
 * @param {{ platform?: string }} [options]
 * @returns {string}
 */
export function normalizeAccelerator(rawAccelerator, { platform = process.platform } = {}) {
  if (typeof rawAccelerator !== "string") {
    throw makeError(TypeError, "InvalidHotkey", "accelerator must be a non-empty string");
  }
  const trimmed = rawAccelerator.trim();
  if (!trimmed || trimmed.length > MAX_ACCELERATOR_LEN || CONTROL_CHAR_RE.test(trimmed)) {
    throw makeError(TypeError, "InvalidHotkey", `Malformed accelerator '${trimmed}'`);
  }

  const rawParts = trimmed.split("+");
  if (rawParts.length < 2) {
    throw makeError(
      TypeError,
      "InvalidHotkey",
      `Global hotkey '${trimmed}' must include at least one modifier and one primary key`,
    );
  }

  const modifiers = new Set();
  let primaryKey = null;

  for (const part of rawParts) {
    const token = part.trim();
    if (!token) {
      throw makeError(TypeError, "InvalidHotkey", `Empty key token in accelerator '${trimmed}'`);
    }
    const lower = token.toLowerCase();
    const rawMod = MODIFIER_ALIASES[lower];
    if (rawMod) {
      const mod = rawMod === "CmdOrCtrl" ? (platform === "darwin" ? "Cmd" : "Ctrl") : rawMod;
      if (modifiers.has(mod)) {
        throw makeError(TypeError, "InvalidHotkey", `Duplicate modifier '${mod}' in accelerator '${trimmed}'`);
      }
      modifiers.add(mod);
      continue;
    }

    if (primaryKey !== null) {
      throw makeError(
        TypeError,
        "InvalidHotkey",
        `Accelerator '${trimmed}' may only contain one primary key`,
      );
    }

    if (KEY_ALIASES[lower]) {
      primaryKey = KEY_ALIASES[lower];
    } else if (/^[a-z0-9]$/i.test(token)) {
      primaryKey = token.toUpperCase();
    } else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) {
      primaryKey = token.toUpperCase();
    } else {
      throw makeError(TypeError, "InvalidHotkey", `Unsupported key token '${token}' in accelerator '${trimmed}'`);
    }
  }

  if (modifiers.size === 0 || primaryKey === null) {
    throw makeError(
      TypeError,
      "InvalidHotkey",
      `Global hotkey '${trimmed}' must include at least one modifier and one primary key`,
    );
  }

  const orderedModifiers = MODIFIER_ORDER.filter((m) => modifiers.has(m));
  return `${orderedModifiers.join("+")}+${primaryKey}`;
}

const RESERVED_NORMALIZED_SET = new Set(RESERVED_OS_HOTKEYS.map((accel) => normalizeAccelerator(accel)));

/**
 * Return true if the given accelerator string normalizes to a reserved OS hotkey.
 *
 * @param {string} rawAccelerator
 * @param {{ platform?: string }} [options]
 * @returns {boolean}
 */
export function isReservedHotkey(rawAccelerator, options) {
  return RESERVED_NORMALIZED_SET.has(normalizeAccelerator(rawAccelerator, options));
}

/**
 * Trigger a simulated hotkey press on an `os-desktop-shell` transport instance.
 *
 * @param {{ simulateHotkeyPress: (target: string | { id?: string, accelerator?: string }) => object }} transport
 * @param {string | { id?: string, accelerator?: string }} target
 * @returns {object}
 */
export function simulateHotkeyPress(transport, target) {
  if (!transport || typeof transport.simulateHotkeyPress !== "function") {
    throw new TypeError("transport must provide simulateHotkeyPress()");
  }
  return transport.simulateHotkeyPress(target);
}

/**
 * Create an `os-desktop-shell` host transport managing dock progress, badge label,
 * guarded global hotkeys, and deterministic in-process native notification state.
 *
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {() => number} [options.nowFn]
 * @param {number} [options.maxHotkeys]
 */
export function createOsDesktopShellTransport({
  platform = process.platform,
  nowFn = () => Date.now(),
  maxHotkeys = MAX_REGISTERED_HOTKEYS,
} = {}) {
  const numericMaxHotkeys = Number(maxHotkeys);
  const effectiveMaxHotkeys =
    Number.isFinite(numericMaxHotkeys) && numericMaxHotkeys >= 1
      ? Math.floor(numericMaxHotkeys)
      : MAX_REGISTERED_HOTKEYS;

  let dockProgress = null;
  let badgeLabel = null;
  let nextHotkeySeq = 0;
  let nextNotificationSeq = 0;

  const hotkeysById = new Map();
  const hotkeysByAccel = new Map();
  const recentNotifications = [];
  const hotkeySubscribers = new Set();
  const notificationSubscribers = new Set();

  function emitToSet(subscribers, event) {
    let delivered = 0;
    for (const sub of [...subscribers]) {
      if (sub.filterId && event.id !== sub.filterId) continue;
      if (sub.filterAccelerator && event.accelerator !== sub.filterAccelerator) continue;
      delivered += 1;
      try {
        sub.emit({ ...event });
      } catch {
        // Isolate subscriber exceptions so remaining listeners still receive events.
      }
    }
    return delivered;
  }

  async function getShellState() {
    return {
      available: true,
      platform,
      dockProgress,
      badgeLabel,
      registeredHotkeys: [...hotkeysById.values()].map((h) => ({ ...h })),
      recentNotifications: recentNotifications.map((n) => ({ ...n })),
    };
  }

  async function setDockProgress(args = {}) {
    if (!args || typeof args !== "object") {
      throw makeError(RangeError, "InvalidDockProgress", "progress must be null or a finite number in [0, 1]");
    }

    const hasProgress = Object.prototype.hasOwnProperty.call(args, "progress");
    const hasBadge = Object.prototype.hasOwnProperty.call(args, "badge");

    if (hasProgress || !hasBadge) {
      const { progress } = args;
      if (progress !== null) {
        if (typeof progress !== "number" || !Number.isFinite(progress) || progress < 0 || progress > 1) {
          throw makeError(
            RangeError,
            "InvalidDockProgress",
            `progress must be null or a finite number in [0, 1]; received ${String(progress)}`,
          );
        }
      }
      dockProgress = progress;
    }

    if (hasBadge) {
      const { badge } = args;
      if (badge === null || badge === "") {
        badgeLabel = null;
      } else if (typeof badge === "string" || typeof badge === "number") {
        const text = String(badge).trim();
        if (CONTROL_CHAR_RE.test(text)) {
          throw makeError(TypeError, "InvalidBadgeLabel", "badge must not contain control characters");
        }
        if (text.length > MAX_BADGE_LABEL_LEN) {
          throw makeError(
            RangeError,
            "InvalidBadgeLabel",
            `badge exceeds maximum length of ${MAX_BADGE_LABEL_LEN} characters`,
          );
        }
        badgeLabel = text || null;
      } else {
        throw makeError(TypeError, "InvalidBadgeLabel", "badge must be null, a string, or a number");
      }
    }

    return {
      ok: true,
      dockProgress,
      badgeLabel,
      updatedAt: Number(nowFn()),
    };
  }

  async function registerGlobalHotkey(args = {}) {
    if (!args || typeof args !== "object") {
      throw makeError(TypeError, "InvalidHotkey", "registerGlobalHotkey requires an arguments object");
    }

    const normalized = normalizeAccelerator(args.accelerator, { platform });
    if (RESERVED_NORMALIZED_SET.has(normalized)) {
      throw makeError(
        Error,
        "ReservedHotkeyError",
        `Accelerator '${normalized}' is reserved by the operating system and cannot be registered`,
      );
    }

    let hotkeyId;
    if (args.id !== undefined && args.id !== null) {
      if (typeof args.id !== "string") {
        throw makeError(TypeError, "InvalidHotkey", "hotkey id must be a non-empty string");
      }
      const trimmedId = args.id.trim();
      if (!trimmedId || trimmedId.length > MAX_HOTKEY_ID_LEN || !SAFE_HOTKEY_ID_RE.test(trimmedId)) {
        throw makeError(TypeError, "InvalidHotkey", `Malformed hotkey id '${trimmedId}'`);
      }
      hotkeyId = trimmedId;
    } else {
      nextHotkeySeq += 1;
      hotkeyId = `hotkey_${nextHotkeySeq}`;
    }

    if (hotkeysById.has(hotkeyId)) {
      throw makeError(Error, "DuplicateHotkeyId", `Hotkey id '${hotkeyId}' is already registered`);
    }
    if (hotkeysByAccel.has(normalized)) {
      throw makeError(
        Error,
        "DuplicateHotkeyAccelerator",
        `Accelerator '${normalized}' is already registered`,
      );
    }
    if (hotkeysById.size >= effectiveMaxHotkeys) {
      throw makeError(
        RangeError,
        "HotkeyLimitExceeded",
        `Cannot register more than ${effectiveMaxHotkeys} global hotkeys`,
      );
    }

    const entry = {
      id: hotkeyId,
      accelerator: normalized,
      registeredAt: Number(nowFn()),
    };
    hotkeysById.set(hotkeyId, entry);
    hotkeysByAccel.set(normalized, entry);

    return {
      ok: true,
      ...entry,
    };
  }

  async function unregisterGlobalHotkey(args = {}) {
    if (!args || typeof args !== "object") {
      throw makeError(TypeError, "InvalidHotkey", "unregisterGlobalHotkey requires { id } or { accelerator }");
    }

    let entry = null;
    let normalized = null;
    const requestedId = typeof args.id === "string" ? args.id.trim() : "";

    if (requestedId) {
      entry = hotkeysById.get(requestedId) || null;
    } else if (args.accelerator !== undefined) {
      normalized = normalizeAccelerator(args.accelerator, { platform });
      entry = hotkeysByAccel.get(normalized) || null;
    } else {
      throw makeError(TypeError, "InvalidHotkey", "unregisterGlobalHotkey requires { id } or { accelerator }");
    }

    if (!entry) {
      return {
        ok: true,
        removed: false,
        id: requestedId || null,
        accelerator: normalized,
      };
    }

    hotkeysById.delete(entry.id);
    hotkeysByAccel.delete(entry.accelerator);

    return {
      ok: true,
      removed: true,
      id: entry.id,
      accelerator: entry.accelerator,
    };
  }

  async function postNativeNotification(args = {}) {
    if (!args || typeof args !== "object") {
      throw makeError(TypeError, "InvalidNotification", "postNativeNotification requires an arguments object");
    }

    if (typeof args.title !== "string") {
      throw makeError(TypeError, "InvalidNotification", "notification title must be a non-empty string");
    }
    const title = args.title.trim();
    if (!title) {
      throw makeError(TypeError, "InvalidNotification", "notification title must not be empty");
    }
    if (title.includes("\0")) {
      throw makeError(TypeError, "InvalidNotification", "notification title must not contain NUL bytes");
    }
    if (title.length > MAX_NOTIFICATION_TITLE_LEN) {
      throw makeError(
        RangeError,
        "InvalidNotification",
        `notification title exceeds maximum length of ${MAX_NOTIFICATION_TITLE_LEN} characters`,
      );
    }

    let body = "";
    if (args.body !== undefined && args.body !== null) {
      if (typeof args.body !== "string") {
        throw makeError(TypeError, "InvalidNotification", "notification body must be a string");
      }
      if (args.body.includes("\0")) {
        throw makeError(TypeError, "InvalidNotification", "notification body must not contain NUL bytes");
      }
      if (args.body.length > MAX_NOTIFICATION_BODY_LEN) {
        throw makeError(
          RangeError,
          "InvalidNotification",
          `notification body exceeds maximum length of ${MAX_NOTIFICATION_BODY_LEN} characters`,
        );
      }
      body = args.body;
    }

    let urgency = "normal";
    if (args.urgency !== undefined && args.urgency !== null) {
      if (typeof args.urgency !== "string" || !URGENCY_SET.has(args.urgency.toLowerCase())) {
        throw makeError(
          TypeError,
          "InvalidNotification",
          `notification urgency must be one of: ${NOTIFICATION_URGENCIES.join(", ")}`,
        );
      }
      urgency = args.urgency.toLowerCase();
    }

    const silent = Boolean(args.silent);
    nextNotificationSeq += 1;

    const entry = {
      id: `notif_${nextNotificationSeq}`,
      title,
      body,
      urgency,
      silent,
      postedAt: Number(nowFn()),
    };

    recentNotifications.push(entry);
    if (recentNotifications.length > MAX_RECENT_NOTIFICATIONS) {
      recentNotifications.shift();
    }

    emitToSet(notificationSubscribers, { type: "notification", ...entry });

    return {
      ok: true,
      notification: { ...entry },
    };
  }

  /**
   * Simulate a registered hotkey activation and dispatch it to active `"hotkey"` subscribers.
   *
   * @param {string | { id?: string, accelerator?: string }} target
   * @returns {{ triggered: boolean, matched: boolean, deliveredTo: number, event: object | null }}
   */
  function triggerHotkey(target) {
    let entry = null;
    if (typeof target === "string") {
      entry = hotkeysById.get(target.trim()) || null;
      if (!entry) {
        try {
          entry = hotkeysByAccel.get(normalizeAccelerator(target, { platform })) || null;
        } catch {
          entry = null;
        }
      }
    } else if (target && typeof target === "object") {
      if (typeof target.id === "string" && target.id.trim()) {
        entry = hotkeysById.get(target.id.trim()) || null;
      } else if (typeof target.accelerator === "string") {
        try {
          entry = hotkeysByAccel.get(normalizeAccelerator(target.accelerator, { platform })) || null;
        } catch {
          entry = null;
        }
      }
    }

    if (!entry) {
      return { triggered: false, matched: false, deliveredTo: 0, event: null };
    }

    const event = {
      type: "hotkey",
      id: entry.id,
      accelerator: entry.accelerator,
      triggeredAt: Number(nowFn()),
    };
    const deliveredTo = emitToSet(hotkeySubscribers, event);
    return {
      triggered: true,
      matched: true,
      deliveredTo,
      event,
    };
  }

  /**
   * Subscribe to `"hotkey"` or `"notification"` events.
   * Supports both direct `subscribe(channel, handler, signal?)` and router-style
   * `subscribe(channel, params, emit, signal)`.
   *
   * @param {"hotkey" | "notification"} method
   * @param {Function | object} paramsOrEmit
   * @param {Function | AbortSignal} [maybeEmit]
   * @param {AbortSignal} [maybeSignal]
   * @returns {() => void}
   */
  function subscribe(method, paramsOrEmit, maybeEmit, maybeSignal) {
    if (method !== "hotkey" && method !== "notification") {
      throw new Error(`Unsupported os-desktop-shell subscription: ${method}`);
    }

    let params = {};
    let emit;
    let signal;

    if (typeof paramsOrEmit === "function") {
      emit = paramsOrEmit;
      signal = maybeEmit;
    } else {
      params = paramsOrEmit && typeof paramsOrEmit === "object" ? paramsOrEmit : {};
      emit = maybeEmit;
      signal = maybeSignal;
    }

    if (typeof emit !== "function") {
      throw new TypeError("subscribe requires a callback handler function");
    }
    if (signal?.aborted) {
      return () => {};
    }

    const filterId = typeof params.id === "string" && params.id.trim() ? params.id.trim() : null;
    const filterAccelerator =
      typeof params.accelerator === "string" && params.accelerator.trim()
        ? normalizeAccelerator(params.accelerator, { platform })
        : null;

    const targetSet = method === "hotkey" ? hotkeySubscribers : notificationSubscribers;
    const record = { emit, filterId, filterAccelerator };
    targetSet.add(record);

    let active = true;
    const stop = () => {
      if (!active) return;
      active = false;
      targetSet.delete(record);
      signal?.removeEventListener("abort", stop);
    };
    signal?.addEventListener("abort", stop, { once: true });
    return stop;
  }

  return {
    name: "os-desktop-shell",
    schemaVersion: 1,
    description:
      "Desktop shell integration transport for dock progress/badges, OS-reserved-safe global hotkeys, and validated in-process native notifications.",
    schemaText: [
      'call("os-desktop-shell", "getShellState", {})',
      "  -> Promise<{ available: true, platform: string, dockProgress: number | null, badgeLabel: string | null, registeredHotkeys: Array<{ id, accelerator, registeredAt }>, recentNotifications: Array<{ id, title, body, urgency, silent, postedAt }> }>",
      'call("os-desktop-shell", "setDockProgress", { progress: number | null, badge?: string | null })',
      "  -> Promise<{ ok: true, dockProgress: number | null, badgeLabel: string | null, updatedAt: number }> (progress must be null or in [0, 1])",
      'call("os-desktop-shell", "registerGlobalHotkey", { accelerator: string, id?: string })',
      "  -> Promise<{ ok: true, id: string, accelerator: string, registeredAt: number }> (rejects RESERVED_OS_HOTKEYS with ReservedHotkeyError)",
      'call("os-desktop-shell", "unregisterGlobalHotkey", { accelerator?: string, id?: string })',
      "  -> Promise<{ ok: true, removed: boolean, id: string | null, accelerator: string | null }>",
      'call("os-desktop-shell", "triggerHotkey", { id?: string, accelerator?: string })',
      "  -> Promise<{ ok: boolean, triggered: boolean, matched: boolean, deliveredTo: number, id?: string, accelerator?: string, triggeredAt?: number, event: { type: 'hotkey', id: string, accelerator: string, triggeredAt: number } | null }>",
      'call("os-desktop-shell", "postNativeNotification", { title: string, body?: string, urgency?: "low"|"normal"|"critical", silent?: boolean })',
      "  -> Promise<{ ok: true, notification: { id, title, body, urgency, silent, postedAt } }>",
      'subscribe("os-desktop-shell", "hotkey" | "notification", handler) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "getShellState") {
        return getShellState();
      }
      if (method === "setDockProgress") {
        return setDockProgress(args);
      }
      if (method === "registerGlobalHotkey") {
        return registerGlobalHotkey(args);
      }
      if (method === "unregisterGlobalHotkey") {
        return unregisterGlobalHotkey(args);
      }
      if (method === "triggerHotkey") {
        const res = triggerHotkey(args);
        if (!res.matched) {
          return {
            ok: false,
            triggered: false,
            matched: false,
            deliveredTo: 0,
            event: null,
          };
        }
        return {
          ok: true,
          ...res.event,
          triggered: res.triggered,
          matched: res.matched,
          deliveredTo: res.deliveredTo,
          event: res.event,
        };
      }
      if (method === "postNativeNotification") {
        return postNativeNotification(args);
      }
      throw new Error(`Unsupported os-desktop-shell method: ${method}`);
    },

    subscribe,
    simulateHotkeyPress: triggerHotkey,
  };
}

export const osDesktopShellTransport = createOsDesktopShellTransport();
export default osDesktopShellTransport;
