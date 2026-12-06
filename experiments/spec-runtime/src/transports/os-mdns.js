import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const ALLOWED_MDNS_SERVICES = Object.freeze([
  "_http._tcp",
  "_ipp._tcp",
  "_matter._tcp",
  "_airplay._tcp",
  "_raop._tcp",
  "_googlecast._tcp",
]);

const ALLOWED_MDNS_SERVICE_SET = new Set(ALLOWED_MDNS_SERVICES);

const DEFAULT_NATIVE_TIMEOUT_MS = 1500;
const DEFAULT_WATCH_INTERVAL_MS = 3000;

const IPV4_MAPPED_IPV6_RE = /(?<=^|[\s([@,;/])::ffff:(?:\d{1,3}\.){3}\d{1,3}(?=$|[\s)\]@,;/])/gi;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const BRACKETED_IPV6_RE = /\[[0-9a-fA-F:]+(?:%[^\]]+)?\](?::\d{1,5})?/g;
const UNBRACKETED_IPV6_RE =
  /(?<=^|[\s(@,;/])(?:(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|:(?::[0-9a-fA-F]{1,4}){1,7}|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}|::)(?:%[a-zA-Z0-9._-]+)?(?=$|[\s)@,;/])/g;
const LOCAL_HOSTNAME_RE =
  /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:local|lan|home|internal|arpa)\.?\b/gi;

const SERVICE_CAPABILITIES = Object.freeze({
  "_http._tcp": Object.freeze(["http", "web-ui"]),
  "_ipp._tcp": Object.freeze(["ipp", "print"]),
  "_matter._tcp": Object.freeze(["matter", "smart-home"]),
  "_airplay._tcp": Object.freeze(["airplay", "media-cast"]),
  "_raop._tcp": Object.freeze(["raop", "audio-cast"]),
  "_googlecast._tcp": Object.freeze(["googlecast", "media-cast"]),
});

const SIMULATOR_DEVICES = Object.freeze({
  "_matter._tcp": Object.freeze([
    Object.freeze({
      name: "Matter Light Hub",
      domain: "local",
      capabilities: Object.freeze(["matter", "smart-home", "lighting"]),
    }),
  ]),
  "_airplay._tcp": Object.freeze([
    Object.freeze({
      name: "Studio AirPlay Display",
      domain: "local",
      capabilities: Object.freeze(["airplay", "media-cast", "video"]),
    }),
  ]),
  "_ipp._tcp": Object.freeze([
    Object.freeze({
      name: "Office IPP Printer",
      domain: "local",
      capabilities: Object.freeze(["ipp", "print", "duplex"]),
    }),
  ]),
  "_http._tcp": Object.freeze([
    Object.freeze({
      name: "Local Dev Server",
      domain: "local",
      capabilities: Object.freeze(["http", "web-ui"]),
    }),
  ]),
  "_raop._tcp": Object.freeze([
    Object.freeze({
      name: "Studio AirPlay Audio",
      domain: "local",
      capabilities: Object.freeze(["raop", "audio-cast"]),
    }),
  ]),
  "_googlecast._tcp": Object.freeze([
    Object.freeze({
      name: "Living Room Cast Display",
      domain: "local",
      capabilities: Object.freeze(["googlecast", "media-cast"]),
    }),
  ]),
});

export function assertAllowedMdnsService(serviceType) {
  const normalized = String(serviceType ?? "").trim().toLowerCase();
  if (!normalized || normalized.includes("*") || !ALLOWED_MDNS_SERVICE_SET.has(normalized)) {
    throw new TypeError(
      `Disallowed mDNS service type '${String(serviceType ?? "")}' (allowed: ${ALLOWED_MDNS_SERVICES.join(", ")})`,
    );
  }
  return normalized;
}

function unescapeAvahiName(raw) {
  return String(raw ?? "").replace(/\\(\d{3})/g, (_, oct) => {
    const code = Number.parseInt(oct, 8);
    return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : " ";
  });
}

function stripNetworkIdentifiers(value) {
  let cleaned = unescapeAvahiName(value);
  cleaned = cleaned.replace(IPV4_MAPPED_IPV6_RE, " ");
  cleaned = cleaned.replace(BRACKETED_IPV6_RE, " ");
  cleaned = cleaned.replace(UNBRACKETED_IPV6_RE, " ");
  cleaned = cleaned.replace(IPV4_RE, " ");
  cleaned = cleaned.replace(LOCAL_HOSTNAME_RE, " ");
  cleaned = cleaned.replace(/\(\s*\)|\[\s*\]/g, " ");
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  cleaned = cleaned.replace(/^[-:@/.,\s]+|[-:@/.,\s]+$/g, "").trim();
  return cleaned || "Unnamed Local Service";
}

function sanitizeDomain(rawDomain) {
  const cleaned = String(rawDomain ?? "local")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  if (!cleaned || /\d+\.\d+\.\d+\.\d+/.test(cleaned) || cleaned.includes(":")) {
    return "local";
  }
  return /^[a-z0-9-]+$/.test(cleaned) ? cleaned : "local";
}

