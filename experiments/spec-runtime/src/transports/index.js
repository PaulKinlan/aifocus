import readline from "node:readline/promises";
import { createTransportMiddleware, DEFAULT_TRACES_DIR } from "../transport-middleware.js";
import { bleGattTransport } from "./ble-gatt.js";
import { linuxPortalPipewireTransport } from "./linux-portal-pipewire.js";
import { macosAmbientLightTransport } from "./macos-ambient-light.js";
import { macosHapticsTransport } from "./macos-haptics.js";
import { macosThermalTransport } from "./macos-thermal.js";
import { osAcceleratorTransport } from "./os-accelerator.js";
import { osAppIntentsTransport } from "./os-app-intents.js";
import { osAudioStateTransport } from "./os-audio-state.js";
import { osBiometricsAttestTransport } from "./os-biometrics-attest.js";
import { osContinuityNetworkTransport } from "./os-continuity-network.js";
import { osDesktopShellTransport } from "./os-desktop-shell.js";
import { osDisplayGeometryTransport } from "./os-display-geometry.js";
import { osFileWorkspaceTransport } from "./os-file-workspace.js";
import { osLocalAiVisionTransport } from "./os-local-ai-vision.js";
import { osMdnsTransport } from "./os-mdns.js";
import { osPresenceTransport } from "./os-presence.js";
import { osSecurityDevicesTransport } from "./os-security-devices.js";
import { winShellNpuTransport } from "./win-shell-npu.js";

const DEFAULT_TRANSPORTS = [
  bleGattTransport,
  macosHapticsTransport,
  macosThermalTransport,
  macosAmbientLightTransport,
  osAcceleratorTransport,
  osPresenceTransport,
  osMdnsTransport,
  osAppIntentsTransport,
  osDisplayGeometryTransport,
  osAudioStateTransport,
  osBiometricsAttestTransport,
  osDesktopShellTransport,
  osLocalAiVisionTransport,
  osFileWorkspaceTransport,
  osContinuityNetworkTransport,
  osSecurityDevicesTransport,
  winShellNpuTransport,
  linuxPortalPipewireTransport,
];

const BUILTIN_TRANSPORT_NAMES = new Set(DEFAULT_TRANSPORTS.map((t) => t.name));

export class TransportRouter {
  constructor({
    transports = DEFAULT_TRANSPORTS,
    allowedOrigins = [],
    autoConsent = false,
    confirmConsent = null,
    onActivity = null,
    beforePrompt = null,
    afterPrompt = null,
    tracesDir = DEFAULT_TRACES_DIR,
    middleware = null,
  } = {}) {
    this.builtinTransportNames = new Set(BUILTIN_TRANSPORT_NAMES);
    this.runtimeTransports = new Set();
    this.transports = new Map(transports.map((t) => [t.name, t]));
    this.allowedOrigins = new Set(allowedOrigins.map((o) => new URL(o).origin));
    this.autoConsent = autoConsent;
    this.confirmConsent = confirmConsent;
    this.onActivity = onActivity;
    this.beforePrompt = beforePrompt;
    this.afterPrompt = afterPrompt;
    this.grants = new Map(); // `${origin}::${transport}` -> { granted, grantedAt, revoked }
    this.pendingPrompts = new Map();
    this.pendingPromptMeta = new Map();
    this.pendingResolvers = new Map();
    this.auditLog = [];
    this.activeSubscriptions = new Map();
    this.middleware = middleware || createTransportMiddleware({ tracesDir });
  }

  getTransport(name) {
    return this.transports.get(name) || null;
  }

  getTransportSchema(name) {
    const t = this.getTransport(name);
    if (!t) return null;
    return {
      name: t.name,
      schemaVersion: t.schemaVersion,
      description: t.description,
      schemaText: t.schemaText,
      runtimeSynthesized: this.runtimeTransports.has(t.name),
    };
  }

  listTransports() {
    return [...this.transports.keys()];
  }

  listTransportSchemas() {
    return [...this.transports.values()].map((t) => ({
      name: t.name,
      schemaVersion: t.schemaVersion,
      description: t.description,
      schemaText: t.schemaText,
      runtimeSynthesized: this.runtimeTransports.has(t.name),
    }));
  }

