import crypto from "node:crypto";

export const SECURITY_DEVICE_COOLDOWN_MS = 500;

export const ALLOWED_SECURITY_OPS = Object.freeze([
  "getVersion",
  "getPublicInfo",
  "verifyPresence",
  "signChallenge",
]);

export const BLOCKED_SECURITY_OPS = Object.freeze([
  "flashFirmware",
  "dumpSecrets",
  "readPrivateKey",
  "eraseDevice",
  "bypassPin",
  "rawApdu",
]);

const ALLOWED_SECURITY_OP_SET = new Set(ALLOWED_SECURITY_OPS);
const BLOCKED_SECURITY_OP_SET = new Set(BLOCKED_SECURITY_OPS);

const DEFAULT_SECURITY_DEVICES = Object.freeze([
  Object.freeze({
    id: "fido2-usb-01",
    label: "Hardware Security Key (USB-C)",
    vendor: "Generic FIDO2",
    transportType: "usb",
    fipsLevel: "FIPS-140-3-L2",
  }),
  Object.freeze({
    id: "fido2-nfc-02",
    label: "Hardware Security Key (NFC)",
    vendor: "Generic FIDO2",
    transportType: "nfc",
    fipsLevel: "FIPS-140-2-L2",
  }),
]);

function makeError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

/**
 * Validate a requested security device operation against the destructive
 * blocklist first and then the strict allowlist.
 *
 * @param {unknown} operation
 * @returns {string}
 */
export function assertAllowedSecurityOp(operation) {
  if (typeof operation !== "string") {
    throw makeError(Error, "OperationRefused", "Security device operation must be a string");
  }
  const trimmed = operation.trim();
  if (!trimmed || BLOCKED_SECURITY_OP_SET.has(trimmed)) {
    throw makeError(
      Error,
      "OperationRefused",
      `Destructive or privileged operation '${trimmed || "(empty)"}' is explicitly blocked`,
    );
  }
  if (!ALLOWED_SECURITY_OP_SET.has(trimmed)) {
    throw makeError(
      Error,
      "OperationRefused",
      `Operation '${trimmed}' is not in ALLOWED_SECURITY_OPS`,
    );
  }
  return trimmed;
}

function toBenignDescriptor(device) {
  return {
    id: String(device.id),
    label: String(device.label),
    vendor: String(device.vendor),
    transportType: String(device.transportType),
    fipsLevel: String(device.fipsLevel),
    allowedOps: [...ALLOWED_SECURITY_OPS],
  };
}

/**
 * Create the policy-gated hardware security device capability proxy transport.
 *
 * @param {object} [options]
 * @param {Array<object>} [options.devices]
 * @param {number} [options.cooldownMs]
 * @param {Function} [options.nowFn]
 */
