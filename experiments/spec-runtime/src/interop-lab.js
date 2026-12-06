import vm from "node:vm";
import { DEFAULT_ARTIFACTS_DIR } from "./cache.js";
import {
  parseWebIdlContract,
  resolveCustomIdlTransports,
  synthesizeCustomIdl,
} from "./idl-studio.js";
import {
  createModelInstance,
  resolveProvider,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";
import { mockRuntimeCall, mockRuntimeSubscribe } from "./verifier.js";

const VALID_CASE_CATEGORIES = new Set([
  "surface",
  "method",
  "enum-validation",
  "abort-signal",
  "idempotency",
  "events",
]);

const SAFE_SMOKE_METHOD_RE = /^(?:read|check|get|status|list|snapshot)(?=[A-Z0-9_]|$)/;
const STREAM_METHOD_RE = /^(?:watch|start|observe|subscribe|connect)(?=[A-Z0-9_]|$)/i;
const CLEANUP_METHOD_RE = /^(?:stop|disconnect|unobserve|cancel|close|reset)(?=[A-Z0-9_]|$)/i;
const HAPTIC_TRIGGER_RE = /^(?:trigger|pulse|tap|buzz|vibrate|perform|detent|click)(?=[A-Z0-9_]|$)/i;
const CASE_TIMEOUT_MS = 400;
const INVALID_ENUM_SENTINEL = "__wpt_invalid_enum_value__";

// ---------------------------------------------------------------------------
// WebIDL signature parsing helpers (parameter types, sequences, dictionaries)
// ---------------------------------------------------------------------------

function stripWebIdlComments(src) {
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

function stripLeadingExtendedAttributes(text) {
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

function splitTopLevelBy(text, delimiter) {
  const parts = [];
  let cur = "";
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let angleDepth = 0;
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
    if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "<") angleDepth += 1;
    else if (ch === ">") angleDepth = Math.max(0, angleDepth - 1);

    if (
      ch === delimiter &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      angleDepth === 0
    ) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseParamList(rawParamList) {
  const params = [];
  for (const rawParam of splitTopLevelBy(String(rawParamList || ""), ",")) {
    let clean = stripLeadingExtendedAttributes(rawParam).replace(/\s+/g, " ").trim();
    if (!clean) continue;

    let optional = false;
    if (/^optional\b/.test(clean)) {
      optional = true;
      clean = clean.replace(/^optional\s+/, "").trim();
      clean = stripLeadingExtendedAttributes(clean);
    }

    const eqParts = splitTopLevelBy(clean, "=");
    const lhs = eqParts[0].trim();
    const hasDefault = eqParts.length > 1;
    const defaultValue = hasDefault ? eqParts.slice(1).join("=").trim() : null;
    if (hasDefault) optional = true;

    const variadic = /\.\.\./.test(lhs);
    if (variadic) optional = true;
    const normalizedLhs = lhs.replace(/\.\.\./g, " ").replace(/\s+/g, " ").trim();

    const m = /^(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(normalizedLhs);
    if (!m) continue;

    const type = m[1].trim();
    const name = m[2].trim();
    const nullable = type.endsWith("?");
    const baseType = nullable ? type.slice(0, -1).trim() : type;
    const seqMatch = /^(?:sequence|FrozenArray)\s*<\s*(.+?)\s*>$/i.exec(baseType);
    const isSequence = Boolean(seqMatch);
    const innerType = seqMatch ? seqMatch[1].replace(/\?$/, "").trim() : null;

    params.push({
      name,
      type,
      baseType,
      nullable,
      optional,
      hasDefault,
      defaultValue,
      variadic,
      isSequence,
      innerType,
    });
  }
  return params;
}

function parseDetailedIdlSignatures(idlText, mount = "") {
  const cleaned = stripWebIdlComments(idlText);
  const declarations = splitTopLevelBy(cleaned, ";");
  const records = [];
  const includesEdges = new Map();
  const dictParents = new Map();

  for (const rawDecl of declarations) {
    const decl = stripLeadingExtendedAttributes(rawDecl).trim();
    if (!decl) continue;

    const dictMatch = /^(?:partial\s+)?dictionary\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*\{([\s\S]*)\}$/.exec(
      decl,
    );
    if (dictMatch) {
      if (dictMatch[2]) dictParents.set(dictMatch[1], dictMatch[2]);
      continue;
    }

    const includesMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s+includes\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(decl);
    if (includesMatch) {
      const list = includesEdges.get(includesMatch[1]) || [];
      list.push(includesMatch[2]);
      includesEdges.set(includesMatch[1], list);
      continue;
    }

    const ifaceMatch = /^(partial\s+)?interface\s+(mixin\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*\{([\s\S]*)\}$/.exec(
      decl,
    );
    if (!ifaceMatch) continue;

    const isPartial = Boolean(ifaceMatch[1]);
    const name = ifaceMatch[3];
    const inherits = ifaceMatch[4] || null;
    const isHostPartial =
      isPartial && /^(Navigator|Window|WorkerNavigator|WorkerGlobalScope)$/.test(name);

    const methods = [];
    let constructorParams = null;

    for (const rawStmt of splitTopLevelBy(ifaceMatch[5], ";")) {
      const stmt = stripLeadingExtendedAttributes(rawStmt).replace(/\s+/g, " ").trim();
      if (!stmt) continue;
      const ctorMatch = /^constructor\s*\(([\s\S]*)\)$/i.exec(stmt);
      if (ctorMatch) {
        if (!constructorParams) {
          constructorParams = parseParamList(ctorMatch[1]);
        }
        continue;
      }
      if (/^(?:iterable|async\s+iterable|maplike|setlike|const|stringifier\s*$)/i.test(stmt)) {
        continue;
      }
      if (/^(?:static\s+)?(?:(?:inherit|stringifier)\s+)?(?:readonly\s+)?attribute\s+/.test(stmt)) {
        continue;
      }
      const methodMatch = /^(?:(static)\s+)?(?:(?:getter|setter|deleter|stringifier)\s+)?(.+?)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([\s\S]*)\)$/.exec(
        stmt,
      );
      if (!methodMatch) continue;
      const returnType = methodMatch[2].trim();
      const methodName = methodMatch[3];
      const params = parseParamList(methodMatch[4]);
      const requiredArgs = params.filter((p) => !p.optional).length;
      methods.push({
        name: methodName,
        isStatic: Boolean(methodMatch[1]),
        returnType,
        returnsPromise: /^Promise\s*</i.test(returnType),
        requiredArgs,
        params,
      });
    }

    records.push({ name, inherits, isPartial, isHostPartial, methods, constructorParams });
  }

  const nonHost = records.filter((r) => !r.isHostPartial);
  const candidates = nonHost.length > 0 ? nonHost : records;
  const mountLeaf = mount ? String(mount).split(".").pop() : "";
  const directMatches = mountLeaf
    ? candidates.filter((r) => r.name.toLowerCase() === mountLeaf.toLowerCase())
    : [];

  let selected;
  if (directMatches.length > 0) {
    const selectedNames = new Set(directMatches.map((r) => r.name));
    const queue = [...selectedNames];
    while (queue.length > 0) {
      const cur = queue.shift();
      for (const mixinName of includesEdges.get(cur) || []) {
        if (!selectedNames.has(mixinName)) {
          selectedNames.add(mixinName);
          queue.push(mixinName);
        }
      }
      for (const rec of candidates) {
        if (rec.name === cur && rec.inherits && !selectedNames.has(rec.inherits)) {
          if (candidates.some((other) => other.name === rec.inherits)) {
            selectedNames.add(rec.inherits);
            queue.push(rec.inherits);
          }
        }
      }
    }
    selected = candidates.filter((r) => selectedNames.has(r.name));
  } else {
    selected = candidates;
  }

  const methodsByKey = new Map();
  let constructorParams = [];
  for (const rec of selected) {
    if (rec.constructorParams && constructorParams.length === 0) {
      constructorParams = rec.constructorParams;
    }
    for (const m of rec.methods) {
      const key = `${m.isStatic ? "static:" : ""}${m.name}`;
      if (!methodsByKey.has(key)) {
        methodsByKey.set(key, m);
      }
    }
  }

  return {
    methods: [...methodsByKey.values()],
    methodsByKey,
    constructorParams,
    dictParents,
  };
}

function getAllDictionaryFields(dictName, dictsByName, dictParents, seen = new Set()) {
  if (!dictName || seen.has(dictName)) return [];
  seen.add(dictName);
  const own = dictsByName.get(dictName)?.fields || [];
  const parentName = dictParents.get(dictName);
  if (!parentName) return own;
  return [...getAllDictionaryFields(parentName, dictsByName, dictParents, seen), ...own];
}

function resolveSpecTransports(spec, router, explicitResolvedTransports) {
  if (Array.isArray(explicitResolvedTransports)) {
    return [...explicitResolvedTransports];
  }
  if (router) {
    return resolveCustomIdlTransports(spec, router).matchedTransports;
  }
  const raw = spec?.transport;
  if (!raw || raw === "auto" || raw === "pure-js") return [];
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter((t) => t && t !== "auto" && t !== "pure-js");
  }
  return String(raw)
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t && t !== "auto" && t !== "pure-js");
}

function buildMountAccessExpr(mountPath) {
  const parts = String(mountPath || "").split(".").filter(Boolean);
  if (parts.length === 0) return "undefined";
  const root = parts[0] === "window" || parts[0] === "self" || parts[0] === "globalThis" ? "window" : "navigator";
  let expr = root;
  for (const seg of parts.slice(1)) {
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) {
      expr += `.${seg}`;
    } else {
      expr += `[${JSON.stringify(seg)}]`;
    }
  }
  return expr;
}

function sampleValueExprForType(typeStr, enumsByName, dictsByName, dictParents, depth = 0) {
  if (depth > 3) return "{}";
  const clean = String(typeStr || "").replace(/\?$/, "").trim();
  if (enumsByName.has(clean)) {
    const vals = enumsByName.get(clean);
    return JSON.stringify(vals[0] ?? "default");
  }
  const seqMatch = /^(?:sequence|FrozenArray)\s*<\s*(.+?)\s*>$/i.exec(clean);
  if (seqMatch) {
    const inner = sampleValueExprForType(seqMatch[1], enumsByName, dictsByName, dictParents, depth + 1);
    return `[${inner}]`;
  }
  if (clean === "AbortSignal") return "(new AbortController()).signal";
  if (/^boolean$/i.test(clean)) return "false";
  if (/^(?:double|unrestricted\s+double|float|unrestricted\s+float|long|unsigned\s+long|long\s+long|unsigned\s+long\s+long|short|unsigned\s+short|byte|octet|DOMHighResTimeStamp)$/i.test(clean)) {
    return "100";
  }
  if (/^(?:BufferSource|Uint8Array|ArrayBufferView)$/i.test(clean)) return "new Uint8Array([0x06, 72])";
  if (/^ArrayBuffer$/i.test(clean)) return "new Uint8Array([0x06, 72]).buffer";
  if (/^(?:DOMString|USVString|ByteString)$/i.test(clean)) return '"sample"';
  if (/callback|function/i.test(clean)) return "() => {}";
  if (dictsByName.has(clean)) {
    const fields = getAllDictionaryFields(clean, dictsByName, dictParents);
    const props = [];
    for (const f of fields) {
      if (f.required) {
        props.push(`${JSON.stringify(f.name)}: ${sampleValueExprForType(f.type, enumsByName, dictsByName, dictParents, depth + 1)}`);
      }
    }
    return `{ ${props.join(", ")} }`;
  }
  return "{}";
}

function buildTargetSetupLines(mountPath, contract, signatures, enumsByName, dictsByName) {
  const mountExpr = buildMountAccessExpr(mountPath);
  if (!contract.isConstructor) {
    return [`const target = ${mountExpr};`];
  }
  const ctorArgs = (signatures.constructorParams || [])
    .filter((p) => !p.optional)
    .map((p) => sampleValueExprForType(p.type, enumsByName, dictsByName, signatures.dictParents));
  return [
    `const Ctor = ${mountExpr};`,
    `const target = new Ctor(${ctorArgs.join(", ")});`,
  ];
}

function findSignalParamInfo(method, dictsByName, dictParents) {
  for (let i = 0; i < method.params.length; i += 1) {
    const p = method.params[i];
    if (p.baseType === "AbortSignal") {
      return { index: i, kind: "direct", dictName: null, requiredFields: [] };
    }
    if (dictsByName.has(p.baseType)) {
      const fields = getAllDictionaryFields(p.baseType, dictsByName, dictParents);
      const signalField = fields.find((f) => String(f.type || "").replace(/\?$/, "").trim() === "AbortSignal");
      if (signalField) {
        return {
          index: i,
          kind: "dict",
          fieldName: signalField.name,
          dictName: p.baseType,
          requiredFields: fields.filter((f) => f.required && f.name !== signalField.name),
        };
      }
    }
  }
  // Fallback: async streaming method taking an untyped object/any options parameter
  if (method.returnsPromise && STREAM_METHOD_RE.test(method.name)) {
    const optIdx = method.params.findIndex(
      (p) =>
        !dictsByName.has(p.baseType) &&
        (p.baseType === "object" || p.baseType === "any" || p.name === "options"),
    );
    if (optIdx >= 0) {
      return { index: optIdx, kind: "dict", fieldName: "signal", dictName: null, requiredFields: [] };
    }
  }
  return null;
}

function findEnumParamTargets(method, enumsByName, dictsByName, dictParents) {
  const targets = [];
  for (let i = 0; i < method.params.length; i += 1) {
    const p = method.params[i];
    if (enumsByName.has(p.baseType)) {
      targets.push({ index: i, kind: "direct", enumName: p.baseType, paramName: p.name });
      continue;
    }
    if (p.isSequence && p.innerType && enumsByName.has(p.innerType)) {
      targets.push({ index: i, kind: "sequence", enumName: p.innerType, paramName: p.name });
      continue;
    }
    if (dictsByName.has(p.baseType)) {
      const fields = getAllDictionaryFields(p.baseType, dictsByName, dictParents);
      for (const f of fields) {
        const fBase = String(f.type || "").replace(/\?$/, "").trim();
        if (enumsByName.has(fBase)) {
          targets.push({
            index: i,
            kind: "dict-field",
            enumName: fBase,
            fieldName: f.name,
            paramName: p.name,
            requiredFields: fields.filter((other) => other.required && other.name !== f.name),
          });
        }
      }
    }
  }
  return targets;
}

function buildPrecedingArgsExprs(method, upToIndex, enumsByName, dictsByName, dictParents) {
  const exprs = [];
  for (let i = 0; i < upToIndex; i += 1) {
    const p = method.params[i];
    exprs.push(sampleValueExprForType(p.type, enumsByName, dictsByName, dictParents));
  }
  return exprs;
}

function isUndefinedReturnType(returnType) {
  const clean = String(returnType || "").trim();
  return /^(?:undefined|void)$/i.test(clean) || /^Promise\s*<\s*(?:undefined|void)\s*>$/i.test(clean);
}

function isSequenceReturnType(returnType) {
  const clean = String(returnType || "").trim();
  return /^(?:sequence|FrozenArray)\s*</i.test(clean) || /^Promise\s*<\s*(?:sequence|FrozenArray)\s*</i.test(clean);
}

function buildDeterministicWptCases(spec, contract, signatures) {
  const mount = spec.mount;
  const mountExpr = buildMountAccessExpr(mount);
  const enumsByName = new Map((contract.enums || []).map((e) => [e.name, e.values || []]));
  const dictsByName = new Map((contract.dictionaries || []).map((d) => [d.name, d]));
  const cases = [];

  // 1. Surface: mount exists and has expected object/constructor type
  cases.push({
    id: "surface-mount-exists",
    name: `${mount} is exposed with expected ${contract.isConstructor ? "constructor" : "object"} type`,
    category: "surface",
    fnBody: [
      `const api = ${mountExpr};`,
      `assert_true(api !== undefined && api !== null, ${JSON.stringify(`${mount} must be defined`)});`,
      `assert_equals(typeof api, ${JSON.stringify(contract.isConstructor ? "function" : "object")}, ${JSON.stringify(`${mount} must be a ${contract.isConstructor ? "constructor function" : "singleton object"}`)});`,
      ...(contract.isConstructor
        ? [
            `assert_true(typeof api.prototype === "object" && api.prototype !== null, ${JSON.stringify(`${mount}.prototype must be an object`)});`,
          ]
        : []),
    ].join("\n"),
  });

  // 2. Surface: declared attributes present (and enum-typed attribute membership)
  if ((contract.attributes || []).length > 0) {
    const lines = [
      `const api = ${mountExpr};`,
      `const holder = ${contract.isConstructor ? "api.prototype" : "api"};`,
    ];
    for (const attr of contract.attributes) {
      const targetVar = attr.isStatic ? "api" : "holder";
      lines.push(
        `assert_true(${JSON.stringify(attr.name)} in ${targetVar}, ${JSON.stringify(`Attribute '${attr.name}' must exist on ${mount}`)});`,
      );
      const baseAttrType = String(attr.type || "").replace(/\?$/, "").trim();
      if (!contract.isConstructor && !attr.isStatic && enumsByName.has(baseAttrType)) {
        const vals = enumsByName.get(baseAttrType);
        lines.push(
          `if (${targetVar}[${JSON.stringify(attr.name)}] !== null && ${targetVar}[${JSON.stringify(attr.name)}] !== undefined) {`,
          `  assert_true(${JSON.stringify(vals)}.includes(${targetVar}[${JSON.stringify(attr.name)}]), ${JSON.stringify(`Attribute '${attr.name}' must hold a valid ${baseAttrType} enum value`)});`,
          `}`,
        );
      }
    }
    cases.push({
      id: "surface-attributes",
      name: `${mount} exposes all ${contract.attributes.length} WebIDL attribute(s)`,
      category: "surface",
      fnBody: lines.join("\n"),
    });
  }

  // 3. Surface: declared methods present
  if ((contract.methods || []).length > 0) {
    const lines = [
      `const api = ${mountExpr};`,
      `const holder = ${contract.isConstructor ? "api.prototype" : "api"};`,
    ];
    for (const method of contract.methods) {
      const targetVar = method.isStatic ? "api" : "holder";
      lines.push(
        `assert_equals(typeof ${targetVar}[${JSON.stringify(method.name)}], "function", ${JSON.stringify(`Method '${method.name}()' must be a function on ${mount}`)});`,
      );
    }
    cases.push({
      id: "surface-methods",
      name: `${mount} exposes all ${contract.methods.length} WebIDL method(s)`,
      category: "surface",
      fnBody: lines.join("\n"),
    });
  }

  // 4. Events: EventTarget addEventListener / removeEventListener behavior
  if (contract.inheritsEventTarget) {
    const setupLines = buildTargetSetupLines(mount, contract, signatures, enumsByName, dictsByName);
    cases.push({
      id: "events-eventtarget",
      name: `${mount} implements EventTarget addEventListener/removeEventListener`,
      category: "events",
      fnBody: [
        ...setupLines,
        `assert_equals(typeof target.addEventListener, "function", "addEventListener must be a function");`,
        `assert_equals(typeof target.removeEventListener, "function", "removeEventListener must be a function");`,
        `let fired = 0;`,
        `const listener = () => { fired += 1; };`,
        `target.addEventListener("__wpt_probe", listener);`,
        `if (typeof target.dispatchEvent === "function") {`,
        `  target.dispatchEvent(new CustomEvent("__wpt_probe", { detail: { ok: true } }));`,
        `  assert_equals(fired, 1, "Registered EventTarget listener must fire once");`,
        `  target.removeEventListener("__wpt_probe", listener);`,
        `  target.dispatchEvent(new CustomEvent("__wpt_probe", { detail: { ok: true } }));`,
        `  assert_equals(fired, 1, "Removed EventTarget listener must not fire again");`,
        `} else {`,
        `  target.removeEventListener("__wpt_probe", listener);`,
        `}`,
      ].join("\n"),
    });
  }

  // Enrich contract methods with detailed param signatures
  const detailedMethods = (contract.methods || []).map((m) => {
    const key = `${m.isStatic ? "static:" : ""}${m.name}`;
    const det = signatures.methodsByKey.get(key);
    return {
      ...m,
      returnType: det?.returnType || (m.returnsPromise ? "Promise<any>" : "any"),
      params: det?.params || [],
    };
  });

  // 5. Method: safe zero-arg read/get smoke execution (or optional-arg trigger fallback)
  const smokeMethods = detailedMethods
    .filter((m) => !m.isStatic && Number(m.requiredArgs || 0) === 0 && SAFE_SMOKE_METHOD_RE.test(m.name))
    .slice(0, 2);

  if (smokeMethods.length === 0) {
    const fallbackSmoke = detailedMethods.find(
      (m) =>
        !m.isStatic &&
        Number(m.requiredArgs || 0) === 0 &&
        !CLEANUP_METHOD_RE.test(m.name) &&
        !STREAM_METHOD_RE.test(m.name) &&
        HAPTIC_TRIGGER_RE.test(m.name),
    );
    if (fallbackSmoke) smokeMethods.push(fallbackSmoke);
  }

  for (const m of smokeMethods) {
    const setupLines = buildTargetSetupLines(mount, contract, signatures, enumsByName, dictsByName);
    const expectUndef = isUndefinedReturnType(m.returnType);
    const expectArray = isSequenceReturnType(m.returnType);
    const lines = [...setupLines];
    if (m.returnsPromise) {
      lines.push(
        `const pending = target[${JSON.stringify(m.name)}]();`,
        `assert_true(pending !== null && (typeof pending === "object" || typeof pending === "function") && typeof pending.then === "function", ${JSON.stringify(`${m.name}() must return a Promise`)});`,
        `const value = await pending;`,
      );
    } else {
      lines.push(`const value = target[${JSON.stringify(m.name)}]();`);
    }
    if (expectArray) {
      lines.push(`assert_true(Array.isArray(value), ${JSON.stringify(`${m.name}() must return an array`)});`);
    } else if (!expectUndef) {
      lines.push(`assert_true(value !== undefined && value !== null, ${JSON.stringify(`${m.name}() must return a non-null value`)});`);
    }
    cases.push({
      id: `method-${m.name}-smoke`,
      name: `${mount}.${m.name}() executes cleanly with zero arguments`,
      category: "method",
      fnBody: lines.join("\n"),
    });
  }

  // 6. Enum validation: invalid enum arguments must reject/throw TypeError
  for (const m of detailedMethods) {
    if (m.isStatic) continue;
    const enumTargets = findEnumParamTargets(m, enumsByName, dictsByName, signatures.dictParents);
    for (const targetInfo of enumTargets) {
      const setupLines = buildTargetSetupLines(mount, contract, signatures, enumsByName, dictsByName);
      const argsExprs = buildPrecedingArgsExprs(m, targetInfo.index, enumsByName, dictsByName, signatures.dictParents);

      if (targetInfo.kind === "direct") {
        argsExprs.push(JSON.stringify(INVALID_ENUM_SENTINEL));
      } else if (targetInfo.kind === "sequence") {
        argsExprs.push(`[${JSON.stringify(INVALID_ENUM_SENTINEL)}]`);
      } else if (targetInfo.kind === "dict-field") {
        const props = (targetInfo.requiredFields || []).map(
          (f) =>
            `${JSON.stringify(f.name)}: ${sampleValueExprForType(f.type, enumsByName, dictsByName, signatures.dictParents)}`,
        );
        props.push(`${JSON.stringify(targetInfo.fieldName)}: ${JSON.stringify(INVALID_ENUM_SENTINEL)}`);
        argsExprs.push(`{ ${props.join(", ")} }`);
      }

      const callExpr = `target[${JSON.stringify(m.name)}](${argsExprs.join(", ")})`;
      const desc = `${m.name}() must reject invalid ${targetInfo.enumName} enum value with TypeError`;
      const lines = [...setupLines];
      if (m.returnsPromise) {
        lines.push(
          `await assert_rejects_js(TypeError, Promise.resolve().then(() => ${callExpr}), ${JSON.stringify(desc)});`,
        );
      } else {
        lines.push(`assert_throws_js(TypeError, () => ${callExpr}, ${JSON.stringify(desc)});`);
      }

      const suffix = targetInfo.fieldName ? `${targetInfo.paramName}-${targetInfo.fieldName}` : targetInfo.paramName;
      cases.push({
        id: `enum-${m.name}-${suffix}`,
        name: `${mount}.${m.name}() rejects invalid ${targetInfo.enumName} enum value with TypeError`,
        category: "enum-validation",
        fnBody: lines.join("\n"),
      });
    }
  }

  // 7. AbortSignal: pre-aborted signal must reject/throw AbortError
  for (const m of detailedMethods) {
    if (m.isStatic) continue;
    const sigInfo = findSignalParamInfo(m, dictsByName, signatures.dictParents);
    if (!sigInfo) continue;

    const setupLines = buildTargetSetupLines(mount, contract, signatures, enumsByName, dictsByName);
    const argsExprs = buildPrecedingArgsExprs(m, sigInfo.index, enumsByName, dictsByName, signatures.dictParents);
    if (sigInfo.kind === "direct") {
      argsExprs.push("ac.signal");
    } else {
      const props = (sigInfo.requiredFields || []).map(
        (f) =>
          `${JSON.stringify(f.name)}: ${sampleValueExprForType(f.type, enumsByName, dictsByName, signatures.dictParents)}`,
      );
      props.push(`${JSON.stringify(sigInfo.fieldName || "signal")}: ac.signal`);
      argsExprs.push(`{ ${props.join(", ")} }`);
    }

    const callExpr = `target[${JSON.stringify(m.name)}](${argsExprs.join(", ")})`;
    const desc = `${m.name}() must reject pre-aborted AbortSignal with AbortError`;
    const lines = [
      ...setupLines,
      `const ac = new AbortController();`,
      `ac.abort();`,
    ];
    if (m.returnsPromise) {
      lines.push(
        `await assert_rejects_dom("AbortError", Promise.resolve().then(() => ${callExpr}), ${JSON.stringify(desc)});`,
      );
    } else {
      lines.push(
        `let threwAbort = false;`,
        `try {`,
        `  ${callExpr};`,
        `} catch (err) {`,
        `  threwAbort = Boolean(err && err.name === "AbortError");`,
        `}`,
        `assert_true(threwAbort, ${JSON.stringify(desc)});`,
      );
    }

    cases.push({
      id: `abort-preaborted-${m.name}`,
      name: `${mount}.${m.name}() rejects pre-aborted AbortSignal with AbortError`,
      category: "abort-signal",
      fnBody: lines.join("\n"),
    });
  }

  // 8. Idempotency: repeated invocation + cleanup / stop() idempotency
  const cleanupMethod = detailedMethods.find((m) => !m.isStatic && CLEANUP_METHOD_RE.test(m.name));
  const streamMethod = detailedMethods.find((m) => !m.isStatic && STREAM_METHOD_RE.test(m.name));

  if (streamMethod && cleanupMethod) {
    const setupLines = buildTargetSetupLines(mount, contract, signatures, enumsByName, dictsByName);
    const reqArgs = buildPrecedingArgsExprs(
      streamMethod,
      streamMethod.requiredArgs,
      enumsByName,
      dictsByName,
      signatures.dictParents,
    );
    const streamCall = `target[${JSON.stringify(streamMethod.name)}](${reqArgs.join(", ")})`;
    const cleanupCall = `target[${JSON.stringify(cleanupMethod.name)}]()`;
    const lines = [
      ...setupLines,
      streamMethod.returnsPromise ? `await ${streamCall};` : `${streamCall};`,
      streamMethod.returnsPromise ? `await ${streamCall};` : `${streamCall};`,
      cleanupMethod.returnsPromise ? `await ${cleanupCall};` : `${cleanupCall};`,
      cleanupMethod.returnsPromise ? `await ${cleanupCall};` : `${cleanupCall};`,
    ];
    const hasWatching = (contract.attributes || []).some((a) => !a.isStatic && a.name === "watching");
    const hasActive = (contract.attributes || []).some((a) => !a.isStatic && a.name === "active");
    if (hasWatching) lines.push(`assert_false(target.watching, "watching must be false after ${cleanupMethod.name}()");`);
    if (hasActive) lines.push(`assert_false(target.active, "active must be false after ${cleanupMethod.name}()");`);
    lines.push(`assert_true(true, "Repeated ${streamMethod.name}() and ${cleanupMethod.name}() must be idempotent");`);

    cases.push({
      id: `idempotency-${streamMethod.name}-${cleanupMethod.name}`,
      name: `${mount}.${streamMethod.name}() repeated invocation deduplicates and ${cleanupMethod.name}() is idempotent`,
      category: "idempotency",
      fnBody: lines.join("\n"),
    });
  } else if (cleanupMethod) {
    const setupLines = buildTargetSetupLines(mount, contract, signatures, enumsByName, dictsByName);
    const cleanupCall = `target[${JSON.stringify(cleanupMethod.name)}]()`;
    cases.push({
      id: `idempotency-${cleanupMethod.name}`,
      name: `${mount}.${cleanupMethod.name}() is idempotent when invoked repeatedly`,
      category: "idempotency",
      fnBody: [
        ...setupLines,
        cleanupMethod.returnsPromise ? `await ${cleanupCall};` : `${cleanupCall};`,
        cleanupMethod.returnsPromise ? `await ${cleanupCall};` : `${cleanupCall};`,
        `assert_true(true, "Repeated ${cleanupMethod.name}() calls must not throw");`,
      ].join("\n"),
    });
  }

  return cases;
}

function renderWptJs(spec, cases) {
  const title = String(spec?.title || spec?.slug || spec?.mount || "WebIDL API").trim();
  const lines = [
    `// META: title=${title} (${spec?.mount || "unknown"})`,
    `// META: script=/resources/testharness.js`,
    `// META: script=/resources/testharnessreport.js`,
    `// Generated strictly from WebIDL specification contract (implementation-blind).`,
    ``,
  ];

  for (const c of cases) {
    const body = String(c.fnBody || "").trim();
    const isAsync = /\bawait\b/.test(body);
    const indented = body
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n");
    if (isAsync) {
      lines.push(`promise_test(async (t) => {`, indented, `}, ${JSON.stringify(c.name)});`, ``);
    } else {
      lines.push(`test(() => {`, indented, `}, ${JSON.stringify(c.name)});`, ``);
    }
  }

  return lines.join("\n");
}

function buildWptLlmPrompt(spec, contract, resolvedTransports) {
  return [
    "You generate independent Web Platform Tests (WPT) cases strictly from a WebIDL specification.",
    "You have NO access to any implementation code. Test only observable WebIDL contract behavior.",
    "Return ONLY a JSON object with this exact shape (no markdown commentary):",
    '{"cases":[{"id":"short-kebab-id","name":"Human readable test description","category":"surface|method|enum-validation|abort-signal|idempotency|events","fnBody":"JS statements using WPT assertions"}]}',
    "",
    "Rules for fnBody:",
    "1. Use ONLY WPT assertions: assert_equals, assert_true, assert_false, assert_array_equals, assert_own_property, assert_throws_js, assert_rejects_js, assert_rejects_dom.",
    "2. Each fnBody executes inside `async () => { <fnBody> }` with browser globals (`window`, `navigator`, `AbortController`, `DOMException`, `TypeError`, `CustomEvent`, `Event`, `EventTarget`).",
    "3. Cover: mount existence and type, declared attributes and methods, invalid enum TypeError rejection (for enums used by methods), pre-aborted AbortSignal AbortError rejection (for methods accepting signal/options), repeated invocation / stop() cleanup idempotency, EventTarget listener behavior (if inherited), and safe zero-arg read/get smoke calls.",
    "4. Never use Node.js APIs, require, import, fetch, or internal `__spec*` helpers.",
    "",
    `Target mount: ${spec.mount}`,
    `Approved transports: ${resolvedTransports.length ? resolvedTransports.join(", ") : "pure-js (no host transports)"}`,
    `Parsed contract summary: ${JSON.stringify({
      isConstructor: contract.isConstructor,
      inheritsEventTarget: contract.inheritsEventTarget,
      enums: contract.enums,
      methods: contract.methods,
      attributes: contract.attributes,
    })}`,
  ].join("\n");
}

function parseLlmWptCases(rawText) {
  const cleaned = stripCodeFences(rawText).replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const startIdx = cleaned.indexOf("{");
    const endIdx = cleaned.lastIndexOf("}");
    if (startIdx >= 0 && endIdx > startIdx) {
      try {
        parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1));
      } catch {
        return null;
      }
    }
  }

  const rawCases = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cases) ? parsed.cases : null;
  if (!rawCases || rawCases.length === 0) return null;

  const seenIds = new Set();
  const validCases = [];
  for (let i = 0; i < rawCases.length; i += 1) {
    const item = rawCases[i];
    if (!item || typeof item !== "object") continue;
    const name = String(item.name || "").trim();
    const fnBody = String(item.fnBody || "").trim();
    if (!name || !fnBody) continue;
    if (/\b(?:require|process|global|__specRuntime)\b/.test(fnBody)) continue;

    try {
      // Syntax validation only
      new vm.Script(`(async () => {\n${fnBody}\n})`);
    } catch {
      continue;
    }

    const rawId = String(item.id || `wpt-case-${i + 1}`)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    let id = rawId || `wpt-case-${i + 1}`;
    let dup = 2;
    while (seenIds.has(id)) {
      id = `${rawId || "wpt-case"}-${dup++}`;
    }
    seenIds.add(id);

    const rawCat = String(item.category || "method").trim().toLowerCase();
    const category = VALID_CASE_CATEGORIES.has(rawCat) ? rawCat : "method";
    validCases.push({ id, name, category, fnBody });
  }

  return validCases.length > 0 ? validCases : null;
}

