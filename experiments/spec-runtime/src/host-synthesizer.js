import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {
  createHostPrimitiveContext,
  DEFAULT_RUNTIME_TRANSPORTS_DIR,
} from "./host-primitives.js";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";

export const HOST_TRANSPORT_NAME_RE = /^host-[a-z0-9][a-z0-9-]{1,48}$/;

const MAX_SOURCE_BYTES = 128 * 1024;
const DEFAULT_TEST_PLATFORMS = Object.freeze(["darwin", "win32", "linux"]);

function makeCodedError(Ctor, code, message, extra = null) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  if (extra && typeof extra === "object") {
    Object.assign(err, extra);
  }
  return err;
}

export function validateHostTransportName(name) {
  const clean = typeof name === "string" ? name.trim() : "";
  if (!HOST_TRANSPORT_NAME_RE.test(clean)) {
    throw makeCodedError(
      TypeError,
      "InvalidHostTransportName",
      `Transport name '${String(name)}' must match /^host-[a-z0-9][a-z0-9-]{1,48}$/`,
    );
  }
  return clean;
}

const AUDIT_FORBIDDEN_RULES = Object.freeze([
  { rule: "require-call", pattern: /\brequire\s*\(/, message: "Dynamic CommonJS require() is forbidden" },
  { rule: "dynamic-import", pattern: /\bimport\s*\(/, message: "Dynamic import() is forbidden" },
  { rule: "static-import", pattern: /(?:^|[\r\n;])\s*import\s+(?:[\s\S]{0,120}\bfrom\b|['"])/, message: "Static ES module import is forbidden inside sandboxed factory" },
  { rule: "process-access", pattern: /\bprocess\b/, message: "Access to Node process global is forbidden" },
  { rule: "child-process", pattern: /\bchild_process\b/, message: "Reference to child_process is forbidden" },
  { rule: "node-fs", pattern: /\bnode:fs\b/, message: "Reference to node:fs is forbidden" },
  { rule: "node-net", pattern: /\bnode:net\b/, message: "Reference to node:net is forbidden" },
  { rule: "node-http", pattern: /\bnode:https?\b/, message: "Reference to node:http(s) is forbidden" },
  { rule: "node-builtin", pattern: /\bnode:(?:child_process|vm|worker_threads|os|dgram|tls|dns|cluster|inspector|module)\b/, message: "Reference to Node built-in module is forbidden" },
  { rule: "fetch-call", pattern: /\bfetch\s*\(/, message: "Direct network fetch() is forbidden" },
  { rule: "eval-call", pattern: /\beval\s*\(/, message: "Dynamic eval() is forbidden" },
  { rule: "function-ctor", pattern: /\bFunction\s*\(/, message: "Dynamic Function() constructor is forbidden" },
  { rule: "globalThis-access", pattern: /\bglobalThis\b/, message: "Reference to globalThis is forbidden" },
  { rule: "proto-access", pattern: /\b__proto__\b/, message: "Prototype mutation via __proto__ is forbidden" },
  {
    rule: "constructor-escape",
    pattern: /\bconstructor\s*(?:\.\s*constructor|\[\s*['"`]constructor['"`]\s*\])/,
    message: "Sandbox escape via constructor.constructor is forbidden",
  },
]);

export function auditHostTransportSource(code) {
  if (typeof code !== "string" || !code.trim()) {
    return {
      ok: false,
      violations: [
        {
          rule: "empty-source",
          message: "Host transport source code must be a non-empty string",
        },
      ],
    };
  }

  const violations = [];
  const bytes = Buffer.byteLength(code, "utf8");
  if (bytes > MAX_SOURCE_BYTES) {
    violations.push({
      rule: "source-too-large",
      message: `Host transport source (${bytes} bytes) exceeds ${MAX_SOURCE_BYTES} byte limit`,
    });
  }

  for (const item of AUDIT_FORBIDDEN_RULES) {
    if (item.pattern.test(code)) {
      violations.push({
        rule: item.rule,
        message: item.message,
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

function buildBatteryHealthCode(transportName = "host-battery-health", descriptionOverride = "") {
  const desc =
    descriptionOverride ||
    "Cross-platform quantized battery health, cycle-count bucket, and charging condition transport.";
  return `(ctx) => {
  const HEALTH_BUCKETS = [50, 60, 70, 75, 80, 85, 90, 95, 100];
  const CYCLE_BUCKETS = [0, 50, 100, 250, 500, 750, 1000];

  function classifyCondition(healthPercent) {
    if (typeof healthPercent !== "number") return "unknown";
    if (healthPercent >= 85) return "normal";
    if (healthPercent >= 75) return "service-recommended";
    return "degraded";
  }

  async function readBatteryHealth() {
    const measuredAt = Date.now();
    const osName = ctx.platform.os;

    if (ctx.platform.isDarwin) {
      try {
        const res = await ctx.runAllowlistedCli("ioreg", ["-rn", "AppleSmartBattery"]);
        const out = res.stdout || "";
        const cycleMatch = /"CycleCount"\\s*=\\s*(\\d+)/.exec(out);
        const designMatch = /"DesignCapacity"\\s*=\\s*(\\d+)/.exec(out);
        const maxMatch = /"(?:AppleRawMaxCapacity|NominalChargeCapacity|MaxCapacity)"\\s*=\\s*(\\d+)/.exec(out);
        const chargingMatch = /"IsCharging"\\s*=\\s*(Yes|No|true|false)/i.exec(out);
        const externalMatch = /"ExternalConnected"\\s*=\\s*(Yes|No|true|false)/i.exec(out);
        const designCap = designMatch ? Number(designMatch[1]) : 0;
        const maxCap = maxMatch ? Number(maxMatch[1]) : 0;
        const rawHealth = designCap > 0 && maxCap > 0 ? Math.min(100, Math.round((maxCap / designCap) * 100)) : 90;
        const rawCycles = cycleMatch ? Number(cycleMatch[1]) : 0;
        const healthPercent = ctx.quantize(rawHealth, HEALTH_BUCKETS);
        const cycleCountBucket = ctx.quantize(rawCycles, CYCLE_BUCKETS);
        const charging = chargingMatch ? /^(?:yes|true)$/i.test(chargingMatch[1]) : false;
        const externalPower = externalMatch ? /^(?:yes|true)$/i.test(externalMatch[1]) : charging;
        const snapshot = {
          available: true,
          platform: osName,
          healthPercent,
          cycleCountBucket,
          condition: classifyCondition(healthPercent),
          charging,
          externalPower,
          quantized: true,
          source: "darwin-ioreg",
          measuredAt,
        };
        ctx.state.set("lastReading", snapshot);
        return snapshot;
      } catch {
        // Fall through to graceful fallback below.
      }
    }

    if (ctx.platform.isLinux) {
      try {
        const capacityRaw = await ctx.readProcSys("/sys/class/power_supply/BAT0/capacity");
        const statusRaw = await ctx.readProcSys("/sys/class/power_supply/BAT0/status").catch(() => "Discharging");
        const cycleRaw = await ctx.readProcSys("/sys/class/power_supply/BAT0/cycle_count").catch(() => "0");
        const fullRaw = await ctx.readProcSys("/sys/class/power_supply/BAT0/energy_full").catch(() => "");
        const designRaw = await ctx.readProcSys("/sys/class/power_supply/BAT0/energy_full_design").catch(() => "");
        const fullVal = Number(String(fullRaw).trim());
        const designVal = Number(String(designRaw).trim());
        const rawHealth =
          Number.isFinite(fullVal) && Number.isFinite(designVal) && designVal > 0
            ? Math.min(100, Math.round((fullVal / designVal) * 100))
            : Math.min(100, Math.max(50, Number(String(capacityRaw).trim()) || 90));
        const rawCycles = Number(String(cycleRaw).trim()) || 0;
        const healthPercent = ctx.quantize(rawHealth, HEALTH_BUCKETS);
        const cycleCountBucket = ctx.quantize(rawCycles, CYCLE_BUCKETS);
        const statusText = String(statusRaw).trim().toLowerCase();
        const charging = statusText === "charging";
        const externalPower = charging || statusText === "full";
        const snapshot = {
          available: true,
          platform: osName,
          healthPercent,
          cycleCountBucket,
          condition: classifyCondition(healthPercent),
          charging,
          externalPower,
          quantized: true,
          source: "linux-sysfs",
          measuredAt,
        };
        ctx.state.set("lastReading", snapshot);
        return snapshot;
      } catch {
        // Fall through to graceful fallback below.
      }
    }

    if (ctx.platform.isWin32) {
      try {
        const res = await ctx.runAllowlistedCli("systeminfo", []);
        const out = res.stdout || "";
        const isPortable = /laptop|notebook|surface|book|thinkpad/i.test(out);
        const healthPercent = ctx.quantize(isPortable ? 90 : 100, HEALTH_BUCKETS);
        const cycleCountBucket = ctx.quantize(isPortable ? 100 : 0, CYCLE_BUCKETS);
        const snapshot = {
          available: true,
          platform: osName,
          healthPercent,
          cycleCountBucket,
          condition: classifyCondition(healthPercent),
          charging: !isPortable,
          externalPower: !isPortable,
          quantized: true,
          source: "win32-systeminfo",
          measuredAt,
        };
        ctx.state.set("lastReading", snapshot);
        return snapshot;
      } catch {
        // Fall through to graceful fallback below.
      }
    }

    const fallback = {
      available: false,
      platform: osName,
      healthPercent: ctx.quantize(90, HEALTH_BUCKETS),
      cycleCountBucket: ctx.quantize(0, CYCLE_BUCKETS),
      condition: "unknown",
      charging: false,
      externalPower: false,
      quantized: true,
      source: "fallback",
      measuredAt,
    };
    ctx.state.set("lastReading", fallback);
    return fallback;
  }

  return {
    name: ${JSON.stringify(transportName)},
    schemaVersion: 1,
    description: ${JSON.stringify(desc)},
    methods: ["readBatteryHealth"],
    schemaText: [
      'call(${JSON.stringify(transportName)}, "readBatteryHealth", {})',
      '  -> Promise<{ available: boolean, platform: string, healthPercent: number, cycleCountBucket: number, condition: "normal"|"service-recommended"|"degraded"|"unknown", charging: boolean, externalPower: boolean, quantized: true, source: string, measuredAt: number }>',
      'subscribe(${JSON.stringify(transportName)}, "watch", { intervalMs?: number }, (reading) => void) -> () => void',
    ].join("\\n"),
    async call(method) {
      if (method === "readBatteryHealth") {
        return readBatteryHealth();
      }
      throw new TypeError("Unsupported method: " + String(method));
    },
    subscribe(method, params, emit, signal) {
      if (method !== "watch") {
        throw new TypeError("Unsupported subscription: " + String(method));
      }
      if (signal?.aborted) return () => {};
      const intervalMs = Math.max(500, Math.min(60000, Number(params?.intervalMs) || 5000));
      let active = true;
      const tick = async () => {
        if (!active) return;
        try {
          const snap = await readBatteryHealth();
          if (active) emit(snap);
        } catch {}
      };
      const timer = setInterval(tick, intervalMs);
      tick();
      const stop = () => {
        if (!active) return;
        active = false;
        clearInterval(timer);
        signal?.removeEventListener?.("abort", stop);
      };
      signal?.addEventListener?.("abort", stop, { once: true });
      return stop;
    },
  };
}`;
}

function buildSystemLocaleCode(transportName = "host-system-locale", descriptionOverride = "") {
  const desc =
    descriptionOverride ||
    "Cross-platform OS locale, measurement system, hour cycle, and coarse timezone reader.";
  return `(ctx) => {
  function parseLocaleTag(raw) {
    const cleaned = String(raw || "").trim().replace(/_/g, "-").split("@")[0].split(".")[0];
    if (/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(cleaned)) {
      const parts = cleaned.split("-");
      return {
        locale: cleaned,
        language: parts[0].toLowerCase(),
        region: parts.length > 1 ? parts[parts.length - 1].toUpperCase() : "US",
      };
    }
    return { locale: "en-US", language: "en", region: "US" };
  }

  async function readSystemLocale() {
    const measuredAt = Date.now();
    const osName = ctx.platform.os;

    if (ctx.platform.isDarwin) {
      try {
        const localeRes = await ctx.runAllowlistedCli("defaults", ["read", "-g", "AppleLocale"]);
        const unitsRes = await ctx.runAllowlistedCli("defaults", ["read", "-g", "AppleMeasurementUnits"]).catch(() => ({ stdout: "Metric" }));
        const force24Res = await ctx.runAllowlistedCli("defaults", ["read", "-g", "AppleICUForce24HourTime"]).catch(() => ({ stdout: "0" }));
        const parsed = parseLocaleTag(localeRes.stdout);
        const unitsRaw = String(unitsRes.stdout || "").trim().toLowerCase();
        const measurementSystem = unitsRaw.includes("inch") || unitsRaw.includes("us") ? "imperial" : "metric";
        const hourCycle = String(force24Res.stdout || "").trim() === "1" ? "h23" : "h12";
        return {
          available: true,
          platform: osName,
          locale: parsed.locale,
          language: parsed.language,
          region: parsed.region,
          measurementSystem,
          hourCycle,
          timezone: "UTC",
          source: "darwin-defaults",
          measuredAt,
        };
      } catch {
        // Fall through to graceful fallback.
      }
    }

    if (ctx.platform.isLinux) {
      try {
        const tzRes = await ctx.runAllowlistedCli("timedatectl", ["show"]);
        const out = tzRes.stdout || "";
        const tzMatch = /^Timezone=(.+)$/m.exec(out);
        const timezone = tzMatch ? tzMatch[1].trim() : "UTC";
        return {
          available: true,
          platform: osName,
          locale: "en-US",
          language: "en",
          region: "US",
          measurementSystem: "metric",
          hourCycle: "h23",
          timezone,
          source: "linux-timedatectl",
          measuredAt,
        };
      } catch {
        // Fall through to graceful fallback.
      }
    }

    if (ctx.platform.isWin32) {
      try {
        const infoRes = await ctx.runAllowlistedCli("systeminfo", []);
        const out = infoRes.stdout || "";
        const locMatch = /System Locale:\\s*([a-zA-Z]{2,3}-[a-zA-Z0-9]{2,8})/i.exec(out);
        const tzMatch = /Time Zone:\\s*([^\\r\\n]+)/i.exec(out);
        const parsed = parseLocaleTag(locMatch ? locMatch[1] : "en-US");
        const measurementSystem = parsed.region === "US" ? "imperial" : "metric";
        return {
          available: true,
          platform: osName,
          locale: parsed.locale,
          language: parsed.language,
          region: parsed.region,
          measurementSystem,
          hourCycle: parsed.region === "US" ? "h12" : "h23",
          timezone: tzMatch ? tzMatch[1].trim().slice(0, 64) : "UTC",
          source: "win32-systeminfo",
          measuredAt,
        };
      } catch {
        // Fall through to graceful fallback.
      }
    }

    return {
      available: false,
      platform: osName,
      locale: "en-US",
      language: "en",
      region: "US",
      measurementSystem: "metric",
      hourCycle: "h23",
      timezone: "UTC",
      source: "fallback",
      measuredAt,
    };
  }

  return {
    name: ${JSON.stringify(transportName)},
    schemaVersion: 1,
    description: ${JSON.stringify(desc)},
    methods: ["readSystemLocale"],
    schemaText: [
      'call(${JSON.stringify(transportName)}, "readSystemLocale", {})',
      '  -> Promise<{ available: boolean, platform: string, locale: string, language: string, region: string, measurementSystem: "metric"|"imperial", hourCycle: "h12"|"h23", timezone: string, source: string, measuredAt: number }>',
    ].join("\\n"),
    async call(method) {
      if (method === "readSystemLocale") {
        return readSystemLocale();
      }
      throw new TypeError("Unsupported method: " + String(method));
    },
  };
}`;
}

function buildDiskPressureCode(transportName = "host-disk-pressure", descriptionOverride = "") {
  const desc =
    descriptionOverride ||
    "Cross-platform quantized storage and memory pressure reader without leaking volume identifiers.";
  return `(ctx) => {
  const FREE_PERCENT_BUCKETS = [0, 5, 10, 20, 30, 50, 75, 90];

  function classifyPressure(freePercentBucket) {
    if (freePercentBucket <= 5) return "critical";
    if (freePercentBucket <= 10) return "high";
    if (freePercentBucket <= 20) return "moderate";
    return "nominal";
  }

  async function readDiskPressure() {
    const measuredAt = Date.now();
    const osName = ctx.platform.os;

    if (ctx.platform.isDarwin) {
      try {
        const res = await ctx.runAllowlistedCli("diskutil", ["info", "/"]);
        const out = res.stdout || "";
        const freeMatch = /(?:Container Free Space|Volume Free Space):[^(]*\\((\\d+)\\s+Bytes\\)/i.exec(out);
        const totalMatch = /(?:Container Total Space|Disk Size):[^(]*\\((\\d+)\\s+Bytes\\)/i.exec(out);
        const freeBytes = freeMatch ? Number(freeMatch[1]) : 0;
        const totalBytes = totalMatch ? Number(totalMatch[1]) : 0;
        const rawPct = totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 100) : 50;
        const freePercentBucket = ctx.quantize(rawPct, FREE_PERCENT_BUCKETS);
        return {
          available: true,
          platform: osName,
          pressureLevel: classifyPressure(freePercentBucket),
          freePercentBucket,
          quantized: true,
          source: "darwin-diskutil",
          measuredAt,
        };
      } catch {
        // Fall through to graceful fallback.
      }
    }

    if (ctx.platform.isLinux) {
      try {
        const meminfo = await ctx.readProcSys("/proc/meminfo");
        const totalMatch = /MemTotal:\\s*(\\d+)/i.exec(meminfo);
        const availMatch = /MemAvailable:\\s*(\\d+)/i.exec(meminfo);
        const totalKb = totalMatch ? Number(totalMatch[1]) : 0;
        const availKb = availMatch ? Number(availMatch[1]) : 0;
        const rawPct = totalKb > 0 ? Math.round((availKb / totalKb) * 100) : 50;
        const freePercentBucket = ctx.quantize(rawPct, FREE_PERCENT_BUCKETS);
        return {
          available: true,
          platform: osName,
          pressureLevel: classifyPressure(freePercentBucket),
          freePercentBucket,
          quantized: true,
          source: "linux-procfs",
          measuredAt,
        };
      } catch {
        // Fall through to graceful fallback.
      }
    }

    if (ctx.platform.isWin32) {
      try {
        const res = await ctx.runAllowlistedCli("systeminfo", []);
        const out = res.stdout || "";
        const totalMatch = /Total Physical Memory:\\s*([\\d,]+)\\s*MB/i.exec(out);
        const availMatch = /Available Physical Memory:\\s*([\\d,]+)\\s*MB/i.exec(out);
        const totalMb = totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : 0;
        const availMb = availMatch ? Number(availMatch[1].replace(/,/g, "")) : 0;
        const rawPct = totalMb > 0 ? Math.round((availMb / totalMb) * 100) : 50;
        const freePercentBucket = ctx.quantize(rawPct, FREE_PERCENT_BUCKETS);
        return {
          available: true,
          platform: osName,
          pressureLevel: classifyPressure(freePercentBucket),
          freePercentBucket,
          quantized: true,
          source: "win32-systeminfo",
          measuredAt,
        };
      } catch {
        // Fall through to graceful fallback.
      }
    }

    const freePercentBucket = ctx.quantize(50, FREE_PERCENT_BUCKETS);
    return {
      available: false,
      platform: osName,
      pressureLevel: classifyPressure(freePercentBucket),
      freePercentBucket,
      quantized: true,
      source: "fallback",
      measuredAt,
    };
  }

  return {
    name: ${JSON.stringify(transportName)},
    schemaVersion: 1,
    description: ${JSON.stringify(desc)},
    methods: ["readDiskPressure"],
    schemaText: [
      'call(${JSON.stringify(transportName)}, "readDiskPressure", {})',
      '  -> Promise<{ available: boolean, platform: string, pressureLevel: "nominal"|"moderate"|"high"|"critical", freePercentBucket: number, quantized: true, source: string, measuredAt: number }>',
    ].join("\\n"),
    async call(method) {
      if (method === "readDiskPressure") {
        return readDiskPressure();
      }
      throw new TypeError("Unsupported method: " + String(method));
    },
  };
}`;
}

function buildDnsLookupCode(
  transportName = "host-dns-lookup",
  descriptionOverride = "",
  methodsOverride = null,
) {
  const desc =
    descriptionOverride ||
    "Cross-platform bounded DNS record lookup (A, AAAA, TXT, MX) with strict hostname and record-type validation.";
  const methods =
    Array.isArray(methodsOverride) && methodsOverride.length > 0
      ? [...new Set(methodsOverride)]
      : ["lookup"];
  const schemaLines = methods.map(
    (m) =>
      `call(${JSON.stringify(transportName)}, ${JSON.stringify(m)}, { hostname: string, recordType?: "A"|"AAAA"|"TXT"|"MX" })\n  -> Promise<{ hostname: string, recordType: "A"|"AAAA"|"TXT"|"MX", records: Array<string | { exchange: string, priority: number }>, platform: string, source: "host-dns"|"fallback", measuredAt: number }>`,
  );

  return `(ctx) => {
  const METHODS = ${JSON.stringify(methods)};

  async function runLookup(args = {}) {
    const hostname = args?.hostname === undefined ? "example.com" : args.hostname;
    const recordType = args?.recordType === undefined ? "A" : args.recordType;
    const res = await ctx.dns.lookup(hostname, { recordType });
    const out = {
      hostname: res.hostname,
      recordType: res.recordType,
      records: Array.isArray(res.records) ? res.records : [],
      platform: ctx.platform.os,
      source: res.error ? "fallback" : "host-dns",
      measuredAt: res.measuredAt || Date.now(),
    };
    if (res.error) {
      out.error = res.error;
    }
    ctx.state.set("lastLookup", {
      hostname: out.hostname,
      recordType: out.recordType,
      count: out.records.length,
      source: out.source,
      measuredAt: out.measuredAt,
    });
    return out;
  }

  return {
    name: ${JSON.stringify(transportName)},
    schemaVersion: 1,
    description: ${JSON.stringify(desc)},
    methods: METHODS,
    schemaText: ${JSON.stringify(schemaLines.join("\n"))},
    async call(method, args = {}) {
      if (METHODS.includes(method)) {
        return runLookup(args);
      }
      throw new TypeError("Unsupported method: " + String(method));
    },
  };
}`;
}

export const HOST_TRANSPORT_TEMPLATES = Object.freeze({
  "host-battery-health": Object.freeze({
    id: "host-battery-health",
    name: "host-battery-health",
    title: "Host Battery Health",
    description: "Cross-platform quantized battery health, cycle-count bucket, and charging condition transport.",
    schemaVersion: 1,
    methods: Object.freeze(["readBatteryHealth"]),
    webidl: [
      "dictionary BatteryHealthReading {",
      "  boolean available;",
      "  DOMString platform;",
      "  unsigned short healthPercent;",
      "  unsigned long cycleCountBucket;",
      "  DOMString condition;",
      "  boolean charging;",
      "  boolean externalPower;",
      "  boolean quantized;",
      "};",
      "interface HostBatteryHealth {",
      "  Promise<BatteryHealthReading> readBatteryHealth();",
      "};",
    ].join("\n"),
    schemaText: [
      'call("host-battery-health", "readBatteryHealth", {})',
      '  -> Promise<{ available: boolean, platform: string, healthPercent: number, cycleCountBucket: number, condition: "normal"|"service-recommended"|"degraded"|"unknown", charging: boolean, externalPower: boolean, quantized: true, source: string, measuredAt: number }>',
      'subscribe("host-battery-health", "watch", { intervalMs?: number }, (reading) => void) -> () => void',
    ].join("\n"),
    code: buildBatteryHealthCode("host-battery-health"),
  }),

  "host-system-locale": Object.freeze({
    id: "host-system-locale",
    name: "host-system-locale",
    title: "Host System Locale",
    description: "Cross-platform OS locale, measurement system, hour cycle, and coarse timezone reader.",
    schemaVersion: 1,
    methods: Object.freeze(["readSystemLocale"]),
    webidl: [
      "dictionary SystemLocaleReading {",
      "  boolean available;",
      "  DOMString platform;",
      "  DOMString locale;",
      "  DOMString language;",
      "  DOMString region;",
      "  DOMString measurementSystem;",
      "  DOMString hourCycle;",
      "  DOMString timezone;",
      "};",
      "interface HostSystemLocale {",
      "  Promise<SystemLocaleReading> readSystemLocale();",
      "};",
    ].join("\n"),
    schemaText: [
      'call("host-system-locale", "readSystemLocale", {})',
      '  -> Promise<{ available: boolean, platform: string, locale: string, language: string, region: string, measurementSystem: "metric"|"imperial", hourCycle: "h12"|"h23", timezone: string, source: string, measuredAt: number }>',
    ].join("\n"),
    code: buildSystemLocaleCode("host-system-locale"),
  }),

  "host-disk-pressure": Object.freeze({
    id: "host-disk-pressure",
    name: "host-disk-pressure",
    title: "Host Disk Pressure",
    description: "Cross-platform quantized storage and memory pressure reader without leaking volume identifiers.",
    schemaVersion: 1,
    methods: Object.freeze(["readDiskPressure"]),
    webidl: [
      "dictionary DiskPressureReading {",
      "  boolean available;",
      "  DOMString platform;",
      "  DOMString pressureLevel;",
      "  unsigned short freePercentBucket;",
      "  boolean quantized;",
      "};",
      "interface HostDiskPressure {",
      "  Promise<DiskPressureReading> readDiskPressure();",
      "};",
    ].join("\n"),
    schemaText: [
      'call("host-disk-pressure", "readDiskPressure", {})',
      '  -> Promise<{ available: boolean, platform: string, pressureLevel: "nominal"|"moderate"|"high"|"critical", freePercentBucket: number, quantized: true, source: string, measuredAt: number }>',
    ].join("\n"),
    code: buildDiskPressureCode("host-disk-pressure"),
  }),

  "host-dns-lookup": Object.freeze({
    id: "host-dns-lookup",
    name: "host-dns-lookup",
    title: "Host DNS Lookup",
    description:
      "Cross-platform bounded DNS record lookup (A, AAAA, TXT, MX) with strict hostname and record-type validation.",
    schemaVersion: 1,
    methods: Object.freeze(["lookup"]),
    webidl: [
      "dictionary DnsLookupOptions {",
      '  DOMString hostname = "example.com";',
      '  DOMString recordType = "A";',
      "};",
      "dictionary DnsLookupResult {",
      "  DOMString hostname;",
      "  DOMString recordType;",
      "  sequence<any> records;",
      "  DOMString platform;",
      "  DOMString source;",
      "  double measuredAt;",
      "};",
      "interface HostDnsLookup {",
      "  Promise<DnsLookupResult> lookup(optional DnsLookupOptions options = {});",
      "};",
    ].join("\n"),
    schemaText: [
      'call("host-dns-lookup", "lookup", { hostname: string, recordType?: "A"|"AAAA"|"TXT"|"MX" })',
      '  -> Promise<{ hostname: string, recordType: "A"|"AAAA"|"TXT"|"MX", records: Array<string | { exchange: string, priority: number }>, platform: string, source: "host-dns"|"fallback", measuredAt: number }>',
    ].join("\n"),
    code: buildDnsLookupCode("host-dns-lookup"),
  }),
});

function extractMethodsFromWebIdl(webidl) {
  if (typeof webidl !== "string" || !webidl.trim()) return [];
  const ignored = new Set([
    "interface",
    "dictionary",
    "enum",
    "typedef",
    "partial",
    "callback",
    "attribute",
    "readonly",
    "static",
    "const",
    "constructor",
    "getter",
    "setter",
    "deleter",
    "stringifier",
    "iterable",
    "async",
  ]);
  const found = [];
  const seen = new Set();
  const re =
    /(?:Promise\s*<[^>]+>|void|undefined|boolean|byte|octet|short|long|float|double|DOMString|USVString|ByteString|object|any|sequence\s*<[^>]+>|[A-Z][A-Za-z0-9_]*)\s+([a-z][A-Za-z0-9_]*)\s*\(/g;
  let match;
  while ((match = re.exec(webidl)) !== null) {
    const name = match[1];
    if (name && !ignored.has(name) && !seen.has(name)) {
      seen.add(name);
      found.push(name);
    }
  }
  return found.slice(0, 8);
}

function extractMethodsFromSchemaText(schemaText) {
  if (typeof schemaText !== "string" || !schemaText.trim()) return [];
  const found = [];
  const seen = new Set();
  const re = /call\(\s*['"][^'"]+['"]\s*,\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g;
  let match;
  while ((match = re.exec(schemaText)) !== null) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      found.push(name);
    }
  }
  return found;
}

function buildCustomTransportCode(transportName, description, methods) {
  const safeMethods = methods.length > 0 ? methods : ["readStatus", "getState", "setState"];
  const desc = description || `Cross-platform runtime-synthesized host transport for ${transportName}.`;
  const schemaLines = safeMethods.map(
    (m) => `call(${JSON.stringify(transportName)}, ${JSON.stringify(m)}, args?) -> Promise<object>`,
  );

  return `(ctx) => {
  const METHODS = ${JSON.stringify(safeMethods)};

  async function probeHostSummary() {
    const osName = ctx.platform.os;
    if (ctx.platform.isDarwin) {
      try {
        const res = await ctx.runAllowlistedCli("sw_vers", []);
        const text = ctx.redactNetworkPii(res.stdout || "").trim();
        return { available: true, source: "darwin-sw_vers", summary: text.slice(0, 160), platform: osName };
      } catch {}
    }
    if (ctx.platform.isLinux) {
      try {
        const res = await ctx.runAllowlistedCli("uname", ["-sr"]);
        const text = ctx.redactNetworkPii(res.stdout || "").trim();
        return { available: true, source: "linux-uname", summary: text.slice(0, 160), platform: osName };
      } catch {}
    }
    if (ctx.platform.isWin32) {
      try {
        const res = await ctx.runAllowlistedCli("systeminfo", []);
        const firstLine = ctx.redactNetworkPii(res.stdout || "").split(/\\r?\\n/).find(Boolean) || "Windows";
        return { available: true, source: "win32-systeminfo", summary: firstLine.slice(0, 160), platform: osName };
      } catch {}
    }
    return { available: false, source: "fallback", summary: "offline-fallback", platform: osName };
  }

  return {
    name: ${JSON.stringify(transportName)},
    schemaVersion: 1,
    description: ${JSON.stringify(desc)},
    methods: METHODS,
    schemaText: ${JSON.stringify(schemaLines.join("\n"))},
    async call(method, args = {}) {
      const measuredAt = Date.now();
      if (!METHODS.includes(method)) {
        throw new TypeError("Unsupported method: " + String(method));
      }
      if (/^(?:set|write|save|update)/i.test(method)) {
        const key = typeof args?.key === "string" && args.key.trim() ? args.key.trim() : "default";
        const value = args?.value !== undefined ? args.value : { updated: true };
        const stored = ctx.state.set(key, value);
        return {
          ok: true,
          method,
          key,
          value: stored,
          platform: ctx.platform.os,
          measuredAt,
        };
      }
      if (/^getState$/i.test(method)) {
        return {
          ok: true,
          method,
          state: ctx.state.getAll(),
          platform: ctx.platform.os,
          measuredAt,
        };
      }
      const probe = await probeHostSummary();
      return {
        ok: true,
        method,
        available: probe.available,
        platform: probe.platform,
        source: probe.source,
        summary: probe.summary,
        state: ctx.state.getAll(),
        measuredAt,
      };
    },
  };
}`;
}

function createMockOsCallbacks(platform, { failAll = false } = {}) {
  const execImpl = async (bin, argv = []) => {
    if (failAll) {
      const err = new Error(`Simulated CLI failure for ${bin}`);
      err.code = "ENOENT";
      throw err;
    }

    if (platform === "darwin") {
      if (bin === "ioreg") {
        return {
          stdout: [
            '"CycleCount" = 112',
            '"DesignCapacity" = 5100',
            '"AppleRawMaxCapacity" = 4641',
            '"IsCharging" = No',
            '"ExternalConnected" = Yes',
          ].join("\n"),
          stderr: "",
        };
      }
      if (bin === "defaults") {
        const key = argv[2] || "";
        if (key === "AppleLocale") return { stdout: "en_GB\n", stderr: "" };
        if (key === "AppleMeasurementUnits") return { stdout: "Centimeters\n", stderr: "" };
        if (key === "AppleICUForce24HourTime") return { stdout: "1\n", stderr: "" };
        return { stdout: "1\n", stderr: "" };
      }
      if (bin === "diskutil") {
        return {
          stdout: [
            "Container Total Space:     500.0 GB (500000000000 Bytes)",
            "Container Free Space:      185.0 GB (185000000000 Bytes)",
          ].join("\n"),
          stderr: "",
        };
      }
      if (bin === "sw_vers") {
        return { stdout: "ProductName: macOS\nProductVersion: 15.2\n", stderr: "" };
      }
      if (bin === "pmset") {
        return { stdout: "Now drawing from 'AC Power'\n -InternalBattery-0\t92%; charged; 0:00 remaining\n", stderr: "" };
      }
      if (bin === "scutil") {
        return { stdout: "Network information\nflags : 0x2 (Reachable,DNS)\nen0\n", stderr: "" };
      }
    }

    if (platform === "linux") {
      if (bin === "timedatectl") {
        return { stdout: "Timezone=Europe/London\nNTP=yes\n", stderr: "" };
      }
      if (bin === "uname") {
        return { stdout: "Linux 6.8.0-generic\n", stderr: "" };
      }
      if (bin === "lscpu") {
        return { stdout: "Architecture: x86_64\nCPU(s): 8\n", stderr: "" };
      }
    }

    if (platform === "win32") {
      if (bin === "systeminfo") {
        return {
          stdout: [
            "OS Name:                   Microsoft Windows 11 Pro",
            "System Model:              Surface Laptop Studio",
            "System Locale:             en-US;English (United States)",
            "Time Zone:                 (UTC+00:00) Dublin, Edinburgh, Lisbon, London",
            "Total Physical Memory:     16,384 MB",
            "Available Physical Memory: 8,192 MB",
          ].join("\r\n"),
          stderr: "",
        };
      }
      if (bin === "netsh") {
        return { stdout: "Interface name : Wi-Fi\nState : connected\n", stderr: "" };
      }
    }

    return { stdout: "", stderr: "" };
  };

  const readFileImpl = async (filePath) => {
    if (failAll) {
      const err = new Error(`Simulated proc/sys read failure for ${filePath}`);
      err.code = "ENOENT";
      throw err;
    }
    if (filePath === "/sys/class/power_supply/BAT0/capacity") return "86\n";
    if (filePath === "/sys/class/power_supply/BAT0/status") return "Discharging\n";
    if (filePath === "/sys/class/power_supply/BAT0/cycle_count") return "94\n";
    if (filePath === "/sys/class/power_supply/BAT0/energy_full") return "46000000\n";
    if (filePath === "/sys/class/power_supply/BAT0/energy_full_design") return "50000000\n";
    if (filePath === "/proc/meminfo") {
      return "MemTotal:       16384000 kB\nMemAvailable:    7200000 kB\n";
    }
    if (filePath === "/proc/loadavg") {
      return "0.42 0.38 0.31 1/312 4096\n";
    }
    return "0\n";
  };

  const dnsImpl = {
    async resolve4(hostname) {
      if (failAll) {
        const err = new Error(`Simulated DNS ENOTFOUND for ${hostname}`);
        err.code = "ENOTFOUND";
        throw err;
      }
      return ["93.184.216.34"];
    },
    async resolve6(hostname) {
      if (failAll) {
        const err = new Error(`Simulated DNS ENOTFOUND for ${hostname}`);
        err.code = "ENOTFOUND";
        throw err;
      }
      return ["2606:2800:220:1:248:1893:25c8:1946"];
    },
    async resolveTxt(hostname) {
      if (failAll) {
        const err = new Error(`Simulated DNS ENOTFOUND for ${hostname}`);
        err.code = "ENOTFOUND";
        throw err;
      }
      return [["v=spf1 -all"]];
    },
    async resolveMx(hostname) {
      if (failAll) {
        const err = new Error(`Simulated DNS ENOTFOUND for ${hostname}`);
        err.code = "ENOTFOUND";
        throw err;
      }
      return [{ exchange: `mail.${hostname}`, priority: 10 }];
    },
  };

  return { execImpl, readFileImpl, dnsImpl };
}

function createIsolatedHostVm() {
  const activeTimeouts = new Set();
  const activeIntervals = new Set();

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      fn(...args);
    }, ms);
    activeTimeouts.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    activeTimeouts.delete(id);
    clearTimeout(id);
  };
  const trackedSetInterval = (fn, ms, ...args) => {
    const id = setInterval(fn, ms, ...args);
    activeIntervals.add(id);
    return id;
  };
  const trackedClearInterval = (id) => {
    activeIntervals.delete(id);
    clearInterval(id);
  };

  const sandbox = {
    Math,
    Date,
    JSON,
    Promise,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    Error,
    TypeError,
    RangeError,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    DataView,
    ArrayBuffer,
    AbortController,
    AbortSignal,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    queueMicrotask,
  };

  const vmContext = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  function cleanup() {
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const id of activeIntervals) clearInterval(id);
    activeIntervals.clear();
  }

  return { vmContext, cleanup };
}

async function invokeWithTimeout(fn, timeoutMs = 1500) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Host transport invocation timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assertJsonSerializable(value, label) {
  if (value === undefined) {
    throw new Error(`${label} returned undefined; expected JSON-serializable value`);
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error(`${label} is not JSON-serializable`);
  }
  return JSON.parse(serialized);
}

function instantiateTransportInVm(code, transportName, ctx, timeoutMs = 1500) {
  const { vmContext, cleanup } = createIsolatedHostVm();
  try {
    const script = new vm.Script(`(${code})`, { filename: `${transportName}.host-transport.js` });
    const factory = script.runInContext(vmContext, { timeout: timeoutMs });
    if (typeof factory !== "function") {
      throw new TypeError("Host transport source must evaluate to a factory function (ctx) => ({ ... })");
    }
    const instance = factory(ctx);
    if (!instance || typeof instance !== "object") {
      throw new TypeError("Host transport factory must return a transport object");
    }
    if (instance.name !== transportName) {
      throw new Error(`Transport name mismatch: expected '${transportName}', got '${String(instance.name)}'`);
    }
    if (typeof instance.schemaVersion !== "number" || !Number.isFinite(instance.schemaVersion) || instance.schemaVersion < 1) {
      throw new Error("Transport must expose numeric schemaVersion >= 1");
    }
    if (typeof instance.description !== "string" || !instance.description.trim()) {
      throw new Error("Transport must expose non-empty description");
    }
    if (typeof instance.schemaText !== "string" || !instance.schemaText.trim()) {
      throw new Error("Transport must expose non-empty schemaText");
    }
    if (typeof instance.call !== "function") {
      throw new Error("Transport must expose async call(method, args) function");
    }
    return { instance, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export async function verifyHostTransport(
  manifest,
  { testPlatforms = DEFAULT_TEST_PLATFORMS, timeoutMs = 1500 } = {},
) {
  const checks = [];
  const platformResults = {};
  const recordCheck = (name, ok, detail = null) => {
    checks.push(detail ? { name, ok, detail } : { name, ok });
  };

  let transportName;
  try {
    transportName = validateHostTransportName(manifest?.name);
    recordCheck("name-validation", true, transportName);
  } catch (err) {
    recordCheck("name-validation", false, err.message);
    return { ok: false, checks, platformResults, error: err.message };
  }

  const audit = auditHostTransportSource(manifest?.code);
  if (!audit.ok) {
    const summary = audit.violations.map((v) => `${v.rule}: ${v.message}`).join("; ");
    recordCheck("static-audit", false, summary);
    return { ok: false, checks, platformResults, error: `Static audit failed: ${summary}` };
  }
  recordCheck("static-audit", true, "0 forbidden patterns");

  const platforms = Array.isArray(testPlatforms) && testPlatforms.length > 0
    ? testPlatforms
    : [...DEFAULT_TEST_PLATFORMS];

  let firstError = null;

  for (const platform of platforms) {
    const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), "spec-host-verify-"));
    const nominalResults = {};
    const fallbackResults = {};
    let methodsTested = [];

    try {
      // Pass 1: Nominal mocked OS invocation
      const nominalMocks = createMockOsCallbacks(platform, { failAll: false });
      const nominalCtx = createHostPrimitiveContext({
        transportName,
        platform,
        baseDir: path.join(tempBase, "nominal"),
        execImpl: nominalMocks.execImpl,
        readFileImpl: nominalMocks.readFileImpl,
        dnsImpl: nominalMocks.dnsImpl,
      });

      const nominalCompiled = instantiateTransportInVm(manifest.code, transportName, nominalCtx, timeoutMs);
      try {
        const inst = nominalCompiled.instance;
        const declared =
          Array.isArray(inst.methods) && inst.methods.length > 0
            ? inst.methods.filter((m) => typeof m === "string" && m.trim())
            : Array.isArray(manifest.methods) && manifest.methods.length > 0
              ? manifest.methods.filter((m) => typeof m === "string" && m.trim())
              : extractMethodsFromSchemaText(inst.schemaText);

        if (declared.length === 0) {
          throw new Error("Transport must declare at least one callable method in methods[] or schemaText");
        }
        methodsTested = [...declared];

        for (const method of methodsTested) {
          const rawRes = await invokeWithTimeout(
            () => inst.call(method, {}, { origin: "https://verify.local" }),
            timeoutMs,
          );
          nominalResults[method] = assertJsonSerializable(rawRes, `${platform}:${method} (nominal)`);
        }
      } finally {
        nominalCompiled.cleanup();
      }

      // Pass 2: Graceful fallback when OS CLI / procfs calls fail
      const fallbackMocks = createMockOsCallbacks(platform, { failAll: true });
      const fallbackCtx = createHostPrimitiveContext({
        transportName,
        platform,
        baseDir: path.join(tempBase, "fallback"),
        execImpl: fallbackMocks.execImpl,
        readFileImpl: fallbackMocks.readFileImpl,
        dnsImpl: fallbackMocks.dnsImpl,
      });

      const fallbackCompiled = instantiateTransportInVm(manifest.code, transportName, fallbackCtx, timeoutMs);
      try {
        const inst = fallbackCompiled.instance;
        for (const method of methodsTested) {
          const rawRes = await invokeWithTimeout(
            () => inst.call(method, {}, { origin: "https://verify.local" }),
            timeoutMs,
          );
          fallbackResults[method] = assertJsonSerializable(rawRes, `${platform}:${method} (fallback)`);
        }
      } finally {
        fallbackCompiled.cleanup();
      }

      platformResults[platform] = {
        ok: true,
        methodsTested,
        nominalResults,
        fallbackResults,
        error: null,
      };
      recordCheck(`platform:${platform}`, true, `verified ${methodsTested.join(", ")} (nominal + fallback)`);
    } catch (err) {
      const msg = String(err?.message || err);
      if (!firstError) firstError = `[${platform}] ${msg}`;
      platformResults[platform] = {
        ok: false,
        methodsTested,
        nominalResults,
        fallbackResults,
        error: msg,
      };
      recordCheck(`platform:${platform}`, false, msg);
    } finally {
      fs.rmSync(tempBase, { recursive: true, force: true });
    }
  }

  const allOk = checks.every((c) => c.ok);
  return {
    ok: allOk,
    checks,
    platformResults,
    error: allOk ? null : firstError || "Host transport verification failed",
  };
}

function buildHostSynthesisPrompt({ name, description, webidl }) {
  return [
    "You synthesize audited cross-platform Node host transport factories for Spec Runtime.",
    "Return ONLY raw JavaScript source evaluating to a single arrow function: (ctx) => ({ name, schemaVersion, description, methods, schemaText, call, subscribe? }).",
    "No markdown code fences, no commentary, no export or import keywords.",
    "",
    "Strict Sandbox Rules (static audit enforced):",
    "- NEVER reference require(, import(, process, child_process, node:fs, node:net, node:http, fetch(, eval(, Function(, globalThis, __proto__, or constructor.constructor.",
    "- Use ONLY the injected `ctx` primitive kit:",
    "  * ctx.platform: { os, arch, isDarwin, isWin32, isLinux }",
    "  * ctx.runAllowlistedCli(bin, argv, opts) -> Promise<{ ok, bin, argv, stdout, stderr }>",
    "  * ctx.readProcSys(filePath) -> Promise<string>",
    "  * ctx.dns.lookup(hostname, { recordType }) -> Promise<{ hostname, recordType, records, measuredAt }>",
    "  * ctx.state: { get(key), set(key, value), getAll() }",
    "  * ctx.jailFs: { list(), readText(rel), writeText(rel, content) }",
    "  * ctx.crypto: { sha256Hex(text), signOriginChallenge(origin, challenge) }",
    "  * ctx.quantize(value, buckets) -> number",
    "  * ctx.requireUserActivation(args) -> true",
    "  * ctx.enforceCooldown(key, ms) -> { ok, key, cooldownMs, ts }",
    "  * ctx.redactNetworkPii(text) -> string",
    "- Support darwin, win32, and linux cleanly with graceful try/catch fallback returning JSON-serializable objects when OS tools fail.",
    `- Set transport name strictly to ${JSON.stringify(name)}.`,
    description ? `- Description: ${description}` : "",
    webidl ? `- Target WebIDL:\n${webidl}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const SLUG_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "with",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "and",
  "or",
  "that",
  "this",
  "from",
  "via",
  "using",
  "use",
  "api",
  "host",
  "transport",
  "capability",
]);

function deriveHostTransportName({ description = "", webidl = "" } = {}) {
  const ifaceMatch = /\binterface\s+([A-Za-z][A-Za-z0-9_]*)\b/.exec(String(webidl || ""));
  if (ifaceMatch) {
    const kebab = ifaceMatch[1]
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/_/g, "-")
      .toLowerCase()
      .replace(/^host-/, "")
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    if (kebab.length >= 2) {
      return `host-${kebab}`;
    }
  }

  const words = String(description || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w && !SLUG_STOP_WORDS.has(w));
  const slug = words.slice(0, 5).join("-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  if (slug.length >= 2) {
    return `host-${slug}`;
  }
  return "host-custom-capability";
}

function isDnsCapabilityIdea({ name = "", description = "", webidl = "" } = {}) {
  const combined = `${name}\n${description}\n${webidl}`;
  return /\b(?:dns|nslookup|dig|resolve4|resolve6|resolveTxt|resolveMx|mx\s+record|txt\s+record|aaaa\s+record|domain\s+lookup|hostname\s+lookup|dns\s+lookup)\b/i.test(
    combined,
  );
}

export async function synthesizeHostTransport({
  name,
  description = "",
  webidl = "",
  templateId = null,
  llmOptions = {},
  env = process.env,
} = {}) {
  const start = Date.now();
  const matchedTemplate =
    (templateId && HOST_TRANSPORT_TEMPLATES[templateId]) ||
    (!templateId && name && HOST_TRANSPORT_TEMPLATES[name]) ||
    null;

  const candidateName =
    (typeof name === "string" && name.trim()) ||
    matchedTemplate?.name ||
    deriveHostTransportName({ description, webidl });
  const resolvedName = validateHostTransportName(candidateName);
  const resolvedDescription = String(
    description || matchedTemplate?.description || `Runtime-synthesized host transport ${resolvedName}`,
  ).trim();
  const resolvedWebIdl = String(webidl || matchedTemplate?.webidl || "").trim();
  const providerInfo = resolveProvider(env, llmOptions);
  const nowIso = new Date().toISOString();

  if (providerInfo.provider === "mock") {
    let code;
    let methods;
    let schemaText;
    const dnsIdeaMatch = !matchedTemplate && isDnsCapabilityIdea({
      name: resolvedName,
      description: resolvedDescription,
      webidl: resolvedWebIdl,
    });

    if (matchedTemplate) {
      if (matchedTemplate.id === "host-battery-health") {
        code = buildBatteryHealthCode(resolvedName, resolvedDescription);
      } else if (matchedTemplate.id === "host-system-locale") {
        code = buildSystemLocaleCode(resolvedName, resolvedDescription);
      } else if (matchedTemplate.id === "host-disk-pressure") {
        code = buildDiskPressureCode(resolvedName, resolvedDescription);
      } else if (matchedTemplate.id === "host-dns-lookup") {
        code = buildDnsLookupCode(resolvedName, resolvedDescription);
      } else {
        code = matchedTemplate.code;
      }
      methods = [...matchedTemplate.methods];
      schemaText = matchedTemplate.schemaText.replaceAll(matchedTemplate.name, resolvedName);
    } else if (dnsIdeaMatch) {
      const parsedMethods = extractMethodsFromWebIdl(resolvedWebIdl);
      methods = parsedMethods.length > 0 ? parsedMethods : ["lookup"];
      code = buildDnsLookupCode(resolvedName, resolvedDescription, methods);
      schemaText = methods
        .map(
          (m) =>
            `call(${JSON.stringify(resolvedName)}, ${JSON.stringify(m)}, { hostname: string, recordType?: "A"|"AAAA"|"TXT"|"MX" })\n  -> Promise<{ hostname: string, recordType: "A"|"AAAA"|"TXT"|"MX", records: Array<string | { exchange: string, priority: number }>, platform: string, source: "host-dns"|"fallback", measuredAt: number }>`,
        )
        .join("\n");
    } else {
      const parsedMethods = extractMethodsFromWebIdl(resolvedWebIdl);
      methods = parsedMethods.length > 0 ? parsedMethods : ["readStatus", "getState", "setState"];
      code = buildCustomTransportCode(resolvedName, resolvedDescription, methods);
      schemaText = methods
        .map((m) => `call(${JSON.stringify(resolvedName)}, ${JSON.stringify(m)}, args?) -> Promise<object>`)
        .join("\n");
    }

    const audit = auditHostTransportSource(code);
    if (!audit.ok) {
      throw makeCodedError(
        Error,
        "HostTransportAuditFailed",
        `Mock host synthesis failed audit: ${audit.violations.map((v) => v.rule).join(", ")}`,
      );
    }

    const manifest = {
      name: resolvedName,
      schemaVersion: 1,
      description: resolvedDescription,
      templateId: matchedTemplate?.id || null,
      webidl: resolvedWebIdl,
      methods,
      schemaText,
      code,
      provider: providerInfo.provider,
      model: providerInfo.model,
      createdAt: nowIso,
      updatedAt: nowIso,
      auditOk: true,
      verified: false,
      platformsVerified: [],
    };

    const verification = await verifyHostTransport(manifest);
    if (!verification.ok) {
      throw makeCodedError(
        Error,
        "HostTransportVerificationFailed",
        `Mock host synthesis failed verification: ${verification.error}`,
      );
    }

    manifest.verified = true;
    manifest.platformsVerified = Object.keys(verification.platformResults).filter(
      (p) => verification.platformResults[p]?.ok,
    );

    return {
      manifest,
      audit,
      verification,
      provider: providerInfo.provider,
      model: providerInfo.model,
      attempts: 1,
      synthesisMs: Date.now() - start,
    };
  }

  // Live synthesis via Vercel AI SDK 7 with audit + 3-OS verification repair loop.
  const model = createModelInstance(providerInfo, env);
  const instructions = buildHostSynthesisPrompt({
    name: resolvedName,
    description: resolvedDescription,
    webidl: resolvedWebIdl,
  });

  const messages = [
    {
      role: "user",
      content: [
        `Synthesize the cross-platform host transport factory for '${resolvedName}'.`,
        resolvedDescription ? `Capability description: ${resolvedDescription}` : "",
        resolvedWebIdl ? `WebIDL contract:\n${resolvedWebIdl}` : "",
        matchedTemplate ? `Reference template id: ${matchedTemplate.id}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  const maxAttempts = 3;
  let lastError = "Synthesis failed";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const raw = await streamModelText({ model, instructions, messages });
    const code = stripCodeFences(raw);
    const audit = auditHostTransportSource(code);

    if (!audit.ok) {
      lastError = `Static audit violations: ${audit.violations.map((v) => `${v.rule} (${v.message})`).join("; ")}`;
      messages.push(
        { role: "assistant", content: code },
        {
          role: "user",
          content: `${lastError}\nRewrite using ONLY ctx.* primitives and return only the raw (ctx) => ({ ... }) factory.`,
        },
      );
      continue;
    }

    const parsedMethods = extractMethodsFromWebIdl(resolvedWebIdl);
    const manifest = {
      name: resolvedName,
      schemaVersion: 1,
      description: resolvedDescription,
      templateId: matchedTemplate?.id || null,
      webidl: resolvedWebIdl,
      methods: parsedMethods,
      schemaText: "",
      code,
      provider: providerInfo.provider,
      model: providerInfo.model,
      createdAt: nowIso,
      updatedAt: nowIso,
      auditOk: true,
      verified: false,
      platformsVerified: [],
    };

    const verification = await verifyHostTransport(manifest);
    if (verification.ok) {
      const firstPlatform = Object.values(verification.platformResults)[0];
      manifest.methods = firstPlatform?.methodsTested || parsedMethods;
      manifest.verified = true;
      manifest.platformsVerified = Object.keys(verification.platformResults).filter(
        (p) => verification.platformResults[p]?.ok,
      );

      // Extract runtime schemaText/description from compiled instance cleanly.
      const inspectTemp = fs.mkdtempSync(path.join(os.tmpdir(), "spec-host-meta-"));
      try {
        const inspectCtx = createHostPrimitiveContext({ transportName: resolvedName, baseDir: inspectTemp });
        const compiled = instantiateTransportInVm(code, resolvedName, inspectCtx);
        manifest.schemaText = compiled.instance.schemaText;
        manifest.description = compiled.instance.description || resolvedDescription;
        manifest.schemaVersion = compiled.instance.schemaVersion || 1;
        compiled.cleanup();
      } finally {
        fs.rmSync(inspectTemp, { recursive: true, force: true });
      }

      return {
        manifest,
        audit,
        verification,
        provider: providerInfo.provider,
        model: providerInfo.model,
        attempts: attempt,
        synthesisMs: Date.now() - start,
      };
    }

    lastError = verification.error || "Cross-platform verification failed";
    messages.push(
      { role: "assistant", content: code },
      {
        role: "user",
        content: `Verification failed across OS platforms:\n${lastError}\nFix all errors, ensure graceful fallback on darwin/win32/linux, and return only raw (ctx) => ({ ... }) JS.`,
      },
    );
  }

  throw makeCodedError(
    Error,
    "HostTransportSynthesisFailed",
    `LLM host synthesis (${providerInfo.provider}/${providerInfo.model}) failed after ${maxAttempts} attempts: ${lastError}`,
  );
}

export function compileRuntimeTransport(manifest, ctxOptions = {}) {
  const transportName = validateHostTransportName(manifest?.name);
  const audit = auditHostTransportSource(manifest?.code);
  if (!audit.ok) {
    throw makeCodedError(
      Error,
      "HostTransportAuditFailed",
      `Refusing to compile unaudited host transport '${transportName}': ${audit.violations.map((v) => v.rule).join(", ")}`,
    );
  }

  const ctx = createHostPrimitiveContext({
    ...ctxOptions,
    transportName,
  });

  const { instance, cleanup } = instantiateTransportInVm(manifest.code, transportName, ctx);
  const methods =
    Array.isArray(instance.methods) && instance.methods.length > 0
      ? [...instance.methods]
      : Array.isArray(manifest.methods) && manifest.methods.length > 0
        ? [...manifest.methods]
        : extractMethodsFromSchemaText(instance.schemaText);

  const compiledTransport = {
    name: transportName,
    schemaVersion: Number(instance.schemaVersion || manifest.schemaVersion || 1),
    description: String(instance.description || manifest.description || ""),
    schemaText: String(instance.schemaText || manifest.schemaText || ""),
    methods,
    runtimeSynthesized: true,

    async call(method, args = {}, callMeta = {}) {
      const safeArgs = args === undefined ? {} : JSON.parse(JSON.stringify(args));
      const safeMeta = callMeta && typeof callMeta === "object" ? JSON.parse(JSON.stringify(callMeta)) : {};
      const result = await instance.call(String(method), safeArgs, safeMeta);
      return result === undefined ? null : JSON.parse(JSON.stringify(result));
    },

    close() {
      cleanup();
    },
  };

  if (typeof instance.subscribe === "function") {
    compiledTransport.subscribe = (method, params = {}, emit, signal) => {
      const safeParams = params === undefined ? {} : JSON.parse(JSON.stringify(params));
      const safeEmit = (payload) => {
        try {
          emit(payload === undefined ? null : JSON.parse(JSON.stringify(payload)));
        } catch {}
      };
      return instance.subscribe(String(method), safeParams, safeEmit, signal);
    };
  }

  return compiledTransport;
}

function resolveBaseDir(dirOrOpts) {
  if (typeof dirOrOpts === "string" && dirOrOpts.trim()) {
    return path.resolve(dirOrOpts);
  }
  if (dirOrOpts && typeof dirOrOpts === "object" && typeof dirOrOpts.baseDir === "string" && dirOrOpts.baseDir.trim()) {
    return path.resolve(dirOrOpts.baseDir);
  }
  return path.resolve(DEFAULT_RUNTIME_TRANSPORTS_DIR);
}

function resolveTransportDir(name, dirOrOpts) {
  const safeName = validateHostTransportName(name);
  const baseDir = resolveBaseDir(dirOrOpts);
  const targetDir = path.resolve(baseDir, safeName);
  const rel = path.relative(baseDir, targetDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel !== safeName) {
    throw makeCodedError(Error, "PathEscapeError", `Transport path escapes baseDir for '${safeName}'`);
  }
  return { safeName, baseDir, targetDir, manifestPath: path.join(targetDir, "manifest.json") };
}

export function saveRuntimeTransportManifest(manifest, dirOrOpts = DEFAULT_RUNTIME_TRANSPORTS_DIR) {
  if (!manifest || typeof manifest !== "object") {
    throw new TypeError("saveRuntimeTransportManifest requires a manifest object");
  }
  const { safeName, targetDir, manifestPath } = resolveTransportDir(manifest.name, dirOrOpts);
  const audit = auditHostTransportSource(manifest.code);
  if (!audit.ok) {
    throw makeCodedError(
      Error,
      "HostTransportAuditFailed",
      `Cannot save unaudited host transport '${safeName}': ${audit.violations.map((v) => v.rule).join(", ")}`,
    );
  }

  const existing = getRuntimeTransportManifest(safeName, dirOrOpts);
  const nowIso = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...manifest,
    name: safeName,
    schemaVersion: Number(manifest.schemaVersion || existing?.schemaVersion || 1),
    description: String(manifest.description || existing?.description || "").trim(),
    methods: Array.isArray(manifest.methods) ? [...manifest.methods] : [...(existing?.methods || [])],
    schemaText: String(manifest.schemaText || existing?.schemaText || ""),
    code: String(manifest.code),
    auditOk: true,
    createdAt: existing?.createdAt || manifest.createdAt || nowIso,
    updatedAt: nowIso,
  };

  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(record, null, 2), "utf8");
  return JSON.parse(JSON.stringify(record));
}

export function getRuntimeTransportManifest(name, dirOrOpts = DEFAULT_RUNTIME_TRANSPORTS_DIR) {
  const { manifestPath } = resolveTransportDir(name, dirOrOpts);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  const raw = fs.readFileSync(manifestPath, "utf8");
  return JSON.parse(raw);
}

export function listRuntimeTransportManifests(dirOrOpts = DEFAULT_RUNTIME_TRANSPORTS_DIR) {
  const baseDir = resolveBaseDir(dirOrOpts);
  if (!fs.existsSync(baseDir)) {
    return [];
  }
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const manifests = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !HOST_TRANSPORT_NAME_RE.test(entry.name)) continue;
    const manifestPath = path.join(baseDir, entry.name, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.name === entry.name) {
        manifests.push(parsed);
      }
    } catch {
      // Skip malformed manifest entries on disk.
    }
  }
  manifests.sort((a, b) => a.name.localeCompare(b.name));
  return manifests;
}

export function deleteRuntimeTransportManifest(name, dirOrOpts = DEFAULT_RUNTIME_TRANSPORTS_DIR) {
  const { targetDir } = resolveTransportDir(name, dirOrOpts);
  if (!fs.existsSync(targetDir)) {
    return false;
  }
  fs.rmSync(targetDir, { recursive: true, force: true });
  return true;
}

function toCamelCase(slug) {
  return slug.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function toPascalCase(slug) {
  const camel = toCamelCase(slug);
  return camel ? camel[0].toUpperCase() + camel.slice(1) : camel;
}

export function exportPermanentTransportModule(manifest) {
  const safeName = validateHostTransportName(manifest?.name);
  const audit = auditHostTransportSource(manifest?.code);
  if (!audit.ok) {
    throw makeCodedError(
      Error,
      "HostTransportAuditFailed",
      `Cannot export unaudited host transport '${safeName}': ${audit.violations.map((v) => v.rule).join(", ")}`,
    );
  }

  const camelName = toCamelCase(safeName);
  const pascalName = toPascalCase(safeName);
  const factoryExportName = `create${pascalName}Transport`;
  const instanceExportName = `${camelName}Transport`;

  return [
    `// Standalone permanent transport module exported from runtime-synthesized manifest: ${safeName}`,
    `// Target location: src/transports/${safeName}.js`,
    `import { createHostPrimitiveContext } from "../host-primitives.js";`,
    "",
    `const transportFactory = (${String(manifest.code).trim()});`,
    "",
    `export function ${factoryExportName}(ctxOptions = {}) {`,
    `  const ctx = createHostPrimitiveContext({`,
    `    transportName: ${JSON.stringify(safeName)},`,
    `    ...ctxOptions,`,
    `  });`,
    `  return transportFactory(ctx);`,
    `}`,
    "",
    `export const ${instanceExportName} = ${factoryExportName}();`,
    `export default ${instanceExportName};`,
    "",
  ].join("\n");
}