  registerTransport(transport, { runtimeSynthesized = false } = {}) {
    if (!transport || typeof transport !== "object") {
      throw new TypeError("registerTransport requires a transport object");
    }
    const name = typeof transport.name === "string" ? transport.name.trim() : "";
    if (!name) {
      throw new TypeError("registerTransport requires transport.name");
    }
    if (typeof transport.call !== "function") {
      throw new TypeError(`Transport '${name}' must implement call(method, params, meta)`);
    }
    if (this.builtinTransportNames.has(name)) {
      const err = new Error(`Cannot overwrite built-in transport '${name}'`);
      err.code = "BuiltInTransportConflict";
      throw err;
    }
    const previous = this.transports.get(name);
    if (previous && previous !== transport && typeof previous.close === "function") {
      try {
        previous.close();
      } catch {}
    }
    this.transports.set(name, transport);
    const isRuntime = Boolean(runtimeSynthesized || transport.runtimeSynthesized);
    if (isRuntime) {
      this.runtimeTransports.add(name);
    } else {
      this.runtimeTransports.delete(name);
    }
    this.onActivity?.({
      kind: "transport-registered",
      transport: name,
      runtimeSynthesized: isRuntime,
    });
    return this.getTransportSchema(name);
  }

  unregisterTransport(name) {
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanName) return false;
    if (this.builtinTransportNames.has(cleanName)) {
      const err = new Error(`Cannot unregister built-in transport '${cleanName}'`);
      err.code = "BuiltInTransportProtected";
      throw err;
    }
    const existing = this.transports.get(cleanName);
    if (!existing) return false;
    for (const [subId, entry] of [...this.activeSubscriptions.entries()]) {
      if (entry.transport === cleanName) {
        try {
          entry.stop();
        } catch {}
        this.activeSubscriptions.delete(subId);
      }
    }
    if (typeof existing.close === "function") {
      try {
        existing.close();
      } catch {}
    }
    this.transports.delete(cleanName);
    this.runtimeTransports.delete(cleanName);
    this.onActivity?.({
      kind: "transport-unregistered",
      transport: cleanName,
    });
    return true;
  }

  assertOriginAllowed(rawOrigin) {
    let origin;
    try {
      origin = new URL(rawOrigin).origin;
    } catch {
      const err = new Error(`OriginNotAllowed: invalid origin ${rawOrigin}`);
      err.code = "OriginNotAllowed";
      throw err;
    }
    if (this.allowedOrigins.size > 0 && !this.allowedOrigins.has(origin)) {
      const err = new Error(`OriginNotAllowed: ${origin} is not allowlisted`);
      err.code = "OriginNotAllowed";
      throw err;
    }
    return origin;
  }

  async requireConsent(origin, transportName) {
    const key = `${origin}::${transportName}`;
    const existing = this.grants.get(key);
    if (existing?.revoked) {
      const err = new Error(`ConsentRevoked: ${origin} -> ${transportName}`);
      err.code = "ConsentRevoked";
      throw err;
    }
    if (existing?.granted) return true;

    if (this.autoConsent) {
      this.grants.set(key, { granted: true, grantedAt: Date.now(), revoked: false });
      this.onActivity?.({ kind: "consent-auto-granted", origin, transport: transportName });
      return true;
    }

    if (!this.pendingPrompts.has(key)) {
      const ac = new AbortController();
      let settled = false;
      let cancelled = false;
      let cancelledEmitted = false;
      let resolveExternal;
      const externalDecision = new Promise((resolve) => {
        resolveExternal = resolve;
      });

      const finishExternal = (allowed) => {
        if (settled) return false;
        settled = true;
        if (!ac.signal.aborted) ac.abort();
        resolveExternal(Boolean(allowed));
        return true;
      };

      const finishCancelled = () => {
        if (settled) return false;
        settled = true;
        cancelled = true;
        if (!ac.signal.aborted) ac.abort();
        if (!cancelledEmitted) {
          cancelledEmitted = true;
          this.onActivity?.({ kind: "consent-cancelled", origin, transport: transportName });
        }
        resolveExternal(false);
        return true;
      };

      const metaEntry = {
        origin,
        transport: transportName,
        startedAt: Date.now(),
      };
      const resolverEntry = {
        origin,
        transport: transportName,
        resolve: finishExternal,
        rejectCancelled: finishCancelled,
        controller: ac,
      };

      this.pendingPromptMeta.set(key, metaEntry);
      this.pendingResolvers.set(key, resolverEntry);

      const promptWork = (async () => {
        let allowed = false;
        this.onActivity?.({ kind: "consent-prompt", origin, transport: transportName });
        this.beforePrompt?.({ origin, transport: transportName });
        try {
          const promptDecision = (async () => {
            try {
              if (typeof this.confirmConsent === "function") {
                return Boolean(await this.confirmConsent({ origin, transport: transportName, signal: ac.signal }));
              }
              if (process.stdin.isTTY) {
                const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
                try {
                  const ans = await rl.question(
                    `\n[spec-runtime consent] Allow origin ${origin} to use host transport '${transportName}'? [y/N] `,
                    { signal: ac.signal },
                  );
                  return /^y(es)?$/i.test(ans.trim());
                } finally {
                  rl.close();
                }
              }
              // Non-TTY with no confirmConsent callback: wait for browser UI / API resolution.
              return externalDecision;
            } catch {
              return externalDecision;
            }
          })();

          allowed = Boolean(await Promise.race([promptDecision, externalDecision]));
          settled = true;
          if (!ac.signal.aborted) ac.abort();
        } finally {
          this.afterPrompt?.({ origin, transport: transportName });
        }
        if (cancelled) {
          if (!cancelledEmitted) {
            cancelledEmitted = true;
            this.onActivity?.({ kind: "consent-cancelled", origin, transport: transportName });
          }
          const err = new Error("ConsentCancelled: page navigated before approval");
          err.code = "ConsentCancelled";
          throw err;
        }
        if (!allowed) {
          this.onActivity?.({ kind: "consent-denied", origin, transport: transportName });
          const err = new Error(`ConsentDenied: user refused ${transportName} for ${origin}`);
          err.code = "ConsentDenied";
          throw err;
        }
        this.grants.set(key, { granted: true, grantedAt: Date.now(), revoked: false });
        this.onActivity?.({ kind: "consent-granted", origin, transport: transportName });
        return true;
      })().finally(() => {
        if (this.pendingPrompts.get(key) === promptWork) this.pendingPrompts.delete(key);
        if (this.pendingPromptMeta.get(key) === metaEntry) this.pendingPromptMeta.delete(key);
        if (this.pendingResolvers.get(key) === resolverEntry) this.pendingResolvers.delete(key);
      });
      this.pendingPrompts.set(key, promptWork);
    }

    return this.pendingPrompts.get(key);
  }

  cancelPendingConsent(origin) {
    let normOrigin;
    try {
      normOrigin = new URL(origin).origin;
    } catch {
      return 0;
    }
    let count = 0;
    for (const [key, entry] of [...this.pendingResolvers.entries()]) {
      if (entry.origin !== normOrigin) continue;
      this.pendingPrompts.delete(key);
      this.pendingPromptMeta.delete(key);
      this.pendingResolvers.delete(key);
      if (entry.rejectCancelled()) {
        count += 1;
      }
    }
    return count;
  }

  setAutoConsent(enabled) {
    this.autoConsent = Boolean(enabled);
    if (this.autoConsent) {
      for (const [key, entry] of [...this.pendingResolvers.entries()]) {
        this.grants.set(key, { granted: true, grantedAt: Date.now(), revoked: false });
        entry.resolve(true);
      }
    }
    const snap = this.getPermissionsSnapshot();
    this.onActivity?.({
      kind: "auto-consent-changed",
      autoConsent: this.autoConsent,
      grants: snap.grants,
    });
    return snap;
  }

  resolvePendingConsent(origin, transportName, allowed) {
    const norm = new URL(origin).origin;
    const key = `${norm}::${transportName}`;
    const entry = this.pendingResolvers.get(key);
    if (!entry) return false;
    return entry.resolve(Boolean(allowed));
  }

  grant(origin, transportName) {
    const norm = new URL(origin).origin;
    const key = `${norm}::${transportName}`;
    this.grants.set(key, { granted: true, grantedAt: Date.now(), revoked: false });
    const pending = this.pendingResolvers.get(key);
    if (pending) {
      pending.resolve(true);
    } else {
      this.onActivity?.({ kind: "consent-granted", origin: norm, transport: transportName });
    }
    return this.getPermissionsSnapshot();
  }

  revoke(origin, transportName) {
    const norm = new URL(origin).origin;
    const key = `${norm}::${transportName}`;
    this.grants.set(key, { granted: false, revoked: true, revokedAt: Date.now() });
    const pending = this.pendingResolvers.get(key);
    if (pending) {
      pending.resolve(false);
    }
    for (const [subId, entry] of this.activeSubscriptions) {
      if (entry.origin === norm && entry.transport === transportName) {
        entry.stop();
        this.activeSubscriptions.delete(subId);
      }
    }
    this.onActivity?.({ kind: "consent-revoked", origin: norm, transport: transportName });
  }

  getPermissionsSnapshot() {
    return {
      autoConsent: this.autoConsent,
      allowedOrigins: [...this.allowedOrigins],
      grants: [...this.grants.entries()].map(([key, val]) => {
        const idx = key.lastIndexOf("::");
        const origin = idx >= 0 ? key.slice(0, idx) : key;
        const transport = idx >= 0 ? key.slice(idx + 2) : "";
        return { origin, transport, ...val };
      }),
      pending: [...this.pendingPromptMeta.values()],
      transports: this.listTransportSchemas(),
    };
  }

  #audit(entry) {
    this.auditLog.push({ ts: Date.now(), ...entry });
    if (this.auditLog.length > 500) this.auditLog.shift();
  }

  async call(origin, transportName, method, params = {}) {
    const cleanOrigin = this.assertOriginAllowed(origin);
    const transport = this.getTransport(transportName);
    if (!transport || typeof transport.call !== "function") {
      throw new Error(`Unknown transport '${transportName}'`);
    }
    try {
      await this.requireConsent(cleanOrigin, transportName);
      const result = await this.middleware.interceptCall(
        { origin: cleanOrigin, transport: transportName, method, params },
        () => transport.call(method, params, { origin: cleanOrigin }),
      );
      this.#audit({ origin: cleanOrigin, transport: transportName, method, ok: true });
      this.onActivity?.({ kind: "rpc-call", origin: cleanOrigin, transport: transportName, method, ok: true });
      return result;
    } catch (err) {
      this.#audit({ origin: cleanOrigin, transport: transportName, method, ok: false, error: err?.code || err?.message });
      this.onActivity?.({ kind: "rpc-error", origin: cleanOrigin, transport: transportName, method, ok: false, error: err?.code || err?.message });
      throw err;
    }
  }

  async subscribe(origin, subId, transportName, method, params = {}, emit) {
    const cleanOrigin = this.assertOriginAllowed(origin);
    const transport = this.getTransport(transportName);
    if (!transport || typeof transport.subscribe !== "function") {
      throw new Error(`Transport '${transportName}' does not support subscriptions`);
    }
    try {
      await this.requireConsent(cleanOrigin, transportName);
      const controller = new AbortController();
      const stopInner = await this.middleware.interceptSubscribe(
        { origin: cleanOrigin, transport: transportName, method, params, emit, signal: controller.signal },
        (wrappedEmit, signal) => transport.subscribe(method, params, wrappedEmit, signal),
      );
      const stop = () => {
        if (!controller.signal.aborted) controller.abort();
        if (typeof stopInner === "function") stopInner();
        this.activeSubscriptions.delete(subId);
      };
      this.activeSubscriptions.set(subId, { origin: cleanOrigin, transport: transportName, stop });
      this.#audit({ origin: cleanOrigin, transport: transportName, method: `subscribe:${method}`, ok: true });
      this.onActivity?.({ kind: "subscribe", origin: cleanOrigin, transport: transportName, method, ok: true });
      return stop;
    } catch (err) {
      this.#audit({ origin: cleanOrigin, transport: transportName, method: `subscribe:${method}`, ok: false, error: err?.code || err?.message });
      this.onActivity?.({ kind: "rpc-error", origin: cleanOrigin, transport: transportName, method, ok: false, error: err?.code || err?.message });
      throw err;
    }
  }

  unsubscribe(subId) {
    const entry = this.activeSubscriptions.get(subId);
    if (!entry) return false;
    entry.stop();
    this.activeSubscriptions.delete(subId);
    return true;
  }

  closeAll() {
    for (const entry of [...this.pendingResolvers.values()]) {
      try {
        entry.resolve(false);
      } catch {}
    }
    for (const entry of this.activeSubscriptions.values()) {
      try {
        entry.stop();
      } catch {}
    }
    this.activeSubscriptions.clear();
  }
}