export async function generateWptSuite(
  spec,
  {
    router = null,
    llmOptions = {},
    env = process.env,
    idlContract = null,
    resolvedTransports = null,
    activityBus = null,
  } = {},
) {
  if (!spec || typeof spec !== "object" || typeof spec.idl !== "string" || !spec.idl.trim()) {
    throw new Error("generateWptSuite requires a spec object with a non-empty WebIDL string");
  }
  if (typeof spec.mount !== "string" || !spec.mount.trim()) {
    throw new Error("generateWptSuite requires a spec object with a non-empty mount");
  }

  // Strictly implementation-blind spec slice (never exposes lastSynthesis/code)
  const blindSpec = {
    slug: spec.slug || "",
    title: spec.title || "",
    mount: spec.mount.trim(),
    idl: spec.idl,
    notes: String(spec.notes || "").trim(),
    transport: spec.transport,
  };

  const contract = idlContract || parseWebIdlContract(blindSpec.idl, blindSpec.mount);
  const transports = resolveSpecTransports(blindSpec, router, resolvedTransports);
  const signatures = parseDetailedIdlSignatures(blindSpec.idl, blindSpec.mount);
  const providerInfo = resolveProvider(env, llmOptions);
  const transportLabel = transports.length ? transports.join("+") : "pure-js";

  const job = activityBus?.createJob({
    kind: "interop-wpt",
    mount: blindSpec.mount,
    transport: transportLabel,
    format: "webidl",
    provider: providerInfo.provider,
    model: providerInfo.model,
    googleApi: providerInfo.googleApi,
    message: `Generating independent WPT suite for ${blindSpec.mount}`,
  });

  try {
    const deterministicCases = buildDeterministicWptCases(blindSpec, contract, signatures);
    let cases = deterministicCases;

    if (providerInfo.provider === "mock") {
      job?.stage("llm-connect", `Synthesizing deterministic WPT suite for ${blindSpec.mount}`);
      const wptJs = renderWptJs(blindSpec, cases);
      job?.stage("streaming", `Generated ${cases.length} deterministic WPT case(s) for ${blindSpec.mount}`);
      job?.codeDelta(wptJs, 1);
      job?.complete({
        status: "complete",
        cached: false,
        code: wptJs,
        message: `Generated ${cases.length} WPT test case(s)`,
      });
      return {
        wptJs,
        cases,
        provider: providerInfo.provider,
        model: providerInfo.model,
      };
    }

    const model = createModelInstance(providerInfo, env);
    const instructions = buildWptLlmPrompt(blindSpec, contract, transports);
    const userParts = [`Generate WPT cases for this WebIDL specification:\n\n${blindSpec.idl}`];
    if (blindSpec.notes) userParts.push(`Specification notes:\n${blindSpec.notes}`);

    job?.stage("llm-connect", `Connecting to ${providerInfo.provider}/${providerInfo.model} for WPT generation`);
    let seenReasoning = false;
    let seenText = false;
    let rawOutput = "";
    try {
      rawOutput = await streamModelText({
        model,
        instructions,
        prompt: userParts.join("\n\n"),
        onReasoningDelta: (chunk) => {
          if (!seenReasoning && chunk) {
            seenReasoning = true;
            job?.stage("reasoning", `${providerInfo.model} reasoning on WPT cases...`);
          }
          job?.reasoningDelta(chunk, 1);
        },
        onTextDelta: (chunk) => {
          if (!seenText && chunk) {
            seenText = true;
            job?.stage("streaming", `Streaming WPT cases from ${providerInfo.model}...`);
          }
          job?.codeDelta(chunk, 1);
        },
      });
    } catch {
      rawOutput = "";
    }

    const parsedCases = parseLlmWptCases(rawOutput);
    if (parsedCases && parsedCases.length > 0) {
      cases = parsedCases;
    } else {
      job?.stage("fallback", "LLM WPT output malformed; falling back to deterministic WebIDL WPT cases");
      cases = deterministicCases;
    }

    const wptJs = renderWptJs(blindSpec, cases);
    job?.complete({
      status: "complete",
      cached: false,
      code: wptJs,
      message: `Generated ${cases.length} WPT test case(s)`,
    });
    return {
      wptJs,
      cases,
      provider: providerInfo.provider,
      model: providerInfo.model,
    };
  } catch (err) {
    job?.fail(err);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// WPT Sandbox Runner (isolated node:vm + WPT assertions + host RPC mocks)
// ---------------------------------------------------------------------------

function matchesErrorConstructor(err, ctor) {
  if (!err || typeof err !== "object") return false;
  if (typeof ctor === "function") {
    try {
      if (err instanceof ctor) return true;
    } catch {}
    const ctorName = ctor.name;
    if (ctorName && err.name === ctorName) return true;
    if (ctorName === "Error" && (err instanceof Error || typeof err.message === "string")) {
      return true;
    }
  }
  return false;
}

function createWptAssertions() {
  function fail(msg) {
    const err = new Error(msg);
    err.name = "AssertionError";
    throw err;
  }

  function formatVal(v) {
    try {
      if (typeof v === "string") return JSON.stringify(v);
      if (v === undefined) return "undefined";
      if (v === null) return "null";
      if (typeof v === "function") return `[Function ${v.name || "anonymous"}]`;
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }

  return {
    assert_equals(actual, expected, description = "") {
      if (!Object.is(actual, expected)) {
        fail(`${description ? `${description}: ` : ""}expected ${formatVal(expected)} but got ${formatVal(actual)}`);
      }
    },
    assert_not_equals(actual, expected, description = "") {
      if (Object.is(actual, expected)) {
        fail(`${description ? `${description}: ` : ""}expected value not equal to ${formatVal(expected)}`);
      }
    },
    assert_true(actual, description = "") {
      if (actual !== true) {
        fail(`${description ? `${description}: ` : ""}expected true but got ${formatVal(actual)}`);
      }
    },
    assert_false(actual, description = "") {
      if (actual !== false) {
        fail(`${description ? `${description}: ` : ""}expected false but got ${formatVal(actual)}`);
      }
    },
    assert_array_equals(actual, expected, description = "") {
      if (!actual || typeof actual.length !== "number" || !expected || typeof expected.length !== "number") {
        fail(`${description ? `${description}: ` : ""}expected array-like values`);
      }
      if (actual.length !== expected.length) {
        fail(
          `${description ? `${description}: ` : ""}expected array length ${expected.length} but got ${actual.length}`,
        );
      }
      for (let i = 0; i < expected.length; i += 1) {
        if (!Object.is(actual[i], expected[i])) {
          fail(
            `${description ? `${description}: ` : ""}array element at index ${i} expected ${formatVal(expected[i])} but got ${formatVal(actual[i])}`,
          );
        }
      }
    },
    assert_own_property(object, propertyName, description = "") {
      if (object === null || object === undefined || !Object.prototype.hasOwnProperty.call(object, propertyName)) {
        fail(`${description ? `${description}: ` : ""}expected own property '${propertyName}'`);
      }
    },
    assert_throws_js(constructor, fn, description = "") {
      let threw = false;
      let caught = null;
      try {
        fn();
      } catch (err) {
        threw = true;
        caught = err;
      }
      if (!threw) {
        fail(`${description ? `${description}: ` : ""}expected ${constructor?.name || "Error"} to be thrown, but no error was thrown`);
      }
      if (!matchesErrorConstructor(caught, constructor)) {
        fail(
          `${description ? `${description}: ` : ""}expected ${constructor?.name || "Error"} but threw ${caught?.name || typeof caught}: ${caught?.message || caught}`,
        );
      }
    },
    async assert_rejects_js(constructor, promise, description = "") {
      let rejected = false;
      let caught = null;
      try {
        await promise;
      } catch (err) {
        rejected = true;
        caught = err;
      }
      if (!rejected) {
        fail(`${description ? `${description}: ` : ""}expected promise to reject with ${constructor?.name || "Error"}, but it resolved`);
      }
      if (!matchesErrorConstructor(caught, constructor)) {
        fail(
          `${description ? `${description}: ` : ""}expected rejection with ${constructor?.name || "Error"} but got ${caught?.name || typeof caught}: ${caught?.message || caught}`,
        );
      }
    },
    async assert_rejects_dom(type, promise, description = "") {
      let rejected = false;
      let caught = null;
      try {
        await promise;
      } catch (err) {
        rejected = true;
        caught = err;
      }
      if (!rejected) {
        fail(`${description ? `${description}: ` : ""}expected promise to reject with DOMException '${type}', but it resolved`);
      }
      const expectedName = String(type);
      if (!caught || typeof caught !== "object" || caught.name !== expectedName) {
        fail(
          `${description ? `${description}: ` : ""}expected DOMException '${expectedName}' but got ${caught?.name || typeof caught}: ${caught?.message || caught}`,
        );
      }
    },
    assert_unreached(description = "") {
      fail(`${description ? `${description}: ` : ""}reached unreachable code`);
    },
  };
}

function createWptSandbox() {
  const calls = [];
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  let activeSubs = 0;
  let totalSubsCreated = 0;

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

  class MockCustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }

  const wptAssertions = createWptAssertions();

  const sandbox = {
    navigator: {
      userActivation: { isActive: true, hasBeenActive: true },
    },
    EventTarget,
    Event,
    CustomEvent: MockCustomEvent,
    AbortController,
    AbortSignal,
    DataView,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    DOMException,
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    Math,
    Date,
    JSON,
    Promise,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    queueMicrotask,
    console,
    performance: { now: () => Date.now() },
    __specInstalledApis: Object.create(null),
    __specCapturedUserActivation: true,
    ...wptAssertions,
    __specRuntimeCall: async (transport, method, params = {}) => {
      calls.push({ kind: "call", transport, method, params });
      return mockRuntimeCall(transport, method, params);
    },
    __specRuntimeSubscribe: (transport, method, params, onEvent) => {
      calls.push({ kind: "subscribe", transport, method, params });
      const unsub = mockRuntimeSubscribe(transport, method, params, onEvent, {
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        onUnsubscribe: () => {
          activeSubs = Math.max(0, activeSubs - 1);
        },
      });
      activeSubs += 1;
      totalSubsCreated += 1;
      return unsub;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  return {
    ctx,
    sandbox,
    calls,
    stats: () => ({ activeSubs, totalSubsCreated }),
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    },
  };
}

function assertAllowedTransports(calls, allowedSet) {
  for (const c of calls) {
    if (!allowedSet.has(c.transport)) {
      throw new Error(
        `Security invariant violation: shim invoked transport '${c.transport}' outside allowed transports [${[...allowedSet].join(", ")}]`,
      );
    }
  }
}

async function runWithTimeout(fn, timeoutMs = CASE_TIMEOUT_MS) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`WPT case timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runWptSuiteAgainstShim(spec, shimCode, cases = [], { allowedTransports = [] } = {}) {
  const allowedSet = new Set(Array.isArray(allowedTransports) ? allowedTransports : []);
  const caseList = Array.isArray(cases) ? cases : [];
  const results = [];

  let compiledShim = null;
  let compileError = null;
  try {
    compiledShim = new vm.Script(String(shimCode || ""), {
      filename: `interop-shim-${spec?.slug || "spec"}.js`,
    });
  } catch (err) {
    compileError = `Shim syntax error: ${err?.message || err}`;
  }

  for (const testCase of caseList) {
    const start = Date.now();
    const id = String(testCase?.id || "unnamed-case");
    const name = String(testCase?.name || id);
    const category = String(testCase?.category || "method");

    if (compileError) {
      results.push({
        id,
        name,
        category,
        ok: false,
        error: compileError,
        durationMs: Date.now() - start,
      });
      continue;
    }

    const env = createWptSandbox();
    try {
      compiledShim.runInContext(env.ctx, { timeout: CASE_TIMEOUT_MS });
      assertAllowedTransports(env.calls, allowedSet);

      const wrappedCase = new vm.Script(`(async () => {\n${String(testCase?.fnBody || "")}\n})()`, {
        filename: `wpt-${id}.js`,
      });

      await runWithTimeout(
        () => wrappedCase.runInContext(env.ctx, { timeout: CASE_TIMEOUT_MS }),
        CASE_TIMEOUT_MS,
      );

      // Flush one microtask turn so pending unsubscribe/abort callbacks settle
      await Promise.resolve();
      assertAllowedTransports(env.calls, allowedSet);

      if ((category === "idempotency" || category === "abort-signal") && env.stats().activeSubs > 0) {
        throw new Error(
          `Subscription leak: ${env.stats().activeSubs} active host subscription(s) remained open after cleanup`,
        );
      }

      results.push({
        id,
        name,
        category,
        ok: true,
        error: null,
        durationMs: Date.now() - start,
      });
    } catch (err) {
      let errorMsg = String(err?.message || err);
      try {
        assertAllowedTransports(env.calls, allowedSet);
      } catch (secErr) {
        errorMsg = String(secErr?.message || secErr);
      }
      results.push({
        id,
        name,
        category,
        ok: false,
        error: errorMsg.slice(0, 600),
        durationMs: Date.now() - start,
      });
    } finally {
      env.cleanup();
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  return {
    passed,
    failed,
    total: results.length,
    results,
  };
}

// ---------------------------------------------------------------------------
// Offline Mock Synthesis Profiles (mock-strict vs mock-permissive)
// ---------------------------------------------------------------------------

function defaultValueExprForType(typeStr, enumsByName) {
  const clean = String(typeStr || "").trim();
  if (clean.endsWith("?")) return "null";
  if (/^(?:sequence|FrozenArray)\s*</i.test(clean)) return "[]";
  if (/^boolean$/i.test(clean)) return "false";
  if (/^(?:double|unrestricted\s+double|float|unrestricted\s+float|long|unsigned\s+long|long\s+long|unsigned\s+long\s+long|short|unsigned\s+short|byte|octet|DOMHighResTimeStamp)$/i.test(clean)) {
    return "0";
  }
  if (enumsByName.has(clean)) {
    const vals = enumsByName.get(clean);
    return JSON.stringify(vals[0] ?? "");
  }
  if (/^(?:DOMString|USVString|ByteString)$/i.test(clean)) return '""';
  return "null";
}

function buildMountAssignmentLines(mountPath, valueExpr) {
  const parts = String(mountPath || "").split(".");
  const rootName = parts[0] === "window" ? "window" : "navigator";
  const segments = parts.slice(1);
  const lines = [];
  let parentVar = rootName;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const key = JSON.stringify(segments[i]);
    const nextVar = `__ns${i}`;
    lines.push(
      `  let ${nextVar} = ${parentVar}[${key}];`,
      `  if (!${nextVar} || typeof ${nextVar} !== "object") {`,
      `    ${nextVar} = {};`,
      `    Object.defineProperty(${parentVar}, ${key}, { value: ${nextVar}, configurable: true, enumerable: true, writable: true });`,
      `  }`,
    );
    parentVar = nextVar;
  }
  const leafKey = JSON.stringify(segments[segments.length - 1]);
  lines.push(
    `  Object.defineProperty(${parentVar}, ${leafKey}, { value: ${valueExpr}, configurable: true, enumerable: true, writable: true });`,
  );
  return lines;
}

function buildProfileInitialStateEntries(contract, resolvedTransports) {
  const enumsByName = new Map((contract.enums || []).map((e) => [e.name, e.values || []]));
  const hasThermal = resolvedTransports.includes("macos-thermal");
  const hasHaptics = resolvedTransports.includes("macos-haptics");
  const hasLight = resolvedTransports.includes("macos-ambient-light");
  const hasBle = resolvedTransports.includes("ble-gatt");
  const isPureJs = resolvedTransports.length === 0;

  const entries = new Map();
  if (hasThermal) {
    entries.set("state", '"nominal"');
    entries.set("thermalState", '"nominal"');
    entries.set("level", "0");
    entries.set("thermalLevel", "0");
    entries.set("lowPowerMode", "false");
    entries.set("powerSource", '"unknown"');
    entries.set("batteryPercent", "null");
    entries.set("charging", "false");
    entries.set("watching", "false");
    entries.set("active", "false");
    entries.set("recommendation", '"full-speed"');
  }
  if (hasHaptics) {
    entries.set("supportedPatterns", '["generic", "alignment", "levelChange"]');
    entries.set("patterns", '["generic", "alignment", "levelChange"]');
    entries.set("lastTriggerAt", "null");
  }
  if (hasLight) {
    entries.set("illuminance", "180");
    entries.set("level", '"indoor"');
    entries.set("brightnessStep", "0.6");
    entries.set("quantized", "true");
    entries.set("recommendedTheme", '"light-standard"');
    entries.set("active", "false");
  }
  if (hasBle) {
    entries.set("bpm", "null");
    entries.set("sensorContact", "null");
    entries.set("rrIntervals", "[]");
    entries.set("deviceName", "null");
    entries.set("active", "false");
  }
  if (isPureJs) {
    entries.set("status", '"idle"');
    entries.set("durationMs", "1500000");
    entries.set("elapsedMs", "0");
    entries.set("remainingMs", "1500000");
    entries.set("label", '"focus"');
    entries.set("__accumulatedMs", "0");
    entries.set("__startedAt", "null");
  }

  for (const attr of contract.attributes || []) {
    if (!entries.has(attr.name)) {
      entries.set(attr.name, defaultValueExprForType(attr.type, enumsByName));
    }
  }
  return entries;
}

function buildStrictEnumGuardLines(method, enumsByName, dictsByName, dictParents) {
  const lines = [];
  const targets = findEnumParamTargets(method, enumsByName, dictsByName, dictParents);
  for (const t of targets) {
    const param = method.params[t.index];
    if (t.kind === "direct") {
      const checkCond = param?.optional
        ? `args.length > ${t.index} && args[${t.index}] !== undefined`
        : `true`;
      lines.push(
        `      if (${checkCond}) {`,
        `        const __ev = String(args[${t.index}]);`,
        `        if (!__ENUMS[${JSON.stringify(t.enumName)}].has(__ev)) {`,
        `          throw new TypeError(${JSON.stringify(`Invalid ${t.enumName} enum value: `)} + __ev);`,
        `        }`,
        `      }`,
      );
    } else if (t.kind === "sequence") {
      lines.push(
        `      if (!Array.isArray(args[${t.index}])) {`,
        `        throw new TypeError(${JSON.stringify(`${t.paramName} must be an array of ${t.enumName}`)});`,
        `      }`,
        `      for (const __item of args[${t.index}]) {`,
        `        const __ev = String(__item);`,
        `        if (!__ENUMS[${JSON.stringify(t.enumName)}].has(__ev)) {`,
        `          throw new TypeError(${JSON.stringify(`Invalid ${t.enumName} enum value: `)} + __ev);`,
        `        }`,
        `      }`,
      );
    } else if (t.kind === "dict-field") {
      lines.push(
        `      if (args[${t.index}] && typeof args[${t.index}] === "object" && args[${t.index}][${JSON.stringify(t.fieldName)}] !== undefined) {`,
        `        const __ev = String(args[${t.index}][${JSON.stringify(t.fieldName)}]);`,
        `        if (!__ENUMS[${JSON.stringify(t.enumName)}].has(__ev)) {`,
        `          throw new TypeError(${JSON.stringify(`Invalid ${t.enumName} enum value: `)} + __ev);`,
        `        }`,
        `      }`,
      );
    }
  }
  return lines;
}

function buildAbortGuardLines(method, strict, dictsByName, dictParents) {
  const sigInfo = findSignalParamInfo(method, dictsByName, dictParents);
  if (!sigInfo) return [];
  const sigExpr =
    sigInfo.kind === "direct"
      ? `args[${sigInfo.index}]`
      : `args[${sigInfo.index}] && typeof args[${sigInfo.index}] === "object" ? args[${sigInfo.index}][${JSON.stringify(sigInfo.fieldName || "signal")}] : null`;

  if (strict) {
    return [
      `      const __sig = ${sigExpr};`,
      `      if (__sig && __sig.aborted) throw new DOMException("Aborted", "AbortError");`,
    ];
  }
  // Permissive profile silently returns without rejecting on pre-aborted AbortSignal
  return [
    `      const __sig = ${sigExpr};`,
    `      if (__sig && __sig.aborted) return ${isSequenceReturnType(method.returnType) ? "[]" : "undefined"};`,
  ];
}

function synthesizeMockProfile(spec, { profile = "mock-strict", idlContract, resolvedTransports }) {
  const strict = profile !== "mock-permissive";
  const contract = idlContract || parseWebIdlContract(spec.idl, spec.mount);
  const signatures = parseDetailedIdlSignatures(spec.idl, spec.mount);
  const transports = Array.isArray(resolvedTransports) ? resolvedTransports : [];
  const enumsByName = new Map((contract.enums || []).map((e) => [e.name, e.values || []]));
  const dictsByName = new Map((contract.dictionaries || []).map((d) => [d.name, d]));

  const hasThermal = transports.includes("macos-thermal");
  const hasHaptics = transports.includes("macos-haptics");
  const hasLight = transports.includes("macos-ambient-light");
  const hasBle = transports.includes("ble-gatt");
  const isPureJs = transports.length === 0;
  const hasEventTarget = Boolean(contract.inheritsEventTarget);

  const stateEntries = buildProfileInitialStateEntries(contract, transports);
  const stateLiteral = `{ ${[...stateEntries.entries()].map(([k, v]) => `${JSON.stringify(k)}: ${v}`).join(", ")} }`;

  const enumMapEntries = (contract.enums || []).map(
    (e) => `${JSON.stringify(e.name)}: new Set(${JSON.stringify(e.values || [])})`,
  );

  const helperLines = [`  const __ENUMS = { ${enumMapEntries.join(", ")} };`];

  if (hasThermal) {
    helperLines.push(
      `  function __applyThermal(state, snap, dispatch) {`,
      `    if (!snap || typeof snap !== "object") return snap;`,
      `    const thermalState = String(snap.thermalState || "nominal");`,
      `    const thermalLevel = Number(snap.thermalLevel || 0);`,
      `    const lowPowerMode = Boolean(snap.lowPowerMode);`,
      `    const powerSource = String(snap.powerSource || "unknown");`,
      `    const batteryPercent = snap.batteryPercent ?? null;`,
      `    const charging = Boolean(snap.charging);`,
      `    const remaining = snap.remaining ?? null;`,
      `    const measuredAt = Number(snap.measuredAt || Date.now());`,
      `    const recommendation = thermalLevel === 0 ? "full-speed" : thermalLevel === 1 ? "reduce-effects" : thermalLevel === 2 ? "throttle-heavy" : "pause-background";`,
      `    Object.assign(state, { state: thermalState, thermalState, level: thermalLevel, thermalLevel, lowPowerMode, powerSource, batteryPercent, charging, remaining, recommendation, measuredAt });`,
      `    const out = { thermalState, thermalLevel, lowPowerMode, powerSource, batteryPercent, charging, remaining, recommendation, measuredAt };`,
      hasEventTarget ? `    dispatch("change", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasLight) {
    helperLines.push(
      `  function __applyLight(state, r, dispatch) {`,
      `    if (!r || typeof r !== "object") return r;`,
      `    const illuminance = Number(r.luxBucket ?? r.illuminance ?? 180);`,
      `    const level = String(r.level || "indoor");`,
      `    const brightnessStep = Number(r.brightnessStep ?? 0.6);`,
      `    const recommendedTheme = level === "dark" || level === "dim" ? "dark-high-contrast" : level === "bright" || level === "sunlight" ? "light-sunlight" : "light-standard";`,
      `    const measuredAt = Number(r.measuredAt || Date.now());`,
      `    const source = String(r.source || "host");`,
      `    Object.assign(state, { illuminance, level, brightnessStep, quantized: true, recommendedTheme, source, measuredAt });`,
      `    const out = { illuminance, level, brightnessStep, quantized: true, recommendedTheme, source, measuredAt };`,
      hasEventTarget ? `    dispatch("reading", out);` : ``,
      `    return out;`,
      `  }`,
    );
  }

  if (hasHaptics) {
    helperLines.push(
      `  const __VALID_HAPTICS = new Set(["generic", "alignment", "levelChange"]);`,
      `  async function __performHaptic(state, pattern = "alignment") {`,
      `    const raw = String(pattern || "alignment");`,
      strict
        ? `    if (!__VALID_HAPTICS.has(raw)) throw new TypeError("Unsupported haptic pattern: " + raw);`
        : `    const clean = __VALID_HAPTICS.has(raw) ? raw : "generic";`,
      strict ? `    const clean = raw;` : ``,
      `    const userActivation = Boolean(window.__specCapturedUserActivation || navigator.userActivation?.isActive);`,
      `    const res = await window.__specRuntimeCall("macos-haptics", "perform", { pattern: clean, userActivation });`,
      `    const ts = Number(res?.ts || Date.now());`,
      `    state.lastTriggerAt = ts;`,
      `    return { ok: Boolean(res?.ok ?? true), pattern: clean, simulated: Boolean(res?.simulated), ts };`,
      `  }`,
    );
  }

  if (hasBle) {
    helperLines.push(
      `  function __parseHrMeasurement(input) {`,
      `    const u8 = input instanceof Uint8Array`,
      `      ? input`,
      `      : ArrayBuffer.isView(input)`,
      `        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)`,
      `        : input instanceof ArrayBuffer`,
      `          ? new Uint8Array(input)`,
      `          : new Uint8Array(input || []);`,
      `    if (u8.byteLength < 2) throw new TypeError("Heart Rate Measurement payload too short");`,
      `    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);`,
      `    const flags = view.getUint8(0);`,
      `    const isUint16 = (flags & 0x01) !== 0;`,
      `    const contactSupported = (flags & 0x04) !== 0;`,
      `    const contactDetected = (flags & 0x02) !== 0;`,
      `    const hasEnergy = (flags & 0x08) !== 0;`,
      `    const hasRr = (flags & 0x10) !== 0;`,
      `    let offset = 1;`,
      `    const bpm = isUint16 ? view.getUint16(offset, true) : view.getUint8(offset);`,
      `    offset += isUint16 ? 2 : 1;`,
      `    if (hasEnergy && offset + 2 <= view.byteLength) offset += 2;`,
      `    const rrIntervals = [];`,
      `    if (hasRr) {`,
      `      while (offset + 2 <= view.byteLength) {`,
      `        rrIntervals.push(Math.round((view.getUint16(offset, true) / 1024) * 10000) / 10);`,
      `        offset += 2;`,
      `      }`,
      `    }`,
      `    return { bpm, sensorContact: contactSupported ? contactDetected : null, rrIntervals, rawBytes: Array.from(u8), ts: Date.now() };`,
      `  }`,
    );
  }

  if (isPureJs) {
    helperLines.push(
      `  function __snapshotPureState(st) {`,
      `    const liveDelta = st.status === "running" && st.__startedAt !== null ? Math.max(0, Date.now() - st.__startedAt) : 0;`,
      `    const duration = Number(st.durationMs || 0);`,
      `    const elapsed = Math.min(duration || Infinity, Number(st.__accumulatedMs || 0) + liveDelta);`,
      `    const remaining = Math.max(0, duration - elapsed);`,
      `    st.elapsedMs = elapsed;`,
      `    st.remainingMs = remaining;`,
      `    const out = {};`,
      `    for (const k of Object.keys(st)) {`,
      `      if (!k.startsWith("__")) out[k] = st[k];`,
      `    }`,
      `    return out;`,
      `  }`,
    );
  }

  function buildBody(method, { stateRef, unsubRef, cancelRef, dispatchExpr }) {
    const key = `${method.isStatic ? "static:" : ""}${method.name}`;
    const detailed = signatures.methodsByKey.get(key) || { ...method, returnType: method.returnsPromise ? "Promise<any>" : "any", params: [] };
    const name = method.name;
    const prefixGuards = [
      ...(strict ? buildStrictEnumGuardLines(detailed, enumsByName, dictsByName, signatures.dictParents) : []),
      ...buildAbortGuardLines(detailed, strict, dictsByName, signatures.dictParents),
    ];

    // Cleanup / stop / disconnect / cancel / close
    if (/^(?:stop|disconnect|unobserve|cancel|close)$/i.test(name)) {
      return [
        ...prefixGuards,
        `      ${cancelRef} = true;`,
        `      if (${unsubRef}) {`,
        `        try { ${unsubRef}(); } catch {}`,
        `        ${unsubRef} = null;`,
        `      }`,
        `      if ("watching" in ${stateRef}) ${stateRef}.watching = false;`,
        `      if ("active" in ${stateRef}) ${stateRef}.active = false;`,
      ];
    }

    const dedupeLine = strict
      ? `      if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`
      : `      /* mock-permissive: skips deduplicating existing active watcher */`;

    // BLE methods
    if (hasBle) {
      if (/^(?:parse|decode)/i.test(name)) {
        return [...prefixGuards, `      return __parseHrMeasurement(args[0]);`];
      }
      if (/^(?:list|scan)/i.test(name)) {
        return [
          ...prefixGuards,
          `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
          `      const mode = opts.mode === "native" ? "native" : "simulator";`,
          `      const res = await window.__specRuntimeCall("ble-gatt", "listDevices", { mode });`,
          `      return Array.isArray(res?.devices) ? res.devices : [];`,
        ];
      }
      if (STREAM_METHOD_RE.test(name)) {
        return [
          ...prefixGuards,
          `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
          dedupeLine,
          `      const mode = opts.mode === "native" ? "native" : "simulator";`,
          `      ${stateRef}.active = true;`,
          `      ${unsubRef} = window.__specRuntimeSubscribe("ble-gatt", "subscribeCharacteristic", { serviceUuid: "180D", charUuid: "2A37", mode }, (pkt) => {`,
          `        if (!pkt || typeof pkt !== "object") return;`,
          `        if (pkt.event === "reading" && Array.isArray(pkt.bytes)) {`,
          `          const parsed = __parseHrMeasurement(new Uint8Array(pkt.bytes));`,
          `          ${stateRef}.bpm = parsed.bpm;`,
          `          ${stateRef}.sensorContact = parsed.sensorContact;`,
          `          ${stateRef}.rrIntervals = parsed.rrIntervals;`,
          `          ${stateRef}.deviceName = pkt.deviceName || mode;`,
          hasEventTarget
            ? `          ${dispatchExpr}("reading", { ...parsed, deviceName: ${stateRef}.deviceName, ts: pkt.ts || Date.now() });`
            : ``,
          `        }`,
          `      });`,
          `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
          `        opts.signal.addEventListener("abort", () => {`,
          `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
          `          ${stateRef}.active = false;`,
          `        }, { once: true });`,
          `      }`,
        ].filter(Boolean);
      }
    }

    // Haptics methods
    if (hasHaptics) {
      if (/^(?:play|sequence|pattern)/i.test(name)) {
        return [
          ...prefixGuards,
          `      const patterns = Array.isArray(args[0]) ? args[0] : [];`,
          `      const opts = typeof args[1] === "number" ? (args[2] && typeof args[2] === "object" ? { ...args[2], intervalMs: args[1] } : { intervalMs: args[1] }) : (args[1] && typeof args[1] === "object" ? args[1] : {});`,
          `      ${cancelRef} = false;`,
          `      const onAbort = () => { ${cancelRef} = true; };`,
          `      opts.signal?.addEventListener("abort", onAbort, { once: true });`,
          `      const waitMs = Math.max(55, Number(opts.intervalMs) || 80);`,
          `      const results = [];`,
          `      try {`,
          `        for (let i = 0; i < patterns.length; i += 1) {`,
          `          if (${cancelRef} || opts.signal?.aborted) break;`,
          `          results.push(await __performHaptic(${stateRef}, patterns[i]));`,
          `          if (i + 1 < patterns.length && !${cancelRef} && !opts.signal?.aborted) {`,
          `            await new Promise((r) => setTimeout(r, waitMs));`,
          `          }`,
          `        }`,
          `        return results;`,
          `      } finally {`,
          `        opts.signal?.removeEventListener("abort", onAbort);`,
          `      }`,
        ];
      }
      if (HAPTIC_TRIGGER_RE.test(name)) {
        return [...prefixGuards, `      return __performHaptic(${stateRef}, args[0] ?? "alignment");`];
      }
    }

    // Multi-transport thermal + light read
    if (hasThermal && hasLight && SAFE_SMOKE_METHOD_RE.test(name)) {
      return [
        ...prefixGuards,
        `      const [tSnap, lSnap] = await Promise.all([`,
        `        window.__specRuntimeCall("macos-thermal", "readSnapshot", {}),`,
        `        window.__specRuntimeCall("macos-ambient-light", "readQuantized", {}),`,
        `      ]);`,
        `      const thermal = __applyThermal(${stateRef}, tSnap, ${dispatchExpr});`,
        `      const ambientLight = __applyLight(${stateRef}, lSnap, ${dispatchExpr});`,
        `      return { ...thermal, ...ambientLight, thermal, ambientLight, measuredAt: Date.now() };`,
      ];
    }

    // Thermal methods
    if (hasThermal) {
      if (STREAM_METHOD_RE.test(name)) {
        return [
          ...prefixGuards,
          `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
          dedupeLine,
          `      const intervalMs = Math.max(1000, Number(opts.intervalMs ?? opts.sampleInterval) || 2000);`,
          `      ${stateRef}.watching = true;`,
          `      ${stateRef}.active = true;`,
          `      ${unsubRef} = window.__specRuntimeSubscribe("macos-thermal", "watch", { intervalMs }, (snap) => {`,
          `        __applyThermal(${stateRef}, snap, ${dispatchExpr});`,
          `      });`,
          `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
          `        opts.signal.addEventListener("abort", () => {`,
          `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
          `          ${stateRef}.watching = false;`,
          `          ${stateRef}.active = false;`,
          `        }, { once: true });`,
          `      }`,
        ];
      }
      if (SAFE_SMOKE_METHOD_RE.test(name)) {
        return [
          ...prefixGuards,
          `      const snap = await window.__specRuntimeCall("macos-thermal", "readSnapshot", {});`,
          `      return __applyThermal(${stateRef}, snap, ${dispatchExpr});`,
        ];
      }
    }

    // Ambient light methods
    if (hasLight) {
      if (STREAM_METHOD_RE.test(name)) {
        return [
          ...prefixGuards,
          `      const opts = args.find((a) => a && typeof a === "object" && !Array.isArray(a)) || {};`,
          dedupeLine,
          `      const intervalMs = Math.max(1000, Number(opts.intervalMs) || 2000);`,
          `      ${stateRef}.active = true;`,
          `      ${stateRef}.watching = true;`,
          `      ${unsubRef} = window.__specRuntimeSubscribe("macos-ambient-light", "watch", { intervalMs }, (r) => {`,
          `        __applyLight(${stateRef}, r, ${dispatchExpr});`,
          `      });`,
          `      if (opts.signal && typeof opts.signal.addEventListener === "function") {`,
          `        opts.signal.addEventListener("abort", () => {`,
          `          if (${unsubRef}) { try { ${unsubRef}(); } catch {} ${unsubRef} = null; }`,
          `          ${stateRef}.active = false;`,
          `          ${stateRef}.watching = false;`,
          `        }, { once: true });`,
          `      }`,
        ];
      }
      if (SAFE_SMOKE_METHOD_RE.test(name)) {
        return [
          ...prefixGuards,
          `      const snap = await window.__specRuntimeCall("macos-ambient-light", "readQuantized", {});`,
          `      return __applyLight(${stateRef}, snap, ${dispatchExpr});`,
        ];
      }
    }

    // Pure-JS methods
    if (isPureJs) {
      if (/^(?:start|begin|run)$/i.test(name)) {
        return [
          ...prefixGuards,
          `      const opts = args[0] && typeof args[0] === "object" ? args[0] : {};`,
          `      if (typeof opts.durationMs === "number" && Number.isFinite(opts.durationMs) && opts.durationMs > 0) ${stateRef}.durationMs = Math.floor(opts.durationMs);`,
          `      if (typeof opts.label === "string" && opts.label.trim()) ${stateRef}.label = opts.label.trim();`,
          `      if (${stateRef}.status !== "paused") ${stateRef}.__accumulatedMs = 0;`,
          `      ${stateRef}.status = "running";`,
          `      ${stateRef}.__startedAt = Date.now();`,
          `      const snap = __snapshotPureState(${stateRef});`,
          hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
          `      return snap;`,
        ].filter(Boolean);
      }
      if (/^(?:pause|suspend)$/i.test(name)) {
        return [
          ...prefixGuards,
          `      if (${stateRef}.status === "running" && ${stateRef}.__startedAt !== null) {`,
          `        ${stateRef}.__accumulatedMs += Math.max(0, Date.now() - ${stateRef}.__startedAt);`,
          `        ${stateRef}.__startedAt = null;`,
          `        ${stateRef}.status = "paused";`,
          `      }`,
          `      const snap = __snapshotPureState(${stateRef});`,
          hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
          `      return snap;`,
        ].filter(Boolean);
      }
      if (/^(?:reset|clear)$/i.test(name)) {
        return [
          ...prefixGuards,
          `      ${stateRef}.__accumulatedMs = 0;`,
          `      ${stateRef}.__startedAt = null;`,
          `      ${stateRef}.status = "idle";`,
          `      const snap = __snapshotPureState(${stateRef});`,
          hasEventTarget ? `      ${dispatchExpr}("statechange", snap);` : ``,
          `      return snap;`,
        ].filter(Boolean);
      }
      if (/^(?:getState|getStatus|status|read|snapshot|check|inspect)$/i.test(name)) {
        return [...prefixGuards, `      return __snapshotPureState(${stateRef});`];
      }
    }

    // Generic fallback
    return [
      ...prefixGuards,
      `      const out = {};`,
      `      for (const k of Object.keys(${stateRef})) {`,
      `        if (!k.startsWith("__")) out[k] = ${stateRef}[k];`,
      `      }`,
      `      return { ok: true, method: ${JSON.stringify(name)}, ...out };`,
    ];
  }

  if (contract.isConstructor) {
    const className =
      String(spec.mount || "CustomInterface")
        .split(".")
        .pop()
        .replace(/[^A-Za-z0-9_$]/g, "") || "CustomInterface";
    const lines = ["(() => {", ...helperLines];
    lines.push(
      `  class ${className}${hasEventTarget ? " extends EventTarget" : ""} {`,
      `    #state = ${stateLiteral};`,
      `    #unsub = null;`,
      `    #cancelled = false;`,
      `    constructor() {`,
      hasEventTarget ? `      super();` : ``,
      `    }`,
      `    #dispatch(type, detail) {`,
      hasEventTarget
        ? `      this.dispatchEvent(new CustomEvent(type, { detail }));`
        : `      void type; void detail;`,
      `    }`,
    );

    const seenProps = new Set(["constructor"]);
    for (const attr of contract.attributes || []) {
      const key = `${attr.isStatic ? "static:" : ""}${attr.name}`;
      if (seenProps.has(key)) continue;
      seenProps.add(key);
      if (attr.isStatic) {
        lines.push(`    static get ${attr.name}() { return ${stateEntries.get(attr.name) ?? "null"}; }`);
      } else {
        lines.push(
          `    get ${attr.name}() { const v = this.#state[${JSON.stringify(attr.name)}]; return Array.isArray(v) ? v.slice() : v; }`,
        );
        if (!attr.readonly) {
          lines.push(`    set ${attr.name}(val) { this.#state[${JSON.stringify(attr.name)}] = val; }`);
        }
      }
    }

    for (const method of contract.methods || []) {
      const key = `${method.isStatic ? "static:" : ""}${method.name}`;
      if (seenProps.has(key)) continue;
      seenProps.add(key);
      const asyncPrefix = method.returnsPromise ? "async " : "";
      if (method.isStatic) {
        lines.push(
          `    static ${asyncPrefix}${method.name}(...args) {`,
          `      return { ok: true, method: ${JSON.stringify(method.name)}, args };`,
          `    }`,
        );
      } else {
        const bodyLines = buildBody(method, {
          stateRef: "this.#state",
          unsubRef: "this.#unsub",
          cancelRef: "this.#cancelled",
          dispatchExpr: "this.#dispatch.bind(this)",
        });
        lines.push(`    ${asyncPrefix}${method.name}(...args) {`, ...bodyLines, `    }`);
      }
    }

    lines.push("  }");
    lines.push(...buildMountAssignmentLines(spec.mount, className));
    lines.push("})();");
    return lines.filter((l) => l !== "").join("\n");
  }

  // Singleton mount
  const lines = [
    "(() => {",
    ...helperLines,
    hasEventTarget ? "  const __target = new EventTarget();" : "",
    hasEventTarget
      ? "  const __dispatch = (type, detail) => { __target.dispatchEvent(new CustomEvent(type, { detail })); };"
      : "  const __dispatch = () => {};",
    `  const __state = ${stateLiteral};`,
    "  let __unsub = null;",
    "  let __cancelled = false;",
    "  const __api = {};",
  ];

  const definedProps = new Set();
  for (const attr of contract.attributes || []) {
    if (definedProps.has(attr.name)) continue;
    definedProps.add(attr.name);
    const reader =
      isPureJs && (attr.name === "elapsedMs" || attr.name === "remainingMs" || attr.name === "status")
        ? `return __snapshotPureState(__state)[${JSON.stringify(attr.name)}];`
        : `const v = __state[${JSON.stringify(attr.name)}]; return Array.isArray(v) ? v.slice() : v;`;
    if (attr.readonly) {
      lines.push(
        `  Object.defineProperty(__api, ${JSON.stringify(attr.name)}, { enumerable: true, configurable: true, get() { ${reader} } });`,
      );
    } else {
      lines.push(
        `  Object.defineProperty(__api, ${JSON.stringify(attr.name)}, { enumerable: true, configurable: true, get() { ${reader} }, set(val) { __state[${JSON.stringify(attr.name)}] = val; } });`,
      );
    }
  }

  for (const method of contract.methods || []) {
    if (definedProps.has(method.name)) continue;
    definedProps.add(method.name);
    const asyncPrefix = method.returnsPromise ? "async " : "";
    const bodyLines = buildBody(method, {
      stateRef: "__state",
      unsubRef: "__unsub",
      cancelRef: "__cancelled",
      dispatchExpr: "__dispatch",
    });
    lines.push(`  __api[${JSON.stringify(method.name)}] = ${asyncPrefix}function(...args) {`, ...bodyLines, `  };`);
  }

  if (hasEventTarget) {
    lines.push(
      `  __api.addEventListener = __target.addEventListener.bind(__target);`,
      `  __api.removeEventListener = __target.removeEventListener.bind(__target);`,
      `  __api.dispatchEvent = __target.dispatchEvent.bind(__target);`,
    );
  }

  lines.push(...buildMountAssignmentLines(spec.mount, "__api"));
  lines.push("})();");
  return lines.filter((l) => l !== "").join("\n");
}

// ---------------------------------------------------------------------------
// Differential Interop Engine
// ---------------------------------------------------------------------------

function normalizeModelOption(input) {
  if (!input) return {};
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return {};
    if (trimmed.toLowerCase() === "mock" || trimmed === "deterministic-mock-v1") {
      return { mock: true, provider: "mock", model: "deterministic-mock-v1" };
    }
    if (
      trimmed.includes("/") &&
      !trimmed.startsWith("openai/") &&
      !trimmed.startsWith("meta-llama/") &&
      !trimmed.startsWith("qwen/")
    ) {
      const [provider, ...rest] = trimmed.split("/");
      return { provider, model: rest.join("/") };
    }
    return { model: trimmed };
  }
  if (typeof input === "object") {
    return { ...input };
  }
  return {};
}

function diagnoseDivergence(testCase, resA, resB, spec) {
  const mount = spec.mount;
  const failingError = !resA.ok ? resA.error : resB.error;

  switch (testCase.category) {
    case "enum-validation":
      return {
        likelySpecGap: `WebIDL specification for ${mount} does not explicitly state whether out-of-range enum strings must reject with TypeError before invoking host transports or fall back to a default value (${failingError || "validation mismatch"}).`,
        suggestedSpecClarification: `Add an explicit normative algorithm step for ${mount}: validate every enum parameter against its declared WebIDL enum set and immediately throw/reject with TypeError on invalid values before performing any side effects.`,
      };
    case "abort-signal":
      return {
        likelySpecGap: `Specification for ${mount} leaves pre-aborted AbortSignal semantics ambiguous (immediate DOMException('AbortError') rejection vs silent no-op resolution).`,
        suggestedSpecClarification: `Specify in the method algorithm for ${mount}: 'If options.signal is present and options.signal.aborted is true, return a promise rejected with a DOMException named AbortError; otherwise attach an abort listener that stops active host subscriptions immediately.'`,
      };
    case "idempotency":
      return {
        likelySpecGap: `Specification for ${mount} does not define repeated start/watch behavior while an active subscription already exists, allowing duplicate host subscriptions to leak across stop()/disconnect() calls.`,
        suggestedSpecClarification: `Define explicit re-entrancy rules for ${mount}: state whether calling start()/watch() while active must unsubscribe the prior watcher before creating a new one (or reject with InvalidStateError), and confirm repeated stop()/disconnect() calls are no-ops.`,
      };
    case "events":
      return {
        likelySpecGap: `EventTarget inheritance or listener registration/removal semantics differ between implementations of ${mount}.`,
        suggestedSpecClarification: `Declare ': EventTarget' explicitly on the WebIDL interface for ${mount} and define the exact CustomEvent names, detail dictionary fields, and listener removal behavior.`,
      };
    case "surface":
      return {
        likelySpecGap: `Interface exposure shape (constructor vs singleton mount, prototype placement, or declared attribute/method names) is underspecified for ${mount}.`,
        suggestedSpecClarification: `Clarify [Exposed=Window], constructor vs Navigator attribute mounting, and exact attribute/method declarations in the WebIDL block for ${mount}.`,
      };
    default:
      return {
        likelySpecGap: `Observable runtime behavior for '${testCase.name}' diverged between engines (${failingError || "assertion mismatch"}).`,
        suggestedSpecClarification: `Tighten the normative algorithm steps, return dictionary shape, and error conditions in the WebIDL notes for ${mount} so independent implementations converge on one observable outcome.`,
      };
  }
}

async function synthesizeEngineShim(
  spec,
  {
    llmOptions,
    providerInfo,
    mockProfile,
    idlContract,
    resolvedTransports,
    router,
    env,
    useCache,
    cacheDir,
    activityBus,
  },
) {
  if (providerInfo.provider === "mock") {
    const code = synthesizeMockProfile(spec, {
      profile: mockProfile,
      idlContract,
      resolvedTransports,
    });
    return {
      provider: providerInfo.provider,
      model: providerInfo.model,
      profile: mockProfile,
      code,
    };
  }

  // Strip slug so differential synthesis never mutates saved-idl files on disk
  const adHocSpec = {
    mount: spec.mount,
    idl: spec.idl,
    notes: spec.notes || "",
    transport: resolvedTransports.length ? resolvedTransports.join(",") : "pure-js",
  };
  const synthesized = await synthesizeCustomIdl(adHocSpec, {
    router,
    llmOptions,
    env,
    useCache: Boolean(useCache),
    cacheDir: cacheDir || DEFAULT_ARTIFACTS_DIR,
    activityBus,
  });
  return {
    provider: synthesized.provenance?.provider || providerInfo.provider,
    model: synthesized.provenance?.model || providerInfo.model,
    profile: "live",
    code: synthesized.code,
  };
}

export async function runDifferentialInterop(
  spec,
  {
    modelA = null,
    modelB = null,
    wptModel = null,
    router = null,
    env = process.env,
    useCache = false,
    cacheDir = DEFAULT_ARTIFACTS_DIR,
    activityBus = null,
  } = {},
) {
  if (!spec || typeof spec !== "object" || typeof spec.idl !== "string" || !spec.idl.trim()) {
    throw new Error("runDifferentialInterop requires a spec object with a non-empty WebIDL string");
  }
  if (typeof spec.mount !== "string" || !spec.mount.trim()) {
    throw new Error("runDifferentialInterop requires a spec object with a non-empty mount");
  }

  const idlContract = parseWebIdlContract(spec.idl, spec.mount);
  const resolvedTransports = resolveSpecTransports(spec, router, null);
  const transportLabel = resolvedTransports.length ? resolvedTransports.join("+") : "pure-js";

  const llmOptsA = normalizeModelOption(modelA);
  const llmOptsB = normalizeModelOption(modelB);
  const wptLlmOpts = wptModel ? normalizeModelOption(wptModel) : { mock: true };

  const provA = resolveProvider(env, llmOptsA);
  const provB = resolveProvider(env, llmOptsB);
  const bothMock = provA.provider === "mock" && provB.provider === "mock";

  const job = activityBus?.createJob({
    kind: "interop-diff",
    mount: spec.mount,
    transport: transportLabel,
    format: "webidl",
    provider: bothMock ? "mock" : `${provA.provider}+${provB.provider}`,
    model: bothMock ? "mock-strict vs mock-permissive" : `${provA.model} vs ${provB.model}`,
    message: `Running differential interop test suite for ${spec.mount}`,
  });

  try {
    job?.stage("wpt-generate", `Generating implementation-blind WPT suite for ${spec.mount}`);
    const wptSuite = await generateWptSuite(spec, {
      router,
      llmOptions: wptLlmOpts,
      env,
      idlContract,
      resolvedTransports,
      activityBus,
    });

    const profileA = bothMock ? "mock-strict" : provA.provider === "mock" ? "mock-strict" : "live";
    const profileB = bothMock ? "mock-permissive" : provB.provider === "mock" ? "mock-permissive" : "live";

    job?.stage(
      "synthesize",
      `Synthesizing Engine A (${provA.provider}/${provA.model}:${profileA}) and Engine B (${provB.provider}/${provB.model}:${profileB})`,
    );

    const [engineA, engineB] = await Promise.all([
      synthesizeEngineShim(spec, {
        llmOptions: llmOptsA,
        providerInfo: provA,
        mockProfile: profileA,
        idlContract,
        resolvedTransports,
        router,
        env,
        useCache,
        cacheDir,
        activityBus,
      }),
      synthesizeEngineShim(spec, {
        llmOptions: llmOptsB,
        providerInfo: provB,
        mockProfile: profileB,
        idlContract,
        resolvedTransports,
        router,
        env,
        useCache,
        cacheDir,
        activityBus,
      }),
    ]);

    job?.stage("verify", `Executing ${wptSuite.cases.length} WPT case(s) against Engine A and Engine B`);
    const [reportA, reportB] = await Promise.all([
      runWptSuiteAgainstShim(spec, engineA.code, wptSuite.cases, { allowedTransports: resolvedTransports }),
      runWptSuiteAgainstShim(spec, engineB.code, wptSuite.cases, { allowedTransports: resolvedTransports }),
    ]);

    let bothPass = 0;
    let bothFail = 0;
    const divergences = [];

    for (let i = 0; i < wptSuite.cases.length; i += 1) {
      const testCase = wptSuite.cases[i];
      const resA = reportA.results[i] || { ok: false, error: "Missing Engine A result" };
      const resB = reportB.results[i] || { ok: false, error: "Missing Engine B result" };

      if (resA.ok && resB.ok) {
        bothPass += 1;
      } else if (!resA.ok && !resB.ok) {
        bothFail += 1;
      } else {
        const diag = diagnoseDivergence(testCase, resA, resB, spec);
        divergences.push({
          testId: testCase.id,
          testName: testCase.name,
          category: testCase.category,
          engineA: { ok: resA.ok, error: resA.error },
          engineB: { ok: resB.ok, error: resB.error },
          likelySpecGap: diag.likelySpecGap,
          suggestedSpecClarification: diag.suggestedSpecClarification,
        });
      }
    }

    const summary = {
      totalTests: wptSuite.cases.length,
      bothPass,
      bothFail,
      divergences: divergences.length,
    };

    job?.complete({
      status: "complete",
      cached: false,
      message: `Differential interop complete: ${bothPass}/${summary.totalTests} agreed, ${divergences.length} divergence(s)`,
    });

    return {
      summary,
      divergences,
      engineA: {
        provider: engineA.provider,
        model: engineA.model,
        profile: engineA.profile,
        report: reportA,
        code: engineA.code,
      },
      engineB: {
        provider: engineB.provider,
        model: engineB.model,
        profile: engineB.profile,
        report: reportB,
        code: engineB.code,
      },
      wptJs: wptSuite.wptJs,
    };
  } catch (err) {
    job?.fail(err);
    throw err;
  }
}