export function createOsSecurityDevicesTransport({
  devices = DEFAULT_SECURITY_DEVICES,
  cooldownMs = SECURITY_DEVICE_COOLDOWN_MS,
  nowFn = () => Date.now(),
} = {}) {
  const effectiveCooldownMs = Math.max(0, Number(cooldownMs) || 0);
  const registry = new Map(
    (Array.isArray(devices) ? devices : DEFAULT_SECURITY_DEVICES).map((d) => [
      String(d.id),
      Object.freeze({
        id: String(d.id),
        label: String(d.label),
        vendor: String(d.vendor),
        transportType: String(d.transportType),
        fipsLevel: String(d.fipsLevel),
      }),
    ]),
  );
  const lastOpByDevice = new Map();

  async function listSecurityDevices() {
    return [...registry.values()].map(toBenignDescriptor);
  }

  async function requestSafeOperation(args = {}) {
    // 1. Check BLOCKED_SECURITY_OPS first and enforce ALLOWED_SECURITY_OPS allowlist.
    const operation = assertAllowedSecurityOp(args?.operation);

    // 2. Require explicit transient user activation.
    if (args?.userActivation !== true) {
      throw makeError(
        Error,
        "UserActivationRequired",
        "os-security-devices operations require transient user activation (userActivation === true)",
      );
    }

    // 3. Validate deviceId exists in the benign registry.
    const deviceId = typeof args?.deviceId === "string" ? args.deviceId.trim() : "";
    const device = registry.get(deviceId);
    if (!device) {
      throw makeError(Error, "DeviceNotFound", `Unknown security device '${deviceId}'`);
    }

    // 4. Validate operation-specific inputs before consuming cooldown slot.
    let validatedChallenge = null;
    if (operation === "signChallenge") {
      if (typeof args?.challenge !== "string" || args.challenge.trim().length === 0 || args.challenge.length > 256) {
        throw makeError(
          TypeError,
          "InvalidChallenge",
          "signChallenge requires a non-empty challenge string (max 256 chars)",
        );
      }
      validatedChallenge = args.challenge;
    }

    // 5. Enforce per-device cooldown to block rapid bursts.
    const now = nowFn();
    const prev = lastOpByDevice.get(deviceId) ?? -Infinity;
    if (now - prev < effectiveCooldownMs) {
      throw makeError(
        Error,
        "CooldownActive",
        `Wait ${effectiveCooldownMs}ms between operations on security device '${deviceId}'`,
      );
    }
    lastOpByDevice.set(deviceId, now);

    if (operation === "getVersion") {
      return {
        ok: true,
        deviceId: device.id,
        operation,
        status: "ready",
        publicAttestation: {
          ctapVersion: "2.1",
          firmwareChannel: "read-only",
          fipsLevel: device.fipsLevel,
          algorithm: "ES256",
        },
        timestamp: now,
      };
    }

    if (operation === "getPublicInfo") {
      return {
        ok: true,
        deviceId: device.id,
        operation,
        status: "available",
        publicAttestation: {
          label: device.label,
          vendor: device.vendor,
          transportType: device.transportType,
          fipsLevel: device.fipsLevel,
          allowedOps: [...ALLOWED_SECURITY_OPS],
        },
        timestamp: now,
      };
    }

    if (operation === "verifyPresence") {
      return {
        ok: true,
        deviceId: device.id,
        operation,
        status: "user-present",
        publicAttestation: {
          userPresent: true,
          userVerified: false,
          transportType: device.transportType,
        },
        timestamp: now,
      };
    }

    // signChallenge: return deterministic public attestation digest without any key material or secrets.
    const challengeDigest = crypto
      .createHash("sha256")
      .update(`${device.id}:${validatedChallenge}`)
      .digest("hex");

    return {
      ok: true,
      deviceId: device.id,
      operation: "signChallenge",
      status: "signed",
      publicAttestation: {
        algorithm: "ES256",
        format: "public-attestation",
        userPresent: true,
        challengeSha256: challengeDigest,
      },
      timestamp: now,
    };
  }

  return {
    name: "os-security-devices",
    schemaVersion: 1,
    description:
      "Policy-gated hardware security token proxy enforcing strict safe-operation allowlists, destructive op blocklists, user activation, and per-device cooldown.",
    schemaText: [
      `Allowed operations: ${ALLOWED_SECURITY_OPS.join(", ")}`,
      `Blocked operations: ${BLOCKED_SECURITY_OPS.join(", ")}`,
      'call("os-security-devices", "listSecurityDevices", {})',
      "  -> Promise<Array<{ id: string, label: string, vendor: string, transportType: string, fipsLevel: string, allowedOps: string[] }>>",
      'call("os-security-devices", "requestSafeOperation", { deviceId: string, operation: string, challenge?: string, userActivation: boolean })',
      `  -> Promise<{ ok: true, deviceId: string, operation: string, status: string, publicAttestation: object, timestamp: number }> (requires userActivation === true; ${effectiveCooldownMs}ms per-device cooldown)`,
    ].join("\n"),

    async call(method, args = {}) {
      if (method === "listSecurityDevices") {
        return listSecurityDevices();
      }
      if (method === "requestSafeOperation") {
        return requestSafeOperation(args);
      }
      throw new Error(`Unsupported os-security-devices method: ${method}`);
    },
  };
}

export const osSecurityDevicesTransport = createOsSecurityDevicesTransport();
export default osSecurityDevicesTransport;
