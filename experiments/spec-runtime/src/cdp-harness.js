import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as parse5 from "parse5";
import puppeteer from "puppeteer-core";
import { DEFAULT_ARTIFACTS_DIR } from "./cache.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  listEnabledSavedIdlInjections,
  listSavedIdlSpecs,
  saveIdlSpec,
  synthesizeCustomIdl,
  validateIdlSpecInput,
} from "./idl-studio.js";
import { discoverAndMaterializeApi, materializeLazySpec, processHtmlDocument } from "./pipeline.js";
import { buildWindowApiProxyScript } from "./proxy-shells.js";
import { injectSynthesizedShims } from "./spec-parser.js";
import { buildOriginTrialBundle, evaluateCustomResponseHeaders } from "./surface-synthesizer.js";

const DEFAULT_ALLOWED_SPEC_HOSTS = new Set([
  "w3c.github.io",
  "wicg.github.io",
  "whatwg.org",
  "tc39.es",
]);

export async function fetchSpecForCdp(specUrl, originOrOpts = {}, legacyAllowRemote = false) {
  const opts =
    typeof originOrOpts === "string"
      ? { workbenchOrigin: originOrOpts, allowRemoteSpecs: legacyAllowRemote }
      : originOrOpts || {};
  const {
    workbenchOrigin = "",
    pageOrigin = "",
    allowedOrigins = [],
    allowRemoteSpecs = false,
  } = opts;
  const parsed = new URL(specUrl);
  const allowSet = new Set(
    [workbenchOrigin, ...allowedOrigins]
      .filter(Boolean)
      .map((u) => {
        try {
          return new URL(u).origin;
        } catch {
          return u;
        }
      }),
  );
  const isSameAllowlistedPageOrigin = Boolean(
    pageOrigin && parsed.origin === pageOrigin && (allowSet.has(pageOrigin) || pageOrigin === workbenchOrigin),
  );
  const isAllowlistedOrigin = allowSet.has(parsed.origin) || isSameAllowlistedPageOrigin;
  if (!isAllowlistedOrigin) {
    if (parsed.protocol !== "https:") {
      throw new Error(`Blocked non-HTTPS remote spec URL: ${specUrl}`);
    }
    if (!allowRemoteSpecs && !DEFAULT_ALLOWED_SPEC_HOSTS.has(parsed.hostname)) {
      throw new Error(`Remote spec host '${parsed.hostname}' blocked (launch with --allow-remote-specs to enable)`);
    }
  }
  const r = await fetch(specUrl, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${specUrl}`);
  const text = await r.text();
  return text.slice(0, 256 * 1024);
}

function collectInjectedInlineScriptHashes(html) {
  if (!html || typeof html !== "string") return [];
  const doc = parse5.parse(html);
  const hashes = [];
  const seen = new Set();

  function walk(node) {
    if (!node) return;
    if (node.tagName === "script") {
      const attrs = node.attrs || [];
      const hasSrc = attrs.some((a) => a.name.toLowerCase() === "src");
      const isInjected = attrs.some((a) => a.name.toLowerCase().startsWith("data-spec-"));
      if (!hasSrc && isInjected) {
        const text = (node.childNodes || [])
          .filter((c) => c.nodeName === "#text")
          .map((c) => c.value || "")
          .join("");
        if (text.length > 0) {
          const token = `'sha256-${crypto.createHash("sha256").update(text, "utf8").digest("base64")}'`;
          if (!seen.has(token)) {
            seen.add(token);
            hashes.push(token);
          }
        }
      }
    }
    if (Array.isArray(node.childNodes)) {
      for (const child of node.childNodes) walk(child);
    }
  }

  walk(doc);
  return hashes;
}

function patchSingleCspPolicy(policyStr, scriptHashes) {
  const directives = policyStr
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean);
  if (!directives.length) return policyStr;

  const findIdx = (name) =>
    directives.findIndex((d) => {
      const first = d.split(/\s+/)[0]?.toLowerCase();
      return first === name;
    });

  const hasActiveUnsafeInline = (tokens) => {
    const lower = tokens.map((t) => t.toLowerCase());
    if (!lower.includes("'unsafe-inline'")) return false;
    const hasHashOrNonce = lower.some(
      (t) =>
        t === "'strict-dynamic'" ||
        t.startsWith("'nonce-") ||
        t.startsWith("'sha256-") ||
        t.startsWith("'sha384-") ||
        t.startsWith("'sha512-"),
    );
    return !hasHashOrNonce;
  };

  const scriptIdx = findIdx("script-src");
  const scriptElemIdx = findIdx("script-src-elem");
  const defaultIdx = findIdx("default-src");

  const appendHashesToTokens = (tokens) => {
    const cleaned = tokens.filter((t) => t.toLowerCase() !== "'none'");
    const existing = new Set(cleaned);
    for (const h of scriptHashes) {
      if (!existing.has(h)) cleaned.push(h);
    }
    return cleaned;
  };

  let changed = false;
  if (scriptIdx >= 0) {
    const parts = directives[scriptIdx].split(/\s+/).slice(1);
    if (!hasActiveUnsafeInline(parts)) {
      const next = appendHashesToTokens(parts);
      directives[scriptIdx] = `script-src ${next.join(" ")}`.trim();
      changed = true;
    }
  }
  if (scriptElemIdx >= 0) {
    const parts = directives[scriptElemIdx].split(/\s+/).slice(1);
    if (!hasActiveUnsafeInline(parts)) {
      const next = appendHashesToTokens(parts);
      directives[scriptElemIdx] = `script-src-elem ${next.join(" ")}`.trim();
      changed = true;
    }
  }
  if (scriptIdx < 0 && defaultIdx >= 0) {
    const defParts = directives[defaultIdx].split(/\s+/).slice(1);
    if (!hasActiveUnsafeInline(defParts)) {
      const inherited = appendHashesToTokens(defParts);
      directives.push(`script-src ${inherited.join(" ")}`.trim());
      changed = true;
    }
  }

  return changed ? directives.join("; ") : policyStr;
}

export function patchCspHeadersForInjectedScripts(responseHeaders = [], html = "") {
  if (!Array.isArray(responseHeaders) || !responseHeaders.length) return responseHeaders || [];
  const hashes = collectInjectedInlineScriptHashes(html);
  if (!hashes.length) return responseHeaders;

  return responseHeaders.map((h) => {
    if (!h || typeof h.name !== "string") return h;
    if (h.name.toLowerCase() !== "content-security-policy") return h;
    const rawVal = String(h.value || "");
    const nextPolicies = rawVal
      .split(",")
      .map((p) => patchSingleCspPolicy(p, hashes))
      .join(", ");
    return { ...h, value: nextPolicies };
  });
}

const STRIPPED_INTERCEPT_HEADERS = new Set([
  "content-length",
  "content-encoding",
  "transfer-encoding",
  "etag",
]);

export function sanitizeInterceptedResponseHeaders(responseHeaders = [], html = "") {
  return patchCspHeadersForInjectedScripts(responseHeaders, html).filter(
    (h) => h && typeof h.name === "string" && !STRIPPED_INTERCEPT_HEADERS.has(h.name.toLowerCase()),
  );
}

const CHROME_STANDARD_CANDIDATES = [
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

function parseChromeVersionTuple(dirName) {
  const m = String(dirName || "").match(/(\d+(?:\.\d+)+)/);
  if (!m) return [];
  return m[1].split(".").map((n) => Number(n));
}

function compareVersionTuplesDesc(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? -1;
    const bv = b[i] ?? -1;
    if (av !== bv) return bv - av;
  }
  return 0;
}

export function findChromeForTestingExecutable({
  cacheRoot = path.join(os.homedir(), ".cache", "puppeteer", "chrome"),
  env = process.env,
  applicationsPath = "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
} = {}) {
  if (env?.CHROME_FOR_TESTING_PATH && fs.existsSync(env.CHROME_FOR_TESTING_PATH)) {
    return env.CHROME_FOR_TESTING_PATH;
  }
  if (cacheRoot && fs.existsSync(cacheRoot)) {
    try {
      const entries = fs
        .readdirSync(cacheRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .sort((a, b) => compareVersionTuplesDesc(parseChromeVersionTuple(a.name), parseChromeVersionTuple(b.name)));
      for (const entry of entries) {
        const base = path.join(cacheRoot, entry.name);
        for (const candidate of [
          path.join(base, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          path.join(base, "chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          path.join(base, "chrome-linux64", "chrome"),
        ]) {
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    } catch {}
  }
  if (applicationsPath && fs.existsSync(applicationsPath)) {
    return applicationsPath;
  }
  return null;
}

export function findChromeExecutable({ preferChromeForTesting = false, cacheRoot, env = process.env } = {}) {
  if (env?.CHROME_PATH && fs.existsSync(env.CHROME_PATH)) {
    return env.CHROME_PATH;
  }
  if (preferChromeForTesting) {
    const cft = findChromeForTestingExecutable({ cacheRoot, env });
    if (cft) return cft;
  }
  for (const candidate of CHROME_STANDARD_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  if (!preferChromeForTesting) {
    const cft = findChromeForTestingExecutable({ cacheRoot, env });
    if (cft) return cft;
  }
  return null;
}

const CLIENT_RPC_SHIM = `(() => {
  if (window.__specRuntimeCall) return;

  try {
    if (
      typeof location === "object" &&
      location &&
      location.href === "about:srcdoc" &&
      window !== window.top &&
      window.parent &&
      typeof window.parent.__specRuntimeCall === "function"
    ) {
      for (const key of [
        "__specRuntimeCall",
        "__specRuntimeSubscribe",
        "__specRuntimeMaterialize",
        "__specRuntimeDiscoverApi",
        "__specRuntimeSynthesizeIdl",
        "__specMaterializedTargets",
      ]) {
        if (window.parent[key] !== undefined) {
          Object.defineProperty(window, key, {
            value: window.parent[key],
            configurable: true,
            writable: true,
          });
        }
      }
      return;
    }
  } catch {}

  let nextId = 1;
  const pending = new Map();
  const subs = new Map();

  if (!window.__specMaterializedTargets || typeof window.__specMaterializedTargets !== "object") {
    Object.defineProperty(window, "__specMaterializedTargets", {
      value: Object.create(null),
      configurable: true,
      writable: true,
    });
  }

  Object.defineProperty(window, "__specHostDeliver", {
    configurable: true,
    writable: true,
    value: (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.kind === "res") {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) {
          const e = msg.errorCode === "TypeError" ? new TypeError(msg.error) : new Error(msg.error);
          if (msg.errorCode) e.name = msg.errorCode;
          entry.reject(e);
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.kind === "event") {
        const cb = subs.get(msg.subId);
        if (cb) {
          try { cb(msg.payload); } catch {}
        }
      }
    },
  });

  Object.defineProperty(window, "__specRuntimeCall", {
    configurable: true,
    writable: true,
    value: (transport, method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        window.__specHostRpc(JSON.stringify({ kind: "call", id, transport, method, params }));
      }),
  });

  Object.defineProperty(window, "__specRuntimeSubscribe", {
    configurable: true,
    writable: true,
    value: (transport, method, params = {}, onEvent) => {
      const subId = "sub-" + nextId++;
      subs.set(subId, onEvent);
      window.__specHostRpc(JSON.stringify({ kind: "subscribe", subId, transport, method, params }));
      return () => {
        subs.delete(subId);
        window.__specHostRpc(JSON.stringify({ kind: "unsubscribe", subId }));
      };
    },
  });

  Object.defineProperty(window, "__specRuntimeMaterialize", {
    configurable: true,
    writable: true,
    value: (specMeta, trigger = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        window.__specHostRpc(JSON.stringify({ kind: "materialize-spec", id, specMeta, trigger }));
      }),
  });

  Object.defineProperty(window, "__specRuntimeDiscoverApi", {
    configurable: true,
    writable: true,
    value: (request) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        window.__specHostRpc(JSON.stringify({ kind: "discover-api", id, request }));
      }),
  });

  Object.defineProperty(window, "__specRuntimeSynthesizeIdl", {
    configurable: true,
    writable: true,
    value: (payload) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        window.__specHostRpc(JSON.stringify({ kind: "synthesize-idl", id, payload }));
      }),
  });
})();`;

const CLIENT_BOOTSTRAP_SCRIPT = `${CLIENT_RPC_SHIM}\n${buildWindowApiProxyScript()}`;

export async function launchSpecBrowser({
  origin,
  startUrl,
  secondaryUrls = [],
  preferChromeForTesting = false,
  router,
  llmOptions = {},
  useCache = true,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  savedIdlDir = DEFAULT_SAVED_IDL_DIR,
  autoGrantPermissions = false,
  getOriginTrialConfig = null,
  allowRemoteSpecs = false,
  getRuntimeConfig = null,
  activityBus = null,
  onProvenance,
  onLog = console.log,
} = {}) {
  const currentConfig = () => {
    if (typeof getRuntimeConfig !== "function") {
      return { llmOptions, useCache };
    }
    const cfg = getRuntimeConfig() || {};
    return {
      llmOptions: cfg.llmOptions || cfg,
      useCache: cfg.useCache ?? useCache,
    };
  };
  const currentOriginTrial = () => {
    if (typeof getOriginTrialConfig !== "function") return null;
    try {
      return getOriginTrialConfig() || null;
    } catch {
      return null;
    }
  };
  const executablePath = findChromeExecutable({ preferChromeForTesting });
  if (!executablePath) {
    throw new Error("Could not locate Chrome or Chromium executable. Set CHROME_PATH=/path/to/Chrome.");
  }
  onLog(`[spec-runtime] Launching browser: ${executablePath}`);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-runtime-chrome-"));
  const browser = await puppeteer.launch({
    executablePath,
    headless: false,
    pipe: true,
    userDataDir,
    defaultViewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });

  const grantOriginBrowserPermissions = async (targetOrigin) => {
    if (!targetOrigin) return;
    try {
      const ctx = browser.defaultBrowserContext();
      await ctx.overridePermissions(targetOrigin, ["sensors", "notifications", "clipboard-read", "clipboard-write"]);
    } catch {}
    try {
      const browserClient = await browser.target().createCDPSession();
      try {
        await browserClient.send("Browser.grantPermissions", {
          origin: targetOrigin,
          permissions: ["sensors", "notifications", "clipboardReadWrite", "clipboardSanitizedWrite"],
        });
      } finally {
        try {
          await browserClient.detach();
        } catch {}
      }
    } catch {}
  };

  const getInterceptableOrigins = () => {
    const out = new Set();
    const candidates = [
      origin,
      currentOriginTrial()?.targetOrigin,
      ...(router?.allowedOrigins || []),
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      try {
        const u = new URL(raw);
        if (u.protocol === "http:" || u.protocol === "https:") {
          out.add(u.origin);
        }
      } catch {}
    }
    return [...out];
  };

  if (autoGrantPermissions || router?.autoConsent) {
    for (const orig of getInterceptableOrigins()) {
      await grantOriginBrowserPermissions(orig);
    }
  }

  const attachedPages = new WeakMap();

  async function attachPage(page) {
    if (!page) return;
    if (attachedPages.has(page)) return attachedPages.get(page);

    const promise = (async () => {
      const client = await page.createCDPSession();
    const contexts = new Map();
    const contextMeta = new Map();
    const pageSubIds = new Set();
    let lastKnownOrigin = origin;

    await client.send("Runtime.enable");
    await client.send("Page.enable");
    const frameTree = await client.send("Page.getFrameTree").catch(() => null);
    const mainFrameId = frameTree?.frameTree?.frame?.id || null;
    await client.send("Runtime.addBinding", { name: "__specHostRpc" });
    await client.send("Page.addScriptToEvaluateOnNewDocument", { source: CLIENT_BOOTSTRAP_SCRIPT });
    const fetchPatterns = getInterceptableOrigins().map((orig) => ({
      urlPattern: `${orig}/*`,
      resourceType: "Document",
      requestStage: "Response",
    }));
    await client.send("Fetch.enable", { patterns: fetchPatterns });

    client.on("Runtime.executionContextCreated", ({ context }) => {
      if (context?.id) {
        const ctxOrigin = context.origin || "";
        const isMainDefault = Boolean(
          context?.auxData?.isDefault &&
          (!mainFrameId || !context?.auxData?.frameId || context.auxData.frameId === mainFrameId),
        );
        contexts.set(context.id, ctxOrigin);
        contextMeta.set(context.id, { origin: ctxOrigin, isMainDefault });
        if (ctxOrigin && ctxOrigin !== "null" && isMainDefault) lastKnownOrigin = ctxOrigin;
      }
    });
    client.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
      const meta = contextMeta.get(executionContextId);
      const ctxOrigin = meta?.origin || contexts.get(executionContextId) || lastKnownOrigin;
      contexts.delete(executionContextId);
      contextMeta.delete(executionContextId);
      const subPrefix = `${executionContextId}:`;
      for (const id of [...pageSubIds]) {
        if (id.startsWith(subPrefix)) {
          router.unsubscribe(id);
          pageSubIds.delete(id);
        }
      }
      if (ctxOrigin && meta?.isMainDefault) router.cancelPendingConsent(ctxOrigin);
    });
    client.on("Runtime.executionContextsCleared", () => {
      const clearedOrigins = new Set([...contexts.values()].filter((o) => o && o !== "null"));
      if (lastKnownOrigin) clearedOrigins.add(lastKnownOrigin);
      contexts.clear();
      contextMeta.clear();
      for (const id of [...pageSubIds]) {
        router.unsubscribe(id);
        pageSubIds.delete(id);
      }
      for (const orig of clearedOrigins) {
        router.cancelPendingConsent(orig);
      }
    });

    const evalInContext = async (expression, executionContextId) => {
      const evalRes = await client.send("Runtime.evaluate", {
        expression,
        executionContextId,
      });
      if (evalRes?.exceptionDetails) {
        const detail =
          evalRes.exceptionDetails.exception?.description ||
          evalRes.exceptionDetails.text ||
          "Runtime.evaluate failed";
        throw new Error(detail);
      }
      return evalRes;
    };

    const deliver = async (executionContextId, payload) => {
      try {
        const evalRes = await client.send("Runtime.evaluate", {
          expression: `window.__specHostDeliver(${JSON.stringify(payload)})`,
          executionContextId,
        });
        if (evalRes?.exceptionDetails) {
          const detail =
            evalRes.exceptionDetails.exception?.description ||
            evalRes.exceptionDetails.text ||
            "Delivery exception";
          onLog(`[spec-runtime] host deliver error: ${detail}`);
        }
      } catch (err) {
        const msgText = String(err?.message || "");
        if (!/Cannot find context|Target closed|Session closed/i.test(msgText)) {
          onLog(`[spec-runtime] host deliver failed: ${msgText}`);
        }
      }
    };

    client.on("Runtime.bindingCalled", async ({ name, payload, executionContextId }) => {
      if (name !== "__specHostRpc") return;
      let msg;
      try {
        msg = JSON.parse(payload);
      } catch {
        return;
      }
      const callerOrigin = contexts.get(executionContextId) || page.url();

      if (msg.kind === "call") {
        try {
          const result = await router.call(callerOrigin, msg.transport, msg.method, msg.params || {});
          await deliver(executionContextId, { kind: "res", id: msg.id, result });
        } catch (err) {
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            error: String(err?.message || err),
            errorCode: err instanceof TypeError ? "TypeError" : err?.code || "Error",
          });
        }
      } else if (msg.kind === "subscribe") {
        const subId = `${executionContextId}:${msg.subId}`;
        try {
          pageSubIds.add(subId);
          await router.subscribe(callerOrigin, subId, msg.transport, msg.method, msg.params || {}, (evtPayload) => {
            deliver(executionContextId, { kind: "event", subId: msg.subId, payload: evtPayload });
          });
        } catch (err) {
          pageSubIds.delete(subId);
          await deliver(executionContextId, {
            kind: "event",
            subId: msg.subId,
            payload: { event: "error", message: String(err?.message || err) },
          });
        }
      } else if (msg.kind === "unsubscribe") {
        const subId = `${executionContextId}:${msg.subId}`;
        pageSubIds.delete(subId);
        router.unsubscribe(subId);
      } else if (msg.kind === "materialize-spec") {
        try {
          const cleanOrigin = router.assertOriginAllowed(callerOrigin);
          const cfg = currentConfig();
          const res = await materializeLazySpec({
            specMeta: msg.specMeta,
            trigger: msg.trigger || {},
            fetchSpec: (specUrl) =>
              fetchSpecForCdp(specUrl, {
                workbenchOrigin: origin,
                pageOrigin: cleanOrigin,
                allowedOrigins: router?.allowedOrigins,
                allowRemoteSpecs,
              }),
            router,
            llmOptions: cfg.llmOptions,
            useCache: cfg.useCache,
            cacheDir,
            activityBus,
          });
          await evalInContext(res.code, executionContextId);
          if (onProvenance) onProvenance(cleanOrigin, res.provenance);
          if (!activityBus) {
            onLog(
              `[spec-runtime] lazy-materialize ${res.provenance.mount} (${res.provenance.transport}) -> ${res.provenance.provider}/${res.provenance.model} cached=${res.cached} (${res.provenance.resolveMs}ms)`,
            );
          }
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            result: { provenance: res.provenance, cached: res.cached },
          });
        } catch (err) {
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            error: String(err?.message || err),
            errorCode: err?.code || "Error",
          });
        }
      } else if (msg.kind === "discover-api") {
        try {
          const cleanOrigin = router.assertOriginAllowed(callerOrigin);
          const cfg = currentConfig();
          const res = await discoverAndMaterializeApi({
            request: msg.request,
            router,
            llmOptions: cfg.llmOptions,
            useCache: cfg.useCache,
            cacheDir,
            activityBus,
          });
          if (res.status === "materialized") {
            await evalInContext(res.code, executionContextId);
            if (onProvenance) onProvenance(cleanOrigin, res.provenance);
            if (!activityBus) {
              onLog(
                `[spec-runtime] discover window.api.${msg.request?.path} -> [${res.plan.matchedTransports.join("+") || "pure-js"}] (${res.provenance.provider}/${res.provenance.model}, cached=${res.cached}, ${res.provenance.resolveMs}ms)`,
              );
            }
          } else if (!activityBus) {
            onLog(`[spec-runtime] discover refused window.api.${msg.request?.path}: ${res.error}`);
          }
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            result: {
              status: res.status,
              plan: res.plan,
              provenance: res.provenance,
              code: res.code || null,
              error: res.error || null,
            },
          });
        } catch (err) {
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            error: String(err?.message || err),
            errorCode: err?.code || "Error",
          });
        }
      } else if (msg.kind === "synthesize-idl") {
        try {
          const cleanOrigin = router.assertOriginAllowed(callerOrigin);
          const cfg = currentConfig();
          const validated = validateIdlSpecInput(msg.payload, router.listTransports());
          const saved = saveIdlSpec(validated, savedIdlDir);
          const res = await synthesizeCustomIdl(saved, {
            router,
            llmOptions: cfg.llmOptions,
            useCache: cfg.useCache,
            cacheDir,
            savedIdlDir,
            activityBus,
          });
          await evalInContext(res.code, executionContextId);
          const provenanceJson = JSON.stringify(res.provenance);
          const mountJson = JSON.stringify(res.spec.mount);
          await evalInContext(`(() => {
              if (!Array.isArray(navigator.__specProvenance)) {
                Object.defineProperty(navigator, "__specProvenance", { value: [], configurable: true });
              }
              navigator.__specProvenance.push(${provenanceJson});
              window.dispatchEvent(new CustomEvent("spec-materialized", {
                detail: { mount: ${mountJson}, provenance: ${provenanceJson}, source: "idl-studio" },
              }));
            })();`, executionContextId);
          if (onProvenance) onProvenance(cleanOrigin, res.provenance);
          if (!activityBus) {
            onLog(
              `[spec-runtime] idl-studio ${res.spec.mount} (${res.provenance.transport}) -> ${res.provenance.provider}/${res.provenance.model} cached=${res.cached} (${res.provenance.resolveMs}ms)`,
            );
          }
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            result: {
              spec: res.spec,
              code: res.code,
              provenance: res.provenance,
              verification: res.verification,
              resolvedTransports: res.resolvedTransports,
              idlContract: res.idlContract,
              cached: res.cached,
            },
          });
        } catch (err) {
          await deliver(executionContextId, {
            kind: "res",
            id: msg.id,
            error: String(err?.message || err),
            errorCode: err?.code || "Error",
          });
        }
      }
    });

    client.on("Fetch.requestPaused", async (ev) => {
      const { requestId, request, responseStatusCode, responseHeaders = [] } = ev;
      try {
        const ctHeader = responseHeaders.find((h) => h.name.toLowerCase() === "content-type")?.value || "";
        if (!responseStatusCode || responseStatusCode < 200 || responseStatusCode >= 300 || !ctHeader.toLowerCase().includes("text/html")) {
          await client.send("Fetch.continueResponse", { requestId });
          return;
        }

        const bodyRes = await client.send("Fetch.getResponseBody", { requestId });
        const rawHtml = bodyRes.base64Encoded
          ? Buffer.from(bodyRes.body, "base64").toString("utf8")
          : bodyRes.body;

        const cfg = currentConfig();
        let reqUrlObj = null;
        try {
          reqUrlObj = new URL(request.url);
        } catch {}
        const out = await processHtmlDocument({
          html: rawHtml,
          url: request.url,
          fetchSpec: (specUrl) =>
            fetchSpecForCdp(specUrl, {
              workbenchOrigin: origin,
              pageOrigin: reqUrlObj?.origin || "",
              allowedOrigins: router?.allowedOrigins,
              allowRemoteSpecs,
            }),
          router,
          llmOptions: cfg.llmOptions,
          useCache: cfg.useCache,
          cacheDir,
          activityBus,
        });

        for (const art of out.artifacts) {
          if (onProvenance) onProvenance(request.url, art);
          if (!activityBus) {
            onLog(
              `[spec-runtime] ${art.mount} (${art.transport}/${art.format}) -> ${art.provider}/${art.model} cached=${art.cached} assertions=${art.verification?.passed || 0} (${art.resolveMs}ms)`,
            );
          }
        }

        let finalHtml = out.html;
        const reqPathname = reqUrlObj?.pathname || "";
        const pageMounts = new Set(out.artifacts.map((a) => a.mount));
        const otActive = currentOriginTrial();
        const isOriginTrialTarget = Boolean(
          otActive?.targetOrigin && reqUrlObj && reqUrlObj.origin === otActive.targetOrigin && reqUrlObj.origin !== origin,
        );

        if (isOriginTrialTarget) {
          const headerEval = evaluateCustomResponseHeaders(responseHeaders, otActive.headerRules || []);
          const enabledSpecs = listSavedIdlSpecs(savedIdlDir).filter((s) => s.enabled !== false && !pageMounts.has(s.mount));
          const bundle = buildOriginTrialBundle({
            targetOrigin: otActive.targetOrigin,
            savedSpecs: enabledSpecs,
            overrideSnippet: otActive.overrideSnippet || "",
          });
          const otScript = [
            `window.__specHeaderPolicy = ${JSON.stringify(headerEval)};`,
            bundle.script,
          ]
            .join("\n")
            .replace(/<\/script/gi, "<\\/script");
          const otTag = `\n<script data-spec-origin-trial="true">\n${otScript}\n</script>\n`;
          const headClose = finalHtml.search(/<\/head>/i);
          finalHtml = headClose >= 0 ? finalHtml.slice(0, headClose) + otTag + finalHtml.slice(headClose) : otTag + finalHtml;
          if (!activityBus) {
            onLog(`[spec-runtime] origin-trial injected ${bundle.specCount} specs into ${request.url}`);
          }
        } else if (reqPathname !== "/loading.html") {
          const globalInjections = listEnabledSavedIdlInjections(savedIdlDir).filter(
            (item) => !pageMounts.has(item.spec.mount),
          );
          if (globalInjections.length) {
            finalHtml = injectSynthesizedShims(finalHtml, globalInjections);
            for (const item of globalInjections) {
              if (onProvenance) onProvenance(request.url, item.provenance);
              if (!activityBus) {
                onLog(
                  `[spec-runtime] global-idl ${item.spec.mount} (${item.provenance.transport}) -> ${item.provenance.provider}/${item.provenance.model}`,
                );
              }
            }
          }
        }

        const headers = sanitizeInterceptedResponseHeaders(responseHeaders, finalHtml);
        await client.send("Fetch.fulfillRequest", {
          requestId,
          responseCode: responseStatusCode,
          responseHeaders: headers,
          body: Buffer.from(finalHtml, "utf8").toString("base64"),
        });
      } catch (err) {
        onLog(`[spec-runtime] intercept error on ${request.url}: ${err?.message || err}`);
        try {
          await client.send("Fetch.continueResponse", { requestId });
        } catch {}
      }
    });

    page.on("close", () => {
      for (const id of [...pageSubIds]) router.unsubscribe(id);
      pageSubIds.clear();
      if (lastKnownOrigin) router.cancelPendingConsent(lastKnownOrigin);
    });
    })();
    attachedPages.set(page, promise);
    return promise;
  }

  browser.on("targetcreated", async (target) => {
    if (target.type() === "page") {
      try {
        await attachPage(await target.page());
      } catch {}
    }
  });

  const pages = await browser.pages();
  const mainPage = pages[0] || (await browser.newPage());
  await attachPage(mainPage);
  const targetUrl = new URL(startUrl, origin);
  const INSTANT_PATHS = new Set([
    "/",
    "/index.html",
    "/about.html",
    "/build.html",
    "/docs.html",
    "/transports.html",
    "/idl-studio.html",
    "/hf-api-studio.html",
    "/spec-labs.html",
    "/os-capabilities.html",
    "/primitive-lab.html",
    "/app-ai-studio.html",
    "/app-desk-control.html",
    "/window-api.html",
    "/compute-pressure.html",
    "/compare-formats.html",
    "/loading.html",
    "/heart-rate-proxy.html",
    "/haptics-proxy.html",
    "/thermal-proxy.html",
    "/ambient-light-proxy.html",
  ]);
  const initialNavUrl =
    targetUrl.origin === origin && !INSTANT_PATHS.has(targetUrl.pathname)
      ? `${origin}/loading.html?target=${encodeURIComponent(targetUrl.pathname + targetUrl.search)}`
      : startUrl;
  await mainPage.goto(initialNavUrl, { waitUntil: "domcontentloaded" });

  if (Array.isArray(secondaryUrls) && secondaryUrls.length > 0) {
    for (const rawSecondaryUrl of secondaryUrls) {
      if (!rawSecondaryUrl) continue;
      const extraPage = await browser.newPage();
      await attachPage(extraPage);
      await extraPage.goto(rawSecondaryUrl, { waitUntil: "domcontentloaded" });
    }
    try {
      await mainPage.bringToFront();
    } catch {}
  }

  return {
    browser,
    cleanup: async () => {
      router.closeAll();
      try { await browser.close(); } catch {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    },
  };
}