function buildDeviceId(serviceType, domain, name) {
  const digest = createHash("sha256")
    .update(`${serviceType}|${domain}|${name}`)
    .digest("hex")
    .slice(0, 12);
  return `mdns-${digest}`;
}

function buildSanitizedDevice({ name, serviceType, domain = "local", capabilities }) {
  const safeServiceType = assertAllowedMdnsService(serviceType);
  const safeName = stripNetworkIdentifiers(name);
  const safeDomain = sanitizeDomain(domain);
  const baseCaps = Array.isArray(capabilities) && capabilities.length > 0
    ? capabilities.map((c) => stripNetworkIdentifiers(c).toLowerCase()).filter(Boolean)
    : [...(SERVICE_CAPABILITIES[safeServiceType] || [])];

  return {
    id: buildDeviceId(safeServiceType, safeDomain, safeName),
    name: safeName,
    serviceType: safeServiceType,
    domain: safeDomain,
    capabilities: [...new Set(baseCaps)],
  };
}

/**
 * Parse output from `dns-sd -B` (macOS) or `avahi-browse` (Linux) into sanitized
 * `{ id, name, serviceType, domain, capabilities }` records with all IP addresses
 * and hostnames stripped.
 */
export function parseDnsSdBrowseOutput(stdout, serviceType) {
  const expectedService = serviceType !== undefined ? assertAllowedMdnsService(serviceType) : null;
  const lines = String(stdout ?? "").split(/\r?\n/);
  const activeDevices = new Map();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. macOS `dns-sd -B` format:
    // 12:30:01.234  Add  3  14  local.  _http._tcp.  Local Dev Server
    const dnsSdMatch =
      /^\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+(Add|Rmv)\s+\d+\s+\d+\s+(\S+)\s+(\S+)\s+(.+)$/i.exec(line);
    if (dnsSdMatch) {
      const action = dnsSdMatch[1].toLowerCase();
      const rawDomain = dnsSdMatch[2];
      const rawService = dnsSdMatch[3].replace(/\.+$/, "").toLowerCase();
      const rawName = dnsSdMatch[4];

      if (!ALLOWED_MDNS_SERVICE_SET.has(rawService)) continue;
      if (expectedService && rawService !== expectedService) continue;

      const device = buildSanitizedDevice({
        name: rawName,
        serviceType: rawService,
        domain: rawDomain,
      });
      if (action === "rmv") {
        activeDevices.delete(device.id);
      } else {
        activeDevices.set(device.id, device);
      }
      continue;
    }

    // 2. Linux `avahi-browse -p` semicolon-delimited format:
    // +;eth0;IPv4;Office\032IPP\032Printer;_ipp._tcp;local
    // =;eth0;IPv4;Office\032IPP\032Printer;_ipp._tcp;local;printer.local;192.168.1.50;631;"txt"
    if (/^[+=-];/.test(line)) {
      const parts = line.split(";");
      if (parts.length < 6) continue;
      const op = parts[0];
      const rawName = parts[3];
      const rawService = parts[4].replace(/\.+$/, "").toLowerCase();
      const rawDomain = parts[5];

      if (!ALLOWED_MDNS_SERVICE_SET.has(rawService)) continue;
      if (expectedService && rawService !== expectedService) continue;

      const device = buildSanitizedDevice({
        name: rawName,
        serviceType: rawService,
        domain: rawDomain,
      });
      if (op === "-") {
        activeDevices.delete(device.id);
      } else {
        activeDevices.set(device.id, device);
      }
      continue;
    }

    // 3. Linux human-readable `avahi-browse` format:
    // +   en0 IPv4 Studio AirPlay Display   _airplay._tcp   local
    const avahiHumanMatch =
      /^([+-])\s+\S+\s+IPv[46]\s+(.+?)\s+(_[a-z0-9-]+\._(?:tcp|udp))\.?\s+(\S+)$/i.exec(line);
    if (avahiHumanMatch) {
      const op = avahiHumanMatch[1];
      const rawName = avahiHumanMatch[2];
      const rawService = avahiHumanMatch[3].replace(/\.+$/, "").toLowerCase();
      const rawDomain = avahiHumanMatch[4];

      if (!ALLOWED_MDNS_SERVICE_SET.has(rawService)) continue;
      if (expectedService && rawService !== expectedService) continue;

      const device = buildSanitizedDevice({
        name: rawName,
        serviceType: rawService,
        domain: rawDomain,
      });
      if (op === "-") {
        activeDevices.delete(device.id);
      } else {
        activeDevices.set(device.id, device);
      }
    }
  }

  return [...activeDevices.values()];
}

