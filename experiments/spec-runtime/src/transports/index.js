import readline from "node:readline/promises";
import { bleGattTransport } from "./ble-gatt.js";
import { macosAmbientLightTransport } from "./macos-ambient-light.js";
import { macosHapticsTransport } from "./macos-haptics.js";
import { macosThermalTransport } from "./macos-thermal.js";

const DEFAULT_TRANSPORTS = [
  bleGattTransport,
  macosHapticsTransport,
  macosThermalTransport,
  macosAmbientLightTransport,
];

export class TransportRouter {
  constructor({
    transports = DEFAULT_TRANSPORTS,
    allowedOrigins = [],
    autoConsent = false,
    confirmConsent = null,
    onActivity = null,
    beforePrompt = null,
    afterPrompt = null,
  } = {}) {
    this.transports = new Map(transports.map((t) => [t.name, t]));
    this.allowedOrigins = new Set(allowedOrigins.map((o) => new URL(o).origin));
    this.autoConsent = autoConsent;
    this.confirmConsent = confirmConsent;
    this.onActivity = onActivity;
    this.beforePrompt = beforePrompt;
    this.afterPrompt = afterPrompt;
    this.grants = new Map(); // `${origin}::${transport}` -> { grantedAt, revoked }
    this.pendingPrompts = new Map();
    this.auditLog = [];
    this.activeSubscriptions = new Map();
  }

  getTransport(name) {
    return this.transports.get(name) || null;
  }

  getTransportSchema(name) {
    const t = this.getTransport(name);
    if (!t) return null;
    return { name: t.name, schemaVersion: t.schemaVersion, description: t.description, schemaText: t.schemaText };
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
    }));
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
      return true;
    }

    if (!this.pendingPrompts.has(key)) {
      const promptWork = (async () => {
        let allowed = false;
        this.onActivity?.({ kind: "consent-prompt", origin, transport: transportName });
        this.beforePrompt?.({ origin, transport: transportName });
        try {
          if (typeof this.confirmConsent === "function") {
            allowed = Boolean(await this.confirmConsent({ origin, transport: transportName }));
          } else if (process.stdin.isTTY) {
            const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            try {
              const ans = await rl.question(`\n[spec-runtime consent] Allow origin ${origin} to use host transport '${transportName}'? [y/N] `);
              allowed = /^y(es)?$/i.test(ans.trim());
            } finally {
              rl.close();
            }
          }
        } finally {
          this.afterPrompt?.({ origin, transport: transportName });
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
        this.pendingPrompts.delete(key);
      });
      this.pendingPrompts.set(key, promptWork);
    }

    return this.pendingPrompts.get(key);
  }

  revoke(origin, transportName) {
    const norm = new URL(origin).origin;
    const key = `${norm}::${transportName}`;
    this.grants.set(key, { granted: false, revoked: true, revokedAt: Date.now() });
    for (const [subId, entry] of this.activeSubscriptions) {
      if (entry.origin === norm && entry.transport === transportName) {
        entry.stop();
        this.activeSubscriptions.delete(subId);
      }
    }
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
      const result = await transport.call(method, params, { origin: cleanOrigin });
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
      const stopInner = transport.subscribe(method, params, emit, controller.signal);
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
    for (const entry of this.activeSubscriptions.values()) {
      try {
        entry.stop();
      } catch {}
    }
    this.activeSubscriptions.clear();
  }
}
