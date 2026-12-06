import { planApiBindingMock } from "./api-discovery.js";
import { parseWebIdlContract, resolveCustomIdlTransports, validateIdlSpecInput } from "./idl-studio.js";
import { createModelInstance, resolveProvider, streamModelText } from "./llm-bridge.js";

const FORBIDDEN_MOUNT_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "location",
  "document",
  "eval",
  "Function",
  "fetch",
  "localStorage",
  "sessionStorage",
  "cookie",
  "open",
  "top",
  "parent",
  "frames",
  "self",
  "window",
  "globalThis",
]);

const WEBIDL_RESERVED_KEYWORDS = new Set([
  "any",
  "async",
  "attribute",
  "boolean",
  "byte",
  "callback",
  "const",
  "constructor",
  "default",
  "deleter",
  "dictionary",
  "double",
  "enum",
  "float",
  "getter",
  "includes",
  "inherit",
  "interface",
  "iterable",
  "legacycaller",
  "long",
  "maplike",
  "mixin",
  "namespace",
  "object",
  "octet",
  "optional",
  "partial",
  "readonly",
  "required",
  "setlike",
  "setter",
  "short",
  "static",
  "stringifier",
  "symbol",
  "typedef",
  "undefined",
]);

const ENUM_TOKEN_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const HOST_PARTIAL_NAMES = new Set(["Navigator", "Window", "WorkerNavigator", "WorkerGlobalScope"]);

const KNOWN_DOMAIN_ENUMS = [
  { name: "HapticPattern", values: ["generic", "alignment", "levelChange"] },
  { name: "ThermalState", values: ["nominal", "fair", "serious", "critical"] },
  { name: "PowerSourceKind", values: ["ac", "battery", "unknown"] },
  { name: "AmbientLightLevel", values: ["dark", "dim", "indoor", "bright", "sunlight"] },
  { name: "BleTransportMode", values: ["simulator", "native"] },
];

const KNOWN_TRANSPORT_SPECS = {
  "macos-thermal": {
    verbs: ["readSnapshot", "watch"],
    boundary: "Read-only host thermal pressure and battery telemetry; watch polling is floored at 1000ms.",
  },
  "macos-haptics": {
    verbs: ["perform"],
    boundary: "Actuator requires transient user activation and enforces a 50ms (20 Hz) per-origin rate limit.",
  },
  "macos-ambient-light": {
    verbs: ["readQuantized", "watch"],
    boundary: "Host-quantized to 5 coarse lux buckets (5, 30, 180, 650, 2500 lux) before crossing process boundaries.",
  },
  "ble-gatt": {
    verbs: ["listDevices", "subscribeCharacteristic"],
    boundary: "Origin-consented BLE GATT characteristic byte pipe restricted to validated hex UUIDs.",
  },
};