export function createOsMdnsTransport({
  execImpl = execFileAsync,
  platform = process.platform,
  timeoutMs = DEFAULT_NATIVE_TIMEOUT_MS,
} = {}) {
  const boundedTimeoutMs = Math.max(250, Math.min(5000, Number(timeoutMs) || DEFAULT_NATIVE_TIMEOUT_MS));

  async function listServices(params = {}) {
    const rawType = params?.serviceType === undefined ? "_http._tcp" : params.serviceType;
    const serviceType = assertAllowedMdnsService(rawType);
    const mode = params?.mode === "native" ? "native" : "simulator";

    if (mode === "simulator") {
      const templates = SIMULATOR_DEVICES[serviceType] || [];
      const devices = templates.map((item) =>
        buildSanitizedDevice({
          name: item.name,
          serviceType,
          domain: item.domain,
          capabilities: item.capabilities,
        }),
      );
      return {
        mode: "simulator",
        serviceType,
        devices,
        redactedIps: true,
        ts: Date.now(),
      };
    }

    let command;
    let argv;
    if (platform === "darwin") {
      command = "dns-sd";
      argv = ["-B", serviceType, "local."];
    } else if (platform === "linux") {
      command = "avahi-browse";
      argv = ["-p", "-t", serviceType];
    } else {
      return {
        mode: "native",
        serviceType,
        devices: [],
        redactedIps: true,
        fallback: true,
        reason: `Unsupported platform for native mDNS browse: ${platform}`,
        ts: Date.now(),
      };
    }

    try {
      const result = await execImpl(command, argv, { timeout: boundedTimeoutMs });
      const stdout = typeof result === "string" ? result : result?.stdout || "";
      const devices = parseDnsSdBrowseOutput(stdout, serviceType);
      return {
        mode: "native",
        serviceType,
        devices,
        redactedIps: true,
        ts: Date.now(),
      };
    } catch (err) {
      // `dns-sd -B` runs continuously until timeout and returns collected stdout on the timeout error.
      const partialStdout = typeof err?.stdout === "string" ? err.stdout : "";
      if (partialStdout.trim()) {
        const devices = parseDnsSdBrowseOutput(partialStdout, serviceType);
        return {
          mode: "native",
          serviceType,
          devices,
          redactedIps: true,
          ts: Date.now(),
        };
      }
      return {
        mode: "native",
        serviceType,
        devices: [],
        redactedIps: true,
        fallback: true,
        reason: String(err?.message || err),
        ts: Date.now(),
      };
    }
  }

  return {
    name: "os-mdns",
    schemaVersion: 1,
    description:
      "Scoped local network mDNS/DNS-SD service discovery restricted to an allowlist of service types with IP and hostname redaction.",
    schemaText: [
      `Allowed serviceType values: ${ALLOWED_MDNS_SERVICES.join(", ")}`,
      'call("os-mdns", "listServices", { serviceType?: string, mode?: "simulator" | "native" })',
      "  -> Promise<{ mode: string, serviceType: string, devices: Array<{ id, name, serviceType, domain, capabilities }>, redactedIps: true, fallback?: boolean, reason?: string, ts: number }>",
      'subscribe("os-mdns", "watchServices", { serviceType?: string, mode?: "simulator" | "native", intervalMs?: number }, (evt) => void) -> () => void',
      '  evt = { event: "discovered", devices: Array<{ id, name, serviceType, domain, capabilities }>, mode: string, serviceType: string, redactedIps: true, ts: number }',
    ].join("\n"),

    async call(method, params = {}) {
      if (method !== "listServices") {
        throw new Error(`Unsupported os-mdns method: ${method}`);
      }
      return listServices(params);
    },

    subscribe(method, params = {}, emit, signal) {
      if (method !== "watchServices") {
        throw new Error(`Unsupported os-mdns subscription: ${method}`);
      }
      const rawType = params?.serviceType === undefined ? "_http._tcp" : params.serviceType;
      const serviceType = assertAllowedMdnsService(rawType);
      const mode = params?.mode === "native" ? "native" : "simulator";
      const intervalMs = Math.max(250, Math.min(60_000, Number(params?.intervalMs) || DEFAULT_WATCH_INTERVAL_MS));

      if (signal?.aborted) {
        return () => {};
      }

      let active = true;
      let timer = null;

      const emitSimulatorSnapshot = () => {
        if (!active || signal?.aborted) return;
        const templates = SIMULATOR_DEVICES[serviceType] || [];
        const devices = templates.map((item) =>
          buildSanitizedDevice({
            name: item.name,
            serviceType,
            domain: item.domain,
            capabilities: item.capabilities,
          }),
        );
        emit({
          event: "discovered",
          devices,
          mode: "simulator",
          serviceType,
          redactedIps: true,
          ts: Date.now(),
        });
      };

      const pollNative = async () => {
        if (!active || signal?.aborted) return;
        const res = await listServices({ serviceType, mode: "native" });
        if (!active || signal?.aborted) return;
        emit({
          event: "discovered",
          devices: res.devices,
          mode: res.mode,
          serviceType: res.serviceType,
          redactedIps: true,
          ts: res.ts,
        });
      };

      if (mode === "simulator") {
        emitSimulatorSnapshot();
        timer = setInterval(emitSimulatorSnapshot, intervalMs);
      } else {
        pollNative();
        timer = setInterval(pollNative, intervalMs);
      }

      const stop = () => {
        if (!active) return;
        active = false;
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
      };

      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const osMdnsTransport = createOsMdnsTransport();
export default osMdnsTransport;