function splitIntoWords(input) {
  return String(input || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function toCamelCase(input, fallback = "capability") {
  const words = splitIntoWords(input);
  if (!words.length) return fallback;
  const out = words
    .map((w, idx) => {
      const lower = w.toLowerCase();
      return idx === 0 ? lower : lower[0].toUpperCase() + lower.slice(1);
    })
    .join("");
  return /^[A-Za-z_$]/.test(out) ? out : `${fallback}${out}`;
}

function toPascalCase(input, fallback = "Capability") {
  const words = splitIntoWords(input);
  if (!words.length) return fallback;
  const out = words
    .map((w) => {
      const lower = w.toLowerCase();
      return lower[0].toUpperCase() + lower.slice(1);
    })
    .join("");
  return /^[A-Za-z_$]/.test(out) ? out : `${fallback}${out}`;
}

function toSnakeCase(input, fallback = "capability") {
  const words = splitIntoWords(input).map((w) => w.toLowerCase());
  if (!words.length) return fallback;
  const out = words.join("_");
  return /^[a-z]/.test(out) ? out : `${fallback}_${out}`;
}

function toKebabCase(input, fallback = "discovered-api") {
  const words = splitIntoWords(input).map((w) => w.toLowerCase());
  const raw = words.join("-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  const clean = raw.slice(0, 64).replace(/-+$/g, "");
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(clean) ? clean : fallback;
}

function toTitleCase(input, fallback = "Discovered Web API") {
  const words = splitIntoWords(input);
  if (!words.length) return fallback;
  return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

function sanitizeMountLeaf(rawLeaf) {
  let leaf = toCamelCase(rawLeaf, "discoveredApi");
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(leaf)) {
    leaf = "discoveredApi";
  }
  if (FORBIDDEN_MOUNT_SEGMENTS.has(leaf) || leaf.toLowerCase().startsWith("__spec")) {
    leaf = `${leaf}Api`;
  }
  return leaf;
}

function sanitizeMethodName(rawName, fallback = "invoke") {
  let name = toCamelCase(rawName, fallback);
  if (WEBIDL_RESERVED_KEYWORDS.has(name)) {
    name = `${name}Action`;
  }
  return name;
}

function sanitizeFieldName(rawName, fallback = "value") {
  let name = String(rawName || "")
    .trim()
    .replace(/[^A-Za-z0-9_$]/g, "");
  if (!name || !/^[A-Za-z_$]/.test(name)) {
    name = fallback;
  }
  if (WEBIDL_RESERVED_KEYWORDS.has(name)) {
    name = `${name}Value`;
  }
  return name;
}

function normalizeCallPath(rawPath) {
  return String(rawPath || "")
    .trim()
    .replace(/^(?:window\.)?api\./i, "")
    .replace(/^\.+|\.+$/g, "");
}

function inferArgShapesFromPlanIdl(plan) {
  const idl = String(plan?.inferredWebIdl || "");
  if (!idl) return [];
  const m = /\(([^)]*)\)\s*;/.exec(idl);
  if (!m || !m[1].trim()) return [];
  const shapes = [];
  for (const rawParam of m[1].split(",")) {
    const p = rawParam.trim();
    if (!p) continue;
    if (/\bAbortSignal\b/.test(p)) shapes.push({ kind: "AbortSignal" });
    else if (/\bFunction\b|\bEventListener\b|\bCallback\b/.test(p)) shapes.push({ kind: "function" });
    else if (/\bobject\b|\bOptions\b/i.test(p)) shapes.push({ kind: "object", keys: [], sample: {} });
    else if (/\bDOMString\b|\bUSVString\b/.test(p)) shapes.push({ kind: "string", sample: "" });
    else if (/\bboolean\b/.test(p)) shapes.push({ kind: "boolean", sample: false });
    else if (/\b(?:double|float|long|short|octet|byte)\b/.test(p)) shapes.push({ kind: "number", sample: 0 });
    else if (/\bBufferSource\b/.test(p)) shapes.push({ kind: "BufferSource" });
    else if (/\bsequence\s*</i.test(p)) shapes.push({ kind: "array", sample: [] });
    else shapes.push({ kind: "any" });
  }
  return shapes;
}

function normalizeDiscoveredCalls(discoveredCalls) {
  if (!Array.isArray(discoveredCalls) || discoveredCalls.length === 0) {
    throw new Error("crystallizeDesirePaths requires a non-empty array of discovered calls");
  }

  const byPath = new Map();
  for (const raw of discoveredCalls) {
    if (!raw || typeof raw !== "object") continue;
    const dotPath = normalizeCallPath(raw.path ?? raw.request?.path ?? "");
    if (!dotPath) continue;

    const plan = raw.plan && typeof raw.plan === "object" ? raw.plan : null;
    const explicitShapes = Array.isArray(raw.argShapes)
      ? raw.argShapes
      : Array.isArray(raw.request?.argShapes)
        ? raw.request.argShapes
        : [];
    const argShapes = explicitShapes.length > 0 ? explicitShapes : inferArgShapesFromPlanIdl(plan);
    const callerContext = String(raw.callerContext ?? raw.request?.callerContext ?? "").trim();
    const provenance = raw.provenance && typeof raw.provenance === "object" ? raw.provenance : null;
    const callCount = Math.max(1, Number(raw.callCount || 1));

    let entry = byPath.get(dotPath);
    if (!entry) {
      entry = {
        path: dotPath,
        segments: dotPath.split(".").map((s) => s.trim()).filter(Boolean),
        callCount: 0,
        argPositions: [],
        callerContexts: [],
        plans: [],
        provenances: [],
      };
      byPath.set(dotPath, entry);
    }

    entry.callCount += callCount;
    if (callerContext && !entry.callerContexts.includes(callerContext)) {
      entry.callerContexts.push(callerContext);
    }
    if (plan) entry.plans.push(plan);
    if (provenance) entry.provenances.push(provenance);

    for (let i = 0; i < argShapes.length; i += 1) {
      const shape = argShapes[i];
      if (!shape || typeof shape !== "object") continue;
      if (!entry.argPositions[i]) {
        entry.argPositions[i] = {
          kinds: new Set(),
          stringSamples: [],
          numberSamples: [],
          booleanSamples: [],
          arrayElementKinds: new Set(),
          arrayStringSamples: [],
          objectKeys: new Set(),
          objectKeySamples: new Map(),
          hasAbortSignal: false,
        };
      }
      const pos = entry.argPositions[i];
      const kind = String(shape.kind || "any");
      pos.kinds.add(kind);

      if (kind === "AbortSignal") {
        pos.hasAbortSignal = true;
      } else if (kind === "string" && typeof shape.sample === "string") {
        if (!pos.stringSamples.includes(shape.sample)) {
          pos.stringSamples.push(shape.sample);
        }
      } else if (kind === "number" && typeof shape.sample === "number" && Number.isFinite(shape.sample)) {
        pos.numberSamples.push(shape.sample);
      } else if (kind === "boolean" && typeof shape.sample === "boolean") {
        pos.booleanSamples.push(shape.sample);
      } else if (kind === "array") {
        if (Array.isArray(shape.sample)) {
          for (const elem of shape.sample) {
            if (typeof elem === "string") {
              if (["string", "number", "boolean", "object", "function", "undefined"].includes(elem)) {
                pos.arrayElementKinds.add(elem);
              } else {
                pos.arrayElementKinds.add("string");
                if (!pos.arrayStringSamples.includes(elem)) {
                  pos.arrayStringSamples.push(elem);
                }
              }
            } else if (typeof elem === "number") {
              pos.arrayElementKinds.add("number");
            } else if (typeof elem === "boolean") {
              pos.arrayElementKinds.add("boolean");
            }
          }
        }
      } else if (kind === "object") {
        if (Array.isArray(shape.keys)) {
          for (const k of shape.keys) {
            if (typeof k === "string" && k.trim()) {
              pos.objectKeys.add(k.trim());
              if (k.trim() === "signal") pos.hasAbortSignal = true;
            }
          }
        }
        if (shape.sample && typeof shape.sample === "object" && !Array.isArray(shape.sample)) {
          for (const [k, v] of Object.entries(shape.sample)) {
            pos.objectKeys.add(k);
            if (!pos.objectKeySamples.has(k)) pos.objectKeySamples.set(k, []);
            pos.objectKeySamples.get(k).push(v);
            if (v === "[AbortSignal]" || k === "signal") {
              pos.hasAbortSignal = true;
            }
          }
        }
      }
    }
  }

  const grouped = [...byPath.values()];
  if (grouped.length === 0) {
    throw new Error("crystallizeDesirePaths requires at least one discovered call with a non-empty path");
  }
  return grouped;
}

function findCommonNamespacePrefix(groupedCalls) {
  const prefixLists = groupedCalls.map((c) => c.segments.slice(0, -1));
  if (prefixLists.length === 0 || prefixLists.some((p) => p.length === 0)) {
    return [];
  }
  const common = [];
  const first = prefixLists[0];
  for (let i = 0; i < first.length; i += 1) {
    const candidate = first[i];
    if (prefixLists.every((list) => list[i] === candidate)) {
      common.push(candidate);
    } else {
      break;
    }
  }
  return common;
}

function assignMethodNames(groupedCalls, commonPrefix) {
  const remainders = groupedCalls.map((call) => {
    const rest = call.segments.slice(commonPrefix.length);
    const leaf = rest[rest.length - 1] || call.segments[call.segments.length - 1] || "invoke";
    return { call, rest, leaf };
  });

  const leafCounts = new Map();
  for (const item of remainders) {
    const key = sanitizeMethodName(item.leaf);
    leafCounts.set(key, (leafCounts.get(key) || 0) + 1);
  }

  const used = new Set();
  return remainders.map(({ call, rest, leaf }) => {
    const simpleLeaf = sanitizeMethodName(leaf);
    let candidate =
      leafCounts.get(simpleLeaf) > 1 && rest.length > 1
        ? sanitizeMethodName(rest.join(" "))
        : simpleLeaf;

    if (used.has(candidate)) {
      candidate = sanitizeMethodName(call.segments.join(" "));
    }
    let idx = 2;
    const base = candidate;
    while (used.has(candidate)) {
      candidate = `${base}${idx}`;
      idx += 1;
    }
    used.add(candidate);
    return { call, methodName: candidate };
  });
}

function findMatchingKnownEnum(samples) {
  if (!samples || samples.length === 0) return null;
  for (const known of KNOWN_DOMAIN_ENUMS) {
    if (samples.every((s) => known.values.includes(s))) {
      return known;
    }
  }
  return null;
}

function extractContextLiteralChoices(sample, callerContext) {
  if (!sample || !callerContext || !ENUM_TOKEN_RE.test(sample)) return null;
  const escaped = sample.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const arrayRe = new RegExp(`\\[([^\\]]*["']${escaped}["'][^\\]]*)\\]`, "g");
  for (const match of callerContext.matchAll(arrayRe)) {
    const vals = [];
    for (const q of match[1].matchAll(/["']([A-Za-z][A-Za-z0-9_-]{0,31})["']/g)) {
      if (!vals.includes(q[1])) vals.push(q[1]);
    }
    if (vals.length >= 2 && vals.length <= 12) {
      return vals;
    }
  }
  return null;
}

function inferEnumForStringSamples(samples, fallbackName, callerContext, enumRegistry) {
  const cleanSamples = [...new Set((samples || []).filter((s) => typeof s === "string" && ENUM_TOKEN_RE.test(s)))];
  if (cleanSamples.length === 0) return null;

  const known = findMatchingKnownEnum(cleanSamples);
  if (known) {
    if (!enumRegistry.has(known.name)) {
      enumRegistry.set(known.name, [...known.values]);
    }
    return known.name;
  }

  if (cleanSamples.length >= 2) {
    const enumName = toPascalCase(fallbackName, "OptionKind");
    if (!enumRegistry.has(enumName)) {
      enumRegistry.set(enumName, cleanSamples);
    }
    return enumName;
  }

  const contextChoices = extractContextLiteralChoices(cleanSamples[0], callerContext);
  if (contextChoices && contextChoices.length >= 2) {
    const enumName = toPascalCase(fallbackName, "OptionKind");
    if (!enumRegistry.has(enumName)) {
      enumRegistry.set(enumName, contextChoices);
    }
    return enumName;
  }

  return null;
}

function inferNumericWebIdlType(samples, nameHint = "") {
  const nums = (samples || []).filter((n) => typeof n === "number" && Number.isFinite(n));
  const looksUnsigned = /(?:ms|interval|timeout|duration|count|limit|max|min|bpm|level|size|length|port|fps)$/i.test(
    nameHint,
  );
  if (nums.length > 0 && nums.every((n) => Number.isInteger(n))) {
    if (nums.every((n) => n >= 0)) {
      return "unsigned long";
    }
    return "long";
  }
  if (nums.length === 0 && looksUnsigned) {
    return "unsigned long";
  }
  return "double";
}

function inferFieldWebIdlType(key, sampleValues, prefixName, callerContext, enumRegistry) {
  const cleanKey = sanitizeFieldName(key);
  if (cleanKey === "signal" || sampleValues.includes("[AbortSignal]")) {
    return { type: "AbortSignal", defaultExpr: null, hasAbortSignal: true };
  }

  const bools = sampleValues.filter((v) => typeof v === "boolean");
  const nums = sampleValues.filter((v) => typeof v === "number" && Number.isFinite(v));
  const strs = sampleValues.filter(
    (v) =>
      typeof v === "string" &&
      v !== "[object]" &&
      v !== "[AbortSignal]" &&
      !/^\[array:\d+\]$/.test(v),
  );
  const hasArray = sampleValues.some((v) => Array.isArray(v) || (typeof v === "string" && /^\[array:\d+\]$/.test(v)));
  const hasObj = sampleValues.some((v) => v === "[object]" || (v && typeof v === "object" && !Array.isArray(v)));

  if (bools.length > 0 && nums.length === 0 && strs.length === 0) {
    return { type: "boolean", defaultExpr: String(bools[0]), hasAbortSignal: false };
  }
  if (nums.length > 0 && strs.length === 0 && bools.length === 0) {
    const numType = inferNumericWebIdlType(nums, cleanKey);
    return { type: numType, defaultExpr: String(nums[0]), hasAbortSignal: false };
  }
  if (strs.length > 0 && nums.length === 0 && bools.length === 0) {
    const enumName = inferEnumForStringSamples(strs, `${prefixName}${toPascalCase(cleanKey)}Kind`, callerContext, enumRegistry);
    if (enumName) {
      return { type: enumName, defaultExpr: JSON.stringify(strs[0]), hasAbortSignal: false };
    }
    return { type: "DOMString", defaultExpr: JSON.stringify(strs[0]), hasAbortSignal: false };
  }
  if (hasArray) {
    return { type: "sequence<any>", defaultExpr: null, hasAbortSignal: false };
  }
  if (hasObj) {
    return { type: "object", defaultExpr: null, hasAbortSignal: false };
  }

  if (/(?:ms|interval|timeout|duration|count|limit|delay)$/i.test(cleanKey)) {
    return { type: "unsigned long", defaultExpr: null, hasAbortSignal: false };
  }
  if (/^(?:is|has|enable|use|auto|active|charging|quantized)/i.test(cleanKey)) {
    return { type: "boolean", defaultExpr: null, hasAbortSignal: false };
  }
  if (/(?:mode|pattern|level|state|theme|label|name|id|uuid|source|zone)$/i.test(cleanKey)) {
    return { type: "DOMString", defaultExpr: null, hasAbortSignal: false };
  }
  return { type: "any", defaultExpr: null, hasAbortSignal: false };
}

function parseReturnShapeFields(returnShape) {
  const text = String(returnShape || "");
  const m = /\{([^}]+)\}/.exec(text);
  if (!m) return [];
  const rawFields = m[1]
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const fields = [];
  for (const part of rawFields) {
    const colonParts = part.split(":");
    const rawName = colonParts[0].replace(/\?$/, "").trim();
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(rawName)) continue;
    const nullable = colonParts[0].trim().endsWith("?");
    const explicitType = colonParts[1]?.trim() || "";
    let idlType = "any";
    if (explicitType === "true" || explicitType === "false" || /^boolean$/i.test(explicitType)) {
      idlType = "boolean";
    } else if (/^(?:ts|measuredAt|computedAt|timestamp)$/i.test(rawName)) {
      idlType = "DOMHighResTimeStamp";
    } else if (/^(?:ok|charging|simulated|quantized|lowPowerMode|active|pureJs)$/i.test(rawName)) {
      idlType = "boolean";
    } else if (/^(?:sensorContact)$/i.test(rawName)) {
      idlType = "boolean?";
    } else if (/^(?:bpm|thermalLevel|recommendedFps|count|percentMax|cooldownMs)$/i.test(rawName)) {
      idlType = "unsigned long";
    } else if (/^(?:batteryPercent)$/i.test(rawName)) {
      idlType = "unsigned short?";
    } else if (/^(?:illuminance|brightnessStep|rssi)$/i.test(rawName)) {
      idlType = "double";
    } else if (/^(?:rrIntervals)$/i.test(rawName)) {
      idlType = "sequence<double>";
    } else if (/^(?:rawBytes)$/i.test(rawName)) {
      idlType = "sequence<octet>";
    } else if (/^(?:composedFrom|patterns|results)$/i.test(rawName)) {
      idlType = "sequence<DOMString>";
    } else if (/^(?:thermal|ambientLight|result)$/i.test(rawName)) {
      idlType = "object";
    } else if (/^(?:zone|pattern|level|thermalState|powerSource|recommendation|recommendedTheme|source|deviceName|status|mode|path)$/i.test(rawName)) {
      idlType = "DOMString";
    }
    if (nullable && !idlType.endsWith("?") && idlType !== "any" && !idlType.startsWith("sequence<")) {
      idlType = `${idlType}?`;
    }
    fields.push({ name: sanitizeFieldName(rawName), type: idlType });
  }
  return fields;
}

function inferMethodReturnType({
  interfaceName,
  methodName,
  callTransports,
  plan,
  hasArrayArg,
  hasCallbackArg,
  enumRegistry,
  dictRegistry,
}) {
  const hasThermal = callTransports.includes("macos-thermal");
  const hasLight = callTransports.includes("macos-ambient-light");
  const hasHaptics = callTransports.includes("macos-haptics");
  const hasBle = callTransports.includes("ble-gatt");

  if (hasCallbackArg && /^(?:watch|subscribe|observe|stream)/i.test(methodName)) {
    return "Promise<undefined>";
  }

  if (hasThermal && hasLight) {
    enumRegistry.set("ThermalState", ["nominal", "fair", "serious", "critical"]);
    enumRegistry.set("AmbientLightLevel", ["dark", "dim", "indoor", "bright", "sunlight"]);
    const dictName = `${interfaceName}EnvironmentProfile`;
    if (!dictRegistry.has(dictName)) {
      dictRegistry.set(dictName, [
        { name: "thermalState", type: "ThermalState" },
        { name: "thermalLevel", type: "unsigned short" },
        { name: "lowPowerMode", type: "boolean" },
        { name: "lightLevel", type: "AmbientLightLevel" },
        { name: "illuminance", type: "double" },
        { name: "recommendedTheme", type: "DOMString" },
        { name: "recommendedFps", type: "unsigned short" },
        { name: "composedFrom", type: "sequence<DOMString>" },
        { name: "measuredAt", type: "DOMHighResTimeStamp" },
      ]);
    }
    return `Promise<${dictName}>`;
  }

  if (hasThermal) {
    enumRegistry.set("ThermalState", ["nominal", "fair", "serious", "critical"]);
    enumRegistry.set("PowerSourceKind", ["ac", "battery", "unknown"]);
    const dictName = `${interfaceName}ThermalSnapshot`;
    if (!dictRegistry.has(dictName)) {
      dictRegistry.set(dictName, [
        { name: "thermalState", type: "ThermalState" },
        { name: "thermalLevel", type: "unsigned short" },
        { name: "lowPowerMode", type: "boolean" },
        { name: "powerSource", type: "PowerSourceKind" },
        { name: "batteryPercent", type: "unsigned short?" },
        { name: "charging", type: "boolean" },
        { name: "recommendation", type: "DOMString" },
        { name: "measuredAt", type: "DOMHighResTimeStamp" },
      ]);
    }
    return `Promise<${dictName}>`;
  }

  if (hasLight) {
    enumRegistry.set("AmbientLightLevel", ["dark", "dim", "indoor", "bright", "sunlight"]);
    const dictName = `${interfaceName}AmbientLightReading`;
    if (!dictRegistry.has(dictName)) {
      dictRegistry.set(dictName, [
        { name: "illuminance", type: "double" },
        { name: "level", type: "AmbientLightLevel" },
        { name: "brightnessStep", type: "double" },
        { name: "quantized", type: "boolean" },
        { name: "recommendedTheme", type: "DOMString" },
        { name: "measuredAt", type: "DOMHighResTimeStamp" },
      ]);
    }
    return `Promise<${dictName}>`;
  }

  if (hasHaptics) {
    enumRegistry.set("HapticPattern", ["generic", "alignment", "levelChange"]);
    const dictName = `${interfaceName}HapticResult`;
    if (!dictRegistry.has(dictName)) {
      dictRegistry.set(dictName, [
        { name: "ok", type: "boolean" },
        { name: "pattern", type: "HapticPattern" },
        { name: "cooldownMs", type: "unsigned long" },
        { name: "simulated", type: "boolean" },
        { name: "ts", type: "DOMHighResTimeStamp" },
      ]);
    }
    if (hasArrayArg || /^(?:play|sequence|pattern)/i.test(methodName)) {
      return `Promise<sequence<${dictName}>>`;
    }
    return `Promise<${dictName}>`;
  }

  if (hasBle) {
    if (/^(?:list|scan)|devices$/i.test(methodName)) {
      const dictName = `${interfaceName}BleDevice`;
      if (!dictRegistry.has(dictName)) {
        dictRegistry.set(dictName, [
          { name: "id", type: "DOMString" },
          { name: "name", type: "DOMString" },
          { name: "rssi", type: "long" },
        ]);
      }
      return `Promise<sequence<${dictName}>>`;
    }
    const dictName = `${interfaceName}HeartRateReading`;
    if (!dictRegistry.has(dictName)) {
      dictRegistry.set(dictName, [
        { name: "bpm", type: "unsigned short" },
        { name: "sensorContact", type: "boolean?" },
        { name: "rrIntervals", type: "sequence<double>" },
        { name: "rawBytes", type: "sequence<octet>" },
        { name: "deviceName", type: "DOMString?" },
        { name: "ts", type: "DOMHighResTimeStamp" },
      ]);
    }
    return `Promise<${dictName}>`;
  }

  const parsedFields = parseReturnShapeFields(plan?.returnShape);
  const dictName = `${interfaceName}${toPascalCase(methodName)}Result`;
  if (!dictRegistry.has(dictName)) {
    dictRegistry.set(
      dictName,
      parsedFields.length > 0
        ? parsedFields
        : [
            { name: "ok", type: "boolean" },
            { name: "computedAt", type: "DOMHighResTimeStamp" },
          ],
    );
  }
  return `Promise<${dictName}>`;
}

function buildSampleCallArgs(methodMeta) {
  const args = [];
  for (const param of methodMeta.paramDetails) {
    if (param.kind === "object") {
      const entries = [];
      for (const field of param.dictFields || []) {
        if (field.type === "AbortSignal") {
          entries.push("signal: controller.signal");
        } else if (field.defaultExpr !== null && field.defaultExpr !== undefined) {
          entries.push(`${field.name}: ${field.defaultExpr}`);
        }
      }
      args.push(entries.length > 0 ? `{ ${entries.join(", ")} }` : "{}");
    } else if (param.kind === "AbortSignal") {
      args.push("controller.signal");
    } else if (param.kind === "function") {
      args.push("(update) => console.log(update)");
    } else if (param.kind === "string") {
      args.push(JSON.stringify(param.sample ?? "default"));
    } else if (param.kind === "number") {
      args.push(String(param.sample ?? 1));
    } else if (param.kind === "boolean") {
      args.push(String(Boolean(param.sample)));
    } else if (param.kind === "array") {
      args.push(JSON.stringify(param.sample ?? ["alignment"]));
    } else if (param.kind === "BufferSource") {
      args.push("new Uint8Array([0x06, 72])");
    }
  }
  return args;
}

function buildDeterministicDesirePathSpec(
  discoveredCalls,
  { slug = "", title = "", mount = "", router = null } = {},
) {
  const groupedCalls = normalizeDiscoveredCalls(discoveredCalls);
  const sourcePaths = groupedCalls.map((c) => c.path);

  const availableTransports =
    router && typeof router.listTransports === "function" ? router.listTransports() : [];
  const availableSet = new Set(availableTransports);
  const availableSchemas =
    router && typeof router.listTransportSchemas === "function" ? router.listTransportSchemas() : [];

  const syntheticDomainSchemas =
    availableSchemas.length > 0
      ? availableSchemas
      : Object.keys(KNOWN_TRANSPORT_SPECS).map((name) => ({ name }));

  const observedTransports = [];
  const allowlistedTransports = [];
  const callMetaByPath = new Map();

  for (const call of groupedCalls) {
    const mergedContext = call.callerContexts.join("\n");
    const explicitPlan = call.plans.find((p) => p && p.status !== "unsupported") || call.plans[0] || null;
    const rawArgShapes = call.argPositions.map((pos) => {
      if (pos.hasAbortSignal && pos.kinds.has("AbortSignal")) return { kind: "AbortSignal" };
      if (pos.kinds.has("function")) return { kind: "function" };
      if (pos.kinds.has("object")) {
        const sample = {};
        for (const [k, vals] of pos.objectKeySamples.entries()) {
          if (vals.length > 0) sample[k] = vals[0];
        }
        return { kind: "object", keys: [...pos.objectKeys], sample };
      }
      if (pos.kinds.has("array")) return { kind: "array", sample: [...pos.arrayElementKinds] };
      if (pos.kinds.has("string")) return { kind: "string", sample: pos.stringSamples[0] || "" };
      if (pos.kinds.has("number")) return { kind: "number", sample: pos.numberSamples[0] ?? 0 };
      if (pos.kinds.has("boolean")) return { kind: "boolean", sample: pos.booleanSamples[0] ?? false };
      if (pos.kinds.has("BufferSource")) return { kind: "BufferSource" };
      return { kind: "any" };
    });

    const inferredPlan =
      explicitPlan ||
      planApiBindingMock(
        {
          path: call.path,
          callerContext: mergedContext,
          argShapes: rawArgShapes,
        },
        syntheticDomainSchemas,
      );

    const callObserved = [];
    const addTransport = (name) => {
      const clean = String(name || "").trim();
      if (!clean || clean === "auto" || clean === "pure-js") return;
      if (!callObserved.includes(clean)) callObserved.push(clean);
      if (!observedTransports.includes(clean)) observedTransports.push(clean);
      if (availableSet.has(clean) && !allowlistedTransports.includes(clean)) {
        allowlistedTransports.push(clean);
      }
    };

    if (Array.isArray(explicitPlan?.matchedTransports)) {
      for (const t of explicitPlan.matchedTransports) addTransport(t);
    }
    for (const prov of call.provenances) {
      if (Array.isArray(prov?.resolvedTransports)) {
        for (const t of prov.resolvedTransports) addTransport(t);
      } else if (typeof prov?.transport === "string") {
        for (const tok of prov.transport.split(/[,+]/)) addTransport(tok);
      }
    }
    if (callObserved.length === 0 && Array.isArray(inferredPlan?.matchedTransports)) {
      for (const t of inferredPlan.matchedTransports) addTransport(t);
    }

    callMetaByPath.set(call.path, {
      plan: inferredPlan,
      observedTransports: callObserved,
      mergedContext,
    });
  }

  const transportValue = allowlistedTransports.length > 0 ? allowlistedTransports.join(",") : "pure-js";

  const commonPrefix = findCommonNamespacePrefix(groupedCalls);
  const methodAssignments = assignMethodNames(groupedCalls, commonPrefix);

  let clusterBase;
  if (commonPrefix.length > 0) {
    clusterBase = commonPrefix.join(" ");
  } else {
    const distinctRoots = [];
    for (const call of groupedCalls) {
      const root = call.segments.length > 1 ? call.segments[0] : call.segments[0];
      if (root && !distinctRoots.includes(root)) distinctRoots.push(root);
    }
    if (distinctRoots.length === 1) {
      clusterBase = distinctRoots[0];
    } else if (distinctRoots.length === 2) {
      clusterBase = `${distinctRoots[0]} ${distinctRoots[1]}`;
    } else {
      clusterBase = `${distinctRoots[0] || "discovered"} unified`;
    }
  }

  const trimmedMount = String(mount || "").trim();
  const trimmedSlug = String(slug || "").trim();
  const trimmedTitle = String(title || "").trim();

  let resolvedMount;
  if (trimmedMount) {
    if (/^(?:navigator|window)\./.test(trimmedMount)) {
      resolvedMount = trimmedMount;
    } else {
      resolvedMount = `navigator.${sanitizeMountLeaf(trimmedMount)}`;
    }
  } else if (trimmedSlug) {
    resolvedMount = `navigator.${sanitizeMountLeaf(trimmedSlug)}`;
  } else {
    resolvedMount = `navigator.${sanitizeMountLeaf(clusterBase)}`;
  }

  const mountLeaf = resolvedMount.split(".").pop() || "capability";
  const resolvedSlug = trimmedSlug || toKebabCase(mountLeaf, "discovered-api");
  const interfaceName = toPascalCase(mountLeaf, "DiscoveredCapability");
  const resolvedTitle = trimmedTitle || toTitleCase(resolvedSlug, `${interfaceName} API`);

  const enumRegistry = new Map();
  const dictRegistry = new Map();
  const callbackRegistry = new Map();
  const methodDeclarations = [];
  const methodMetaList = [];

  let inheritsEventTarget = false;
  let observedAbortSignal = false;
  let requiresUserActivation = false;

  for (const { call, methodName } of methodAssignments) {
    const meta = callMetaByPath.get(call.path);
    const mergedContext = meta.mergedContext;
    if (meta.plan?.requiresUserActivation) requiresUserActivation = true;

    const methodHasCallback = call.argPositions.some((p) => p?.kinds?.has("function"));
    const methodHasStreamName = /^(?:watch|subscribe|observe|stream|on[A-Z])/i.test(methodName);
    if (methodHasCallback || methodHasStreamName) {
      inheritsEventTarget = true;
    }

    const methodHasAbortSignal =
      call.argPositions.some((p) => p?.hasAbortSignal) ||
      /\b(?:AbortSignal|AbortController|\.signal\b)/i.test(mergedContext);
    if (methodHasAbortSignal) {
      observedAbortSignal = true;
    }

    const methodPascal = toPascalCase(methodName);
    const params = [];
    const paramDetails = [];
    let objectArgIndex = 0;
    let methodHasArrayArg = false;

    for (let i = 0; i < call.argPositions.length; i += 1) {
      const pos = call.argPositions[i];
      if (!pos) continue;

      if (pos.kinds.has("AbortSignal")) {
        params.push("optional AbortSignal signal");
        paramDetails.push({ kind: "AbortSignal", name: "signal" });
        continue;
      }

      if (pos.kinds.has("function")) {
        const cbName = `${interfaceName}EventCallback`;
        if (!callbackRegistry.has(cbName)) {
          callbackRegistry.set(cbName, `callback ${cbName} = undefined (any detail);`);
        }
        const paramName = params.some((p) => p.endsWith(" callback")) ? `callback${i}` : "callback";
        params.push(`optional ${cbName} ${paramName}`);
        paramDetails.push({ kind: "function", name: paramName });
        continue;
      }

      if (pos.kinds.has("object")) {
        objectArgIndex += 1;
        const dictSuffix = objectArgIndex === 1 ? "Options" : `Options${objectArgIndex}`;
        const dictName = `${interfaceName}${methodPascal}${dictSuffix}`;
        const fields = [];
        const seenFieldNames = new Set();

        for (const rawKey of pos.objectKeys) {
          const fieldName = sanitizeFieldName(rawKey);
          if (seenFieldNames.has(fieldName)) continue;
          seenFieldNames.add(fieldName);
          const samples = pos.objectKeySamples.get(rawKey) || [];
          const inferred = inferFieldWebIdlType(
            fieldName,
            samples,
            `${interfaceName}${methodPascal}`,
            mergedContext,
            enumRegistry,
          );
          if (inferred.hasAbortSignal) observedAbortSignal = true;
          fields.push({
            name: fieldName,
            type: inferred.type,
            defaultExpr: inferred.defaultExpr,
          });
        }

        if (methodHasAbortSignal && !seenFieldNames.has("signal")) {
          fields.push({ name: "signal", type: "AbortSignal", defaultExpr: null });
        }
        if (fields.length === 0) {
          fields.push({ name: "signal", type: "AbortSignal", defaultExpr: null });
          observedAbortSignal = true;
        }

        dictRegistry.set(dictName, fields);
        const paramName = objectArgIndex === 1 ? "options" : `options${objectArgIndex}`;
        params.push(`optional ${dictName} ${paramName} = {}`);
        paramDetails.push({ kind: "object", name: paramName, dictName, dictFields: fields });
        continue;
      }

      if (pos.kinds.has("array")) {
        methodHasArrayArg = true;
        let elemType = "any";
        if (pos.arrayStringSamples.length > 0) {
          const enumName = inferEnumForStringSamples(
            pos.arrayStringSamples,
            `${interfaceName}${methodPascal}ItemKind`,
            mergedContext,
            enumRegistry,
          );
          elemType = enumName || "DOMString";
        } else if (pos.arrayElementKinds.has("string") && meta.observedTransports.includes("macos-haptics")) {
          enumRegistry.set("HapticPattern", ["generic", "alignment", "levelChange"]);
          elemType = "HapticPattern";
        } else if (pos.arrayElementKinds.has("string")) {
          elemType = "DOMString";
        } else if (pos.arrayElementKinds.has("number")) {
          elemType = "double";
        } else if (pos.arrayElementKinds.has("boolean")) {
          elemType = "boolean";
        }
        const paramName = i === 0 ? "items" : `items${i}`;
        params.push(`sequence<${elemType}> ${paramName}`);
        paramDetails.push({
          kind: "array",
          name: paramName,
          sample: pos.arrayStringSamples.length
            ? pos.arrayStringSamples
            : elemType === "HapticPattern"
              ? ["generic", "alignment"]
              : [],
        });
        continue;
      }

      if (pos.kinds.has("BufferSource")) {
        const paramName = i === 0 ? "payload" : `payload${i}`;
        params.push(`BufferSource ${paramName}`);
        paramDetails.push({ kind: "BufferSource", name: paramName });
        continue;
      }

      if (pos.kinds.has("string")) {
        const enumName = inferEnumForStringSamples(
          pos.stringSamples,
          `${interfaceName}${methodPascal}Kind`,
          mergedContext,
          enumRegistry,
        );
        const idlType = enumName || "DOMString";
        const paramName = enumName ? toCamelCase(enumName) : i === 0 ? "value" : `arg${i}`;
        const defaultSample = pos.stringSamples[0];
        if (defaultSample !== undefined) {
          params.push(`optional ${idlType} ${paramName} = ${JSON.stringify(defaultSample)}`);
        } else {
          params.push(`${idlType} ${paramName}`);
        }
        paramDetails.push({ kind: "string", name: paramName, sample: defaultSample ?? "" });
        continue;
      }

      if (pos.kinds.has("number")) {
        const numType = inferNumericWebIdlType(pos.numberSamples);
        const paramName = i === 0 ? "value" : `arg${i}`;
        const sample = pos.numberSamples[0];
        if (sample !== undefined) {
          params.push(`optional ${numType} ${paramName} = ${sample}`);
        } else {
          params.push(`${numType} ${paramName}`);
        }
        paramDetails.push({ kind: "number", name: paramName, sample: sample ?? 0 });
        continue;
      }

      if (pos.kinds.has("boolean")) {
        const paramName = i === 0 ? "enabled" : `flag${i}`;
        const sample = pos.booleanSamples[0];
        if (sample !== undefined) {
          params.push(`optional boolean ${paramName} = ${sample}`);
        } else {
          params.push(`boolean ${paramName}`);
        }
        paramDetails.push({ kind: "boolean", name: paramName, sample: Boolean(sample) });
        continue;
      }

      const paramName = `arg${i}`;
      params.push(`optional any ${paramName}`);
      paramDetails.push({ kind: "any", name: paramName });
    }

    if (methodHasAbortSignal && !params.some((p) => /\bAbortSignal\b/.test(p)) && objectArgIndex === 0) {
      params.push("optional AbortSignal signal");
      paramDetails.push({ kind: "AbortSignal", name: "signal" });
    }

    const returnType = inferMethodReturnType({
      interfaceName,
      methodName,
      callTransports: meta.observedTransports,
      plan: meta.plan,
      hasArrayArg: methodHasArrayArg,
      hasCallbackArg: methodHasCallback,
      enumRegistry,
      dictRegistry,
    });

    methodDeclarations.push(`  ${returnType} ${methodName}(${params.join(", ")});`);
    methodMetaList.push({
      path: call.path,
      methodName,
      returnType,
      params,
      paramDetails,
      callCount: call.callCount,
      transports: meta.observedTransports,
      callerContext: mergedContext,
      rationale: meta.plan?.rationale || "",
    });
  }

  const hasStopMethod = methodMetaList.some((m) => /^(?:stop|disconnect|cancel|unobserve|close)$/i.test(m.methodName));
  if (inheritsEventTarget && !hasStopMethod) {
    methodDeclarations.push("  undefined stop();");
  }

  const idlBlocks = [];

  for (const [enumName, values] of enumRegistry.entries()) {
    idlBlocks.push(`enum ${enumName} { ${values.map((v) => JSON.stringify(v)).join(", ")} };`);
  }

  for (const cbDecl of callbackRegistry.values()) {
    idlBlocks.push(cbDecl);
  }

  for (const [dictName, fields] of dictRegistry.entries()) {
    const fieldLines = fields.map((f) => {
      const def = f.defaultExpr !== null && f.defaultExpr !== undefined ? ` = ${f.defaultExpr}` : "";
      return `  ${f.type} ${f.name}${def};`;
    });
    idlBlocks.push(`dictionary ${dictName} {\n${fieldLines.join("\n")}\n};`);
  }

  const interfaceAttrs = [];
  if (inheritsEventTarget) {
    interfaceAttrs.push("  readonly attribute boolean active;");
  }

  const ifaceHeader = `[Exposed=Window, SecureContext]\ninterface ${interfaceName}${inheritsEventTarget ? " : EventTarget" : ""} {`;
  const ifaceBody = [...interfaceAttrs, ...methodDeclarations].join("\n");
  idlBlocks.push(`${ifaceHeader}\n${ifaceBody}\n};`);

  const idl = idlBlocks.join("\n\n");

  const notesParts = [
    `Crystallized from ${sourcePaths.length} desire-path call${sourcePaths.length === 1 ? "" : "s"} (${sourcePaths.map((p) => `window.api.${p}`).join(", ")}).`,
    allowlistedTransports.length > 0
      ? `Bound to allowlisted host transport${allowlistedTransports.length === 1 ? "" : "s"}: ${allowlistedTransports.join(", ")}.`
      : observedTransports.length > 0
        ? `Defaulted to pure-js (no host router allowlist supplied; observed plan transport hints: ${observedTransports.join(", ")}).`
        : "Pure browser JavaScript capability requiring no host transport.",
  ];
  if (inheritsEventTarget) {
    notesParts.push("Extends EventTarget for event-driven subscription delivery and explicit stop() teardown.");
  }
  if (observedAbortSignal) {
    notesParts.push("Supports AbortSignal cancellation for active calls and streams.");
  }
  if (requiresUserActivation || allowlistedTransports.includes("macos-haptics")) {
    notesParts.push("Requires transient user activation for tactile output.");
  }
  const notes = notesParts.join(" ");

  const sampleTestLines = [];
  if (observedAbortSignal) {
    sampleTestLines.push("const controller = new AbortController();");
  }
  const resultVars = [];
  for (let i = 0; i < methodMetaList.length; i += 1) {
    const m = methodMetaList[i];
    const argExprs = buildSampleCallArgs(m);
    const varName = `res${i + 1}`;
    resultVars.push(varName);
    sampleTestLines.push(`const ${varName} = await ${resolvedMount}.${m.methodName}(${argExprs.join(", ")});`);
  }
  if (observedAbortSignal) {
    sampleTestLines.push("controller.abort();");
  }
  if (inheritsEventTarget && !hasStopMethod) {
    sampleTestLines.push(`${resolvedMount}.stop();`);
  }
  sampleTestLines.push(
    resultVars.length === 1
      ? `return ${resultVars[0]};`
      : `return { ${resultVars.map((v, idx) => `${methodMetaList[idx].methodName}: ${v}`).join(", ")} };`,
  );
  const sampleTest = sampleTestLines.join("\n");

  const securityBullets = [
    "- **Secure Context:** Exposed only in secure contexts (`[Exposed=Window, SecureContext]`).",
    allowlistedTransports.length > 0
      ? `- **Narrowed Host Transports:** Restricted to [${allowlistedTransports.join(", ")}]; no arbitrary OS, filesystem, or shell access.`
      : "- **Zero Host Escalation:** Runs strictly in browser JavaScript (`pure-js`) with no privileged host IPC.",
  ];
  for (const tName of allowlistedTransports) {
    const info = KNOWN_TRANSPORT_SPECS[tName];
    if (info) {
      securityBullets.push(`- **${tName} (${info.verbs.join(", ")}):** ${info.boundary}`);
    }
  }
  if (observedAbortSignal) {
    securityBullets.push("- **Cancellation:** Honors `AbortSignal` to cancel pending operations and release active subscriptions.");
  }
  if (inheritsEventTarget) {
    securityBullets.push("- **Lifecycle:** Inherits `EventTarget` so callers can subscribe with `addEventListener` and terminate streams with `stop()`.");
  }

  const callSiteRows = methodMetaList
    .map((m) => {
      const ctxSnippet = m.callerContext
        ? m.callerContext.replace(/\s+/g, " ").slice(0, 96).replace(/\|/g, "\\|")
        : "none recorded";
      return `| \`window.api.${m.path}\` | \`${resolvedMount}.${m.methodName}()\` | ${m.callCount} | ${m.transports.join(", ") || "pure-js"} | ${ctxSnippet} |`;
    })
    .join("\n");

  const explainerMarkdown = [
    `# ${resolvedTitle}`,
    "",
    `- **Slug:** \`${resolvedSlug}\``,
    `- **Mount:** \`${resolvedMount}\``,
    `- **Interface:** \`${interfaceName}\``,
    `- **Transport:** \`${transportValue}\``,
    "",
    "## Motivation",
    "",
    `This specification formalizes ${sourcePaths.length} observed runtime desire-path call${sourcePaths.length === 1 ? "" : "s"} into a typed WebIDL interface mounted at \`${resolvedMount}\`.`,
    "",
    "## Observed Desire-Path Call Sites",
    "",
    "| Source Path | Crystallized Method | Calls | Transports | Caller Context |",
    "| --- | --- | ---: | --- | --- |",
    callSiteRows,
    "",
    "## Proposed WebIDL",
    "",
    "```webidl",
    idl,
    "```",
    "",
    "## Security and Privacy Boundaries",
    "",
    ...securityBullets,
    "",
    "## Example Usage",
    "",
    "```js",
    sampleTest,
    "```",
    "",
  ].join("\n");

  const validated = validateIdlSpecInput(
    {
      slug: resolvedSlug,
      title: resolvedTitle,
      mount: resolvedMount,
      transport: transportValue,
      idl,
      notes,
      sampleTest,
      enabled: false,
    },
    availableTransports,
  );

  return {
    ...validated,
    explainerMarkdown,
    sourcePaths,
    methodNames: methodMetaList.map((m) => m.methodName),
  };
}

function parseJsonObjectLenient(raw) {
  const clean = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "");
  return JSON.parse(clean);
}

export async function crystallizeDesirePaths(
  discoveredCalls = [],
  {
    slug = "",
    title = "",
    mount = "",
    router = null,
    llmOptions = {},
    env = process.env,
    createModelImpl = createModelInstance,
    streamModelTextImpl = streamModelText,
  } = {},
) {
  const deterministic = buildDeterministicDesirePathSpec(discoveredCalls, {
    slug,
    title,
    mount,
    router,
  });

  const availableTransports =
    router && typeof router.listTransports === "function" ? router.listTransports() : [];
  const providerInfo = resolveProvider(env, llmOptions);

  if (providerInfo.provider === "mock") {
    const { methodNames: _ignored, ...result } = deterministic;
    return {
      ...result,
      provider: providerInfo.provider,
      model: providerInfo.model,
      refinedByLlm: false,
    };
  }

  try {
    const model = createModelImpl(providerInfo, env);
    const transportSchemas =
      router && typeof router.listTransportSchemas === "function"
        ? router.listTransportSchemas().filter((s) => deterministic.transport.split(",").includes(s.name))
        : [];
    const schemaSummary = transportSchemas.length
      ? transportSchemas.map((s) => `[${s.name} v${s.schemaVersion}] ${s.description}\n${s.schemaText}`).join("\n\n")
      : "(pure-js: no host transport)";

    const instructions = [
      "You refine a crystallized WebIDL specification derived from observed window.api.* call sites.",
      "Rules:",
      "1. Return ONLY valid JSON with keys: slug, title, mount, idl, notes, sampleTest, explainerMarkdown.",
      "2. Keep plain, direct, technically precise language. Do not anthropomorphize models or software.",
      "3. Preserve every method corresponding to the observed call paths and return typed Promise<...> signatures.",
      "4. Keep dictionaries, enums, EventTarget inheritance, and AbortSignal support when present in the baseline.",
      "5. Never introduce unallowlisted transports or invalid mount paths.",
      "",
      `Allowed transport binding: ${deterministic.transport}`,
      "Approved Transport Schemas:",
      schemaSummary,
    ].join("\n");

    const prompt = JSON.stringify(
      {
        baseline: {
          slug: deterministic.slug,
          title: deterministic.title,
          mount: deterministic.mount,
          transport: deterministic.transport,
          idl: deterministic.idl,
          notes: deterministic.notes,
          sampleTest: deterministic.sampleTest,
          sourcePaths: deterministic.sourcePaths,
        },
        explicitOverrides: {
          slug: String(slug || "").trim() || null,
          title: String(title || "").trim() || null,
          mount: String(mount || "").trim() || null,
        },
        discoveredCalls,
      },
      null,
      2,
    );

    const raw = await streamModelTextImpl({ model, instructions, prompt });
    const parsed = parseJsonObjectLenient(raw);
    if (!parsed || typeof parsed !== "object") {
      throw new Error("LLM refinement did not return a JSON object");
    }

    const candidate = {
      slug: String(slug || "").trim() || String(parsed.slug || deterministic.slug).trim(),
      title: String(title || "").trim() || String(parsed.title || deterministic.title).trim(),
      mount: String(mount || "").trim() || String(parsed.mount || deterministic.mount).trim(),
      transport: deterministic.transport,
      idl: typeof parsed.idl === "string" && parsed.idl.trim() ? parsed.idl.trim() : deterministic.idl,
      notes: typeof parsed.notes === "string" && parsed.notes.trim() ? parsed.notes.trim() : deterministic.notes,
      sampleTest:
        typeof parsed.sampleTest === "string" && parsed.sampleTest.trim()
          ? parsed.sampleTest.trim()
          : deterministic.sampleTest,
      enabled: false,
    };

    const validated = validateIdlSpecInput(candidate, availableTransports);
    const parsedContract = parseWebIdlContract(validated.idl, validated.mount);
    if (!parsedContract.interfaces.length || !parsedContract.methods.length) {
      throw new Error("LLM-refined WebIDL is missing interface or method declarations");
    }

    const explainerMarkdown =
      typeof parsed.explainerMarkdown === "string" && parsed.explainerMarkdown.trim()
        ? parsed.explainerMarkdown.trim()
        : deterministic.explainerMarkdown;

    return {
      ...validated,
      explainerMarkdown,
      sourcePaths: deterministic.sourcePaths,
      provider: providerInfo.provider,
      model: providerInfo.model,
      refinedByLlm: true,
    };
  } catch (err) {
    const { methodNames: _ignored, ...fallback } = deterministic;
    return {
      ...fallback,
      provider: providerInfo.provider,
      model: providerInfo.model,
      refinedByLlm: false,
      fallbackReason: String(err?.message || err),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Multi-Engine Graduation Scaffold Exporter                                  */
/* -------------------------------------------------------------------------- */

function stripCommentsForScaffold(src) {
  const s = String(src || "");
  let out = "";
  let i = 0;
  let inString = false;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < s.length) {
        out += s[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < s.length && s[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function splitTopLevel(text, delimiter) {
  const parts = [];
  let cur = "";
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  let inStr = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      cur += ch;
      if (ch === "\\" && i + 1 < text.length) {
        cur += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      cur += ch;
      continue;
    }
    if (ch === "{") brace += 1;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "<") angle += 1;
    else if (ch === ">") angle = Math.max(0, angle - 1);

    if (ch === delimiter && brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
      const t = cur.trim();
      if (t) parts.push(t);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function stripExtAttrs(text) {
  let s = String(text || "").trim();
  while (s.startsWith("[")) {
    let depth = 0;
    let inStr = false;
    let end = -1;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (inStr) {
        if (ch === "\\" && i + 1 < s.length) {
          i += 1;
          continue;
        }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    s = s.slice(end + 1).trim();
  }
  return s;
}

function extractDetailedIdlMetadata(idlText) {
  const cleaned = stripCommentsForScaffold(idlText);
  const declarations = splitTopLevel(cleaned, ";");
  const callbacks = [];
  const methodSigs = new Map();
  const constructors = [];

  for (const rawDecl of declarations) {
    const decl = stripExtAttrs(rawDecl).trim();
    if (!decl) continue;
    if (/^callback\s+/i.test(decl)) {
      callbacks.push(`${decl};`);
      continue;
    }
    const ifaceMatch = /^(?:partial\s+)?interface\s+(?:mixin\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*[A-Za-z_$][A-Za-z0-9_$]*)?\s*\{([\s\S]*)\}$/.exec(
      decl,
    );
    if (!ifaceMatch) continue;
    const ifaceName = ifaceMatch[1];
    if (HOST_PARTIAL_NAMES.has(ifaceName) && /^partial\s+/i.test(decl)) continue;

    for (const rawStmt of splitTopLevel(ifaceMatch[2], ";")) {
      const stmt = stripExtAttrs(rawStmt).replace(/\s+/g, " ").trim();
      if (!stmt) continue;
      const ctorMatch = /^constructor\s*\(([\s\S]*)\)$/i.exec(stmt);
      if (ctorMatch) {
        constructors.push(ctorMatch[1].trim());
        continue;
      }
      if (/^(?:static\s+)?(?:(?:inherit|stringifier)\s+)?(?:readonly\s+)?attribute\b/.test(stmt)) {
        continue;
      }
      const methodMatch = /^(?:(static)\s+)?(?:(?:getter|setter|deleter|stringifier)\s+)?(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([\s\S]*)\)$/.exec(
        stmt,
      );
      if (methodMatch) {
        const key = `${methodMatch[1] ? "static:" : ""}${methodMatch[3]}`;
        if (!methodSigs.has(key)) {
          methodSigs.set(key, {
            returnType: methodMatch[2].trim(),
            rawParams: methodMatch[4].trim(),
          });
        }
      }
    }
  }

  return { callbacks, methodSigs, constructors };
}

function resolvePrimaryInterfaceName(contract, mount, slug) {
  const mountLeaf = String(mount || "").split(".").pop() || "";
  const candidates = (contract.interfaces || []).filter(
    (i) => !(i.isPartial && HOST_PARTIAL_NAMES.has(i.name)) && !i.isMixin,
  );
  if (mountLeaf) {
    const exact = candidates.find((i) => i.name.toLowerCase() === mountLeaf.toLowerCase());
    if (exact) return exact.name;
  }
  const primary = candidates.find((i) => !i.isPartial) || candidates[0];
  if (primary?.name) return primary.name;
  return toPascalCase(mountLeaf || slug || "CustomCapability", "CustomCapability");
}

function resolveTransportsSafely(spec, router, explicitResolved) {
  if (Array.isArray(explicitResolved)) {
    return [...new Set(explicitResolved.map((t) => String(t || "").trim()).filter((t) => t && t !== "auto" && t !== "pure-js"))];
  }
  if (router) {
    return resolveCustomIdlTransports(spec, router).matchedTransports;
  }

  const raw = spec?.transport;
  if (raw === undefined || raw === null || raw === "" || raw === "auto" || raw === "pure-js") {
    return resolveCustomIdlTransports({ ...spec, transport: raw || "auto" }, null).matchedTransports;
  }
  const tokens = Array.isArray(raw)
    ? raw.map((t) => String(t || "").trim())
    : String(raw)
        .split(",")
        .map((t) => t.trim());
  const cleaned = tokens.filter((t) => t && t !== "auto" && t !== "pure-js");
  return [...new Set(cleaned)];
}

function formatEnumDecl(enumDef) {
  return `enum ${enumDef.name} {\n${enumDef.values.map((v) => `  ${JSON.stringify(v)}`).join(",\n")}\n};`;
}

function formatDictionaryDecl(dictDef) {
  const lines = (dictDef.fields || []).map((f) => {
    const req = f.required ? "required " : "";
    const def = f.defaultValue !== undefined && f.defaultValue !== null ? ` = ${f.defaultValue}` : "";
    return `  ${req}${f.type} ${f.name}${def};`;
  });
  return `dictionary ${dictDef.name} {\n${lines.join("\n")}\n};`;
}

function parseParamList(rawParams) {
  const parts = splitTopLevel(String(rawParams || ""), ",");
  return parts
    .map((raw, idx) => {
      const clean = stripExtAttrs(raw).replace(/\s+/g, " ").trim();
      if (!clean) return null;
      const isOptional = /^optional\b/.test(clean) || splitTopLevel(clean, "=").length > 1;
      const withoutOpt = clean.replace(/^optional\s+/, "");
      const lhs = splitTopLevel(withoutOpt, "=")[0].trim();
      const m = /^(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(lhs);
      if (!m) {
        return { name: `arg${idx}`, type: lhs || "any", optional: isOptional, raw: clean };
      }
      return { name: m[2], type: m[1].trim(), optional: isOptional, raw: clean };
    })
    .filter(Boolean);
}

function buildBlinkIdlFile({ spec, contract, detail, interfaceName, pascalName, snakeName, transports }) {
  const blocks = [
    `// Generated graduation scaffold for '${spec.slug}' (${spec.mount})`,
    `// Narrowed transports: ${transports.length ? transports.join(", ") : "pure-js (renderer-only)"}`,
  ];

  for (const e of contract.enums || []) {
    blocks.push(formatEnumDecl(e));
  }
  for (const cb of detail.callbacks) {
    blocks.push(cb);
  }
  for (const d of contract.dictionaries || []) {
    blocks.push(formatDictionaryDecl(d));
  }

  const memberLines = [];
  if (contract.hasConstructor) {
    const ctorParams = detail.constructors[0] || "";
    memberLines.push(`  [CallWith=ScriptState, RaisesException] constructor(${ctorParams});`);
  }

  for (const attr of contract.attributes || []) {
    const staticKw = attr.isStatic ? "static " : "";
    const readonlyKw = attr.readonly ? "readonly " : "";
    memberLines.push(`  ${staticKw}${readonlyKw}attribute ${attr.type} ${attr.name};`);
  }

  for (const method of contract.methods || []) {
    const key = `${method.isStatic ? "static:" : ""}${method.name}`;
    const sig = detail.methodSigs.get(key);
    const returnType = sig?.returnType || (method.returnsPromise ? "Promise<any>" : "undefined");
    const rawParams = sig?.rawParams ?? "";
    const staticKw = method.isStatic ? "static " : "";
    const attrs = method.returnsPromise ? "[CallWith=ScriptState, RaisesException]" : "[CallWith=ScriptState, RaisesException]";
    memberLines.push(`  ${attrs} ${staticKw}${returnType} ${method.name}(${rawParams});`);
  }

  blocks.push(
    [
      `[Exposed=Window, SecureContext, RuntimeEnabled=${pascalName}]`,
      `interface ${interfaceName}${contract.inheritsEventTarget ? " : EventTarget" : ""} {`,
      ...memberLines,
      "};",
    ].join("\n"),
  );

  const mountParts = String(spec.mount || "").split(".");
  if (!contract.isConstructor && mountParts.length === 2) {
    const hostInterface = mountParts[0] === "window" ? "Window" : "Navigator";
    const mountLeaf = mountParts[1];
    blocks.push(
      [
        `[Exposed=Window, SecureContext, RuntimeEnabled=${pascalName}]`,
        `partial interface ${hostInterface} {`,
        `  [SameObject] readonly attribute ${interfaceName} ${mountLeaf};`,
        "};",
      ].join("\n"),
    );
  }

  return {
    path: `third_party/blink/renderer/modules/${snakeName}/${snakeName}.idl`,
    target: "blink",
    language: "webidl",
    description: `Chromium Blink WebIDL interface and RuntimeEnabled binding for ${interfaceName}`,
    content: `${blocks.join("\n\n")}\n`,
  };
}

function buildBlinkMojomFile({ spec, contract, interfaceName, pascalName, snakeName, transports }) {
  const lines = [
    `// Generated narrowed Mojo IPC contract for '${spec.slug}' (${spec.mount})`,
    `// Exposes only allowlisted capability verbs; no arbitrary OS, filesystem, or shell escape.`,
    `module blink.mojom;`,
    "",
  ];

  const hasThermal = transports.includes("macos-thermal");
  const hasHaptics = transports.includes("macos-haptics");
  const hasLight = transports.includes("macos-ambient-light");
  const hasBle = transports.includes("ble-gatt");

  const serviceMethods = [];

  if (hasThermal) {
    lines.push(
      "enum ThermalState {",
      "  kNominal,",
      "  kFair,",
      "  kSerious,",
      "  kCritical,",
      "};",
      "",
      "enum PowerSourceKind {",
      "  kAc,",
      "  kBattery,",
      "  kUnknown,",
      "};",
      "",
      "struct ThermalSnapshot {",
      "  ThermalState thermal_state;",
      "  uint8 thermal_level;",
      "  bool low_power_mode;",
      "  PowerSourceKind power_source;",
      "  uint8? battery_percent;",
      "  bool charging;",
      "  string? remaining;",
      "  double measured_at_ms;",
      "};",
      "",
      `interface ${pascalName}ThermalObserver {`,
      "  OnThermalSnapshot(ThermalSnapshot snapshot);",
      "};",
      "",
    );
    serviceMethods.push(
      "  // Read-only snapshot from macos-thermal.",
      "  ReadThermalSnapshot() => (ThermalSnapshot snapshot);",
      "  // Polled watch stream; browser process enforces interval_ms >= 1000.",
      `  WatchThermal(uint32 interval_ms, pending_remote<${pascalName}ThermalObserver> observer);`,
    );
  }

  if (hasHaptics) {
    lines.push(
      "enum HapticPattern {",
      "  kGeneric,",
      "  kAlignment,",
      "  kLevelChange,",
      "};",
      "",
      "struct HapticResult {",
      "  bool ok;",
      "  HapticPattern pattern;",
      "  uint32 cooldown_ms;",
      "  bool simulated;",
      "  double timestamp_ms;",
      "};",
      "",
    );
    serviceMethods.push(
      "  // Rate-limited (50ms / 20 Hz per origin) haptic trigger requiring transient user activation.",
      "  PerformHaptic(HapticPattern pattern, bool has_transient_user_activation) => (HapticResult result);",
    );
  }

  if (hasLight) {
    lines.push(
      "enum AmbientLightBucket {",
      "  kDark,",
      "  kDim,",
      "  kIndoor,",
      "  kBright,",
      "  kSunlight,",
      "};",
      "",
      "struct QuantizedAmbientLightReading {",
      "  uint16 lux_bucket;",
      "  AmbientLightBucket level;",
      "  double brightness_step;",
      "  bool quantized;",
      "  string source;",
      "  double measured_at_ms;",
      "};",
      "",
      `interface ${pascalName}AmbientLightObserver {`,
      "  OnQuantizedReading(QuantizedAmbientLightReading reading);",
      "};",
      "",
    );
    serviceMethods.push(
      "  // Returns host-quantized lux bucket (5, 30, 180, 650, or 2500 lux).",
      "  ReadQuantizedLight() => (QuantizedAmbientLightReading reading);",
      "  // Polled quantized watch stream; browser process enforces interval_ms >= 1000.",
      `  WatchQuantizedLight(uint32 interval_ms, pending_remote<${pascalName}AmbientLightObserver> observer);`,
    );
  }

  if (hasBle) {
    lines.push(
      "enum BleTransportMode {",
      "  kSimulator,",
      "  kNative,",
      "};",
      "",
      "struct BleDeviceInfo {",
      "  string id;",
      "  string name;",
      "  int16 rssi;",
      "};",
      "",
      "struct BleCharacteristicPacket {",
      "  string event;",
      "  string? device_name;",
      "  array<uint8> bytes;",
      "  double timestamp_ms;",
      "  string? error_message;",
      "};",
      "",
      `interface ${pascalName}GattObserver {`,
      "  OnCharacteristicPacket(BleCharacteristicPacket packet);",
      "};",
      "",
    );
    serviceMethods.push(
      "  // Enumerates consented BLE GATT devices.",
      "  ListGattDevices(BleTransportMode mode) => (string state, array<BleDeviceInfo> devices);",
      "  // Subscribes to a validated hex service/characteristic UUID notification pipe.",
      `  SubscribeGattCharacteristic(string service_uuid, string char_uuid, BleTransportMode mode, pending_remote<${pascalName}GattObserver> observer);`,
    );
  }

  const customTransports = transports.filter((t) => !KNOWN_TRANSPORT_SPECS[t]);
  for (const custom of customTransports) {
    const verbName = toPascalCase(custom, "Custom");
    serviceMethods.push(
      `  // Narrowed capability verb for transport '${custom}'.`,
      `  Invoke${verbName}(string action, string json_payload) => (bool ok, string json_response);`,
    );
  }

  if (transports.length === 0) {
    lines.push(
      `// '${interfaceName}' is a pure renderer-side specification (transport = pure-js).`,
      "// No privileged browser-process OS/hardware verbs are exposed over Mojo IPC.",
      `struct ${pascalName}StateSummary {`,
      "  bool active;",
      "  double updated_at_ms;",
      "};",
      "",
    );
    serviceMethods.push(
      "  // Pure renderer-side feature: no host transport verbs required.",
      `  GetFeatureAvailability() => (bool enabled, ${pascalName}StateSummary summary);`,
    );
  }

  lines.push(
    `// Per-frame browser-hosted Mojo service bound by BrowserInterfaceBroker for ${interfaceName}.`,
    `interface ${pascalName}Service {`,
    ...serviceMethods,
    "};",
    "",
  );

  return {
    path: `third_party/blink/public/mojom/${snakeName}/${snakeName}.mojom`,
    target: "blink",
    language: "mojom",
    description: `Narrowed Chromium Mojo IPC interface (${transports.join(", ") || "pure-js"})`,
    content: lines.join("\n"),
  };
}

function buildBlinkRuntimeEnabledFeaturesFile({ spec, pascalName, interfaceName }) {
  const content = [
    `// Add this entry to \`data: [...]\` in third_party/blink/renderer/platform/runtime_enabled_features.json5`,
    `// Spec slug: ${spec.slug} | Mount: ${spec.mount} | Interface: ${interfaceName}`,
    "{",
    `  name: "${pascalName}",`,
    '  status: "experimental",',
    `  origin_trial_feature_name: "${pascalName}",`,
    "  origin_trial_allows_third_party: false,",
    `  base_feature: "BlinkRuntimeEnabled${pascalName}",`,
    "  public: true,",
    "},",
    "",
  ].join("\n");

  return {
    path: "third_party/blink/renderer/platform/runtime_enabled_features.json5",
    target: "blink",
    language: "json5",
    description: `Blink RuntimeEnabledFeatures flag entry for ${pascalName}`,
    content,
  };
}

function buildWptIdlHarnessFile({ spec, contract, interfaceName }) {
  const mountParts = String(spec.mount || "").split(".");
  const mountRoot = mountParts[0] === "window" ? "window" : "navigator";
  const mountLeaf = mountParts[mountParts.length - 1];
  const isNavigatorSingleton = !contract.isConstructor && mountRoot === "navigator" && mountParts.length === 2;
  const isWindowSingleton = !contract.isConstructor && mountRoot === "window" && mountParts.length === 2;

  const extraPartial = isNavigatorSingleton
    ? `\npartial interface Navigator {\n  [SameObject] readonly attribute ${interfaceName} ${mountLeaf};\n};\n`
    : isWindowSingleton
      ? `\npartial interface Window {\n  [SameObject] readonly attribute ${interfaceName} ${mountLeaf};\n};\n`
      : "";

  const fullIdl = `${String(spec.idl || "").trim()}\n${extraPartial}`.trim();

  const objectsSpec = contract.isConstructor
    ? `{ ${interfaceName}: [] }`
    : `{ ${interfaceName}: [${JSON.stringify(spec.mount)}] }`;

  const content = [
    "// META: script=/resources/WebIDLParser.js",
    "// META: script=/resources/idlharness.js",
    `// META: title=${spec.title || interfaceName} IDL tests`,
    "// META: global=window",
    "",
    "'use strict';",
    "",
    `const SPEC_IDL = ${JSON.stringify(fullIdl)};`,
    "",
    "promise_test(async () => {",
    "  assert_true(self.isSecureContext, 'API requires a secure context');",
    "  const idlArray = new IdlArray();",
    "  idlArray.add_untested_idls('interface EventTarget {}; interface Navigator {}; interface Window {};');",
    "  idlArray.add_idls(SPEC_IDL);",
    `  idlArray.add_objects(${objectsSpec});`,
    "  idlArray.test();",
    `}, '${interfaceName} WebIDL conformance');`,
    "",
  ].join("\n");

  return {
    path: `third_party/blink/web_tests/external/wpt/${spec.slug}/idlharness.https.window.js`,
    target: "wpt",
    language: "javascript",
    description: `WPT idlharness conformance test for ${interfaceName}`,
    content,
  };
}

function buildWptFunctionalFile({ spec, contract, detail, interfaceName, transports }) {
  const lines = [
    `// META: title=${spec.title || interfaceName} functional tests`,
    "// META: global=window",
    "",
    "'use strict';",
    "",
    "test(() => {",
    "  assert_true(self.isSecureContext, 'Must execute in a secure context');",
    `  assert_true(Boolean(${spec.mount}), '${spec.mount} must be exposed');`,
    contract.isConstructor
      ? `  assert_equals(typeof ${spec.mount}, 'function', '${spec.mount} must be a constructor');`
      : `  assert_equals(typeof ${spec.mount}, 'object', '${spec.mount} must be an object');`,
    `}, '${spec.mount} exposure check');`,
    "",
  ];

  const surfaceExpr = contract.isConstructor ? `${spec.mount}.prototype` : spec.mount;
  lines.push("test(() => {", `  const surface = ${surfaceExpr};`);
  for (const attr of contract.attributes || []) {
    const targetExpr = attr.isStatic ? spec.mount : "surface";
    lines.push(`  assert_true(${JSON.stringify(attr.name)} in ${targetExpr}, 'attribute ${attr.name} must exist');`);
  }
  for (const method of contract.methods || []) {
    const targetExpr = method.isStatic ? spec.mount : "surface";
    lines.push(
      `  assert_equals(typeof ${targetExpr}[${JSON.stringify(method.name)}], 'function', 'method ${method.name}() must exist');`,
    );
  }
  if (contract.inheritsEventTarget) {
    lines.push(
      "  assert_equals(typeof surface.addEventListener, 'function', 'EventTarget.addEventListener required');",
      "  assert_equals(typeof surface.removeEventListener, 'function', 'EventTarget.removeEventListener required');",
    );
  }
  lines.push(`}, '${interfaceName} exposes declared attributes and methods');`, "");

  const hasAbortSignal = /\bAbortSignal\b/.test(String(spec.idl || ""));
  const abortableMethod = (contract.methods || []).find((m) => {
    const sig = detail.methodSigs.get(`${m.isStatic ? "static:" : ""}${m.name}`);
    const params = sig?.rawParams || "";
    return (
      !m.isStatic &&
      m.returnsPromise &&
      (/\bAbortSignal\b/.test(params) || /\bOptions\b/i.test(params) || /^(?:watch|start|observe|subscribe|play)/i.test(m.name))
    );
  });

  if (hasAbortSignal && abortableMethod && !contract.isConstructor) {
    const sig = detail.methodSigs.get(abortableMethod.name);
    const params = parseParamList(sig?.rawParams || "");
    const callArgs = params.map((p) => {
      if (p.type === "AbortSignal") return "controller.signal";
      if (/^sequence</i.test(p.type)) return "['alignment']";
      if (/Options$/i.test(p.type) || contract.dictionaries.some((d) => d.name === p.type)) {
        return "{ signal: controller.signal }";
      }
      if (/callback/i.test(p.name) || /Callback$/.test(p.type)) return "() => {}";
      return "undefined";
    });
    lines.push(
      "promise_test(async (t) => {",
      "  const controller = new AbortController();",
      "  controller.abort();",
      `  await promise_rejects_dom(t, 'AbortError', ${spec.mount}.${abortableMethod.name}(${callArgs.join(", ")}));`,
      `}, '${abortableMethod.name}() rejects with AbortError when signal is already aborted');`,
      "",
    );
  }

  if (transports.includes("macos-ambient-light") && !contract.isConstructor) {
    const readMethod = (contract.methods || []).find((m) => /^(?:read|get|check|snapshot)/i.test(m.name));
    if (readMethod) {
      lines.push(
        "promise_test(async () => {",
        `  const reading = await ${spec.mount}.${readMethod.name}();`,
        "  assert_true(reading.quantized, 'Ambient light readings must be quantized');",
        "  assert_in_array(reading.illuminance, [5, 30, 180, 650, 2500], 'Illuminance must be one of the 5 coarse buckets');",
        `}, '${interfaceName} enforces quantized ambient-light buckets');`,
        "",
      );
    }
  }

  if (transports.includes("macos-haptics") && !contract.isConstructor) {
    const triggerMethod = (contract.methods || []).find((m) => /^(?:trigger|pulse|tap|perform)/i.test(m.name));
    if (triggerMethod) {
      lines.push(
        "promise_test(async (t) => {",
        `  await promise_rejects_js(t, TypeError, ${spec.mount}.${triggerMethod.name}('__invalid_pattern__'));`,
        `}, '${triggerMethod.name}() rejects invalid haptic patterns with TypeError');`,
        "",
      );
    }
  }

  if (spec.sampleTest && String(spec.sampleTest).trim()) {
    lines.push(
      "promise_test(async () => {",
      ...String(spec.sampleTest)
        .trim()
        .split("\n")
        .map((l) => `  ${l}`),
      `}, '${interfaceName} sample smoke test');`,
      "",
    );
  }

  return {
    path: `third_party/blink/web_tests/external/wpt/${spec.slug}/functional.https.window.js`,
    target: "wpt",
    language: "javascript",
    description: `WPT testharness functional test suite for ${interfaceName}`,
    content: lines.join("\n"),
  };
}

function buildLadybirdIdlFile({ spec, contract, detail, interfaceName, pascalName }) {
  const blocks = [];
  if (contract.inheritsEventTarget) {
    blocks.push("#import <DOM/EventTarget.idl>");
  }

  for (const e of contract.enums || []) {
    blocks.push(formatEnumDecl(e));
  }
  for (const cb of detail.callbacks) {
    blocks.push(cb);
  }
  for (const d of contract.dictionaries || []) {
    blocks.push(formatDictionaryDecl(d));
  }

  const members = [];
  if (contract.hasConstructor) {
    const ctorParams = detail.constructors[0] || "";
    members.push(`    constructor(${ctorParams});`);
  }
  for (const attr of contract.attributes || []) {
    const staticKw = attr.isStatic ? "static " : "";
    const readonlyKw = attr.readonly ? "readonly " : "";
    members.push(`    ${staticKw}${readonlyKw}attribute ${attr.type} ${attr.name};`);
  }
  for (const method of contract.methods || []) {
    const key = `${method.isStatic ? "static:" : ""}${method.name}`;
    const sig = detail.methodSigs.get(key);
    const returnType = sig?.returnType || (method.returnsPromise ? "Promise<any>" : "undefined");
    const rawParams = sig?.rawParams ?? "";
    const staticKw = method.isStatic ? "static " : "";
    members.push(`    ${staticKw}${returnType} ${method.name}(${rawParams});`);
  }

  blocks.push(
    [
      "// https://wicg.github.io/ (graduation scaffold from spec-runtime)",
      "[Exposed=Window, SecureContext]",
      `interface ${interfaceName}${contract.inheritsEventTarget ? " : EventTarget" : ""} {`,
      ...members,
      "};",
    ].join("\n"),
  );

  return {
    path: `Libraries/LibWeb/${pascalName}/${pascalName}.idl`,
    target: "ladybird",
    language: "webidl",
    description: `Ladybird LibWeb WebIDL definition for ${interfaceName}`,
    content: `${blocks.join("\n\n")}\n`,
  };
}

function webIdlTypeToLadybirdCpp(idlType) {
  const t = String(idlType || "any").trim();
  if (/^Promise\s*</i.test(t)) return "GC::Ref<WebIDL::Promise>";
  if (/^undefined$|^void$/i.test(t)) return "void";
  if (/^boolean$/i.test(t)) return "bool";
  if (/^boolean\?$/i.test(t)) return "Optional<bool>";
  if (/^unsigned\s+short\?$/i.test(t)) return "Optional<WebIDL::UnsignedShort>";
  if (/^unsigned\s+short$/i.test(t)) return "WebIDL::UnsignedShort";
  if (/^unsigned\s+long$/i.test(t)) return "WebIDL::UnsignedLong";
  if (/^long$/i.test(t)) return "WebIDL::Long";
  if (/^double$|^DOMHighResTimeStamp$/i.test(t)) return "double";
  if (/^(?:DOMString|USVString|ByteString)\?$/i.test(t)) return "Optional<String>";
  if (/^(?:DOMString|USVString|ByteString)$/i.test(t)) return "String";
  if (/^sequence\s*</i.test(t)) return "Vector<JS::Value>";
  return "JS::Value";
}

function buildLadybirdCppFile({ spec, contract, detail, interfaceName, pascalName, snakeName, transports }) {
  const baseClass = contract.inheritsEventTarget ? "DOM::EventTarget" : "Bindings::PlatformObject";
  const transportLabel = transports.length ? transports.join(", ") : "pure-js";

  const lines = [
    `/*`,
    ` * Graduation scaffold for '${spec.slug}' (${spec.mount})`,
    ` * Transports: ${transportLabel}`,
    ` */`,
    "",
    "#include <LibJS/Runtime/Realm.h>",
    "#include <LibWeb/Bindings/Intrinsics.h>",
    `#include <LibWeb/Bindings/${pascalName}Prototype.h>`,
    "#include <LibWeb/WebIDL/DOMException.h>",
    "#include <LibWeb/WebIDL/Promise.h>",
    `#include <LibWeb/${pascalName}/${pascalName}.h>`,
    "",
    `namespace Web::${pascalName} {`,
    "",
    `GC_DEFINE_ALLOCATOR(${interfaceName});`,
    "",
    `${interfaceName}::${interfaceName}(JS::Realm& realm)`,
    `    : ${baseClass}(realm)`,
    "{",
    "}",
    "",
    `${interfaceName}::~${interfaceName}() = default;`,
    "",
    `void ${interfaceName}::initialize(JS::Realm& realm)`,
    "{",
    "    Base::initialize(realm);",
    `    WEB_SET_PROTOTYPE_FOR_INTERFACE(${interfaceName});`,
    "}",
    "",
  ];

  for (const attr of contract.attributes || []) {
    const cppRet = webIdlTypeToLadybirdCpp(attr.type);
    const fnName = toSnakeCase(attr.name);
    lines.push(
      `// https://wicg.github.io/${spec.slug}/#dom-${snakeName}-${attr.name.toLowerCase()}`,
      `${cppRet} ${interfaceName}::${fnName}() const`,
      "{",
      `    // 1. Return this's [[${attr.name}]] internal slot value.`,
      `    return m_${fnName};`,
      "}",
      "",
    );
  }

  for (const method of contract.methods || []) {
    const key = `${method.isStatic ? "static:" : ""}${method.name}`;
    const sig = detail.methodSigs.get(key);
    const returnType = sig?.returnType || (method.returnsPromise ? "Promise<any>" : "undefined");
    const cppRet = webIdlTypeToLadybirdCpp(returnType);
    const fnName = toSnakeCase(method.name);
    const parsedParams = parseParamList(sig?.rawParams || "");
    const cppParams = parsedParams.map((p) => `JS::Value ${toSnakeCase(p.name)}`).join(", ");

    lines.push(
      `// https://wicg.github.io/${spec.slug}/#dom-${snakeName}-${method.name.toLowerCase()}`,
      `${cppRet} ${interfaceName}::${fnName}(${cppParams})`,
      "{",
    );

    if (method.returnsPromise) {
      lines.push(
        "    // 1. Let realm be this's relevant realm.",
        "    auto& realm = this->realm();",
        "",
        "    // 2. Let promise be a new promise created in realm.",
        "    auto promise = WebIDL::create_promise(realm);",
        "",
        "    // 3. Validate WebIDL inputs and check any provided AbortSignal precondition.",
        ...parsedParams.map((p) => `    (void)${toSnakeCase(p.name)};`),
        "",
        "    // 4. Perform the capability operation and queue a task to resolve or reject promise.",
      );
      if (transports.length > 0) {
        for (const tName of transports) {
          const verbs = KNOWN_TRANSPORT_SPECS[tName]?.verbs?.join("/") || "invoke";
          lines.push(
            `    // AD-HOC: Delegate narrowed host transport '${tName}' (${verbs}) via WebContent -> UI/RequestServer IPC.`,
          );
        }
      } else {
        lines.push(
          "    // AD-HOC: Pure in-process WebContent state machine (pure-js); no host OS transport IPC required.",
        );
      }
      lines.push(
        "    WebIDL::reject_promise(realm, promise, WebIDL::NotSupportedError::create(realm, \"Graduation scaffold pending host bridge wiring\"_string));",
        "",
        "    // 5. Return promise.",
        "    return promise;",
      );
    } else {
      lines.push(
        "    // 1. Validate inputs and update internal state slots synchronously.",
        ...parsedParams.map((p) => `    (void)${toSnakeCase(p.name)};`),
        transports.length > 0
          ? `    // AD-HOC: Notify narrowed host transport(s) [${transportLabel}] of synchronous state transition (e.g. teardown/stop).`
          : "    // AD-HOC: Pure in-process WebContent state update (pure-js); no host OS transport required.",
      );
      if (cppRet !== "void") {
        lines.push("    return JS::js_undefined();");
      }
    }

    lines.push("}", "");
  }

  lines.push(`} // namespace Web::${pascalName}`, "");

  return {
    path: `Libraries/LibWeb/${pascalName}/${pascalName}.cpp`,
    target: "ladybird",
    language: "cpp",
    description: `Ladybird LibWeb C++ implementation scaffold with numbered spec steps and AD-HOC transport markers`,
    content: lines.join("\n"),
  };
}

function buildTinyBrowserRustFile({ spec, contract, detail, interfaceName, pascalName, snakeName, transports }) {
  const hasThermal = transports.includes("macos-thermal");
  const hasHaptics = transports.includes("macos-haptics");
  const hasLight = transports.includes("macos-ambient-light");
  const hasBle = transports.includes("ble-gatt");

  const mountParts = String(spec.mount || "").split(".");
  const rootGlobal = mountParts[0] === "window" ? "window" : "navigator";
  const mountSegments = mountParts.slice(1);
  const leafProp = mountSegments[mountSegments.length - 1] || snakeName;

  const lines = [
    `//! TinyBrowser QuickJS-ng WebIDL binding scaffold for \`${spec.mount}\` (\`${interfaceName}\`).`,
    `//! Spec slug: \`${spec.slug}\` | Narrowed transports: ${transports.length ? transports.join(", ") : "pure-js"}`,
    "//! Compatible with both native Rust hosts and WASI `@tinybrowser/wasm` host imports.",
    "",
    "use std::future::Future;",
    "use std::pin::Pin;",
    "use std::sync::Arc;",
    "",
    "use rquickjs::{Ctx, Function, Object, Result, Value};",
    "",
    "/// Boxed async future type compatible with both native and `wasm32-wasip2` (`@tinybrowser/wasm`) executors.",
    "pub type BridgeFuture<'a, T> = Pin<Box<dyn Future<Output = std::result::Result<T, String>> + 'a>>;",
    "",
  ];

  if (hasThermal) {
    lines.push(
      "#[derive(Debug, Clone)]",
      "pub struct ThermalSnapshot {",
      "    pub thermal_state: String,",
      "    pub thermal_level: u8,",
      "    pub low_power_mode: bool,",
      "    pub power_source: String,",
      "    pub battery_percent: Option<u8>,",
      "    pub charging: bool,",
      "    pub measured_at_ms: f64,",
      "}",
      "",
    );
  }
  if (hasHaptics) {
    lines.push(
      "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
      "pub enum HapticPattern {",
      "    Generic,",
      "    Alignment,",
      "    LevelChange,",
      "}",
      "",
      "#[derive(Debug, Clone)]",
      "pub struct HapticResult {",
      "    pub ok: bool,",
      "    pub pattern: HapticPattern,",
      "    pub cooldown_ms: u32,",
      "    pub simulated: bool,",
      "    pub timestamp_ms: f64,",
      "}",
      "",
    );
  }
  if (hasLight) {
    lines.push(
      "#[derive(Debug, Clone)]",
      "pub struct QuantizedAmbientLightReading {",
      "    pub lux_bucket: u16,",
      "    pub level: String,",
      "    pub brightness_step: f64,",
      "    pub quantized: bool,",
      "    pub measured_at_ms: f64,",
      "}",
      "",
    );
  }
  if (hasBle) {
    lines.push(
      "#[derive(Debug, Clone)]",
      "pub struct BleDeviceInfo {",
      "    pub id: String,",
      "    pub name: String,",
      "    pub rssi: i16,",
      "}",
      "",
    );
  }

  lines.push(
    `/// Narrowed async host bridge trait for \`${interfaceName}\`.`,
    "/// Native targets implement this against OS APIs; `@tinybrowser/wasm` implements it over WIT/WASI host imports.",
    `pub trait ${pascalName}HostBridge: Send + Sync {`,
  );

  if (hasThermal) {
    lines.push(
      "    /// Narrowed verb for `macos-thermal::readSnapshot`.",
      "    fn read_thermal_snapshot(&self) -> BridgeFuture<'_, ThermalSnapshot>;",
    );
  }
  if (hasHaptics) {
    lines.push(
      "    /// Narrowed verb for `macos-haptics::perform` (requires transient user activation + 50ms cooldown).",
      "    fn perform_haptic(&self, pattern: HapticPattern, user_activation: bool) -> BridgeFuture<'_, HapticResult>;",
    );
  }
  if (hasLight) {
    lines.push(
      "    /// Narrowed verb for `macos-ambient-light::readQuantized` (5 coarse lux buckets).",
      "    fn read_quantized_light(&self) -> BridgeFuture<'_, QuantizedAmbientLightReading>;",
    );
  }
  if (hasBle) {
    lines.push(
      "    /// Narrowed verb for `ble-gatt::listDevices`.",
      "    fn list_gatt_devices(&self, mode: String) -> BridgeFuture<'_, Vec<BleDeviceInfo>>;",
      "    /// Narrowed verb for `ble-gatt::subscribeCharacteristic` (validated hex UUIDs).",
      "    fn subscribe_gatt_characteristic(&self, service_uuid: String, char_uuid: String, mode: String) -> BridgeFuture<'_, ()>;",
    );
  }
  for (const custom of transports.filter((t) => !KNOWN_TRANSPORT_SPECS[t])) {
    const fnName = toSnakeCase(custom);
    lines.push(
      `    /// Narrowed host bridge verb for '${custom}'.`,
      `    fn invoke_${fnName}(&self, action: String, payload_json: String) -> BridgeFuture<'_, String>;`,
    );
  }
  if (transports.length === 0) {
    lines.push(
      "    /// Pure-JS capability: zero privileged host syscalls required.",
      "    fn is_enabled(&self) -> bool { true }",
    );
  }
  lines.push("}", "");

  lines.push(
    "#[cfg(target_arch = \"wasm32\")]",
    `/// Marker wiring for \`@tinybrowser/wasm\` WASI host-import adapter for \`${interfaceName}\`.`,
    `pub const WASI_CAPABILITY_ID: &str = "tinybrowser:webidl/${spec.slug}";`,
    "",
    `/// Registers \`${spec.mount}\` onto the QuickJS-ng global context.`,
    `pub fn register_${snakeName}<B: ${pascalName}HostBridge + 'static>(`,
    "    ctx: &Ctx<'_>,",
    "    bridge: Arc<B>,",
    ") -> Result<()> {",
    "    let globals = ctx.globals();",
    rootGlobal === "navigator"
      ? [
          "    let root: Object<'_> = match globals.get::<_, Object<'_>>(\"navigator\") {",
          "        Ok(nav) => nav,",
          "        Err(_) => {",
          "            let nav = Object::new(ctx.clone())?;",
          "            globals.set(\"navigator\", nav.clone())?;",
          "            nav",
          "        }",
          "    };",
        ].join("\n")
      : "    let root: Object<'_> = globals.clone();",
    "",
    "    let api = Object::new(ctx.clone())?;",
    "",
  );

  for (const attr of contract.attributes || []) {
    lines.push(`    // WebIDL attribute: ${attr.readonly ? "readonly " : ""}${attr.type} ${attr.name}`);
    lines.push(`    api.set(${JSON.stringify(attr.name)}, Value::new_null(ctx.clone()))?;`);
  }
  if ((contract.attributes || []).length > 0) {
    lines.push("");
  }

  for (const method of contract.methods || []) {
    const key = `${method.isStatic ? "static:" : ""}${method.name}`;
    const sig = detail.methodSigs.get(key);
    const returnType = sig?.returnType || (method.returnsPromise ? "Promise<any>" : "undefined");
    const methodSnake = toSnakeCase(method.name);
    lines.push(
      `    // WebIDL method: ${returnType} ${method.name}(${sig?.rawParams || ""})`,
      "    {",
      "        let bridge = Arc::clone(&bridge);",
      `        let f = Function::new(ctx.clone(), move |_ctx: Ctx<'_>| -> Result<bool> {`,
      `            let _ = &bridge; // Delegate ${methodSnake} through ${pascalName}HostBridge`,
      "            Ok(true)",
      "        })?;",
      `        api.set(${JSON.stringify(method.name)}, f)?;`,
      "    }",
    );
  }

  if (contract.inheritsEventTarget) {
    lines.push(
      "",
      "    // EventTarget surface for streaming updates",
      "    api.set(\"addEventListener\", Function::new(ctx.clone(), |_type: String, _listener: Value<'_>| Ok(()))?)?;",
      "    api.set(\"removeEventListener\", Function::new(ctx.clone(), |_type: String, _listener: Value<'_>| Ok(()))?)?;",
      "    api.set(\"dispatchEvent\", Function::new(ctx.clone(), |_event: Value<'_>| Ok(true))?)?;",
    );
  }

  if (mountSegments.length > 1) {
    lines.push("", "    let mut parent = root;");
    for (let i = 0; i < mountSegments.length - 1; i += 1) {
      const seg = JSON.stringify(mountSegments[i]);
      lines.push(
        `    let next_ns: Object<'_> = match parent.get::<_, Object<'_>>(${seg}) {`,
        "        Ok(obj) => obj,",
        "        Err(_) => {",
        "            let obj = Object::new(ctx.clone())?;",
        `            parent.set(${seg}, obj.clone())?;`,
        "            obj",
        "        }",
        "    };",
        "    parent = next_ns;",
      );
    }
    lines.push(`    parent.set(${JSON.stringify(leafProp)}, api)?;`);
  } else {
    lines.push("", `    root.set(${JSON.stringify(leafProp)}, api)?;`);
  }

  lines.push("    let _ = bridge;", "    Ok(())", "}", "");

  return {
    path: `crates/tinybrowser-js/src/bindings/${snakeName}.rs`,
    target: "tinybrowser",
    language: "rust",
    description: `TinyBrowser Rust + QuickJS-ng host binding compatible with native and WASI @tinybrowser/wasm`,
    content: lines.join("\n"),
  };
}

export function generateEngineScaffolds(
  spec,
  { router = null, idlContract = null, resolvedTransports = null } = {},
) {
  if (!spec || typeof spec !== "object") {
    throw new Error("generateEngineScaffolds requires a spec object");
  }
  if (typeof spec.idl !== "string" || !spec.idl.trim()) {
    throw new Error("generateEngineScaffolds requires a non-empty spec.idl string");
  }
  if (typeof spec.mount !== "string" || !spec.mount.trim()) {
    throw new Error("generateEngineScaffolds requires a non-empty spec.mount string");
  }

  const contract = idlContract || parseWebIdlContract(spec.idl, spec.mount);
  const transports = resolveTransportsSafely(spec, router, resolvedTransports);
  const detail = extractDetailedIdlMetadata(spec.idl);

  const interfaceName = resolvePrimaryInterfaceName(contract, spec.mount, spec.slug);
  const pascalName = toPascalCase(interfaceName, "CustomCapability");
  const snakeName = toSnakeCase(interfaceName, "custom_capability");
  const slug = String(spec.slug || "").trim() || toKebabCase(interfaceName, "custom-capability");
  const normalizedSpec = { ...spec, slug };

  const ctx = {
    spec: normalizedSpec,
    contract,
    detail,
    interfaceName,
    pascalName,
    snakeName,
    transports,
  };

  const files = [
    buildBlinkIdlFile(ctx),
    buildBlinkMojomFile(ctx),
    buildBlinkRuntimeEnabledFeaturesFile(ctx),
    buildWptIdlHarnessFile(ctx),
    buildWptFunctionalFile(ctx),
    buildLadybirdIdlFile(ctx),
    buildLadybirdCppFile(ctx),
    buildTinyBrowserRustFile(ctx),
  ];

  return {
    slug,
    mount: spec.mount,
    interfaceName,
    resolvedTransports: transports,
    files,
  };
}
